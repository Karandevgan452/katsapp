import type { AuthUser, CreateStoryRequest, PresignMediaRequest, PresignMediaResponse, SemanticSearchRequest, SemanticSearchResponse, ThreadCatchupResponse } from "@katsapp/shared-types";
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
    viewers: Array<{
        userId: string;
        viewedAt: string;
    }>;
    createdAt: string;
    author: {
        id: string;
        displayName: string;
        phoneOrEmail: string;
        avatarR2Key: string | null;
    } | null;
}
export declare class ApiError extends Error {
    readonly status: number;
    readonly code: string;
    constructor(status: number, code: string, message?: string);
}
export declare class KatsappApiClient {
    private readonly baseUrl;
    private readonly fetchFn;
    private readonly onAccessTokenChanged?;
    private accessToken;
    private refreshPromise;
    constructor(options?: ApiClientOptions);
    setAccessToken(token: string | null): void;
    getAccessToken(): string | null;
    private request;
    private parseResponse;
    private refreshAccessTokenSingleFlight;
    requestOtp(phoneOrEmail: string): Promise<{
        sent: boolean;
        expiresInSeconds: number;
    }>;
    verifyOtp(params: {
        phoneOrEmail: string;
        otp: string;
        displayName?: string;
    }): Promise<{
        accessToken: string;
        user: AuthUser;
    }>;
    refreshSession(): Promise<{
        accessToken: string;
        user: AuthUser;
    }>;
    logout(): Promise<void>;
    getMe(): Promise<{
        user: AuthUser;
    }>;
    updateMe(patch: Partial<Pick<AuthUser, "displayName" | "bio" | "avatarR2Key">>): Promise<{
        user: AuthUser;
    }>;
    lookupUser(phoneOrEmail: string): Promise<{
        user: AuthUser;
    }>;
    getContacts(): Promise<{
        contacts: ServerContact[];
    }>;
    blockUser(contactUserId: string): Promise<void>;
    unblockUser(contactUserId: string): Promise<void>;
    getConversations(): Promise<{
        conversations: ServerConversation[];
    }>;
    createDirectChat(targetUserId: string): Promise<{
        conversation: ServerConversation;
        created: boolean;
    }>;
    createGroupChat(params: {
        title: string;
        memberIds: string[];
    }): Promise<{
        conversation: ServerConversation;
    }>;
    muteConversation(conversationId: string, isMuted: boolean): Promise<void>;
    syncDelta(cursor?: string | null, limit?: number): Promise<{
        messages: ServerMessageRecord[];
        nextCursor: string | null;
    }>;
    presignMedia(req: PresignMediaRequest): Promise<PresignMediaResponse>;
    registerPushSubscription(subscription: {
        endpoint: string;
        keys: {
            p256dh: string;
            auth: string;
        };
    }): Promise<void>;
    semanticSearch(req: SemanticSearchRequest): Promise<SemanticSearchResponse>;
    catchupConversation(conversationId: string): Promise<ThreadCatchupResponse>;
    createStory(req: CreateStoryRequest): Promise<{
        story: StoryFeedItem;
    }>;
    getStoriesFeed(): Promise<{
        stories: StoryFeedItem[];
    }>;
    viewStory(storyId: string): Promise<{
        viewed: boolean;
        newlyRecorded: boolean;
    }>;
    getIceServers(): Promise<{
        iceServers: RTCIceServer[];
    }>;
}
//# sourceMappingURL=client.d.ts.map