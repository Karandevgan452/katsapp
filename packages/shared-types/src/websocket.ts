import { z } from "zod";
import { UuidSchema, UuidV7Schema } from "./rest.js";

export const MessageContentTypeSchema = z.enum([
  "TEXT",
  "IMAGE",
  "VIDEO",
  "AUDIO",
  "FILE",
  "POLL",
  "SYSTEM"
]);

export const MediaAttachmentSchema = z.object({
  r2Key: z.string().min(1).max(255),
  mime: z.string().min(1).max(120),
  size: z.number().int().positive(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationSec: z.number().nonnegative().optional(),
  blurhash: z.string().max(128).optional()
});

export const ReplyPreviewSchema = z.object({
  msgId: UuidV7Schema,
  senderId: UuidSchema,
  preview: z.string().max(140)
});

export const AiStatusSchema = z.enum(["PENDING", "SKIPPED", "ENRICHED"]);
export const AiIntentSchema = z.enum(["EVENT", "TASK", "QUESTION"]);

export const AiActionSchema = z.object({
  type: z.enum(["CALENDAR_EVENT", "TASK_ITEM", "REMINDER"]),
  title: z.string().min(1).max(200),
  startTime: z.string().optional(),
  dueAt: z.string().optional()
});

export const AiMetaSchema = z.object({
  status: AiStatusSchema,
  intent: AiIntentSchema.nullable(),
  actions: z.array(AiActionSchema)
});

export const WsMessageSendPayloadSchema = z.object({
  clientMessageId: UuidV7Schema,
  conversationId: UuidSchema,
  contentType: MessageContentTypeSchema,
  bodyText: z.string().max(4000).nullable().optional(),
  replyToMessageId: UuidV7Schema.nullable().optional(),
  media: MediaAttachmentSchema.nullable().optional()
});

export const WsMessageSendEventSchema = z.object({
  event: z.literal("message:send"),
  payload: WsMessageSendPayloadSchema
});

export const WsMessageAckPayloadSchema = z.object({
  clientMessageId: UuidV7Schema,
  status: z.literal("SENT"),
  serverTimestamp: z.string().datetime()
});

export const WsMessageAckEventSchema = z.object({
  event: z.literal("message:ack"),
  payload: WsMessageAckPayloadSchema
});

export const WsMessageNewPayloadSchema = z.object({
  messageId: UuidV7Schema,
  conversationId: UuidSchema,
  senderId: UuidSchema,
  contentType: MessageContentTypeSchema,
  bodyText: z.string().nullable(),
  replyToMessageId: UuidV7Schema.nullable(),
  media: MediaAttachmentSchema.nullable(),
  createdAt: z.string().datetime()
});

export const WsMessageNewEventSchema = z.object({
  event: z.literal("message:new"),
  payload: WsMessageNewPayloadSchema
});

export const ReceiptStatusSchema = z.enum(["DELIVERED", "READ"]);

export const WsReceiptUpdatePayloadSchema = z.object({
  conversationId: UuidSchema,
  upToMessageId: UuidV7Schema,
  status: ReceiptStatusSchema
});

export const WsReceiptUpdateEventSchema = z.object({
  event: z.literal("receipt:update"),
  payload: WsReceiptUpdatePayloadSchema
});

export const WsMessageAiEnrichedPayloadSchema = z.object({
  messageId: UuidV7Schema,
  conversationId: UuidSchema,
  aiMeta: AiMetaSchema
});

export const WsMessageAiEnrichedEventSchema = z.object({
  event: z.literal("message:ai_enriched"),
  payload: WsMessageAiEnrichedPayloadSchema
});

export const WsTypingUpdatePayloadSchema = z.object({
  conversationId: UuidSchema,
  isTyping: z.boolean()
});

export const WsTypingUpdateEventSchema = z.object({
  event: z.literal("typing:update"),
  payload: WsTypingUpdatePayloadSchema
});

export const WsPresenceHeartbeatEventSchema = z.object({
  event: z.literal("presence:heartbeat"),
  payload: z.object({
    timestamp: z.string().datetime().optional()
  })
});

export const WebRtcSignalTypeSchema = z.enum([
  "call:offer",
  "call:answer",
  "call:ice_candidate",
  "call:hangup"
]);

export const WsWebRtcSignalEventSchema = z.object({
  event: WebRtcSignalTypeSchema,
  payload: z.object({
    conversationId: UuidSchema,
    targetUserId: UuidSchema,
    callId: UuidSchema,
    sdpOrCandidate: z.record(z.unknown()).optional()
  })
});

export type MessageContentType = z.infer<typeof MessageContentTypeSchema>;
export type MediaAttachment = z.infer<typeof MediaAttachmentSchema>;
export type ReplyPreview = z.infer<typeof ReplyPreviewSchema>;
export type AiMeta = z.infer<typeof AiMetaSchema>;
export type WsMessageSendPayload = z.infer<typeof WsMessageSendPayloadSchema>;
export type WsMessageAckPayload = z.infer<typeof WsMessageAckPayloadSchema>;
export type WsMessageNewPayload = z.infer<typeof WsMessageNewPayloadSchema>;
export type WsReceiptUpdatePayload = z.infer<typeof WsReceiptUpdatePayloadSchema>;
export type WsMessageAiEnrichedPayload = z.infer<typeof WsMessageAiEnrichedPayloadSchema>;
