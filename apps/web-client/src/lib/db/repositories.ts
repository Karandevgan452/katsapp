import {
  type AiMeta,
  compareUuidV7,
  generateUuidV7,
  type MediaAttachment,
  type MessageContentType,
  type ReplyPreview,
  type WsMessageNewPayload,
  type WsMessageSendPayload
} from "@katsapp/shared-types";
import type {
  KatsappLocalDb,
  LocalConversation,
  LocalMessage,
  LocalMessageStatus,
  OutboxItem
} from "./schema.js";

const STATUS_RANK: Record<LocalMessageStatus, number> = {
  FAILED: 0,
  PENDING: 1,
  SENT: 2,
  DELIVERED: 3,
  READ: 4
};

function higherStatus(a: LocalMessageStatus, b: LocalMessageStatus): LocalMessageStatus {
  return STATUS_RANK[a] >= STATUS_RANK[b] ? a : b;
}

export function formatLocalPreview(
  contentType: MessageContentType,
  bodyText: string | null
): string {
  const trimmed = bodyText?.trim() ?? "";
  if (trimmed.length > 0) {
    return trimmed.length <= 140 ? trimmed : `${trimmed.slice(0, 137)}...`;
  }
  const labels: Record<MessageContentType, string> = {
    TEXT: "[Message]",
    IMAGE: "[Image]",
    VIDEO: "[Video]",
    AUDIO: "[Voice Note]",
    FILE: "[Document]",
    POLL: "[Poll]",
    SYSTEM: "[System]"
  };
  return labels[contentType];
}

export async function getDeltaCursor(db: KatsappLocalDb): Promise<string | null> {
  const entry = await db.syncState.get("deltaCursor");
  return entry?.value ?? null;
}

export async function advanceDeltaCursor(db: KatsappLocalDb, candidateId: string): Promise<void> {
  const current = await db.syncState.get("deltaCursor");
  if (!current || compareUuidV7(candidateId, current.value) > 0) {
    await db.syncState.put({ key: "deltaCursor", value: candidateId });
  }
}

export interface EnqueueOutgoingParams {
  conversationId: string;
  senderId: string;
  contentType: MessageContentType;
  bodyText: string | null;
  replyTo?: ReplyPreview | null;
  media?: MediaAttachment | null;
  clientMessageId?: string;
}

export async function enqueueOutgoingMessage(
  db: KatsappLocalDb,
  params: EnqueueOutgoingParams
): Promise<{ message: LocalMessage; outboxItem: OutboxItem }> {
  const clientMessageId = params.clientMessageId ?? generateUuidV7();
  const now = Date.now();

  const payload: WsMessageSendPayload = {
    clientMessageId,
    conversationId: params.conversationId,
    contentType: params.contentType,
    bodyText: params.bodyText,
    replyToMessageId: params.replyTo?.msgId ?? null,
    media: params.media ?? null
  };

  const message: LocalMessage = {
    id: clientMessageId,
    convId: params.conversationId,
    senderId: params.senderId,
    type: params.contentType,
    body: params.bodyText,
    replyTo: params.replyTo ?? null,
    media: params.media ?? null,
    reactions: [],
    status: "PENDING",
    aiMeta: { status: "PENDING", intent: null, actions: [] },
    createdAt: now
  };

  const outboxItem: OutboxItem = {
    clientMessageId,
    conversationId: params.conversationId,
    payload,
    retryCount: 0,
    createdAt: now
  };

  await db.transaction("rw", db.messages, db.outbox, db.conversations, async () => {
    await db.messages.put(message);
    await db.outbox.put(outboxItem);
    const existingConv = await db.conversations.get(params.conversationId);
    if (existingConv) {
      await db.conversations.update(params.conversationId, {
        lastMessagePreview: formatLocalPreview(params.contentType, params.bodyText),
        lastMessageId: clientMessageId,
        lastMessageAt: now
      });
    }
  });

  return { message, outboxItem };
}

export async function markMessageSent(
  db: KatsappLocalDb,
  clientMessageId: string
): Promise<void> {
  await db.transaction("rw", db.messages, db.outbox, db.syncState, async () => {
    const existing = await db.messages.get(clientMessageId);
    if (existing) {
      await db.messages.update(clientMessageId, {
        status: higherStatus(existing.status, "SENT")
      });
    }
    await db.outbox.delete(clientMessageId);
    await advanceDeltaCursor(db, clientMessageId);
  });
}

export async function saveIncomingMessage(
  db: KatsappLocalDb,
  payload: WsMessageNewPayload,
  options: { currentUserId: string; activeConversationId: string | null }
): Promise<LocalMessage> {
  const createdAtMs = new Date(payload.createdAt).getTime();

  return db.transaction("rw", db.messages, db.conversations, db.outbox, db.syncState, async () => {
    const existing = await db.messages.get(payload.messageId);
    const nextStatus: LocalMessageStatus = existing
      ? higherStatus(existing.status, "SENT")
      : payload.senderId === options.currentUserId
        ? "SENT"
        : "DELIVERED";

    const doc: LocalMessage = {
      id: payload.messageId,
      convId: payload.conversationId,
      senderId: payload.senderId,
      type: payload.contentType,
      body: payload.bodyText,
      replyTo: payload.replyToMessageId
        ? existing?.replyTo ?? {
            msgId: payload.replyToMessageId,
            senderId: payload.senderId,
            preview: ""
          }
        : null,
      media: payload.media,
      reactions: existing?.reactions ?? [],
      status: nextStatus,
      aiMeta: existing?.aiMeta ?? { status: "PENDING", intent: null, actions: [] },
      createdAt: Number.isFinite(createdAtMs) ? createdAtMs : Date.now()
    };

    await db.messages.put(doc);
    await db.outbox.delete(payload.messageId);

    const conv = await db.conversations.get(payload.conversationId);
    if (conv) {
      const shouldIncrementUnread =
        !existing &&
        payload.senderId !== options.currentUserId &&
        options.activeConversationId !== payload.conversationId;

      await db.conversations.update(payload.conversationId, {
        lastMessagePreview: formatLocalPreview(payload.contentType, payload.bodyText),
        lastMessageId: payload.messageId,
        lastMessageAt: doc.createdAt,
        unreadCount: shouldIncrementUnread ? conv.unreadCount + 1 : conv.unreadCount
      });
    }

    await advanceDeltaCursor(db, payload.messageId);
    return doc;
  });
}

