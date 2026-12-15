import { SignJWT } from "jose";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Redis } from "ioredis";
import { io as ioClient, type Socket } from "socket.io-client";
import {
  ackStreamMessages,
  createRedisClient,
  ensureConsumerGroup,
  publishConversationEvent,
  readConsumerGroup
} from "@katsapp/event-bus";
import { generateUuidV7, STREAM_NAMES } from "@katsapp/shared-types";
import { createRealtimeGateway, type RealtimeGatewayServer } from "../app.js";

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";
const JWT_SECRET = "realtime-int-jwt-secret-key-minimum-32-chars";

async function mintToken(userId: string, phoneOrEmail: string): Promise<string> {
  return new SignJWT({ phoneOrEmail })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(JWT_SECRET));
}

describe("@katsapp/realtime-gateway integration", () => {
  let redis: Redis;
  let gateway: RealtimeGatewayServer;
  let baseUrl: string;
  const userA = "11111111-1111-4111-8111-111111111111";
  const userB = "22222222-2222-4222-8222-222222222222";
  const convId = "33333333-3333-4333-8333-333333333333";

  beforeAll(async () => {
    redis = createRedisClient(REDIS_URL);
    await redis.ping();

    gateway = await createRealtimeGateway({
      redis,
      jwtSecret: JWT_SECRET,
      accessResolver: {
        async getUserConversationIds(userId) {
          return userId === userA || userId === userB ? [convId] : [];
        },
        async checkAccess(userId, targetConvId) {
          if (targetConvId === convId && (userId === userA || userId === userB)) {
            return { allowed: true };
          }
          return { allowed: false, reason: "NOT_MEMBER" };
        }
      }
    });
    await gateway.listen(0, "127.0.0.1");
    const addr = gateway.app.server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  afterAll(async () => {
    await gateway?.close();
    await redis?.quit();
  });

  it("rejects unauthorized WebSocket handshakes immediately", async () => {
    const client = ioClient(baseUrl, { autoConnect: false, reconnection: false });
    const err = await new Promise<Error>((resolve) => {
      client.on("connect_error", resolve);
      client.connect();
    });
    expect(err.message).toBe("UNAUTHORIZED");
    client.close();
  });

  it("acks message:send, broadcasts message:new, appends to Redis Stream, and relays Pub/Sub", async () => {
    await ensureConsumerGroup(redis, STREAM_NAMES.MESSAGES_INGEST, "cg-test");

    const [tokenA, tokenB] = await Promise.all([
      mintToken(userA, "a@katsapp.dev"),
      mintToken(userB, "b@katsapp.dev")
    ]);

    const sockA: Socket = ioClient(baseUrl, { auth: { token: tokenA }, reconnection: false });
    const sockB: Socket = ioClient(baseUrl, { auth: { token: tokenB }, reconnection: false });

    await Promise.all([
      new Promise<void>((resolve) => sockA.on("connect", () => resolve())),
      new Promise<void>((resolve) => sockB.on("connect", () => resolve()))
    ]);

    const ackPromise = new Promise<{ clientMessageId: string; status: string }>((resolve) => {
      sockA.once("message:ack", resolve);
    });
    const newPromise = new Promise<{ messageId: string; bodyText: string }>((resolve) => {
      sockB.once("message:new", resolve);
    });

    const msgId = generateUuidV7();
    sockA.emit("message:send", {
      clientMessageId: msgId,
      conversationId: convId,
      contentType: "TEXT",
      bodyText: "Hello over WebSocket!",
      replyToMessageId: null
    });

    const [ack, delivered] = await Promise.all([ackPromise, newPromise]);
    expect(ack.clientMessageId).toBe(msgId);
    expect(ack.status).toBe("SENT");
    expect(delivered.messageId).toBe(msgId);
    expect(delivered.bodyText).toBe("Hello over WebSocket!");

    // Verify event was appended to stream:messages:ingest
    const streamBatch = await readConsumerGroup<{ messageId: string }>(
      redis,
      STREAM_NAMES.MESSAGES_INGEST,
      "cg-test",
      "consumer-1",
      { blockMs: 100 }
    );
    expect(streamBatch).toHaveLength(1);
    expect(streamBatch[0]?.payload.messageId).toBe(msgId);
    await ackStreamMessages(
      redis,
      STREAM_NAMES.MESSAGES_INGEST,
      "cg-test",
      streamBatch.map((b) => b.entryId)
    );

    // Verify Redis Pub/Sub relay (used by Phase 4 AI worker for message:ai_enriched)
    const enrichedPromise = new Promise<{ messageId: string }>((resolve) => {
      sockA.once("message:ai_enriched", resolve);
    });
    await publishConversationEvent(redis, convId, {
      event: "message:ai_enriched",
      payload: { messageId: msgId, conversationId: convId }
    });
    const enriched = await enrichedPromise;
    expect(enriched.messageId).toBe(msgId);

    sockA.close();
    sockB.close();
  });

  it("relays WebRTC call:offer -> call:answer -> call:ice_candidate -> call:hangup and blocks unauthorized peers", async () => {
    const outsiderId = "99999999-9999-4999-8999-999999999999";
    const callId = "44444444-4444-4444-8444-444444444444";

    const [tokenA, tokenB, tokenOutsider] = await Promise.all([
      mintToken(userA, "a@katsapp.dev"),
      mintToken(userB, "b@katsapp.dev"),
      mintToken(outsiderId, "out@katsapp.dev")
    ]);

    const sockA: Socket = ioClient(baseUrl, { auth: { token: tokenA }, reconnection: false });
    const sockB: Socket = ioClient(baseUrl, { auth: { token: tokenB }, reconnection: false });
    const sockOut: Socket = ioClient(baseUrl, { auth: { token: tokenOutsider }, reconnection: false });

    await Promise.all([
      new Promise<void>((resolve) => sockA.on("connect", () => resolve())),
      new Promise<void>((resolve) => sockB.on("connect", () => resolve())),
      new Promise<void>((resolve) => sockOut.on("connect", () => resolve()))
    ]);

    // Allow async room joins to settle
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Outsider cannot send call:offer into convId
    const outsiderRes = await new Promise<{ ok: boolean; code: string }>((resolve) => {
      sockOut.emit(
        "call:offer",
        {
          conversationId: convId,
          targetUserId: userB,
          callId,
          sdpOrCandidate: { type: "offer", sdp: "fake-sdp" }
        },
        resolve
      );
    });
    expect(outsiderRes.ok).toBe(false);
    expect(outsiderRes.code).toBe("NOT_MEMBER");

    // Authorized offer -> answer -> ice_candidate -> hangup
    const offerReceived = new Promise<{ fromUserId: string; sdpOrCandidate: { sdp: string } }>(
      (resolve) => sockB.once("call:offer", resolve)
    );
    sockA.emit("call:offer", {
      conversationId: convId,
      targetUserId: userB,
      callId,
      sdpOrCandidate: { type: "offer", sdp: "offer-sdp" }
    });
    const offer = await offerReceived;
    expect(offer.fromUserId).toBe(userA);
    expect(offer.sdpOrCandidate.sdp).toBe("offer-sdp");

    const answerReceived = new Promise<{ fromUserId: string; sdpOrCandidate: { sdp: string } }>(
      (resolve) => sockA.once("call:answer", resolve)
    );
    sockB.emit("call:answer", {
      conversationId: convId,
      targetUserId: userA,
      callId,
      sdpOrCandidate: { type: "answer", sdp: "answer-sdp" }
    });
    const answer = await answerReceived;
    expect(answer.fromUserId).toBe(userB);
    expect(answer.sdpOrCandidate.sdp).toBe("answer-sdp");

    const iceReceived = new Promise<{ sdpOrCandidate: { candidate: string } }>((resolve) =>
      sockB.once("call:ice_candidate", resolve)
    );
    sockA.emit("call:ice_candidate", {
      conversationId: convId,
      targetUserId: userB,
      callId,
      sdpOrCandidate: { candidate: "candidate:1 1 UDP 2122252543 127.0.0.1 50000 typ host" }
    });
    const ice = await iceReceived;
    expect(ice.sdpOrCandidate.candidate).toContain("candidate:1");

    const hangupReceived = new Promise<{ callId: string }>((resolve) =>
      sockA.once("call:hangup", resolve)
    );
    sockB.emit("call:hangup", {
      conversationId: convId,
      targetUserId: userA,
      callId
    });
    const hangup = await hangupReceived;
    expect(hangup.callId).toBe(callId);

    sockA.close();
    sockB.close();
    sockOut.close();
  });
});
