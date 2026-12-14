import type { MessageDocument } from "@katsapp/db-mongo";
import {
  compareUuidV7,
  type MessageContentType,
  type StreamMessageIngestPayload,
  type StreamReceiptBatchPayload
} from "@katsapp/shared-types";

export const MAX_PREVIEW_LENGTH = 140;

const CONTENT_TYPE_LABELS: Record<MessageContentType, string> = {
  TEXT: "",
  IMAGE: "[Image]",
  VIDEO: "[Video]",
  AUDIO: "[Voice Note]",
  FILE: "[Document]",
  POLL: "[Poll]",
  SYSTEM: "[System]"
};

export function formatMessagePreview(
  contentType: MessageContentType,
  bodyText: string | null
): string {
  const trimmed = bodyText?.trim() ?? "";
  if (trimmed.length > 0) {
    if (trimmed.length <= MAX_PREVIEW_LENGTH) {
      return trimmed;
    }
    return `${trimmed.slice(0, MAX_PREVIEW_LENGTH - 3)}...`;
  }
  return CONTENT_TYPE_LABELS[contentType] || "[Message]";
}

export function buildMessageDocument(payload: StreamMessageIngestPayload): MessageDocument {
  return {
    _id: payload.messageId,
    convId: payload.conversationId,
    senderId: payload.senderId,
    type: payload.contentType,
    body: payload.bodyText,
    replyTo: payload.replyToMessageId
      ? {
          msgId: payload.replyToMessageId,
          senderId: payload.senderId,
          preview: ""
        }
      : null,
    media: payload.media,
    reactions: [],
    receipts: {
      deliveredTo: [],
      readBy: []
    },
    aiMeta: {
      status: "PENDING",
      intent: null,
      actions: []
    },
    isDeleted: false,
    createdAt: new Date(payload.createdAt)
  };
}

export interface AggregatedReceiptUpdate {
  conversationId: string;
  userId: string;
  status: "DELIVERED" | "READ";
  upToMessageId: string;
  updatedAt: Date;
}

/**
 * Collapses multiple receipt updates for the same (conversationId, userId, status)
 * into a single update using the highest (latest) UUIDv7 watermark.
 */
export function aggregateReceiptUpdates(
  events: StreamReceiptBatchPayload[]
): AggregatedReceiptUpdate[] {
  const map = new Map<string, AggregatedReceiptUpdate>();

  for (const event of events) {
    const key = `${event.conversationId}:${event.userId}:${event.status}`;
    const existing = map.get(key);
    const updatedAt = new Date(event.updatedAt);
    if (!existing || compareUuidV7(event.upToMessageId, existing.upToMessageId) > 0) {
      map.set(key, {
        conversationId: event.conversationId,
        userId: event.userId,
        status: event.status,
        upToMessageId: event.upToMessageId,
        updatedAt
      });
    }
  }

  return Array.from(map.values());
}
