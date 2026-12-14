import { z } from "zod";
import { UuidSchema, UuidV7Schema } from "./rest.js";
import {
  MediaAttachmentSchema,
  MessageContentTypeSchema,
  ReceiptStatusSchema
} from "./websocket.js";

export const STREAM_NAMES = {
  MESSAGES_INGEST: "stream:messages:ingest",
  RECEIPTS_BATCH: "stream:receipts:batch"
} as const;

export const CONSUMER_GROUPS = {
  MESSAGING: "cg-messaging",
  AI: "cg-ai",
  NOTIFICATIONS: "cg-notifications",
  RECEIPTS: "cg-receipts"
} as const;

export const StreamMessageIngestPayloadSchema = z.object({
  messageId: UuidV7Schema,
  conversationId: UuidSchema,
  senderId: UuidSchema,
  contentType: MessageContentTypeSchema,
  bodyText: z.string().nullable(),
  replyToMessageId: UuidV7Schema.nullable(),
  media: MediaAttachmentSchema.nullable(),
  createdAt: z.string().datetime()
});

export const StreamReceiptBatchPayloadSchema = z.object({
  conversationId: UuidSchema,
  userId: UuidSchema,
  upToMessageId: UuidV7Schema,
  status: ReceiptStatusSchema,
  updatedAt: z.string().datetime()
});

export type StreamMessageIngestPayload = z.infer<typeof StreamMessageIngestPayloadSchema>;
export type StreamReceiptBatchPayload = z.infer<typeof StreamReceiptBatchPayloadSchema>;
