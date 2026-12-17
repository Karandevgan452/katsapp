import { ObjectId } from "mongodb";
import { describe, expect, it, vi } from "vitest";
import { generateUuidV7 } from "@katsapp/shared-types";
import {
  createStory,
  ensureMongoIndexes,
  type MessageDocument,
  recordStoryView,
  STORY_TTL_SECONDS,
  upsertMessageIdempotent
} from "../index.js";

describe("@katsapp/db-mongo unit", () => {
  it("creates compound message index and 24h TTL story indexes", async () => {
    const messagesCreateIndex = vi.fn().mockResolvedValue("idx_messages_conv_id_desc");
    const storiesCreateIndex = vi.fn().mockResolvedValue("idx_stories");

    const mockDb = {
      collection: vi.fn((name: string) => ({
        createIndex: name === "messages" ? messagesCreateIndex : storiesCreateIndex
      }))
    };

    await ensureMongoIndexes(mockDb as never);

    expect(messagesCreateIndex).toHaveBeenCalledWith(
      { convId: 1, _id: -1 },
      { name: "idx_messages_conv_id_desc" }
    );
    expect(storiesCreateIndex).toHaveBeenCalledWith(
      { createdAt: 1 },
      { name: "idx_stories_ttl_24h", expireAfterSeconds: STORY_TTL_SECONDS }
    );
    expect(STORY_TTL_SECONDS).toBe(86_400);
  });

  it("performs idempotent upsert using $setOnInsert on _id", async () => {
    const updateOne = vi
      .fn()
      .mockResolvedValueOnce({ upsertedCount: 1 })
      .mockResolvedValueOnce({ upsertedCount: 0 });

    const doc: MessageDocument = {
      _id: generateUuidV7(),
      convId: "c8d1f2a0-4e11-4b22-9a10-112233445566",
      senderId: "123e4567-e89b-12d3-a456-426614174000",
      type: "TEXT",
      body: "Hello Katsapp",
      replyTo: null,
      media: null,
      reactions: [],
      receipts: { deliveredTo: [], readBy: [] },
      aiMeta: { status: "PENDING", intent: null, actions: [] },
      isDeleted: false,
      createdAt: new Date()
    };

    const insertedFirst = await upsertMessageIdempotent({ updateOne }, doc);
    const insertedSecond = await upsertMessageIdempotent({ updateOne }, doc);

    expect(insertedFirst).toBe(true);
    expect(insertedSecond).toBe(false);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: doc._id },
      { $setOnInsert: doc },
      { upsert: true }
    );
  });

  it("creates stories and deduplicates viewer updates by userId", async () => {
    const fakeObjectId = new ObjectId();
    const insertOne = vi.fn().mockResolvedValue({ insertedId: fakeObjectId });
    const created = await createStory({ insertOne }, {
      userId: "u-1",
      mediaType: "TEXT",
      caption: "Phase 5!"
    });
    expect(created._id).toEqual(fakeObjectId);
    expect(created.viewers).toEqual([]);

    const updateOne = vi
      .fn()
      .mockResolvedValueOnce({ modifiedCount: 1 })
      .mockResolvedValueOnce({ modifiedCount: 0 });
    expect(await recordStoryView({ updateOne }, fakeObjectId.toHexString(), "u-2")).toBe(true);
    expect(await recordStoryView({ updateOne }, fakeObjectId.toHexString(), "u-2")).toBe(false);
    expect(await recordStoryView({ updateOne }, "not-an-object-id", "u-2")).toBe(false);
  });
});
