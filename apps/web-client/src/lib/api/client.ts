import type {
  AuthUser,
  CreateStoryRequest,
  PresignMediaRequest,
  PresignMediaResponse,
  SemanticSearchRequest,
  SemanticSearchResponse,
  ThreadCatchupResponse
} from "@katsapp/shared-types";
import type { ServerMessageRecord } from "../db/repositories.js";

export interface ApiClientOptions {
  baseUrl?: string;
  fetchFn?: typeof fetch;
  onAccessTokenChanged?: (token: string | null) => void;
}

export interface ServerConversation {
  id: string;
  type: "DIRECT" | "GROUP";
  title: string | null;
  avatarR2Key: string | null;
  lastMessagePreview: string | null;
  lastMessageId: string | null;
  lastMessageAt: string;
  participants: Array<{
    userId: string;
    role: "ADMIN" | "MEMBER";
    isMuted: boolean;
    lastReadMessageId: string | null;
    user?: {
      id: string;
      displayName: string;
      phoneOrEmail: string;
      avatarR2Key: string | null;
    };
  }>;
}

export interface ServerContact {
  ownerId: string;
  contactUserId: string;
  savedName: string | null;
  isBlocked: boolean;
  contactUser: AuthUser;
}

export interface StoryFeedItem {
  _id: string;
  userId: string;
  mediaType: "TEXT" | "IMAGE" | "VIDEO";
  r2Key: string | null;
  caption: string | null;
  bgColor: string | null;
  viewers: Array<{ userId: string; viewedAt: string }>;
  createdAt: string;
  author: {
    id: string;
    displayName: string;
    phoneOrEmail: string;
    avatarR2Key: string | null;
  } | null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.status = status;
    this.code = code;
  }
}

