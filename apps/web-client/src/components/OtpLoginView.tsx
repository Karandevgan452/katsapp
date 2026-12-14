"use client";

import { useState, type FormEvent } from "react";
import { ArrowRight, KeyRound, MessageSquareText, Sparkles } from "lucide-react";

export interface OtpLoginViewProps {
  otpSentTo: string | null;
  isLoading: boolean;
  error: string | null;
  onRequestOtp: (phoneOrEmail: string) => Promise<void>;
  onVerifyOtp: (phoneOrEmail: string, otp: string, displayName?: string) => Promise<void>;
  onResetStep?: () => void;
}

export function OtpLoginView({
  otpSentTo,
  isLoading,
  error,
  onRequestOtp,
  onVerifyOtp
}: OtpLoginViewProps) {
  const [contact, setContact] = useState("");
  const [otp, setOtp] = useState("");
  const [displayName, setDisplayName] = useState("");

  const handleRequest = async (e: FormEvent) => {
    e.preventDefault();
    if (!contact.trim()) return;
    await onRequestOtp(contact.trim());
  };

  const handleVerify = async (e: FormEvent) => {
    e.preventDefault();
    if (!otpSentTo || !otp.trim()) return;
    await onVerifyOtp(otpSentTo, otp.trim(), displayName.trim() || undefined);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#f2f8f4] via-[#f8fbf9] to-[#e4f3ea] flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white border border-[#d6e7dc] shadow-xl shadow-emerald-950/5 p-8">
        <div className="flex items-center gap-3 mb-6">
          <div className="h-11 w-11 rounded-xl bg-emerald-500 text-white flex items-center justify-center shadow-md shadow-emerald-500/25">
            <MessageSquareText className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-semibold tracking-tight text-[#0f291e]">Katsapp</h1>
            <p className="text-xs text-[#527163] flex items-center gap-1">
              <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
              Local-first real-time messaging
            </p>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
          >
            {error}
          </div>
        )}

        {!otpSentTo ? (
          <form onSubmit={handleRequest} className="space-y-4">
            <div>
              <label
                htmlFor="katsapp-contact"
                className="block text-xs font-medium text-[#2c4a3c] mb-1.5"
              >
                Email or Phone Number
              </label>
              <input
                id="katsapp-contact"
                type="text"
                placeholder="you@example.com or +919876543210"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                required
                className="w-full rounded-xl border border-[#cde0d4] bg-[#f9fcfa] px-3.5 py-2.5 text-sm text-[#0f291e] placeholder-[#84a192] focus:border-emerald-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              />
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2.5 text-sm font-medium text-white shadow-sm shadow-emerald-600/25 transition"
            >
              {isLoading ? "Sending OTP..." : "Continue with OTP"}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        ) : (
          <form onSubmit={handleVerify} className="space-y-4">
            <div className="rounded-xl bg-emerald-50/80 border border-emerald-200/80 px-3.5 py-2.5 text-xs text-emerald-900">
              Enter the 6-digit verification code sent to <strong>{otpSentTo}</strong>.
            </div>

            <div>
              <label
                htmlFor="katsapp-otp"
                className="block text-xs font-medium text-[#2c4a3c] mb-1.5"
              >
                6-Digit OTP
              </label>
              <div className="relative">
                <KeyRound className="h-4 w-4 text-emerald-600 absolute left-3.5 top-3" />
                <input
                  id="katsapp-otp"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="123456"
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  required
                  className="w-full rounded-xl border border-[#cde0d4] bg-[#f9fcfa] pl-10 pr-3.5 py-2.5 text-sm tracking-widest text-[#0f291e] focus:border-emerald-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="katsapp-display-name"
                className="block text-xs font-medium text-[#2c4a3c] mb-1.5"
              >
                Display Name (optional for returning users)
              </label>
              <input
                id="katsapp-display-name"
                type="text"
                placeholder="Karan"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-xl border border-[#cde0d4] bg-[#f9fcfa] px-3.5 py-2.5 text-sm text-[#0f291e] placeholder-[#84a192] focus:border-emerald-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              />
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2.5 text-sm font-medium text-white shadow-sm shadow-emerald-600/25 transition"
            >
              {isLoading ? "Verifying..." : "Verify & Sign In"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
