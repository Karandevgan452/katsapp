import type { AuthUser } from "@katsapp/shared-types";
import { KatsappApiClient } from "../lib/api/client.js";
export interface AuthState {
    user: AuthUser | null;
    accessToken: string | null;
    isLoading: boolean;
    otpSentTo: string | null;
    error: string | null;
    bootstrapSession: () => Promise<void>;
    requestOtp: (phoneOrEmail: string) => Promise<void>;
    verifyOtp: (phoneOrEmail: string, otp: string, displayName?: string) => Promise<void>;
    logout: () => Promise<void>;
    clearError: () => void;
}
export declare function createAuthStore(apiClient: KatsappApiClient): import("zustand").StoreApi<AuthState>;
export declare const defaultApiClient: KatsappApiClient;
export declare const authStore: import("zustand").StoreApi<AuthState>;
export declare const useAuthStore: <T>(selector: (state: AuthState) => T) => T;
//# sourceMappingURL=auth-store.d.ts.map