export class KatsappApiClient {
  private readonly baseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly onAccessTokenChanged?: (token: string | null) => void;
  private accessToken: string | null = null;
  private refreshPromise: Promise<string | null> | null = null;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (
      options.baseUrl ??
      process.env.NEXT_PUBLIC_API_URL ??
      "http://localhost:4000"
    ).replace(/\/$/, "");
    this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
    this.onAccessTokenChanged = options.onAccessTokenChanged;
  }

  setAccessToken(token: string | null): void {
    this.accessToken = token;
    this.onAccessTokenChanged?.(token);
  }

  getAccessToken(): string | null {
    return this.accessToken;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    allowRefresh = true
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    if (this.accessToken && !headers.has("authorization")) {
      headers.set("authorization", `Bearer ${this.accessToken}`);
    }

    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      credentials: "include"
    });

    if (res.status === 401 && allowRefresh && !path.startsWith("/v1/auth/")) {
      const refreshed = await this.refreshAccessTokenSingleFlight();
      if (refreshed) {
        headers.set("authorization", `Bearer ${refreshed}`);
        const retryRes = await this.fetchFn(`${this.baseUrl}${path}`, {
          ...init,
          headers,
          credentials: "include"
        });
        return this.parseResponse<T>(retryRes);
      }
    }

    return this.parseResponse<T>(res);
  }

  private async parseResponse<T>(res: Response): Promise<T> {
    const text = await res.text();
    let data: unknown = {};
    if (text.length > 0) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { raw: text };
      }
    }
    if (!res.ok) {
      const errBody = data as { error?: string; message?: string };
      throw new ApiError(res.status, errBody.error ?? "REQUEST_FAILED", errBody.message);
    }
    return data as T;
  }

  private async refreshAccessTokenSingleFlight(): Promise<string | null> {
    if (!this.refreshPromise) {
      this.refreshPromise = (async () => {
        try {
          const data = await this.refreshSession();
          return data.accessToken;
        } catch {
          this.setAccessToken(null);
          return null;
        } finally {
          this.refreshPromise = null;
        }
      })();
    }
    return this.refreshPromise;
  }

  async requestOtp(phoneOrEmail: string): Promise<{ sent: boolean; expiresInSeconds: number }> {
    return this.request("/v1/auth/otp/request", {
      method: "POST",
      body: JSON.stringify({ phoneOrEmail })
    }, false);
  }

  async verifyOtp(params: {
    phoneOrEmail: string;
    otp: string;
    displayName?: string;
  }): Promise<{ accessToken: string; user: AuthUser }> {
    const data = await this.request<{ accessToken: string; user: AuthUser }>(
      "/v1/auth/otp/verify",
      { method: "POST", body: JSON.stringify(params) },
      false
    );
    this.setAccessToken(data.accessToken);
    return data;
  }

  async refreshSession(): Promise<{ accessToken: string; user: AuthUser }> {
    const data = await this.request<{ accessToken: string; user: AuthUser }>(
      "/v1/auth/refresh",
      { method: "POST" },
      false
    );
    this.setAccessToken(data.accessToken);
    return data;
  }

  async logout(): Promise<void> {
    await this.request("/v1/auth/logout", { method: "POST" }, false);
    this.setAccessToken(null);
  }

  async getMe(): Promise<{ user: AuthUser }> {
    return this.request("/v1/users/me");
  }

  async updateMe(patch: Partial<Pick<AuthUser, "displayName" | "bio" | "avatarR2Key">>): Promise<{ user: AuthUser }> {
    return this.request("/v1/users/me", {
      method: "PATCH",
      body: JSON.stringify(patch)
    });
  }

  async lookupUser(phoneOrEmail: string): Promise<{ user: AuthUser }> {
    return this.request(`/v1/users/lookup?phoneOrEmail=${encodeURIComponent(phoneOrEmail)}`);
  }

  async getContacts(): Promise<{ contacts: ServerContact[] }> {
    return this.request("/v1/contacts");
  }

  async blockUser(contactUserId: string): Promise<void> {
    await this.request(`/v1/contacts/${encodeURIComponent(contactUserId)}/block`, {
      method: "POST"
    });
  }

  async unblockUser(contactUserId: string): Promise<void> {
    await this.request(`/v1/contacts/${encodeURIComponent(contactUserId)}/block`, {
      method: "DELETE"
    });
  }

  async getConversations(): Promise<{ conversations: ServerConversation[] }> {
    return this.request("/v1/conversations");
  }

  async createDirectChat(
    targetUserId: string
  ): Promise<{ conversation: ServerConversation; created: boolean }> {
    return this.request("/v1/conversations/direct", {
      method: "POST",
      body: JSON.stringify({ targetUserId })
    });
  }

  async createGroupChat(params: {
    title: string;
    memberIds: string[];
  }): Promise<{ conversation: ServerConversation }> {
    return this.request("/v1/conversations/group", {
      method: "POST",
      body: JSON.stringify(params)
    });
  }

  async muteConversation(conversationId: string, isMuted: boolean): Promise<void> {
    await this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/mute`, {
      method: "PATCH",
      body: JSON.stringify({ isMuted })
    });
  }

  async syncDelta(
    cursor?: string | null,
    limit = 200
  ): Promise<{ messages: ServerMessageRecord[]; nextCursor: string | null }> {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) {
      qs.set("cursor", cursor);
    }
    return this.request(`/v1/sync/delta?${qs.toString()}`);
  }

  async presignMedia(req: PresignMediaRequest): Promise<PresignMediaResponse> {
    return this.request("/v1/media/presign", {
      method: "POST",
      body: JSON.stringify(req)
    });
  }

  async registerPushSubscription(subscription: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
  }): Promise<void> {
    await this.request("/v1/notifications/push-subscription", {
      method: "POST",
      body: JSON.stringify(subscription)
    });
  }

  async semanticSearch(req: SemanticSearchRequest): Promise<SemanticSearchResponse> {
    return this.request("/v1/search/semantic", {
      method: "POST",
      body: JSON.stringify(req)
    });
  }

  async catchupConversation(conversationId: string): Promise<ThreadCatchupResponse> {
    return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/catchup`, {
      method: "POST",
      body: JSON.stringify({})
    });
  }

  async createStory(req: CreateStoryRequest): Promise<{ story: StoryFeedItem }> {
    return this.request("/v1/stories", {
      method: "POST",
      body: JSON.stringify(req)
    });
  }

  async getStoriesFeed(): Promise<{ stories: StoryFeedItem[] }> {
    return this.request("/v1/stories/feed");
  }

  async viewStory(storyId: string): Promise<{ viewed: boolean; newlyRecorded: boolean }> {
    return this.request(`/v1/stories/${encodeURIComponent(storyId)}/view`, {
      method: "POST",
      body: JSON.stringify({})
    });
  }

  async getIceServers(): Promise<{ iceServers: RTCIceServer[] }> {
    return this.request("/v1/calls/ice-servers");
  }
}
