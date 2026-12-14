import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Redis } from "ioredis";
import { CONSUMER_GROUPS, generateUuidV7, STREAM_NAMES } from "@katsapp/shared-types";
import {
  ackStreamMessages,
  addUserSocket,
  cacheConversationMembers,
  checkMessageRateLimit,
  createRedisClient,
  ensureConsumerGroup,
  getCachedConversationMembers,
  getUserSockets,
  invalidateConversationMembers,
  isUserOnline,
  publishConversationEvent,
  publishStreamEvent,
  readConsumerGroup,
  REDIS_KEYS,
  refreshPresence,
  removeUserSocket
} from "../index.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";

describe("@katsapp/event-bus integration", () => {
  let redis: Redis;
  let sub: Redis;

  beforeAll(async () => {
    redis = createRedisClient(REDIS_URL);
    sub = createRedisClient(REDIS_URL);
    await Promise.all([redis.ping(), sub.ping()]);
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  afterAll(async () => {
    await Promise.all([redis?.quit(), sub?.quit()]);
  });

  it("delivers and acknowledges events via Redis Streams consumer group", async () => {
    await ensureConsumerGroup(redis, STREAM_NAMES.MESSAGES_INGEST, CONSUMER_GROUPS.MESSAGING);
    // Calling a second time must be idempotent (BUSYGROUP handled)
    await ensureConsumerGroup(redis, STREAM_NAMES.MESSAGES_INGEST, CONSUMER_GROUPS.MESSAGING);

    const messageId = generateUuidV7();
    await publishStreamEvent(redis, STREAM_NAMES.MESSAGES_INGEST, {
      messageId,
      bodyText: "Integration stream test"
    });

    const batch = await readConsumerGroup<{ messageId: string; bodyText: string }>(
      redis,
      STREAM_NAMES.MESSAGES_INGEST,
      CONSUMER_GROUPS.MESSAGING,
      "test-worker",
      { count: 10, blockMs: 200 }
    );

    expect(batch).toHaveLength(1);
    expect(batch[0]?.payload.messageId).toBe(messageId);

    const acked = await ackStreamMessages(
      redis,
      STREAM_NAMES.MESSAGES_INGEST,
      CONSUMER_GROUPS.MESSAGING,
      batch.map((b) => b.entryId)
    );
    expect(acked).toBe(1);
  });

  it("manages presence, socket sets, cached conv members, rate limit, and Pub/Sub", async () => {
    await refreshPresence(redis, "user-1");
    expect(await isUserOnline(redis, "user-1")).toBe(true);

    await addUserSocket(redis, "user-1", "sock-a");
    await addUserSocket(redis, "user-1", "sock-b");
    expect((await getUserSockets(redis, "user-1")).sort()).toEqual(["sock-a", "sock-b"]);
    await removeUserSocket(redis, "user-1", "sock-a");
    expect(await getUserSockets(redis, "user-1")).toEqual(["sock-b"]);

    await cacheConversationMembers(redis, "conv-1", ["user-1", "user-2"]);
    expect((await getCachedConversationMembers(redis, "conv-1")).sort()).toEqual([
      "user-1",
      "user-2"
    ]);
    await invalidateConversationMembers(redis, "conv-1");
    expect(await getCachedConversationMembers(redis, "conv-1")).toEqual([]);

    const rl1 = await checkMessageRateLimit(redis, "user-1", 2);
    const rl2 = await checkMessageRateLimit(redis, "user-1", 2);
    const rl3 = await checkMessageRateLimit(redis, "user-1", 2);
    expect(rl1.allowed).toBe(true);
    expect(rl2.allowed).toBe(true);
    expect(rl3.allowed).toBe(false);

    const received: string[] = [];
    await sub.subscribe(REDIS_KEYS.pubsubConv("conv-1"));
    sub.on("message", (_channel, message) => {
      received.push(message);
    });

    await publishConversationEvent(redis, "conv-1", { event: "message:new", id: "m1" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(received).toHaveLength(1);
    expect(JSON.parse(received[0] ?? "{}")).toEqual({ event: "message:new", id: "m1" });
  });
});
