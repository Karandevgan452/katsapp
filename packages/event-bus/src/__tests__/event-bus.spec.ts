import { describe, expect, it, vi } from "vitest";
import {
  ackStreamMessages,
  checkMessageRateLimit,
  ensureConsumerGroup,
  publishStreamEvent,
  readConsumerGroup,
  REDIS_KEYS,
  REDIS_TTLS,
  refreshPresence,
  setTypingIndicator,
  STREAM_MAX_LEN
} from "../index.js";

describe("@katsapp/event-bus unit", () => {
  it("formats Redis keys and TTLs according to LLD specification", () => {
    expect(REDIS_KEYS.presence("u1")).toBe("presence:u1");
    expect(REDIS_KEYS.socketUser("u1")).toBe("socket:user:u1");
    expect(REDIS_KEYS.typing("c1", "u1")).toBe("typing:c1:u1");
    expect(REDIS_KEYS.convMembers("c1")).toBe("conv:members:c1");
    expect(REDIS_KEYS.rateLimitMsg("u1")).toBe("ratelimit:msg:u1");
    expect(REDIS_KEYS.pubsubConv("c1")).toBe("pubsub:conv:c1");
    expect(REDIS_TTLS.PRESENCE_SEC).toBe(35);
    expect(REDIS_TTLS.TYPING_SEC).toBe(5);
    expect(REDIS_TTLS.CONV_MEMBERS_SEC).toBe(600);
    expect(REDIS_TTLS.RATE_LIMIT_MSG_SEC).toBe(60);
  });

  it("publishes stream events with MAXLEN cap and ignores BUSYGROUP", async () => {
    const xadd = vi.fn().mockResolvedValue("1700000000000-0");
    const entryId = await publishStreamEvent({ xadd }, "stream:messages:ingest", {
      messageId: "m1"
    });
    expect(entryId).toBe("1700000000000-0");
    expect(xadd).toHaveBeenCalledWith(
      "stream:messages:ingest",
      "MAXLEN",
      "~",
      String(STREAM_MAX_LEN),
      "*",
      "payload",
      JSON.stringify({ messageId: "m1" })
    );

    const xgroupBusy = vi
      .fn()
      .mockRejectedValue(new Error("BUSYGROUP Consumer Group name already exists"));
    await expect(
      ensureConsumerGroup({ xgroup: xgroupBusy }, "stream:messages:ingest", "cg-messaging")
    ).resolves.toBeUndefined();

    const xgroupOtherErr = vi.fn().mockRejectedValue(new Error("READONLY error"));
    await expect(
      ensureConsumerGroup({ xgroup: xgroupOtherErr }, "stream:messages:ingest", "cg-messaging")
    ).rejects.toThrow("READONLY error");
  });

  it("parses XREADGROUP payloads and handles XACK", async () => {
    const xreadgroup = vi
      .fn()
      .mockResolvedValue([
        [
          "stream:messages:ingest",
          [["1700000000001-0", ["payload", JSON.stringify({ hello: "world" })]]]
        ]
      ]);

    const events = await readConsumerGroup<{ hello: string }>(
      { xreadgroup },
      "stream:messages:ingest",
      "cg-messaging",
      "worker-1"
    );
    expect(events).toEqual([{ entryId: "1700000000001-0", payload: { hello: "world" } }]);

    const xack = vi.fn().mockResolvedValue(1);
    expect(await ackStreamMessages({ xack }, "stream:messages:ingest", "cg-messaging", [])).toBe(0);
    expect(
      await ackStreamMessages({ xack }, "stream:messages:ingest", "cg-messaging", [
        "1700000000001-0"
      ])
    ).toBe(1);
  });

  it("enforces message rate limits and TTL presence/typing helpers", async () => {
    const set = vi.fn().mockResolvedValue("OK");
    const del = vi.fn().mockResolvedValue(1);
    await refreshPresence({ set }, "u1");
    expect(set).toHaveBeenCalledWith("presence:u1", "1", "EX", 35);

    await setTypingIndicator({ set, del }, "c1", "u1", true);
    expect(set).toHaveBeenCalledWith("typing:c1:u1", "1", "EX", 5);
    await setTypingIndicator({ set, del }, "c1", "u1", false);
    expect(del).toHaveBeenCalledWith("typing:c1:u1");

    const incr = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(61);
    const expire = vi.fn().mockResolvedValue(1);

    const first = await checkMessageRateLimit({ incr, expire }, "u1", 60);
    expect(first).toEqual({ allowed: true, count: 1, limit: 60 });
    expect(expire).toHaveBeenCalledWith("ratelimit:msg:u1", 60);

    const over = await checkMessageRateLimit({ incr, expire }, "u1", 60);
    expect(over).toEqual({ allowed: false, count: 61, limit: 60 });
  });
});
