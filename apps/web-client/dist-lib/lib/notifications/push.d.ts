import type { KatsappApiClient } from "../api/client.js";
export declare function registerServiceWorkerAndPush(apiClient: Pick<KatsappApiClient, "registerPushSubscription">, vapidPublicKey?: string | undefined): Promise<{
    registered: boolean;
    pushSubscribed: boolean;
}>;
//# sourceMappingURL=push.d.ts.map