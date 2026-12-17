import { type CreateStoryRequest, type MediaAttachment, type MessageContentType, type ReplyPreview, type SemanticSearchResponse, type ThreadCatchupResponse, type WsMessageAckPayload, type WsMessageAiEnrichedPayload, type WsMessageNewPayload } from "@katsapp/shared-types";
import type { KatsappApiClient, StoryFeedItem } from "../lib/api/client.js";
import type { KatsappLocalDb, LocalContact, LocalConversation, LocalMessage } from "../lib/db/schema.js";
import { RealtimeClient, type WebRtcSignalInbound } from "../lib/realtime/socket.js";
import { type ActiveCallState, type CallKind } from "../lib/webrtc/call-machine.js";
export interface ChatState {
    currentUserId: string | null;
    conversations: LocalConversation[];
    activeConversationId: string | null;
    messagesByConv: Record<string, LocalMessage[]>;
    contacts: LocalContact[];
    typingByConv: Record<string, string[]>;
    isConnected: boolean;
    isSyncing: boolean;
    replyDraft: ReplyPreview | null;
    catchupByConv: Record<string, ThreadCatchupResponse | undefined>;
    stories: StoryFeedItem[];
    activeCall: ActiveCallState | null;
    initializeLocal: (userId: string) => Promise<void>;
    connectRealtime: (userId: string, accessToken: string) => void;
    disconnectRealtime: () => void;
    syncFromServer: () => Promise<void>;
    syncDeltaOnly: () => Promise<void>;
    flushOutbox: () => Promise<void>;
    selectConversation: (conversationId: string) => Promise<void>;
    setReplyDraft: (reply: ReplyPreview | null) => void;
    sendMessage: (params: {
        conversationId: string;
        contentType: MessageContentType;
        bodyText: string | null;
        media?: MediaAttachment | null;
    }) => Promise<LocalMessage>;
    handleMessageAck: (ack: WsMessageAckPayload) => Promise<void>;
    handleIncomingMessage: (payload: WsMessageNewPayload) => Promise<void>;
    handleReceiptUpdate: (payload: {
        conversationId: string;
        userId: string;
        upToMessageId: string;
        status: "DELIVERED" | "READ";
    }) => Promise<void>;
    handleTypingUpdate: (payload: {
        conversationId: string;
        userId: string;
        isTyping: boolean;
    }) => void;
    handleAiEnriched: (payload: WsMessageAiEnrichedPayload) => Promise<void>;
    searchSemantic: (query: string, conversationId?: string) => Promise<SemanticSearchResponse>;
    requestThreadCatchup: (conversationId: string) => Promise<ThreadCatchupResponse>;
    clearCatchup: (conversationId: string) => void;
    startDirectChatByLookup: (phoneOrEmail: string) => Promise<LocalConversation>;
    createGroupChat: (title: string, memberEmailsOrPhones: string[]) => Promise<LocalConversation>;
    toggleMuteConversation: (conversationId: string, isMuted: boolean) => Promise<void>;
    toggleBlockUser: (targetUserId: string, block: boolean) => Promise<void>;
    sendTyping: (conversationId: string, isTyping: boolean) => void;
    loadStoriesFeed: () => Promise<void>;
    createStory: (req: CreateStoryRequest) => Promise<StoryFeedItem>;
    markStoryViewed: (storyId: string) => Promise<void>;
    startCall: (conversationId: string, peerUserId: string, peerName: string, kind: CallKind) => void;
    acceptCall: () => void;
    hangupCall: () => void;
    toggleCallMute: () => void;
    toggleCallCamera: () => void;
    handleIncomingCallSignal: (signal: WebRtcSignalInbound) => void;
}
export declare function createChatStore(deps: {
    db: KatsappLocalDb;
    apiClient: KatsappApiClient;
    realtime: Pick<RealtimeClient, "connect" | "disconnect" | "isConnected" | "sendMessage" | "sendReceipt" | "sendTyping" | "joinConversation" | "sendHeartbeat" | "sendCallSignal">;
}): import("zustand").StoreApi<ChatState>;
export declare const defaultLocalDb: KatsappLocalDb;
export declare const defaultRealtimeClient: RealtimeClient;
export declare const chatStore: import("zustand").StoreApi<ChatState>;
export declare const useChatStore: <T>(selector: (state: ChatState) => T) => T;
//# sourceMappingURL=chat-store.d.ts.map