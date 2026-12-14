import { createStore } from "zustand/vanilla";
import { useStore } from "zustand";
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

export function createAuthStore(apiClient: KatsappApiClient) {
  return createStore<AuthState>((set) => ({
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
      } catch {
        set({ user: null, accessToken: null, isLoading: false });
      }
    },

    async requestOtp(phoneOrEmail: string) {
      set({ isLoading: true, error: null });
      try {
        await apiClient.requestOtp(phoneOrEmail);
        set({ otpSentTo: phoneOrEmail, isLoading: false });
      } catch (err) {
        set({
          error: err instanceof Error ? err.message : "Failed to send OTP",
          isLoading: false
        });
      }
    },

    async verifyOtp(phoneOrEmail: string, otp: string, displayName?: string) {
      set({ isLoading: true, error: null });
      try {
        const res = await apiClient.verifyOtp({ phoneOrEmail, otp, displayName });
        set({
          user: res.user,
          accessToken: res.accessToken,
          otpSentTo: null,
          isLoading: false
        });
      } catch (err) {
        set({
          error: err instanceof Error ? err.message : "Invalid OTP",
          isLoading: false
        });
      }
    },

    async logout() {
      await apiClient.logout().catch(() => {});
      set({ user: null, accessToken: null, otpSentTo: null });
    },

    clearError() {
      set({ error: null });
    }
  }));
}

export const defaultApiClient = new KatsappApiClient();
export const authStore = createAuthStore(defaultApiClient);
export const useAuthStore = <T>(selector: (state: AuthState) => T): T =>
  useStore(authStore, selector);
