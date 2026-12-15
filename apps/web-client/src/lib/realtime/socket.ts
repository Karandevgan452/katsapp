import { io, type Socket } from "socket.io-client";
import type {
  WsMessageAckPayload,
  WsMessageAiEnrichedPayload,
  WsMessageNewPayload,
  WsMessageSendPayload
} from "@katsapp/shared-types";

export type WebRtcSignalEventName =
  | "call:offer"
  | "call:answer"
  | "call:ice_candidate"
  | "call:hangup";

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

export class RealtimeClient {
  private socket: Socket | null = null;
  private readonly url: string;

  constructor(url = process.env.NEXT_PUBLIC_REALTIME_URL ?? "http://localhost:4001") {
    this.url = url;
  }

  connect(accessToken: string, handlers: SocketHandlers): Socket {
    this.disconnect();
    const sock = io(this.url, {
      auth: { token: accessToken },
      transports: ["websocket", "polling"]
    });

    sock.on("connect", () => handlers.onConnect?.());
    sock.on("disconnect", (reason) => handlers.onDisconnect?.(reason));
    sock.on("message:ack", (payload) => handlers.onMessageAck?.(payload));
    sock.on("message:new", (payload) => handlers.onMessageNew?.(payload));
    sock.on("receipt:updated", (payload) => handlers.onReceiptUpdated?.(payload));
    sock.on("typing:update", (payload) => handlers.onTypingUpdate?.(payload));
    sock.on("message:ai_enriched", (payload) => handlers.onAiEnriched?.(payload));
    for (const signalEvent of [
      "call:offer",
      "call:answer",
      "call:ice_candidate",
      "call:hangup"
    ] as const) {
      sock.on(signalEvent, (payload) => {
        handlers.onCallSignal?.({ event: signalEvent, ...payload });
      });
    }

    this.socket = sock;
    return sock;
  }

  isConnected(): boolean {
    return Boolean(this.socket?.connected);
  }

  sendMessage(payload: WsMessageSendPayload): void {
    if (!this.socket?.connected) {
      return;
    }
    this.socket.emit("message:send", payload);
  }

  sendReceipt(conversationId: string, upToMessageId: string, status: "DELIVERED" | "READ"): void {
    if (!this.socket?.connected) {
      return;
    }
    this.socket.emit("receipt:update", { conversationId, upToMessageId, status });
  }

  sendTyping(conversationId: string, isTyping: boolean): void {
    if (!this.socket?.connected) {
      return;
    }
    this.socket.emit("typing:update", { conversationId, isTyping });
  }

  joinConversation(conversationId: string): void {
    if (!this.socket?.connected) {
      return;
    }
    this.socket.emit("conversation:join", { conversationId });
  }

  sendHeartbeat(): void {
    if (!this.socket?.connected) {
      return;
    }
    this.socket.emit("presence:heartbeat", { timestamp: new Date().toISOString() });
  }

  sendCallSignal(
    event: WebRtcSignalEventName,
    payload: {
      conversationId: string;
      targetUserId: string;
      callId: string;
      sdpOrCandidate?: Record<string, unknown>;
    }
  ): void {
    if (!this.socket?.connected) {
      return;
    }
    this.socket.emit(event, payload);
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.removeAllListeners();
      this.socket.disconnect();
      this.socket = null;
    }
  }
}
