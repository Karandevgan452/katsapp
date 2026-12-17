"use client";

import { Plus } from "lucide-react";
import type { StoryFeedItem } from "../lib/api/client.js";

export interface StoriesBarProps {
  currentUserId: string;
  stories: StoryFeedItem[];
  onCreateStory: () => void;
  onViewStory: (story: StoryFeedItem) => void;
}

export function StoriesBar({
  currentUserId,
  stories,
  onCreateStory,
  onViewStory
}: StoriesBarProps) {
  return (
    <div className="px-3 py-2.5 border-b border-[#eef5f0] flex items-center gap-2.5 overflow-x-auto bg-[#fafdfb]">
      <button
        type="button"
        onClick={onCreateStory}
        aria-label="Add story"
        className="flex flex-col items-center gap-1 shrink-0 group"
      >
        <span className="h-10 w-10 rounded-full border-2 border-dashed border-emerald-400 bg-emerald-50 group-hover:bg-emerald-100 text-emerald-700 flex items-center justify-center transition">
          <Plus className="h-4 w-4" />
        </span>
        <span className="text-[10px] font-medium text-[#527163]">My Story</span>
      </button>

      {stories.map((story) => {
        const viewed = story.viewers.some((v) => v.userId === currentUserId);
        const name =
          story.userId === currentUserId
            ? "You"
            : story.author?.displayName ?? "Contact";
        return (
          <button
            key={story._id}
            type="button"
            onClick={() => onViewStory(story)}
            className="flex flex-col items-center gap-1 shrink-0"
          >
            <span
              className={`h-10 w-10 rounded-full p-0.5 flex items-center justify-center ${
                viewed ? "bg-[#cddfd3]" : "bg-gradient-to-tr from-emerald-500 to-teal-400"
              }`}
            >
              <span className="h-full w-full rounded-full bg-white flex items-center justify-center text-[11px] font-semibold text-emerald-800">
                {name.slice(0, 2).toUpperCase()}
              </span>
            </span>
            <span className="text-[10px] text-[#355948] max-w-[48px] truncate">{name}</span>
          </button>
        );
      })}
    </div>
  );
}
