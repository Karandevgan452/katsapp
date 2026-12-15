"use client";

import { useState, type FormEvent } from "react";
import { Eye, X } from "lucide-react";
import type { CreateStoryRequest } from "@katsapp/shared-types";
import type { StoryFeedItem } from "../lib/api/client.js";

export interface StoryComposerModalProps {
  open: boolean;
  onClose: () => void;
  onPublish: (req: CreateStoryRequest) => Promise<void>;
}

const STORY_COLORS = ["#10b981", "#059669", "#0f766e", "#1e293b"];

export function StoryComposerModal({ open, onClose, onPublish }: StoryComposerModalProps) {
  const [caption, setCaption] = useState("");
  const [bgColor, setBgColor] = useState("#10b981");
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!caption.trim()) return;
    setSaving(true);
    try {
      await onPublish({ mediaType: "TEXT", caption: caption.trim(), bgColor });
      setCaption("");
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-emerald-950/25 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-white border border-[#d4e4da] shadow-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold text-[#0f291e]">Post 24h Status</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close story composer"
            className="rounded-lg p-1.5 text-[#527163] hover:bg-emerald-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div
            style={{ backgroundColor: bgColor }}
            className="rounded-2xl p-6 min-h-[150px] flex items-center justify-center"
          >
            <textarea
              rows={3}
              required
              placeholder="Share a 24-hour update..."
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              className="w-full bg-transparent text-white placeholder-white/70 text-center text-base font-medium resize-none focus:outline-none"
            />
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-[#527163]">Background:</span>
            {STORY_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={`Color ${color}`}
                onClick={() => setBgColor(color)}
                style={{ backgroundColor: color }}
                className={`h-6 w-6 rounded-full border-2 ${
                  bgColor === color ? "border-[#0f291e] scale-110" : "border-white"
                }`}
              />
            ))}
          </div>

          <button
            type="submit"
            disabled={saving || !caption.trim()}
            className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 py-2.5 text-sm font-medium text-white transition"
          >
            {saving ? "Publishing..." : "Share Status (24h)"}
          </button>
        </form>
      </div>
    </div>
  );
}

export interface StoryViewerModalProps {
  story: StoryFeedItem | null;
  onClose: () => void;
}

export function StoryViewerModal({ story, onClose }: StoryViewerModalProps) {
  if (!story) return null;

  return (
    <div className="fixed inset-0 z-50 bg-emerald-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div
        style={{ backgroundColor: story.bgColor || "#059669" }}
        className="w-full max-w-md rounded-2xl text-white shadow-2xl p-6 min-h-[280px] flex flex-col justify-between"
      >
        <div className="flex items-center justify-between">
          <div>
            <p className="text-sm font-semibold">{story.author?.displayName ?? "Status"}</p>
            <p className="text-[11px] opacity-80">
              {new Date(story.createdAt).toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit"
              })}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close story viewer"
            className="rounded-lg p-1.5 bg-black/20 hover:bg-black/30"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-lg font-medium text-center py-8">{story.caption}</p>

        <div className="flex items-center justify-center gap-1.5 text-xs opacity-90">
          <Eye className="h-3.5 w-3.5" />
          <span>{story.viewers.length} views</span>
        </div>
      </div>
    </div>
  );
}
