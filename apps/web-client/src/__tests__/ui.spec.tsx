import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CallModal } from "../components/CallModal.js";
import { ChatSidebar } from "../components/ChatSidebar.js";
import { MessageThread } from "../components/MessageThread.js";
import { OtpLoginView } from "../components/OtpLoginView.js";
import { SemanticSearchModal } from "../components/SemanticSearchModal.js";
import { StoriesBar } from "../components/StoriesBar.js";
import { StoryComposerModal, StoryViewerModal } from "../components/StoryModal.js";
import { ThreadCatchupPanel } from "../components/ThreadCatchupPanel.js";
import type { LocalConversation, LocalMessage } from "../lib/db/schema.js";

describe("@katsapp/web-client light-green UI components", () => {
  it("renders OtpLoginView steps and submits contact + 6-digit OTP", async () => {
    const onRequestOtp = vi.fn().mockResolvedValue(undefined);
    const onVerifyOtp = vi.fn().mockResolvedValue(undefined);

    const { rerender } = render(
      <OtpLoginView
        otpSentTo={null}
        isLoading={false}
        error={null}
        onRequestOtp={onRequestOtp}
        onVerifyOtp={onVerifyOtp}
      />
    );

    fireEvent.change(screen.getByLabelText("Email or Phone Number"), {
      target: { value: "karan@katsapp.dev" }
    });
    fireEvent.click(screen.getByRole("button", { name: /Continue with OTP/i }));
    await waitFor(() => expect(onRequestOtp).toHaveBeenCalledWith("karan@katsapp.dev"));

    rerender(
      <OtpLoginView
        otpSentTo="karan@katsapp.dev"
        isLoading={false}
        error={null}
        onRequestOtp={onRequestOtp}
        onVerifyOtp={onVerifyOtp}
      />
    );

    fireEvent.change(screen.getByLabelText("6-Digit OTP"), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: /Verify & Sign In/i }));
    await waitFor(() =>
      expect(onVerifyOtp).toHaveBeenCalledWith("karan@katsapp.dev", "654321", undefined)
    );
  });

  it("renders ChatSidebar sorted by lastMessageAt with unread badge and search filter", () => {
    const convs: LocalConversation[] = [
      {
        id: "c1",
        type: "GROUP",
        title: "Older Group",
        avatarR2Key: null,
        lastMessagePreview: "Old msg",
        lastMessageId: null,
        lastMessageAt: 1000,
        unreadCount: 0,
        isMuted: true,
        participants: []
      },
      {
        id: "c2",
        type: "GROUP",
        title: "Emerald Design",
        avatarR2Key: null,
        lastMessagePreview: "Looks sleek!",
        lastMessageId: null,
        lastMessageAt: 5000,
        unreadCount: 3,
        isMuted: false,
        participants: []
      }
    ];

    const onSelect = vi.fn();
    render(
      <ChatSidebar
        currentUserId="u1"
        currentUserName="Karan"
        conversations={convs}
        activeConversationId="c2"
        isConnected={true}
        onSelectConversation={onSelect}
        onOpenNewChat={vi.fn()}
        onLogout={vi.fn()}
      />
    );

    expect(screen.getByText("Live Sync")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();

    const buttons = screen
      .getAllByRole("button")
      .filter((b) => b.textContent?.includes("Emerald Design") || b.textContent?.includes("Older Group"));
    expect(buttons[0]?.textContent).toContain("Emerald Design");

    fireEvent.change(screen.getByPlaceholderText("Search chats..."), {
      target: { value: "Emerald" }
    });
    expect(screen.queryByText("Older Group")).not.toBeInTheDocument();
  });

  it("renders MessageThread status ticks, typing indicator, and sends messages", async () => {
    const conv: LocalConversation = {
      id: "c1",
      type: "DIRECT",
      title: null,
      avatarR2Key: null,
      lastMessagePreview: "Hi",
      lastMessageId: null,
      lastMessageAt: 2000,
      unreadCount: 0,
      isMuted: false,
      participants: [
        { userId: "u1", role: "MEMBER", displayName: "Karan", phoneOrEmail: "k@k.dev" },
        { userId: "u2", role: "MEMBER", displayName: "Alice", phoneOrEmail: "a@k.dev" }
      ]
    };

    const msgs: LocalMessage[] = [
      {
        id: "0193c8a1-7b20-7000-8000-000000000001",
        convId: "c1",
        senderId: "u1",
        type: "TEXT",
        body: "Hello Alice!",
        replyTo: null,
        media: null,
        reactions: [],
        status: "READ",
        aiMeta: { status: "PENDING", intent: null, actions: [] },
        createdAt: 2000
      }
    ];

    const onSendMessage = vi.fn().mockResolvedValue(undefined);
    render(
      <MessageThread
        currentUserId="u1"
        conversation={conv}
        messages={msgs}
        typingUserIds={["u2"]}
        isPeerBlocked={false}
        replyDraft={null}
        onSetReplyDraft={vi.fn()}
        onSendMessage={onSendMessage}
        onUploadFile={vi.fn()}
        onTypingChange={vi.fn()}
        onToggleMute={vi.fn()}
        onToggleBlock={vi.fn()}
      />
    );

    expect(screen.getByText("typing...")).toBeInTheDocument();
    expect(screen.getByLabelText("Read")).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText("Type a message..."), {
      target: { value: "Green UI ready" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(onSendMessage).toHaveBeenCalledWith("Green UI ready", null));
  });

  it("renders AI action chips, SemanticSearchModal, and ThreadCatchupPanel", async () => {
    const conv: LocalConversation = {
      id: "c1",
      type: "GROUP",
      title: "Launch Ops",
      avatarR2Key: null,
      lastMessagePreview: "Team sync tomorrow",
      lastMessageId: null,
      lastMessageAt: 2000,
      unreadCount: 0,
      isMuted: false,
      participants: []
    };
    const msgs: LocalMessage[] = [
      {
        id: "0193c8a1-7b20-7000-8000-000000000002",
        convId: "c1",
        senderId: "u2",
        type: "TEXT",
        body: "Team sync tomorrow at 10 AM",
        replyTo: null,
        media: null,
        reactions: [],
        status: "READ",
        aiMeta: {
          status: "ENRICHED",
          intent: "EVENT",
          actions: [{ type: "CALENDAR_EVENT", title: "Team sync at 10 AM" }]
        },
        createdAt: 2000
      }
    ];

    render(
      <MessageThread
        currentUserId="u1"
        conversation={conv}
        messages={msgs}
        typingUserIds={[]}
        isPeerBlocked={false}
        replyDraft={null}
        onSetReplyDraft={vi.fn()}
        onSendMessage={vi.fn()}
        onUploadFile={vi.fn()}
        onTypingChange={vi.fn()}
        onToggleMute={vi.fn()}
        onToggleBlock={vi.fn()}
      />
    );

    const chip = screen.getByRole("button", { name: "Team sync at 10 AM" });
    fireEvent.click(chip);
    expect(screen.getByRole("button", { name: "Saved: Team sync at 10 AM" })).toBeInTheDocument();

    const onSearch = vi.fn().mockResolvedValue({
      results: [
        {
          messageId: "0193c8a1-7b20-7000-8000-000000000002",
          conversationId: "c1",
          snippet: "wifi password is emerald",
          score: 0.92,
          createdAt: "2026-12-14T10:00:00Z"
        }
      ]
    });
    const onSelectConv = vi.fn();
    render(
      <SemanticSearchModal
        open={true}
        onClose={vi.fn()}
        onSearch={onSearch}
        onSelectConversation={onSelectConv}
      />
    );

    fireEvent.change(screen.getByPlaceholderText(/wifi password/i), {
      target: { value: "wifi password" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() => expect(screen.getByText("wifi password is emerald")).toBeInTheDocument());
    fireEvent.click(screen.getByText("wifi password is emerald"));
    expect(onSelectConv).toHaveBeenCalledWith("c1");

    render(
      <ThreadCatchupPanel
        catchup={{
          unreadCount: 25,
          summary: {
            keyDecisions: ["Ship v1 Friday"],
            actionItems: ["Verify pgvector index"],
            mentions: ["@karan"]
          }
        }}
        onDismiss={vi.fn()}
      />
    );
    expect(screen.getByText("AI Thread Catch-Up (25 unread)")).toBeInTheDocument();
    expect(screen.getByText("Ship v1 Friday")).toBeInTheDocument();
    expect(screen.getByText("@karan")).toBeInTheDocument();
  });

  it("renders StoriesBar, Story modals, and CallModal controls", async () => {
    const onCreate = vi.fn();
    const onView = vi.fn();
    const story = {
      _id: "s1",
      userId: "u2",
      mediaType: "TEXT" as const,
      r2Key: null,
      caption: "Phase 5 live!",
      bgColor: "#10b981",
      viewers: [{ userId: "u3", viewedAt: "2026-12-15T10:00:00Z" }],
      createdAt: "2026-12-15T10:00:00Z",
      author: { id: "u2", displayName: "Bob", phoneOrEmail: "b@k.dev", avatarR2Key: null }
    };

    render(
      <StoriesBar
        currentUserId="u1"
        stories={[story]}
        onCreateStory={onCreate}
        onViewStory={onView}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Add story" }));
    expect(onCreate).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Bob"));
    expect(onView).toHaveBeenCalledWith(story);

    const onPublish = vi.fn().mockResolvedValue(undefined);
    render(<StoryComposerModal open={true} onClose={vi.fn()} onPublish={onPublish} />);
    fireEvent.change(screen.getByPlaceholderText("Share a 24-hour update..."), {
      target: { value: "Emerald status" }
    });
    fireEvent.click(screen.getByRole("button", { name: /Share Status/i }));
    await waitFor(() =>
      expect(onPublish).toHaveBeenCalledWith({
        mediaType: "TEXT",
        caption: "Emerald status",
        bgColor: "#10b981"
      })
    );

    render(<StoryViewerModal story={story} onClose={vi.fn()} />);
    expect(screen.getByText("Phase 5 live!")).toBeInTheDocument();
    expect(screen.getByText("1 views")).toBeInTheDocument();

    const onAccept = vi.fn();
    const onHangup = vi.fn();
    render(
      <CallModal
        call={{
          callId: "c-1",
          conversationId: "conv-1",
          peerUserId: "u2",
          peerName: "Bob",
          kind: "VIDEO",
          status: "RINGING",
          isMuted: false,
          isCameraOff: false
        }}
        onAccept={onAccept}
        onHangup={onHangup}
        onToggleMute={vi.fn()}
        onToggleCamera={vi.fn()}
      />
    );
    expect(screen.getByText("Incoming video call")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Accept call" }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Hang up" }));
    expect(onHangup).toHaveBeenCalledTimes(1);
  });
});
