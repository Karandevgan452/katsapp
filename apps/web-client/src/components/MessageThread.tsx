"use client";

import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  Ban,
  Bell,
  BellOff,
  CalendarPlus,
  Check,
  CheckCheck,
  CheckSquare,
  Clock,
  Paperclip,
  Phone,
  Reply,
  Send,
  ShieldCheck,
  Sparkles,
  Video,
  X
} from "lucide-react";
import type { MediaAttachment, ReplyPreview, ThreadCatchupResponse } from "@katsapp/shared-types";
import type { LocalConversation, LocalMessage, LocalMessageStatus } from "../lib/db/schema.js";
import type { CallKind } from "../lib/webrtc/call-machine.js";
import { getConversationDisplayTitle } from "./ChatSidebar.js";
import { ThreadCatchupPanel } from "./ThreadCatchupPanel.js";

export interface MessageThreadProps {
  currentUserId: string;
  conversation: LocalConversation | null;
  messages: LocalMessage[];
  typingUserIds: string[];
  isPeerBlocked: boolean;
  replyDraft: ReplyPreview | null;
  catchup?: ThreadCatchupResponse;
  onSetReplyDraft: (reply: ReplyPreview | null) => void;
  onSendMessage: (bodyText: string | null, media?: MediaAttachment | null) => Promise<void>;
  onUploadFile: (file: File) => Promise<MediaAttachment>;
  onTypingChange: (isTyping: boolean) => void;
  onToggleMute: (isMuted: boolean) => Promise<void>;
  onToggleBlock: (targetUserId: string, block: boolean) => Promise<void>;
  onRequestCatchup?: () => Promise<void>;
  onClearCatchup?: () => void;
  onStartCall?: (peerUserId: string, peerName: string, kind: CallKind) => void;
}

export function MessageStatusTicks({ status }: { status: LocalMessageStatus }) {
  if (status === "PENDING") {
    return <Clock aria-label="Pending" className="h-3.5 w-3.5 text-emerald-700/60" />;
  }
  if (status === "SENT") {
    return <Check aria-label="Sent" className="h-3.5 w-3.5 text-emerald-700/75" />;
  }
  if (status === "DELIVERED") {
    return <CheckCheck aria-label="Delivered" className="h-3.5 w-3.5 text-emerald-700/75" />;
  }
  if (status === "READ") {
    return <CheckCheck aria-label="Read" className="h-3.5 w-3.5 text-emerald-600" />;
  }
  return <span className="text-[10px] text-rose-600 font-medium">Failed</span>;
}

