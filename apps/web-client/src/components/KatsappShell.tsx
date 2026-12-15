"use client";

import { useEffect, useState } from "react";
import type { MessageContentType } from "@katsapp/shared-types";
import { uploadMediaDirectToR2 } from "../lib/media/upload.js";
import { registerServiceWorkerAndPush } from "../lib/notifications/push.js";
import { defaultApiClient, useAuthStore } from "../stores/auth-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { ChatSidebar } from "./ChatSidebar.js";
import { MessageThread } from "./MessageThread.js";
import { NewChatModal } from "./NewChatModal.js";
import { OtpLoginView } from "./OtpLoginView.js";
import { SemanticSearchModal } from "./SemanticSearchModal.js";

export function KatsappShell() {
  const user = useAuthStore((s) => s.user);
  const accessToken = useAuthStore((s) => s.accessToken);
  const isLoading = useAuthStore((s) => s.isLoading);
  const otpSentTo = useAuthStore((s) => s.otpSentTo);
  const error = useAuthStore((s) => s.error);
  const bootstrapSession = useAuthStore((s) => s.bootstrapSession);
  const requestOtp = useAuthStore((s) => s.requestOtp);
  const verifyOtp = useAuthStore((s) => s.verifyOtp);
  const logout = useAuthStore((s) => s.logout);

  const conversations = useChatStore((s) => s.conversations);
  const activeConversationId = useChatStore((s) => s.activeConversationId);
  const messagesByConv = useChatStore((s) => s.messagesByConv);
  const contacts = useChatStore((s) => s.contacts);
  const typingByConv = useChatStore((s) => s.typingByConv);
  const isConnected = useChatStore((s) => s.isConnected);
  const replyDraft = useChatStore((s) => s.replyDraft);
  const catchupByConv = useChatStore((s) => s.catchupByConv);
  const initializeLocal = useChatStore((s) => s.initializeLocal);
  const connectRealtime = useChatStore((s) => s.connectRealtime);
  const disconnectRealtime = useChatStore((s) => s.disconnectRealtime);
  const selectConversation = useChatStore((s) => s.selectConversation);
  const setReplyDraft = useChatStore((s) => s.setReplyDraft);
  const sendMessage = useChatStore((s) => s.sendMessage);
  const startDirectChatByLookup = useChatStore((s) => s.startDirectChatByLookup);
  const createGroupChat = useChatStore((s) => s.createGroupChat);
  const toggleMuteConversation = useChatStore((s) => s.toggleMuteConversation);
  const toggleBlockUser = useChatStore((s) => s.toggleBlockUser);
  const sendTyping = useChatStore((s) => s.sendTyping);
  const searchSemantic = useChatStore((s) => s.searchSemantic);
  const requestThreadCatchup = useChatStore((s) => s.requestThreadCatchup);
  const clearCatchup = useChatStore((s) => s.clearCatchup);

  const [newChatOpen, setNewChatOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);

  useEffect(() => {
    void bootstrapSession();
  }, [bootstrapSession]);

  useEffect(() => {
    if (!user || !accessToken) return;
    void initializeLocal(user.id);
    connectRealtime(user.id, accessToken);
    void registerServiceWorkerAndPush(defaultApiClient);
    return () => {
      disconnectRealtime();
    };
  }, [user, accessToken, initializeLocal, connectRealtime, disconnectRealtime]);

  if (!user || !accessToken) {
    return (
      <OtpLoginView
        otpSentTo={otpSentTo}
        isLoading={isLoading}
        error={error}
        onRequestOtp={requestOtp}
        onVerifyOtp={verifyOtp}
      />
    );
  }

  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) ?? null;
  const activeMessages = activeConversationId
    ? messagesByConv[activeConversationId] ?? []
    : [];
  const activeTyping = activeConversationId ? typingByConv[activeConversationId] ?? [] : [];

  const directPeer =
    activeConversation?.type === "DIRECT"
      ? activeConversation.participants.find((p) => p.userId !== user.id)
      : undefined;
  const isPeerBlocked = directPeer
    ? contacts.some((c) => c.contactUserId === directPeer.userId && c.isBlocked)
    : false;

  return (
    <div className="h-screen w-screen overflow-hidden flex bg-[#f4f8f5]">
      <ChatSidebar
        currentUserId={user.id}
        currentUserName={user.displayName}
        conversations={conversations}
        activeConversationId={activeConversationId}
        isConnected={isConnected}
        onSelectConversation={(id) => void selectConversation(id)}
        onOpenNewChat={() => setNewChatOpen(true)}
        onOpenSemanticSearch={() => setSearchOpen(true)}
        onLogout={() => void logout()}
      />

      <MessageThread
        currentUserId={user.id}
        conversation={activeConversation}
        messages={activeMessages}
        typingUserIds={activeTyping}
        isPeerBlocked={isPeerBlocked}
        replyDraft={replyDraft}
        catchup={activeConversationId ? catchupByConv[activeConversationId] : undefined}
        onSetReplyDraft={setReplyDraft}
        onSendMessage={async (bodyText, media) => {
          if (!activeConversationId) return;
          let contentType: MessageContentType = "TEXT";
          if (media) {
            if (media.mime.startsWith("image/")) contentType = "IMAGE";
            else if (media.mime.startsWith("video/")) contentType = "VIDEO";
            else if (media.mime.startsWith("audio/")) contentType = "AUDIO";
            else contentType = "FILE";
          }
          await sendMessage({
            conversationId: activeConversationId,
            contentType,
            bodyText,
            media
          });
        }}
        onUploadFile={(file) => uploadMediaDirectToR2(defaultApiClient, file, "CHAT")}
        onTypingChange={(typing) => {
          if (activeConversationId) sendTyping(activeConversationId, typing);
        }}
        onToggleMute={(muted) =>
          activeConversationId
            ? toggleMuteConversation(activeConversationId, muted)
            : Promise.resolve()
        }
        onToggleBlock={(targetId, block) => toggleBlockUser(targetId, block)}
        onRequestCatchup={
          activeConversationId
            ? async () => {
                await requestThreadCatchup(activeConversationId);
              }
            : undefined
        }
        onClearCatchup={
          activeConversationId ? () => clearCatchup(activeConversationId) : undefined
        }
      />

      <NewChatModal
        open={newChatOpen}
        onClose={() => setNewChatOpen(false)}
        onCreateDirect={async (contact) => {
          await startDirectChatByLookup(contact);
        }}
        onCreateGroup={async (title, members) => {
          await createGroupChat(title, members);
        }}
      />

      <SemanticSearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        onSearch={(q) => searchSemantic(q)}
        onSelectConversation={(id) => void selectConversation(id)}
      />
    </div>
  );
}
