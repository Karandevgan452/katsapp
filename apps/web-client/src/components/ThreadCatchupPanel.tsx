"use client";

import { CheckCircle2, ListTodo, Sparkles, X } from "lucide-react";
import type { ThreadCatchupResponse } from "@katsapp/shared-types";

export interface ThreadCatchupPanelProps {
  catchup: ThreadCatchupResponse;
  onDismiss: () => void;
}

export function ThreadCatchupPanel({ catchup, onDismiss }: ThreadCatchupPanelProps) {
  const { unreadCount, summary } = catchup;

  return (
    <div className="mx-4 md:mx-6 mt-3 rounded-2xl border border-emerald-200 bg-gradient-to-br from-[#effcf4] to-white p-4 shadow-xs">
      <div className="flex items-center justify-between mb-2.5">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-emerald-600" />
          <h3 className="text-xs font-semibold text-[#064e3b]">
            AI Thread Catch-Up ({unreadCount} unread)
          </h3>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss catch-up"
          className="rounded-lg p-1 text-[#527163] hover:bg-emerald-100/70 hover:text-emerald-800"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {unreadCount === 0 ? (
        <p className="text-xs text-[#527163]">You are all caught up — no unread messages.</p>
      ) : (
        <div className="grid gap-3 md:grid-cols-3 text-xs">
          <div>
            <p className="font-semibold text-[#0f291e] flex items-center gap-1 mb-1">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              Key Decisions
            </p>
            {summary.keyDecisions.length === 0 ? (
              <p className="text-[#6d8b7d]">None detected</p>
            ) : (
              <ul className="space-y-1 text-[#2c4a3c] list-disc list-inside">
                {summary.keyDecisions.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <p className="font-semibold text-[#0f291e] flex items-center gap-1 mb-1">
              <ListTodo className="h-3.5 w-3.5 text-emerald-600" />
              Action Items
            </p>
            {summary.actionItems.length === 0 ? (
              <p className="text-[#6d8b7d]">None detected</p>
            ) : (
              <ul className="space-y-1 text-[#2c4a3c] list-disc list-inside">
                {summary.actionItems.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}
          </div>

          <div>
            <p className="font-semibold text-[#0f291e] mb-1">Mentions</p>
            {summary.mentions.length === 0 ? (
              <p className="text-[#6d8b7d]">None detected</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {summary.mentions.map((mention) => (
                  <span
                    key={mention}
                    className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 text-[11px] font-medium"
                  >
                    {mention}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
