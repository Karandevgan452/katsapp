"use client";

import { useState, type FormEvent } from "react";
import { UserPlus, Users, X } from "lucide-react";

export interface NewChatModalProps {
  open: boolean;
  onClose: () => void;
  onCreateDirect: (phoneOrEmail: string) => Promise<void>;
  onCreateGroup: (title: string, memberContacts: string[]) => Promise<void>;
}

export function NewChatModal({
  open,
  onClose,
  onCreateDirect,
  onCreateGroup
}: NewChatModalProps) {
  const [mode, setMode] = useState<"DIRECT" | "GROUP">("DIRECT");
  const [target, setTarget] = useState("");
  const [groupTitle, setGroupTitle] = useState("");
  const [groupMembers, setGroupMembers] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === "DIRECT") {
        await onCreateDirect(target.trim());
      } else {
        const members = groupMembers
          .split(",")
          .map((m) => m.trim())
          .filter(Boolean);
        await onCreateGroup(groupTitle.trim(), members);
      }
      setTarget("");
      setGroupTitle("");
      setGroupMembers("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create conversation");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-emerald-950/25 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white border border-[#d4e4da] shadow-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold text-[#0f291e]">Start Conversation</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-lg p-1.5 text-[#527163] hover:bg-emerald-50 hover:text-emerald-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#eff6f1] p-1 mb-4">
          <button
            type="button"
            onClick={() => setMode("DIRECT")}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
              mode === "DIRECT"
                ? "bg-white text-emerald-700 shadow-xs"
                : "text-[#527163] hover:text-[#0f291e]"
            }`}
          >
            <UserPlus className="h-3.5 w-3.5" />
            Direct Chat
          </button>
          <button
            type="button"
            onClick={() => setMode("GROUP")}
            className={`flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
              mode === "GROUP"
                ? "bg-white text-emerald-700 shadow-xs"
                : "text-[#527163] hover:text-[#0f291e]"
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            New Group
          </button>
        </div>

        {error && (
          <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          {mode === "DIRECT" ? (
            <div>
              <label className="block text-xs font-medium text-[#2c4a3c] mb-1">
                Recipient Email or Phone
              </label>
              <input
                type="text"
                required
                placeholder="friend@example.com"
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                className="w-full rounded-xl border border-[#cde0d4] bg-[#f9fcfa] px-3 py-2 text-sm text-[#0f291e] focus:border-emerald-500 focus:bg-white focus:outline-none"
              />
            </div>
          ) : (
            <>
              <div>
                <label className="block text-xs font-medium text-[#2c4a3c] mb-1">
                  Group Title
                </label>
                <input
                  type="text"
                  required
                  placeholder="Launch Squad"
                  value={groupTitle}
                  onChange={(e) => setGroupTitle(e.target.value)}
                  className="w-full rounded-xl border border-[#cde0d4] bg-[#f9fcfa] px-3 py-2 text-sm text-[#0f291e] focus:border-emerald-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#2c4a3c] mb-1">
                  Members (comma-separated emails or phones)
                </label>
                <input
                  type="text"
                  required
                  placeholder="alice@example.com, bob@example.com"
                  value={groupMembers}
                  onChange={(e) => setGroupMembers(e.target.value)}
                  className="w-full rounded-xl border border-[#cde0d4] bg-[#f9fcfa] px-3 py-2 text-sm text-[#0f291e] focus:border-emerald-500 focus:bg-white focus:outline-none"
                />
              </div>
            </>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 py-2.5 text-sm font-medium text-white shadow-sm transition"
          >
            {submitting ? "Creating..." : mode === "DIRECT" ? "Open Chat" : "Create Group"}
          </button>
        </form>
      </div>
    </div>
  );
}
