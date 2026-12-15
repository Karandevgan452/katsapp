"use client";

import { useEffect, useState } from "react";
import type { MessageContentType } from "@katsapp/shared-types";
import type { StoryFeedItem } from "../lib/api/client.js";
import { uploadMediaDirectToR2 } from "../lib/media/upload.js";
import { registerServiceWorkerAndPush } from "../lib/notifications/push.js";
import { defaultApiClient, useAuthStore } from "../stores/auth-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { CallModal } from "./CallModal.js";
import { ChatSidebar } from "./ChatSidebar.js";
import { MessageThread } from "./MessageThread.js";
import { NewChatModal } from "./NewChatModal.js";
import { OtpLoginView } from "./OtpLoginView.js";
import { SemanticSearchModal } from "./SemanticSearchModal.js";
import { StoryComposerModal, StoryViewerModal } from "./StoryModal.js";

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
  const stories = useChatStore((s) => s.stories);
  const activeCall = useChatStore((s) => s.activeCall);
  const loadStoriesFeed = useChatStore((s) => s.loadStoriesFeed);
  const createStory = useChatStore((s) => s.createStory);
  const markStoryViewed = useChatStore((s) => s.markStoryViewed);
  const startCall = useChatStore((s) => s.startCall);
  const acceptCall = useChatStore((s) => s.acceptCall);
  const hangupCall = useChatStore((s) => s.hangupCall);
  const toggleCallMute = useChatStore((s) => s.toggleCallMute);
  const toggleCallCamera = useChatStore((s) => s.toggleCallCamera);

  const [newChatOpen, setNewChatOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [storyComposerOpen, setStoryComposerOpen] = useState(false);
  const [viewingStory, setViewingStory] = useState<StoryFeedItem | null>(null);

  useEffect(() => {
    void bootstrapSession();
  }, [bootstrapSession]);

  useEffect(() => {
    if (!user || !accessToken) return;
    void initializeLocal(user.id);
    connectRealtime(user.id, accessToken);
    void loadStoriesFeed().catch(() => {});
    void registerServiceWorkerAndPush(defaultApiClient);
    return () => {
      disconnectRealtime();
    };
  }, [user, accessToken, initializeLocal, connectRealtime, disconnectRealtime, loadStoriesFeed]);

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
        stories={stories}
        activeConversationId={activeConversationId}
        isConnected={isConnected}
        onSelectConversation={(id) => void selectConversation(id)}
        onOpenNewChat={() => setNewChatOpen(true)}
        onOpenSemanticSearch={() => setSearchOpen(true)}
        onCreateStory={() => setStoryComposerOpen(true)}
        onViewStory={(story) => {
          setViewingStory(story);
          void markStoryViewed(story._id);
        }}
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
        onStartCall={
          activeConversationId
            ? (peerId, peerName, kind) => startCall(activeConversationId, peerId, peerName, kind)
            : undefined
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

      <StoryComposerModal
        open={storyComposerOpen}
        onClose={() => setStoryComposerOpen(false)}
        onPublish={async (req) => {
          await createStory(req);
        }}
      />

      <StoryViewerModal story={viewingStory} onClose={() => setViewingStory(null)} />

      <CallModal
        call={activeCall}
        onAccept={acceptCall}
        onHangup={hangupCall}
        onToggleMute={toggleCallMute}
        onToggleCamera={toggleCallCamera}
      />
    </div>
  );
}
