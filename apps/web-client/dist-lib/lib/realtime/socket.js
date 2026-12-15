import { io } from "socket.io-client";
export class RealtimeClient {
    socket = null;
    url;
    constructor(url = process.env.NEXT_PUBLIC_REALTIME_URL ?? "http://localhost:4001") {
        this.url = url;
    }
    connect(accessToken, handlers) {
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
        ]) {
            sock.on(signalEvent, (payload) => {
                handlers.onCallSignal?.({ event: signalEvent, ...payload });
            });
        }
        this.socket = sock;
        return sock;
    }
    isConnected() {
        return Boolean(this.socket?.connected);
    }
    sendMessage(payload) {
        if (!this.socket?.connected) {
            return;
        }
        this.socket.emit("message:send", payload);
    }
    sendReceipt(conversationId, upToMessageId, status) {
        if (!this.socket?.connected) {
            return;
        }
        this.socket.emit("receipt:update", { conversationId, upToMessageId, status });
    }
    sendTyping(conversationId, isTyping) {
        if (!this.socket?.connected) {
            return;
        }
        this.socket.emit("typing:update", { conversationId, isTyping });
    }
    joinConversation(conversationId) {
        if (!this.socket?.connected) {
            return;
        }
        this.socket.emit("conversation:join", { conversationId });
    }
    sendHeartbeat() {
        if (!this.socket?.connected) {
            return;
        }
        this.socket.emit("presence:heartbeat", { timestamp: new Date().toISOString() });
    }
    sendCallSignal(event, payload) {
        if (!this.socket?.connected) {
            return;
        }
        this.socket.emit(event, payload);
    }
    disconnect() {
        if (this.socket) {
            this.socket.removeAllListeners();
            this.socket.disconnect();
            this.socket = null;
        }
    }
}
//# sourceMappingURL=socket.js.map