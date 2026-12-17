export class ApiError extends Error {
    status;
    code;
    constructor(status, code, message) {
        super(message ?? code);
        this.status = status;
        this.code = code;
    }
}
export class KatsappApiClient {
    baseUrl;
    fetchFn;
    onAccessTokenChanged;
    accessToken = null;
    refreshPromise = null;
    constructor(options = {}) {
        this.baseUrl = (options.baseUrl ??
            process.env.NEXT_PUBLIC_API_URL ??
            "http://localhost:4000").replace(/\/$/, "");
        this.fetchFn = options.fetchFn ?? globalThis.fetch.bind(globalThis);
        this.onAccessTokenChanged = options.onAccessTokenChanged;
    }
    setAccessToken(token) {
        this.accessToken = token;
        this.onAccessTokenChanged?.(token);
    }
    getAccessToken() {
        return this.accessToken;
    }
    async request(path, init = {}, allowRefresh = true) {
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
                return this.parseResponse(retryRes);
            }
        }
        return this.parseResponse(res);
    }
    async parseResponse(res) {
        const text = await res.text();
        let data = {};
        if (text.length > 0) {
            try {
                data = JSON.parse(text);
            }
            catch {
                data = { raw: text };
            }
        }
        if (!res.ok) {
            const errBody = data;
            throw new ApiError(res.status, errBody.error ?? "REQUEST_FAILED", errBody.message);
        }
        return data;
    }
    async refreshAccessTokenSingleFlight() {
        if (!this.refreshPromise) {
            this.refreshPromise = (async () => {
                try {
                    const data = await this.refreshSession();
                    return data.accessToken;
                }
                catch {
                    this.setAccessToken(null);
                    return null;
                }
                finally {
                    this.refreshPromise = null;
                }
            })();
        }
        return this.refreshPromise;
    }
    async requestOtp(phoneOrEmail) {
        return this.request("/v1/auth/otp/request", {
            method: "POST",
            body: JSON.stringify({ phoneOrEmail })
        }, false);
    }
    async verifyOtp(params) {
        const data = await this.request("/v1/auth/otp/verify", { method: "POST", body: JSON.stringify(params) }, false);
        this.setAccessToken(data.accessToken);
        return data;
    }
    async refreshSession() {
        const data = await this.request("/v1/auth/refresh", { method: "POST" }, false);
        this.setAccessToken(data.accessToken);
        return data;
    }
    async logout() {
        await this.request("/v1/auth/logout", { method: "POST" }, false);
        this.setAccessToken(null);
    }
    async getMe() {
        return this.request("/v1/users/me");
    }
    async updateMe(patch) {
        return this.request("/v1/users/me", {
            method: "PATCH",
            body: JSON.stringify(patch)
        });
    }
    async lookupUser(phoneOrEmail) {
        return this.request(`/v1/users/lookup?phoneOrEmail=${encodeURIComponent(phoneOrEmail)}`);
    }
    async getContacts() {
        return this.request("/v1/contacts");
    }
    async blockUser(contactUserId) {
        await this.request(`/v1/contacts/${encodeURIComponent(contactUserId)}/block`, {
            method: "POST"
        });
    }
    async unblockUser(contactUserId) {
        await this.request(`/v1/contacts/${encodeURIComponent(contactUserId)}/block`, {
            method: "DELETE"
        });
    }
    async getConversations() {
        return this.request("/v1/conversations");
    }
    async createDirectChat(targetUserId) {
        return this.request("/v1/conversations/direct", {
            method: "POST",
            body: JSON.stringify({ targetUserId })
        });
    }
    async createGroupChat(params) {
        return this.request("/v1/conversations/group", {
            method: "POST",
            body: JSON.stringify(params)
        });
    }
    async muteConversation(conversationId, isMuted) {
        await this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/mute`, {
            method: "PATCH",
            body: JSON.stringify({ isMuted })
        });
    }
    async syncDelta(cursor, limit = 200) {
        const qs = new URLSearchParams({ limit: String(limit) });
        if (cursor) {
            qs.set("cursor", cursor);
        }
        return this.request(`/v1/sync/delta?${qs.toString()}`);
    }
    async presignMedia(req) {
        return this.request("/v1/media/presign", {
            method: "POST",
            body: JSON.stringify(req)
        });
    }
    async registerPushSubscription(subscription) {
        await this.request("/v1/notifications/push-subscription", {
            method: "POST",
            body: JSON.stringify(subscription)
        });
    }
    async semanticSearch(req) {
        return this.request("/v1/search/semantic", {
            method: "POST",
            body: JSON.stringify(req)
        });
    }
    async catchupConversation(conversationId) {
        return this.request(`/v1/conversations/${encodeURIComponent(conversationId)}/catchup`, {
            method: "POST",
            body: JSON.stringify({})
        });
    }
    async createStory(req) {
        return this.request("/v1/stories", {
            method: "POST",
            body: JSON.stringify(req)
        });
    }
    async getStoriesFeed() {
        return this.request("/v1/stories/feed");
    }
    async viewStory(storyId) {
        return this.request(`/v1/stories/${encodeURIComponent(storyId)}/view`, {
            method: "POST",
            body: JSON.stringify({})
        });
    }
    async getIceServers() {
        return this.request("/v1/calls/ice-servers");
    }
}
//# sourceMappingURL=client.js.map