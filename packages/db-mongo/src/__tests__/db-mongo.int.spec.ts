import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateUuidV7 } from "@katsapp/shared-types";
import {
  connectMongo,
  ensureMongoIndexes,
  findMessagesByConversation,
  type MessageDocument,
  type MongoHandle,
  STORY_TTL_SECONDS,
  upsertMessageIdempotent
} from "../index.js";

const MONGO_URI = process.env.MONGO_URI ?? "mongodb://localhost:27018/katsapp_test";

describe("@katsapp/db-mongo integration", () => {
  let handle: MongoHandle;

  beforeAll(async () => {
    handle = await connectMongo(MONGO_URI);
    await ensureMongoIndexes(handle.db);
  });

  beforeEach(async () => {
    await handle.messages.deleteMany({});
    await handle.stories.deleteMany({});
  });

  afterAll(async () => {
    await handle?.client.close();
  });

  it("verifies compound message index and 24-hour story TTL index", async () => {
    const msgIndexes = await handle.messages.indexes();
    const storyIndexes = await handle.stories.indexes();

    expect(msgIndexes.some((idx) => idx.name === "idx_messages_conv_id_desc")).toBe(true);

    const ttlIndex = storyIndexes.find((idx) => idx.name === "idx_stories_ttl_24h");
    expect(ttlIndex).toBeDefined();
    expect(ttlIndex?.expireAfterSeconds).toBe(STORY_TTL_SECONDS);
  });

  it("enforces UUIDv7 upsert idempotency and chronological pagination", async () => {
    const convId = "c8d1f2a0-4e11-4b22-9a10-112233445566";
    const senderId = "123e4567-e89b-12d3-a456-426614174000";

    const id1 = generateUuidV7(1_700_000_000_000);
    const id2 = generateUuidV7(1_700_000_001_000);
    const id3 = generateUuidV7(1_700_000_002_000);

    const makeDoc = (_id: string, body: string): MessageDocument => ({
      _id,
      convId,
      senderId,
      type: "TEXT",
      body,
      replyTo: null,
      media: null,
      reactions: [],
      receipts: { deliveredTo: [], readBy: [] },
      aiMeta: { status: "PENDING", intent: null, actions: [] },
      isDeleted: false,
      createdAt: new Date()
    });

    expect(await upsertMessageIdempotent(handle.messages, makeDoc(id1, "msg-1"))).toBe(true);
    // Duplicate retry with identical UUIDv7 must NOT create a second document
    expect(await upsertMessageIdempotent(handle.messages, makeDoc(id1, "msg-1"))).toBe(false);
    expect(await upsertMessageIdempotent(handle.messages, makeDoc(id2, "msg-2"))).toBe(true);
    expect(await upsertMessageIdempotent(handle.messages, makeDoc(id3, "msg-3"))).toBe(true);

    const count = await handle.messages.countDocuments({ convId });
    expect(count).toBe(3);

    const page1 = await findMessagesByConversation(handle.messages, convId, { limit: 2 });
    expect(page1.map((m) => m._id)).toEqual([id3, id2]);

    const page2 = await findMessagesByConversation(handle.messages, convId, {
      beforeId: id2,
      limit: 2
    });
    expect(page2.map((m) => m._id)).toEqual([id1]);
  });
});
