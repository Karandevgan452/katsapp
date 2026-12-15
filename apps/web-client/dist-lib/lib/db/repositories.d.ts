import { type AiMeta, type MediaAttachment, type MessageContentType, type ReplyPreview, type WsMessageNewPayload } from "@katsapp/shared-types";
import type { KatsappLocalDb, LocalConversation, LocalMessage, OutboxItem } from "./schema.js";
export declare function formatLocalPreview(contentType: MessageContentType, bodyText: string | null): string;
export declare function getDeltaCursor(db: KatsappLocalDb): Promise<string | null>;
export declare function advanceDeltaCursor(db: KatsappLocalDb, candidateId: string): Promise<void>;
export interface EnqueueOutgoingParams {
    conversationId: string;
    senderId: string;
    contentType: MessageContentType;
    bodyText: string | null;
    replyTo?: ReplyPreview | null;
    media?: MediaAttachment | null;
    clientMessageId?: string;
}
export declare function enqueueOutgoingMessage(db: KatsappLocalDb, params: EnqueueOutgoingParams): Promise<{
    message: LocalMessage;
    outboxItem: OutboxItem;
}>;
export declare function markMessageSent(db: KatsappLocalDb, clientMessageId: string): Promise<void>;
export declare function saveIncomingMessage(db: KatsappLocalDb, payload: WsMessageNewPayload, options: {
    currentUserId: string;
    activeConversationId: string | null;
}): Promise<LocalMessage>;
export declare function applyConversationReceipt(db: KatsappLocalDb, conversationId: string, upToMessageId: string, status: "DELIVERED" | "READ"): Promise<void>;
export interface ServerMessageRecord {
    _id: string;
    convId: string;
    senderId: string;
    type: MessageContentType;
    body: string | null;
    replyTo: ReplyPreview | null;
    media: MediaAttachment | null;
    reactions?: Array<{
        userId: string;
        emoji: string;
        at: string | Date;
    }>;
    receipts?: {
        deliveredTo: string[];
        readBy: string[];
    };
    aiMeta?: LocalMessage["aiMeta"];
    createdAt: string | Date;
}
export declare function mergeDeltaMessages(db: KatsappLocalDb, records: ServerMessageRecord[], currentUserId: string): Promise<LocalMessage[]>;
export declare function getMessagesForConversation(db: KatsappLocalDb, conversationId: string, limit?: number): Promise<LocalMessage[]>;
export declare function getConversationsSorted(db: KatsappLocalDb): Promise<LocalConversation[]>;
export declare function getPendingOutbox(db: KatsappLocalDb): Promise<OutboxItem[]>;
export declare function clearConversationUnread(db: KatsappLocalDb, conversationId: string): Promise<void>;
export declare function applyMessageAiEnriched(db: KatsappLocalDb, messageId: string, aiMeta: AiMeta): Promise<void>;
//# sourceMappingURL=repositories.d.ts.map