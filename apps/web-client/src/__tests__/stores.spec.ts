import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateUuidV7 } from "@katsapp/shared-types";
import {
  createChatStore,
  createLocalDb,
  getPendingOutbox,
  type KatsappApiClient,
  type KatsappLocalDb,
  type SocketHandlers
} from "../lib.js";

describe("@katsapp/web-client Zustand chat store", () => {
  let db: KatsappLocalDb;
  const aliceId = "11111111-1111-4111-8111-111111111111";
  const bobId = "22222222-2222-4222-8222-222222222222";
  const convId = "33333333-3333-4333-8333-333333333333";

  beforeEach(async () => {
    db = createLocalDb(`katsapp_store_test_${Math.random().toString(36).slice(2)}`);
    await db.conversations.put({
      id: convId,
      type: "DIRECT",
      title: null,
      avatarR2Key: null,
      lastMessagePreview: null,
      lastMessageId: null,
      lastMessageAt: 1000,
      unreadCount: 0,
      isMuted: false,
      participants: []
    });
  });

  afterEach(async () => {
    await db.delete();
  });

  it("queues optimistic PENDING messages offline, flushes on WS connect, and handles acks/typing/receipts", async () => {
    let connected = false;
    let handlers: SocketHandlers = {};
    const sentPayloads: unknown[] = [];

    const mockRealtime = {
      connect: vi.fn((_token: string, h: SocketHandlers) => {
        handlers = h;
        return {} as never;
      }),
      disconnect: vi.fn(() => {
        connected = false;
      }),
      isConnected: () => connected,
      sendMessage: vi.fn((payload: unknown) => {
        sentPayloads.push(payload);
      }),
      sendReceipt: vi.fn(),
      sendTyping: vi.fn(),
      joinConversation: vi.fn(),
      sendHeartbeat: vi.fn(),
      sendCallSignal: vi.fn()
    };

    const mockApi = {
      getConversations: vi.fn(async () => ({ conversations: [] })),
      getContacts: vi.fn(async () => ({ contacts: [] })),
      syncDelta: vi.fn(async () => ({ messages: [], nextCursor: null }))
    } as unknown as KatsappApiClient;

    const store = createChatStore({ db, apiClient: mockApi, realtime: mockRealtime });
    await store.getState().initializeLocal(aliceId);

    // Send offline: stored as PENDING in Dexie + outbox, NOT emitted yet
    const optimistic = await store.getState().sendMessage({
      conversationId: convId,
      contentType: "TEXT",
      bodyText: "Queued offline"
    });
    expect(optimistic.status).toBe("PENDING");
    expect(sentPayloads).toHaveLength(0);
    expect(await getPendingOutbox(db)).toHaveLength(1);

    // Reconnect triggers flushOutbox()
    store.getState().connectRealtime(aliceId, "jwt-token");
    connected = true;
    handlers.onConnect?.();

    await vi.waitFor(() => {
      expect(sentPayloads).toHaveLength(1);
    });

    // Server ack transitions PENDING -> SENT and clears outbox
    await store.getState().handleMessageAck({
      clientMessageId: optimistic.id,
      status: "SENT",
      serverTimestamp: new Date().toISOString()
    });
    expect(store.getState().messagesByConv[convId]?.[0]?.status).toBe("SENT");
    expect(await getPendingOutbox(db)).toHaveLength(0);

    // Receipt update transitions SENT -> READ
    await store.getState().handleReceiptUpdate({
      conversationId: convId,
      userId: bobId,
      upToMessageId: optimistic.id,
      status: "READ"
    });
    expect(store.getState().messagesByConv[convId]?.[0]?.status).toBe("READ");

    // Typing indicator toggle
    store.getState().handleTypingUpdate({ conversationId: convId, userId: bobId, isTyping: true });
    expect(store.getState().typingByConv[convId]).toEqual([bobId]);
    store.getState().handleTypingUpdate({ conversationId: convId, userId: bobId, isTyping: false });
    expect(store.getState().typingByConv[convId]).toEqual([]);

    // Incoming message from peer while chat inactive triggers DELIVERED receipt
    const incomingId = generateUuidV7();
    await store.getState().handleIncomingMessage({
      messageId: incomingId,
      conversationId: convId,
      senderId: bobId,
      contentType: "TEXT",
      bodyText: "Reply from Bob",
      replyToMessageId: null,
      media: null,
      createdAt: new Date().toISOString()
    });
    expect(mockRealtime.sendReceipt).toHaveBeenCalledWith(convId, incomingId, "READ");

    // Live AI enrichment event updates message aiMeta in store + Dexie
    await store.getState().handleAiEnriched({
      messageId: optimistic.id,
      conversationId: convId,
      aiMeta: {
        status: "ENRICHED",
        intent: "TASK",
        actions: [{ type: "TASK_ITEM", title: "Follow up on deployment" }]
      }
    });
    expect(store.getState().messagesByConv[convId]?.[0]?.aiMeta.status).toBe("ENRICHED");

    // Outgoing WebRTC call lifecycle -> remote answer -> hangup
    store.getState().startCall(convId, bobId, "Bob", "VIDEO");
    expect(store.getState().activeCall?.status).toBe("CALLING");
    expect(mockRealtime.sendCallSignal).toHaveBeenCalledWith(
      "call:offer",
      expect.objectContaining({ conversationId: convId, targetUserId: bobId })
    );

    store.getState().handleIncomingCallSignal({
      event: "call:answer",
      fromUserId: bobId,
      conversationId: convId,
      targetUserId: aliceId,
      callId: store.getState().activeCall!.callId
    });
    expect(store.getState().activeCall?.status).toBe("CONNECTED");

    store.getState().hangupCall();
    expect(store.getState().activeCall).toBeNull();
  });
});
