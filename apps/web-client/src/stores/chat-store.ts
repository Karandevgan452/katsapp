import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import {
  type CreateStoryRequest,
  type MediaAttachment,
  type MessageContentType,
  type ReplyPreview,
  type SemanticSearchResponse,
  type ThreadCatchupResponse,
  type WsMessageAckPayload,
  type WsMessageAiEnrichedPayload,
  type WsMessageNewPayload
} from "@katsapp/shared-types";
import type { KatsappApiClient, ServerConversation, StoryFeedItem } from "../lib/api/client.js";
import {
  applyConversationReceipt,
  applyMessageAiEnriched,
  clearConversationUnread,
  enqueueOutgoingMessage,
  getConversationsSorted,
  getDeltaCursor,
  getMessagesForConversation,
  getPendingOutbox,
  markMessageSent,
  mergeDeltaMessages,
  saveIncomingMessage
} from "../lib/db/repositories.js";
import type {
  KatsappLocalDb,
  LocalContact,
  LocalConversation,
  LocalMessage
} from "../lib/db/schema.js";
import { KatsappLocalDb as LocalDbClass } from "../lib/db/schema.js";
import { RealtimeClient, type WebRtcSignalInbound } from "../lib/realtime/socket.js";
import {
  type ActiveCallState,
  type CallKind,
  transitionCallState
} from "../lib/webrtc/call-machine.js";
import { defaultApiClient } from "./auth-store.js";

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

function mapServerConversation(
  conv: ServerConversation,
  existing?: LocalConversation
): LocalConversation {
  return {
    id: conv.id,
    type: conv.type,
    title: conv.title,
    avatarR2Key: conv.avatarR2Key,
    lastMessagePreview: conv.lastMessagePreview,
    lastMessageId: conv.lastMessageId,
    lastMessageAt: new Date(conv.lastMessageAt).getTime(),
    unreadCount: existing?.unreadCount ?? 0,
    isMuted: conv.participants.some((p) => p.isMuted),
    participants: conv.participants.map((p) => ({
      userId: p.userId,
      role: p.role,
      displayName: p.user?.displayName ?? p.userId.slice(0, 8),
      phoneOrEmail: p.user?.phoneOrEmail ?? "",
      avatarR2Key: p.user?.avatarR2Key ?? null
    }))
  };
}

