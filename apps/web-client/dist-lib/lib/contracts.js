import { generateUuidV7, WsMessageSendEventSchema } from "@katsapp/shared-types";
export function buildOutgoingTextMessage(conversationId, bodyText) {
    const payload = {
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
//# sourceMappingURL=contracts.js.map