"use client";

import { useMemo, useState } from "react";
import { BellOff, LogOut, Plus, Search, Sparkles, Users, Wifi, WifiOff } from "lucide-react";
import type { StoryFeedItem } from "../lib/api/client.js";
import type { LocalConversation } from "../lib/db/schema.js";
import { StoriesBar } from "./StoriesBar.js";

export interface ChatSidebarProps {
  currentUserId: string;
  currentUserName: string;
  conversations: LocalConversation[];
  stories?: StoryFeedItem[];
  activeConversationId: string | null;
  isConnected: boolean;
  onSelectConversation: (conversationId: string) => void;
  onOpenNewChat: () => void;
  onOpenSemanticSearch?: () => void;
  onCreateStory?: () => void;
  onViewStory?: (story: StoryFeedItem) => void;
  onLogout: () => void;
}

export function getConversationDisplayTitle(
  conv: LocalConversation,
  currentUserId: string
): string {
  if (conv.type === "GROUP") {
    return conv.title ?? "Untitled Group";
  }
  const peer = conv.participants.find((p) => p.userId !== currentUserId);
  return peer?.displayName || peer?.phoneOrEmail || "Direct Chat";
}

function formatTime(ms: number): string {
  if (!ms) return "";
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function ChatSidebar({
  currentUserId,
  currentUserName,
  conversations,
  stories = [],
  activeConversationId,
  isConnected,
  onSelectConversation,
  onOpenNewChat,
  onOpenSemanticSearch,
  onCreateStory,
  onViewStory,
  onLogout
}: ChatSidebarProps) {
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...conversations].sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    if (!q) return sorted;
    return sorted.filter((c) => {
      const title = getConversationDisplayTitle(c, currentUserId).toLowerCase();
      const preview = (c.lastMessagePreview ?? "").toLowerCase();
      return title.includes(q) || preview.includes(q);
    });
  }, [conversations, currentUserId, query]);

  return (
    <aside className="w-full md:w-80 lg:w-96 shrink-0 bg-white border-r border-[#dce8e0] flex flex-col h-full">
      <div className="px-4 py-3.5 border-b border-[#e5efe8] flex items-center justify-between bg-gradient-to-r from-white to-[#f2faf5]">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="h-8 w-8 rounded-full bg-emerald-100 text-emerald-800 font-semibold text-xs flex items-center justify-center border border-emerald-200">
              {currentUserName.slice(0, 2).toUpperCase()}
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold text-[#0f291e] truncate">{currentUserName}</p>
              <p className="text-[11px] flex items-center gap-1 text-[#527163]">
                {isConnected ? (
                  <>
                    <Wifi className="h-3 w-3 text-emerald-600" />
                    <span className="text-emerald-700 font-medium">Live Sync</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="h-3 w-3 text-amber-500" />
                    <span>Offline Queue</span>
                  </>
                )}
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {onOpenSemanticSearch && (
            <button
              type="button"
              onClick={onOpenSemanticSearch}
              aria-label="AI semantic search"
              title="AI Semantic Search"
              className="rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 p-2 transition"
            >
              <Sparkles className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={onOpenNewChat}
            aria-label="New conversation"
            className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white p-2 shadow-xs transition"
          >
            <Plus className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onLogout}
            aria-label="Sign out"
            className="rounded-xl border border-[#dce8e0] hover:bg-emerald-50 text-[#527163] hover:text-emerald-800 p-2 transition"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="p-3 border-b border-[#eef5f0]">
        <div className="relative">
          <Search className="h-4 w-4 text-[#749384] absolute left-3 top-2.5" />
          <input
            type="search"
            placeholder="Search chats..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full rounded-xl bg-[#f3f8f5] border border-[#dce8e0] pl-9 pr-3 py-2 text-xs text-[#0f291e] placeholder-[#749384] focus:bg-white focus:border-emerald-500 focus:outline-none"
          />
        </div>
      </div>

      {onCreateStory && onViewStory && (
        <StoriesBar
          currentUserId={currentUserId}
          stories={stories}
          onCreateStory={onCreateStory}
          onViewStory={onViewStory}
        />
      )}

      <div className="flex-1 overflow-y-auto divide-y divide-[#f1f6f3]">
        {filtered.length === 0 ? (
          <div className="p-6 text-center text-xs text-[#698678]">
            No conversations yet. Click <strong>+</strong> to start messaging.
          </div>
        ) : (
          filtered.map((conv) => {
            const active = conv.id === activeConversationId;
            const title = getConversationDisplayTitle(conv, currentUserId);
            return (
              <button
                key={conv.id}
                type="button"
                onClick={() => onSelectConversation(conv.id)}
                className={`w-full text-left px-4 py-3 flex items-center gap-3 transition ${
                  active
                    ? "bg-emerald-50/90 border-l-4 border-l-emerald-500"
                    : "hover:bg-[#f7fbf8]"
                }`}
              >
                <div className="h-10 w-10 rounded-full shrink-0 bg-emerald-100/90 text-emerald-800 flex items-center justify-center text-xs font-semibold border border-emerald-200/80">
                  {conv.type === "GROUP" ? (
                    <Users className="h-4 w-4" />
                  ) : (
                    title.slice(0, 2).toUpperCase()
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-[#0f291e] truncate">{title}</span>
                    <span className="text-[11px] text-[#6d8b7d] shrink-0">
                      {formatTime(conv.lastMessageAt)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 mt-0.5">
                    <span className="text-xs text-[#527163] truncate">
                      {conv.lastMessagePreview || "No messages yet"}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {conv.isMuted && <BellOff className="h-3.5 w-3.5 text-[#8aa598]" />}
                      {conv.unreadCount > 0 && (
                        <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-emerald-600 text-white text-[10px] font-semibold">
                          {conv.unreadCount}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>
    </aside>
  );
}
