import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
import { KatsappApiClient } from "../lib/api/client.js";
export function createAuthStore(apiClient) {
    return createStore((set) => ({
        user: null,
        accessToken: null,
        isLoading: false,
        otpSentTo: null,
        error: null,
        async bootstrapSession() {
            set({ isLoading: true, error: null });
            try {
                const res = await apiClient.refreshSession();
                set({ user: res.user, accessToken: res.accessToken, isLoading: false });
            }
            catch {
                set({ user: null, accessToken: null, isLoading: false });
            }
        },
        async requestOtp(phoneOrEmail) {
            set({ isLoading: true, error: null });
            try {
                await apiClient.requestOtp(phoneOrEmail);
                set({ otpSentTo: phoneOrEmail, isLoading: false });
            }
            catch (err) {
                set({
                    error: err instanceof Error ? err.message : "Failed to send OTP",
                    isLoading: false
                });
            }
        },
        async verifyOtp(phoneOrEmail, otp, displayName) {
            set({ isLoading: true, error: null });
            try {
                const res = await apiClient.verifyOtp({ phoneOrEmail, otp, displayName });
                set({
                    user: res.user,
                    accessToken: res.accessToken,
                    otpSentTo: null,
                    isLoading: false
                });
            }
            catch (err) {
                set({
                    error: err instanceof Error ? err.message : "Invalid OTP",
                    isLoading: false
                });
            }
        },
        async logout() {
            await apiClient.logout().catch(() => { });
            set({ user: null, accessToken: null, otpSentTo: null });
        },
        clearError() {
            set({ error: null });
        }
    }));
}
export const defaultApiClient = new KatsappApiClient();
export const authStore = createAuthStore(defaultApiClient);
export const useAuthStore = (selector) => useStore(authStore, selector);
//# sourceMappingURL=auth-store.js.map