export async function applyConversationReceipt(
  db: KatsappLocalDb,
  conversationId: string,
  upToMessageId: string,
  status: "DELIVERED" | "READ"
): Promise<void> {
  await db.transaction("rw", db.messages, async () => {
    const rows = await db.messages
      .where("[convId+id]")
      .between([conversationId, ""], [conversationId, upToMessageId], true, true)
      .toArray();

    for (const row of rows) {
      const target = higherStatus(row.status, status);
      if (target !== row.status) {
        await db.messages.update(row.id, { status: target });
      }
    }
  });
}

export interface ServerMessageRecord {
  _id: string;
  convId: string;
  senderId: string;
  type: MessageContentType;
  body: string | null;
  replyTo: ReplyPreview | null;
  media: MediaAttachment | null;
  reactions?: Array<{ userId: string; emoji: string; at: string | Date }>;
  receipts?: { deliveredTo: string[]; readBy: string[] };
  aiMeta?: LocalMessage["aiMeta"];
  createdAt: string | Date;
}

export async function mergeDeltaMessages(
  db: KatsappLocalDb,
  records: ServerMessageRecord[],
  currentUserId: string
): Promise<LocalMessage[]> {
  if (records.length === 0) {
    return [];
  }

  return db.transaction("rw", db.messages, db.conversations, db.outbox, db.syncState, async () => {
    const merged: LocalMessage[] = [];
    for (const rec of records) {
      const existing = await db.messages.get(rec._id);
      let derivedStatus: LocalMessageStatus = "SENT";
      if ((rec.receipts?.readBy.length ?? 0) > 0) {
        derivedStatus = "READ";
      } else if ((rec.receipts?.deliveredTo.length ?? 0) > 0) {
        derivedStatus = "DELIVERED";
      }
      if (existing) {
        derivedStatus = higherStatus(existing.status, derivedStatus);
      }

      const createdAtMs = new Date(rec.createdAt).getTime();
      const doc: LocalMessage = {
        id: rec._id,
        convId: rec.convId,
        senderId: rec.senderId,
        type: rec.type,
        body: rec.body,
        replyTo: rec.replyTo ?? null,
        media: rec.media ?? null,
        reactions: (rec.reactions ?? []).map((r) => ({
          userId: r.userId,
          emoji: r.emoji,
          at: new Date(r.at).getTime()
        })),
        status: derivedStatus,
        aiMeta: rec.aiMeta ?? existing?.aiMeta ?? { status: "PENDING", intent: null, actions: [] },
        createdAt: Number.isFinite(createdAtMs) ? createdAtMs : Date.now()
      };

      await db.messages.put(doc);
      await db.outbox.delete(rec._id);
      await advanceDeltaCursor(db, rec._id);
      merged.push(doc);

      const conv = await db.conversations.get(rec.convId);
      if (
        conv &&
        (!conv.lastMessageId || compareUuidV7(rec._id, conv.lastMessageId) > 0)
      ) {
        await db.conversations.update(rec.convId, {
          lastMessageId: rec._id,
          lastMessagePreview: formatLocalPreview(rec.type, rec.body),
          lastMessageAt: doc.createdAt,
          unreadCount:
            !existing && rec.senderId !== currentUserId ? conv.unreadCount + 1 : conv.unreadCount
        });
      }
    }
    return merged;
  });
}

export async function getMessagesForConversation(
  db: KatsappLocalDb,
  conversationId: string,
  limit = 200
): Promise<LocalMessage[]> {
  const rows = await db.messages
    .where("[convId+id]")
    .between([conversationId, ""], [conversationId, "\uffff"], true, true)
    .toArray();
  if (rows.length <= limit) {
    return rows;
  }
  return rows.slice(rows.length - limit);
}

export async function getConversationsSorted(db: KatsappLocalDb): Promise<LocalConversation[]> {
  return db.conversations.orderBy("lastMessageAt").reverse().toArray();
}

export async function getPendingOutbox(db: KatsappLocalDb): Promise<OutboxItem[]> {
  return db.outbox.orderBy("clientMessageId").toArray();
}

export async function clearConversationUnread(
  db: KatsappLocalDb,
  conversationId: string
): Promise<void> {
  await db.conversations.update(conversationId, { unreadCount: 0 });
}

export async function applyMessageAiEnriched(
  db: KatsappLocalDb,
  messageId: string,
  aiMeta: AiMeta
): Promise<void> {
  const existing = await db.messages.get(messageId);
  if (existing) {
    await db.messages.update(messageId, { aiMeta });
  }
}
