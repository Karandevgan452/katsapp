"use client";

import { useState, type FormEvent } from "react";
import { Search, Sparkles, X } from "lucide-react";
import type { SemanticSearchResponse } from "@katsapp/shared-types";

export interface SemanticSearchModalProps {
  open: boolean;
  onClose: () => void;
  onSearch: (query: string) => Promise<SemanticSearchResponse>;
  onSelectConversation: (conversationId: string) => void;
}

export function SemanticSearchModal({
  open,
  onClose,
  onSearch,
  onSelectConversation
}: SemanticSearchModalProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SemanticSearchResponse["results"]>([]);
  const [searching, setSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    setError(null);
    setSearching(true);
    try {
      const res = await onSearch(trimmed);
      setResults(res.results);
      setHasSearched(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Semantic search failed");
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-emerald-950/25 backdrop-blur-xs flex items-start justify-center pt-16 p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white border border-[#d4e4da] shadow-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <span className="h-7 w-7 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
              <Sparkles className="h-4 w-4" />
            </span>
            <h2 className="text-base font-semibold text-[#0f291e]">AI Semantic Search</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close semantic search"
            className="rounded-lg p-1.5 text-[#527163] hover:bg-emerald-50 hover:text-emerald-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex items-center gap-2 mb-4">
          <div className="relative flex-1">
            <Search className="h-4 w-4 text-[#749384] absolute left-3 top-2.5" />
            <input
              type="text"
              placeholder="e.g. wifi password shared last week"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="w-full rounded-xl border border-[#cde0d4] bg-[#f9fcfa] pl-9 pr-3 py-2 text-sm text-[#0f291e] placeholder-[#84a192] focus:border-emerald-500 focus:bg-white focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={searching || !query.trim()}
            className="rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 px-4 py-2 text-sm font-medium text-white transition"
          >
            {searching ? "Searching..." : "Search"}
          </button>
        </form>

        {error && (
          <div className="mb-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        <div className="max-h-72 overflow-y-auto space-y-2">
          {hasSearched && results.length === 0 ? (
            <p className="text-xs text-[#698678] text-center py-6">
              No semantic matches found across your conversations.
            </p>
          ) : (
            results.map((hit) => (
              <button
                key={hit.messageId}
                type="button"
                onClick={() => {
                  onSelectConversation(hit.conversationId);
                  onClose();
                }}
                className="w-full text-left rounded-xl border border-[#e0ece4] bg-[#f9fcfa] hover:bg-emerald-50/70 px-3.5 py-2.5 transition"
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-[11px] font-medium text-emerald-700">
                    Relevance {(hit.score * 100).toFixed(0)}%
                  </span>
                  <span className="text-[10px] text-[#6d8b7d]">
                    {new Date(hit.createdAt).toLocaleDateString()}
                  </span>
                </div>
                <p className="text-xs text-[#0f291e] line-clamp-2">{hit.snippet}</p>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
