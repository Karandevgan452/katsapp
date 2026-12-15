import { type Socket } from "socket.io-client";
import type { WsMessageAckPayload, WsMessageAiEnrichedPayload, WsMessageNewPayload, WsMessageSendPayload } from "@katsapp/shared-types";
export type WebRtcSignalEventName = "call:offer" | "call:answer" | "call:ice_candidate" | "call:hangup";
export interface WebRtcSignalInbound {
    event: WebRtcSignalEventName;
    fromUserId: string;
    conversationId: string;
    targetUserId: string;
    callId: string;
    sdpOrCandidate?: Record<string, unknown>;
}
export interface SocketHandlers {
    onConnect?: () => void;
    onDisconnect?: (reason: string) => void;
    onMessageAck?: (payload: WsMessageAckPayload) => void;
    onMessageNew?: (payload: WsMessageNewPayload) => void;
    onReceiptUpdated?: (payload: {
        conversationId: string;
        userId: string;
        upToMessageId: string;
        status: "DELIVERED" | "READ";
    }) => void;
    onTypingUpdate?: (payload: {
        conversationId: string;
        userId: string;
        isTyping: boolean;
    }) => void;
    onAiEnriched?: (payload: WsMessageAiEnrichedPayload) => void;
    onCallSignal?: (signal: WebRtcSignalInbound) => void;
}
export declare class RealtimeClient {
    private socket;
    private readonly url;
    constructor(url?: string);
    connect(accessToken: string, handlers: SocketHandlers): Socket;
    isConnected(): boolean;
    sendMessage(payload: WsMessageSendPayload): void;
    sendReceipt(conversationId: string, upToMessageId: string, status: "DELIVERED" | "READ"): void;
    sendTyping(conversationId: string, isTyping: boolean): void;
    joinConversation(conversationId: string): void;
    sendHeartbeat(): void;
    sendCallSignal(event: WebRtcSignalEventName, payload: {
        conversationId: string;
        targetUserId: string;
        callId: string;
        sdpOrCandidate?: Record<string, unknown>;
    }): void;
    disconnect(): void;
}
//# sourceMappingURL=socket.d.ts.map