export function MessageThread({
  currentUserId,
  conversation,
  messages,
  typingUserIds,
  isPeerBlocked,
  replyDraft,
  catchup,
  onSetReplyDraft,
  onSendMessage,
  onUploadFile,
  onTypingChange,
  onToggleMute,
  onToggleBlock,
  onRequestCatchup,
  onClearCatchup,
  onStartCall
}: MessageThreadProps) {
  const [text, setText] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [catchingUp, setCatchingUp] = useState(false);
  const [acceptedChips, setAcceptedChips] = useState<Record<string, boolean>>({});
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!conversation) {
    return (
      <section className="flex-1 bg-[#f4f8f5] flex items-center justify-center p-8">
        <div className="max-w-sm text-center rounded-2xl bg-white border border-[#dce8e0] p-8 shadow-xs">
          <div className="h-12 w-12 rounded-2xl bg-emerald-100 text-emerald-700 mx-auto mb-3 flex items-center justify-center font-semibold">
            K
          </div>
          <h2 className="text-base font-semibold text-[#0f291e]">Select a conversation</h2>
          <p className="text-xs text-[#527163] mt-1">
            Messages stay cached locally in IndexedDB for instant offline access and seamless sync.
          </p>
        </div>
      </section>
    );
  }

  const title = getConversationDisplayTitle(conversation, currentUserId);
  const directPeer =
    conversation.type === "DIRECT"
      ? conversation.participants.find((p) => p.userId !== currentUserId)
      : undefined;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    setText("");
    onTypingChange(false);
    await onSendMessage(trimmed, null);
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const attachment = await onUploadFile(file);
      await onSendMessage(text.trim() || null, attachment);
      setText("");
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  return (
    <section className="flex-1 bg-[#f4f8f5] flex flex-col h-full min-w-0">
      <header className="px-5 py-3.5 bg-white border-b border-[#dce8e0] flex items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[#0f291e] truncate">{title}</h2>
          <p className="text-xs text-[#527163] h-4">
            {typingUserIds.length > 0 ? (
              <span className="text-emerald-600 font-medium">typing...</span>
            ) : (
              <span>
                {conversation.type === "GROUP"
                  ? `${conversation.participants.length} participants`
                  : directPeer?.phoneOrEmail || "Direct chat"}
              </span>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {directPeer && onStartCall && (
            <>
              <button
                type="button"
                aria-label="Audio call"
                onClick={() => onStartCall(directPeer.userId, title, "AUDIO")}
                className="rounded-xl border border-[#dce8e0] bg-[#f9fcfa] hover:bg-emerald-50 p-1.5 text-emerald-700 transition"
              >
                <Phone className="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Video call"
                onClick={() => onStartCall(directPeer.userId, title, "VIDEO")}
                className="rounded-xl border border-[#dce8e0] bg-[#f9fcfa] hover:bg-emerald-50 p-1.5 text-emerald-700 transition"
              >
                <Video className="h-4 w-4" />
              </button>
            </>
          )}
          {onRequestCatchup && (
            <button
              type="button"
              disabled={catchingUp}
              onClick={async () => {
                setCatchingUp(true);
                try {
                  await onRequestCatchup();
                } finally {
                  setCatchingUp(false);
                }
              }}
              className="rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 text-xs font-medium text-emerald-800 flex items-center gap-1.5 transition disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
              {catchingUp ? "Summarizing..." : "Catch Up AI"}
            </button>
          )}
          <button
            type="button"
            onClick={() => void onToggleMute(!conversation.isMuted)}
            title={conversation.isMuted ? "Unmute conversation" : "Mute conversation"}
            className="rounded-xl border border-[#dce8e0] bg-[#f9fcfa] hover:bg-emerald-50 px-2.5 py-1.5 text-xs text-[#2c4a3c] flex items-center gap-1.5 transition"
          >
            {conversation.isMuted ? (
              <>
                <BellOff className="h-3.5 w-3.5 text-amber-600" />
                Muted
              </>
            ) : (
              <>
                <Bell className="h-3.5 w-3.5 text-emerald-600" />
                Mute
              </>
            )}
          </button>

          {directPeer && (
            <button
              type="button"
              onClick={() => void onToggleBlock(directPeer.userId, !isPeerBlocked)}
              className={`rounded-xl border px-2.5 py-1.5 text-xs flex items-center gap-1.5 transition ${
                isPeerBlocked
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                  : "border-rose-200 bg-rose-50/70 text-rose-700 hover:bg-rose-100"
              }`}
            >
              {isPeerBlocked ? (
                <>
                  <ShieldCheck className="h-3.5 w-3.5" />
                  Unblock
                </>
              ) : (
                <>
                  <Ban className="h-3.5 w-3.5" />
                  Block
                </>
              )}
            </button>
          )}
        </div>
      </header>

      {catchup && onClearCatchup && (
        <ThreadCatchupPanel catchup={catchup} onDismiss={onClearCatchup} />
      )}

      <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 space-y-2.5">
        {messages.map((msg) => {
          const isOwn = msg.senderId === currentUserId;
          return (
            <div
              key={msg.id}
              className={`flex ${isOwn ? "justify-end" : "justify-start"} group`}
            >
              <div
                className={`max-w-[78%] md:max-w-[65%] rounded-2xl px-3.5 py-2.5 shadow-2xs ${
                  isOwn
                    ? "bg-[#d9fbe8] text-[#064e3b] border border-emerald-200/80 rounded-br-sm"
                    : "bg-white text-[#0f291e] border border-[#dce8e0] rounded-bl-sm"
                }`}
              >
                {msg.replyTo && (
                  <div className="mb-1.5 rounded-lg bg-emerald-950/5 border-l-2 border-emerald-500 px-2.5 py-1 text-[11px] text-[#355948]">
                    {msg.replyTo.preview || "Replied message"}
                  </div>
                )}

                {msg.media && (
                  <div className="mb-1.5 rounded-xl bg-emerald-950/5 border border-emerald-200/60 px-3 py-2 text-xs font-medium text-emerald-900">
                    Attachment: {msg.media.mime} ({Math.max(1, Math.round(msg.media.size / 1024))} KB)
                  </div>
                )}

                {msg.body && <p className="text-sm whitespace-pre-wrap break-words">{msg.body}</p>}

                {msg.aiMeta.status === "ENRICHED" && msg.aiMeta.actions.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {msg.aiMeta.actions.map((action, idx) => {
                      const chipKey = `${msg.id}:${idx}`;
                      const accepted = Boolean(acceptedChips[chipKey]);
                      return (
                        <button
                          key={chipKey}
                          type="button"
                          onClick={() =>
                            setAcceptedChips((prev) => ({ ...prev, [chipKey]: true }))
                          }
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium border transition ${
                            accepted
                              ? "bg-emerald-600 text-white border-emerald-600"
                              : "bg-white/90 text-emerald-800 border-emerald-300 hover:bg-emerald-50"
                          }`}
                        >
                          {action.type === "CALENDAR_EVENT" ? (
                            <CalendarPlus className="h-3 w-3" />
                          ) : (
                            <CheckSquare className="h-3 w-3" />
                          )}
                          <span>
                            {accepted ? `Saved: ${action.title}` : action.title}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="mt-1 flex items-center justify-end gap-1.5 text-[10px] opacity-75">
                  <button
                    type="button"
                    aria-label="Reply to message"
                    onClick={() =>
                      onSetReplyDraft({
                        msgId: msg.id,
                        senderId: msg.senderId,
                        preview: (msg.body ?? "[Attachment]").slice(0, 140)
                      })
                    }
                    className="opacity-0 group-hover:opacity-100 hover:text-emerald-700 transition"
                  >
                    <Reply className="h-3 w-3" />
                  </button>
                  <span>
                    {new Date(msg.createdAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit"
                    })}
                  </span>
                  {isOwn && <MessageStatusTicks status={msg.status} />}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="bg-white border-t border-[#dce8e0] px-4 py-3">
        {uploadError && (
          <div className="mb-2 rounded-xl bg-rose-50 border border-rose-200 px-3 py-1.5 text-xs text-rose-700">
            {uploadError}
          </div>
        )}

        {replyDraft && (
          <div className="mb-2 rounded-xl bg-emerald-50/90 border border-emerald-200 px-3 py-1.5 flex items-center justify-between text-xs text-emerald-900">
            <span className="truncate">Replying to: {replyDraft.preview}</span>
            <button
              type="button"
              onClick={() => onSetReplyDraft(null)}
              className="text-emerald-700 hover:text-emerald-950 ml-2"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <input
            ref={fileInputRef}
            type="file"
            onChange={handleFileChange}
            className="hidden"
            aria-label="Upload media"
          />
          <button
            type="button"
            disabled={uploading}
            onClick={() => fileInputRef.current?.click()}
            aria-label="Attach media"
            className="rounded-xl border border-[#dce8e0] bg-[#f8fbf9] hover:bg-emerald-50 text-[#49695a] hover:text-emerald-700 p-2.5 transition disabled:opacity-50"
          >
            <Paperclip className="h-4 w-4" />
          </button>

          <input
            type="text"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              onTypingChange(e.target.value.length > 0);
            }}
            placeholder={uploading ? "Uploading media to R2..." : "Type a message..."}
            className="flex-1 rounded-xl border border-[#cde0d4] bg-[#f7fbf8] px-4 py-2.5 text-sm text-[#0f291e] placeholder-[#749384] focus:bg-white focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/15"
          />

          <button
            type="submit"
            disabled={!text.trim() || uploading}
            aria-label="Send message"
            className="rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-4 py-2.5 flex items-center gap-1.5 text-sm font-medium shadow-xs transition"
          >
            <Send className="h-4 w-4" />
            <span className="hidden sm:inline">Send</span>
          </button>
        </form>
      </div>
    </section>
  );
}