export function createChatStore(deps: {
  db: KatsappLocalDb;
  apiClient: KatsappApiClient;
  realtime: Pick<
    RealtimeClient,
    | "connect"
    | "disconnect"
    | "isConnected"
    | "sendMessage"
    | "sendReceipt"
    | "sendTyping"
    | "joinConversation"
    | "sendHeartbeat"
    | "sendCallSignal"
  >;
}) {
  return createStore<ChatState>((set, get) => ({
    currentUserId: null,
    conversations: [],
    activeConversationId: null,
    messagesByConv: {},
    contacts: [],
    typingByConv: {},
    isConnected: false,
    isSyncing: false,
    replyDraft: null,
    catchupByConv: {},
    stories: [],
    activeCall: null,

    async initializeLocal(userId: string) {
      const [conversations, contacts] = await Promise.all([
        getConversationsSorted(deps.db),
        deps.db.contacts.toArray()
      ]);
      const activeId = get().activeConversationId ?? conversations[0]?.id ?? null;
      const messagesByConv: Record<string, LocalMessage[]> = {};
      if (activeId) {
        messagesByConv[activeId] = await getMessagesForConversation(deps.db, activeId);
      }
      set({
        currentUserId: userId,
        conversations,
        contacts,
        activeConversationId: activeId,
        messagesByConv
      });
    },

    connectRealtime(userId: string, accessToken: string) {
      set({ currentUserId: userId });
      deps.realtime.connect(accessToken, {
        onConnect: () => {
          set({ isConnected: true });
          void get().flushOutbox();
          void get().syncFromServer();
        },
        onDisconnect: () => {
          set({ isConnected: false });
        },
        onMessageAck: (ack) => {
          void get().handleMessageAck(ack);
        },
        onMessageNew: (payload) => {
          void get().handleIncomingMessage(payload);
        },
        onReceiptUpdated: (payload) => {
          void get().handleReceiptUpdate(payload);
        },
        onTypingUpdate: (payload) => {
          get().handleTypingUpdate(payload);
        },
        onAiEnriched: (payload) => {
          void get().handleAiEnriched(payload);
        },
        onCallSignal: (signal) => {
          get().handleIncomingCallSignal(signal);
        }
      });
    },

    disconnectRealtime() {
      deps.realtime.disconnect();
      set({ isConnected: false });
    },

    async syncFromServer() {
      const userId = get().currentUserId;
      if (!userId) return;
      set({ isSyncing: true });
      try {
        const [{ conversations: serverConvs }, { contacts: serverContacts }] = await Promise.all([
          deps.apiClient.getConversations(),
          deps.apiClient.getContacts()
        ]);

        await deps.db.transaction("rw", deps.db.conversations, deps.db.contacts, async () => {
          for (const sc of serverConvs) {
            const existing = await deps.db.conversations.get(sc.id);
            await deps.db.conversations.put(mapServerConversation(sc, existing));
          }
          for (const ct of serverContacts) {
            await deps.db.contacts.put({
              contactUserId: ct.contactUserId,
              displayName: ct.contactUser.displayName,
              phoneOrEmail: ct.contactUser.phoneOrEmail,
              savedName: ct.savedName,
              isBlocked: ct.isBlocked
            });
          }
        });

        await get().syncDeltaOnly();

        const [sortedConvs, contacts] = await Promise.all([
          getConversationsSorted(deps.db),
          deps.db.contacts.toArray()
        ]);
        const activeId = get().activeConversationId ?? sortedConvs[0]?.id ?? null;
        const nextMessages = { ...get().messagesByConv };
        if (activeId) {
          nextMessages[activeId] = await getMessagesForConversation(deps.db, activeId);
        }
        set({
          conversations: sortedConvs,
          contacts,
          activeConversationId: activeId,
          messagesByConv: nextMessages
        });
      } finally {
        set({ isSyncing: false });
      }
    },

    async syncDeltaOnly() {
      const userId = get().currentUserId;
      if (!userId) return;
      const cursor = await getDeltaCursor(deps.db);
      const delta = await deps.apiClient.syncDelta(cursor);
      if (delta.messages.length > 0) {
        await mergeDeltaMessages(deps.db, delta.messages, userId);
        const activeId = get().activeConversationId;
        const sortedConvs = await getConversationsSorted(deps.db);
        const nextMessages = { ...get().messagesByConv };
        if (activeId) {
          nextMessages[activeId] = await getMessagesForConversation(deps.db, activeId);
        }
        set({ conversations: sortedConvs, messagesByConv: nextMessages });
      }
    },

    async flushOutbox() {
      const items = await getPendingOutbox(deps.db);
      for (const item of items) {
        deps.realtime.sendMessage(item.payload);
      }
    },

    async selectConversation(conversationId: string) {
      await clearConversationUnread(deps.db, conversationId);
      const [msgs, convs] = await Promise.all([
        getMessagesForConversation(deps.db, conversationId),
        getConversationsSorted(deps.db)
      ]);
      const lastMsg = msgs[msgs.length - 1];
      if (lastMsg && lastMsg.senderId !== get().currentUserId) {
        deps.realtime.sendReceipt(conversationId, lastMsg.id, "READ");
      }
      set((state) => ({
        activeConversationId: conversationId,
        conversations: convs,
        messagesByConv: { ...state.messagesByConv, [conversationId]: msgs },
        replyDraft: null
      }));
    },

    setReplyDraft(reply) {
      set({ replyDraft: reply });
    },

    async sendMessage(params) {
      const userId = get().currentUserId;
      if (!userId) {
        throw new Error("Cannot send message without authenticated user");
      }
      const reply = get().replyDraft;
      const { message, outboxItem } = await enqueueOutgoingMessage(deps.db, {
        conversationId: params.conversationId,
        senderId: userId,
        contentType: params.contentType,
        bodyText: params.bodyText,
        replyTo: reply,
        media: params.media ?? null
      });

      const [msgs, convs] = await Promise.all([
        getMessagesForConversation(deps.db, params.conversationId),
        getConversationsSorted(deps.db)
      ]);
      set((state) => ({
        conversations: convs,
        messagesByConv: { ...state.messagesByConv, [params.conversationId]: msgs },
        replyDraft: null
      }));

      if (deps.realtime.isConnected()) {
        deps.realtime.sendMessage(outboxItem.payload);
      }
      return message;
    },

    async handleMessageAck(ack: WsMessageAckPayload) {
      await markMessageSent(deps.db, ack.clientMessageId);
      const msg = await deps.db.messages.get(ack.clientMessageId);
      if (msg) {
        const msgs = await getMessagesForConversation(deps.db, msg.convId);
        set((state) => ({
          messagesByConv: { ...state.messagesByConv, [msg.convId]: msgs }
        }));
      }
    },

    async handleIncomingMessage(payload: WsMessageNewPayload) {
      const userId = get().currentUserId;
      if (!userId) return;
      const activeId = get().activeConversationId;
      await saveIncomingMessage(deps.db, payload, {
        currentUserId: userId,
        activeConversationId: activeId
      });

      if (payload.senderId !== userId) {
        const receiptStatus = activeId === payload.conversationId ? "READ" : "DELIVERED";
        deps.realtime.sendReceipt(payload.conversationId, payload.messageId, receiptStatus);
      }

      const [msgs, convs] = await Promise.all([
        getMessagesForConversation(deps.db, payload.conversationId),
        getConversationsSorted(deps.db)
      ]);
      set((state) => ({
        conversations: convs,
        messagesByConv: { ...state.messagesByConv, [payload.conversationId]: msgs }
      }));
    },

    async handleReceiptUpdate(payload) {
      if (payload.userId === get().currentUserId) return;
      await applyConversationReceipt(
        deps.db,
        payload.conversationId,
        payload.upToMessageId,
        payload.status
      );
      const msgs = await getMessagesForConversation(deps.db, payload.conversationId);
      set((state) => ({
        messagesByConv: { ...state.messagesByConv, [payload.conversationId]: msgs }
      }));
    },

    handleTypingUpdate(payload) {
      if (payload.userId === get().currentUserId) return;
      set((state) => {
        const current = new Set(state.typingByConv[payload.conversationId] ?? []);
        if (payload.isTyping) {
          current.add(payload.userId);
        } else {
          current.delete(payload.userId);
        }
        return {
          typingByConv: {
            ...state.typingByConv,
            [payload.conversationId]: Array.from(current)
          }
        };
      });
    },

    async handleAiEnriched(payload) {
      await applyMessageAiEnriched(deps.db, payload.messageId, payload.aiMeta);
      const msgs = await getMessagesForConversation(deps.db, payload.conversationId);
      set((state) => ({
        messagesByConv: { ...state.messagesByConv, [payload.conversationId]: msgs }
      }));
    },

    async searchSemantic(query, conversationId) {
      return deps.apiClient.semanticSearch({
        query,
        ...(conversationId ? { conversationId } : {}),
        limit: 15
      });
    },

    async requestThreadCatchup(conversationId) {
      const res = await deps.apiClient.catchupConversation(conversationId);
      set((state) => ({
        catchupByConv: { ...state.catchupByConv, [conversationId]: res }
      }));
      return res;
    },

    clearCatchup(conversationId) {
      set((state) => ({
        catchupByConv: { ...state.catchupByConv, [conversationId]: undefined }
      }));
    },

    async startDirectChatByLookup(phoneOrEmail: string) {
      const { user } = await deps.apiClient.lookupUser(phoneOrEmail);
      const { conversation } = await deps.apiClient.createDirectChat(user.id);
      const mapped = mapServerConversation({
        ...conversation,
        participants: conversation.participants.map((p) =>
          p.userId === user.id
            ? {
                ...p,
                user: {
                  id: user.id,
                  displayName: user.displayName,
                  phoneOrEmail: user.phoneOrEmail,
                  avatarR2Key: user.avatarR2Key
                }
              }
            : p
        )
      });
      await deps.db.conversations.put(mapped);
      deps.realtime.joinConversation(mapped.id);
      const convs = await getConversationsSorted(deps.db);
      set({ conversations: convs, activeConversationId: mapped.id });
      return mapped;
    },

    async createGroupChat(title: string, memberEmailsOrPhones: string[]) {
      const lookedUp = await Promise.all(
        memberEmailsOrPhones.map((item) => deps.apiClient.lookupUser(item))
      );
      const memberIds = lookedUp.map((r) => r.user.id);
      const { conversation } = await deps.apiClient.createGroupChat({ title, memberIds });
      const mapped = mapServerConversation(conversation);
      await deps.db.conversations.put(mapped);
      deps.realtime.joinConversation(mapped.id);
      const convs = await getConversationsSorted(deps.db);
      set({ conversations: convs, activeConversationId: mapped.id });
      return mapped;
    },

    async toggleMuteConversation(conversationId: string, isMuted: boolean) {
      await deps.apiClient.muteConversation(conversationId, isMuted);
      await deps.db.conversations.update(conversationId, { isMuted });
      const convs = await getConversationsSorted(deps.db);
      set({ conversations: convs });
    },

    async toggleBlockUser(targetUserId: string, block: boolean) {
      if (block) {
        await deps.apiClient.blockUser(targetUserId);
      } else {
        await deps.apiClient.unblockUser(targetUserId);
      }
      const existing = await deps.db.contacts.get(targetUserId);
      if (existing) {
        await deps.db.contacts.update(targetUserId, { isBlocked: block });
      } else {
        await deps.db.contacts.put({
          contactUserId: targetUserId,
          displayName: targetUserId.slice(0, 8),
          phoneOrEmail: "",
          savedName: null,
          isBlocked: block
        });
      }
      const contacts = await deps.db.contacts.toArray();
      set({ contacts });
    },

    sendTyping(conversationId: string, isTyping: boolean) {
      deps.realtime.sendTyping(conversationId, isTyping);
    },

    async loadStoriesFeed() {
      const { stories } = await deps.apiClient.getStoriesFeed();
      set({ stories });
    },

    async createStory(req) {
      const { story } = await deps.apiClient.createStory(req);
      set((state) => ({ stories: [story, ...state.stories] }));
      return story;
    },

    async markStoryViewed(storyId) {
      await deps.apiClient.viewStory(storyId);
      const userId = get().currentUserId;
      if (!userId) return;
      set((state) => ({
        stories: state.stories.map((s) =>
          s._id === storyId && !s.viewers.some((v) => v.userId === userId)
            ? { ...s, viewers: [...s.viewers, { userId, viewedAt: new Date().toISOString() }] }
            : s
        )
      }));
    },

    startCall(conversationId, peerUserId, peerName, kind) {
      const callId = crypto.randomUUID();
      const next = transitionCallState(get().activeCall, {
        type: "START_OUTGOING",
        callId,
        conversationId,
        peerUserId,
        peerName,
        kind
      });
      set({ activeCall: next });
      deps.realtime.sendCallSignal("call:offer", {
        conversationId,
        targetUserId: peerUserId,
        callId,
        sdpOrCandidate: { type: "offer", kind }
      });
    },

    acceptCall() {
      const current = get().activeCall;
      if (!current) return;
      const next = transitionCallState(current, { type: "ACCEPT_INCOMING" });
      set({ activeCall: next });
      deps.realtime.sendCallSignal("call:answer", {
        conversationId: current.conversationId,
        targetUserId: current.peerUserId,
        callId: current.callId,
        sdpOrCandidate: { type: "answer", kind: current.kind }
      });
    },

    hangupCall() {
      const current = get().activeCall;
      if (current) {
        deps.realtime.sendCallSignal("call:hangup", {
          conversationId: current.conversationId,
          targetUserId: current.peerUserId,
          callId: current.callId
        });
      }
      set({ activeCall: transitionCallState(current, { type: "HANGUP" }) });
    },

    toggleCallMute() {
      set((state) => ({
        activeCall: transitionCallState(state.activeCall, { type: "TOGGLE_MUTE" })
      }));
    },

    toggleCallCamera() {
      set((state) => ({
        activeCall: transitionCallState(state.activeCall, { type: "TOGGLE_CAMERA" })
      }));
    },

    handleIncomingCallSignal(signal) {
      if (signal.event === "call:offer") {
        const conv = get().conversations.find((c) => c.id === signal.conversationId);
        const peer = conv?.participants.find((p) => p.userId === signal.fromUserId);
        const kind = (signal.sdpOrCandidate?.kind === "VIDEO" ? "VIDEO" : "AUDIO") as CallKind;
        set((state) => ({
          activeCall: transitionCallState(state.activeCall, {
            type: "INCOMING_OFFER",
            callId: signal.callId,
            conversationId: signal.conversationId,
            peerUserId: signal.fromUserId,
            peerName: peer?.displayName ?? "Incoming Caller",
            kind,
            offer: signal.sdpOrCandidate ?? {}
          })
        }));
      } else if (signal.event === "call:answer") {
        set((state) => ({
          activeCall: transitionCallState(state.activeCall, { type: "REMOTE_ANSWERED" })
        }));
      } else if (signal.event === "call:hangup") {
        set((state) => ({
          activeCall: transitionCallState(state.activeCall, { type: "HANGUP" })
        }));
      }
    }
  }));
}

export const defaultLocalDb = new LocalDbClass();
export const defaultRealtimeClient = new RealtimeClient();
export const chatStore = createChatStore({
  db: defaultLocalDb,
  apiClient: defaultApiClient,
  realtime: defaultRealtimeClient
});
export const useChatStore = <T>(selector: (state: ChatState) => T): T =>
  useStore(chatStore, selector);
