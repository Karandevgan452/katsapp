import {
  generateUuidV7,
  WsMessageSendEventSchema,
  type WsMessageSendPayload
} from "@katsapp/shared-types";

export function buildOutgoingTextMessage(
  conversationId: string,
  bodyText: string
): WsMessageSendPayload {
  const payload: WsMessageSendPayload = {
    clientMessageId: generateUuidV7(),
    conversationId,
    contentType: "TEXT",
    bodyText,
    replyToMessageId: null,
    media: null
  };

  WsMessageSendEventSchema.parse({
    event: "message:send",
    payload
  });

  return payload;
}
