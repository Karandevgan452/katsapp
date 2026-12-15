import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { generateUuidV7 } from "@katsapp/shared-types";
import {
  applyConversationReceipt,
  applyMessageAiEnriched,
  createLocalDb,
  enqueueOutgoingMessage,
  getDeltaCursor,
  getMessagesForConversation,
  getPendingOutbox,
  type KatsappLocalDb,
  markMessageSent,
  mergeDeltaMessages,
  saveIncomingMessage
} from "../lib.js";

describe("@katsapp/web-client Dexie local-first repositories", () => {
  let db: KatsappLocalDb;
  const convId = "33333333-3333-4333-8333-333333333333";
  const aliceId = "11111111-1111-4111-8111-111111111111";
  const bobId = "22222222-2222-4222-8222-222222222222";

  beforeEach(async () => {
    db = createLocalDb(`katsapp_test_${Math.random().toString(36).slice(2)}`);
    await db.conversations.put({
      id: convId,
      type: "DIRECT",
      title: null,
      avatarR2Key: null,
      lastMessagePreview: null,
      lastMessageId: null,
      lastMessageAt: 1000,
      unreadCount: 0,
      isMuted: false,
      participants: [
        { userId: aliceId, role: "MEMBER", displayName: "Alice", phoneOrEmail: "a@k.dev" },
        { userId: bobId, role: "MEMBER", displayName: "Bob", phoneOrEmail: "b@k.dev" }
      ]
    });
  });

  afterEach(async () => {
    await db.delete();
  });

  it("queues outgoing messages as PENDING, updates outbox, and transitions to SENT on ack", async () => {
    const id1 = generateUuidV7(1_700_000_000_000);
    const { message } = await enqueueOutgoingMessage(db, {
      clientMessageId: id1,
      conversationId: convId,
      senderId: aliceId,
      contentType: "TEXT",
      bodyText: "Offline queued hello"
    });

    expect(message.status).toBe("PENDING");
    expect(await getPendingOutbox(db)).toHaveLength(1);

    await markMessageSent(db, id1);
    expect(await getPendingOutbox(db)).toHaveLength(0);
    const msgs = await getMessagesForConversation(db, convId);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.status).toBe("SENT");
    expect(await getDeltaCursor(db)).toBe(id1);
  });

  it("orders messages chronologically by UUIDv7 and never downgrades READ receipts", async () => {
    const m1 = generateUuidV7(1_700_000_001_000);
    const m2 = generateUuidV7(1_700_000_002_000);

    await saveIncomingMessage(
      db,
      {
        messageId: m2,
        conversationId: convId,
        senderId: bobId,
        contentType: "TEXT",
        bodyText: "Second",
        replyToMessageId: null,
        media: null,
        createdAt: new Date(1_700_000_002_000).toISOString()
      },
      { currentUserId: aliceId, activeConversationId: null }
    );

    await saveIncomingMessage(
      db,
      {
        messageId: m1,
        conversationId: convId,
        senderId: bobId,
        contentType: "TEXT",
        bodyText: "First",
        replyToMessageId: null,
        media: null,
        createdAt: new Date(1_700_000_001_000).toISOString()
      },
      { currentUserId: aliceId, activeConversationId: null }
    );

    const ordered = await getMessagesForConversation(db, convId);
    expect(ordered.map((m) => m.id)).toEqual([m1, m2]);

    const conv = await db.conversations.get(convId);
    expect(conv?.unreadCount).toBe(2);

    await applyConversationReceipt(db, convId, m2, "READ");
    await applyConversationReceipt(db, convId, m2, "DELIVERED"); // must not downgrade READ
    const afterReceipt = await getMessagesForConversation(db, convId);
    expect(afterReceipt.every((m) => m.status === "READ")).toBe(true);
  });

  it("merges delta sync messages idempotently and advances deltaCursor", async () => {
    const m1 = generateUuidV7(1_700_000_010_000);
    const m2 = generateUuidV7(1_700_000_020_000);

    await mergeDeltaMessages(
      db,
      [
        {
          _id: m1,
          convId,
          senderId: bobId,
          type: "TEXT",
          body: "Delta 1",
          replyTo: null,
          media: null,
          receipts: { deliveredTo: [aliceId], readBy: [] },
          createdAt: new Date(1_700_000_010_000).toISOString()
        },
        {
          _id: m2,
          convId,
          senderId: bobId,
          type: "TEXT",
          body: "Delta 2",
          replyTo: null,
          media: null,
          receipts: { deliveredTo: [aliceId], readBy: [aliceId] },
          createdAt: new Date(1_700_000_020_000).toISOString()
        }
      ],
      aliceId
    );

    const msgs = await getMessagesForConversation(db, convId);
    expect(msgs.map((m) => ({ id: m.id, status: m.status }))).toEqual([
      { id: m1, status: "DELIVERED" },
      { id: m2, status: "READ" }
    ]);
    expect(await getDeltaCursor(db)).toBe(m2);

    await applyMessageAiEnriched(db, m2, {
      status: "ENRICHED",
      intent: "EVENT",
      actions: [{ type: "CALENDAR_EVENT", title: "Release Sync" }]
    });
    const enriched = await db.messages.get(m2);
    expect(enriched?.aiMeta.status).toBe("ENRICHED");
    expect(enriched?.aiMeta.actions[0]?.title).toBe("Release Sync");
  });
});
