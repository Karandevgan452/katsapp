import type { MessageContentType } from "@katsapp/shared-types";

export const MIN_SUBSTANTIVE_WORDS = 4;

const TRIVIAL_ACKS = new Set([
  "ok",
  "okay",
  "k",
  "kk",
  "thanks",
  "thank you",
  "thx",
  "ty",
  "lol",
  "lmao",
  "haha",
  "hahaha",
  "cool",
  "nice",
  "great",
  "sure",
  "yep",
  "yes",
  "yeah",
  "yup",
  "no",
  "nope",
  "np",
  "gm",
  "gn",
  "done",
  "got it",
  "sounds good",
  "noted"
]);

const EMOJI_OR_PUNCT_ONLY_REGEX =
  /^(?:[\p{Emoji_Presentation}\p{Extended_Pictographic}\p{P}\p{S}\s]|\u200d|\ufe0f)+$/u;

export interface HeuristicDecision {
  shouldProcess: boolean;
  reason: "OK" | "NON_TEXT" | "EMPTY" | "EMOJI_ONLY" | "TRIVIAL_ACK" | "TOO_SHORT";
}

/**
 * Gate 1 Heuristic Filter: skips trivial messages (< 4 words, emoji-only, common acks)
 * to eliminate unnecessary embedding and LLM compute.
 */
export function evaluateHeuristicGate(
  contentType: MessageContentType,
  bodyText: string | null | undefined
): HeuristicDecision {
  if (contentType !== "TEXT") {
    return { shouldProcess: false, reason: "NON_TEXT" };
  }

  const trimmed = bodyText?.trim() ?? "";
  if (trimmed.length === 0) {
    return { shouldProcess: false, reason: "EMPTY" };
  }

  if (EMOJI_OR_PUNCT_ONLY_REGEX.test(trimmed)) {
    return { shouldProcess: false, reason: "EMOJI_ONLY" };
  }

  const normalized = trimmed.toLowerCase().replace(/[.!?]+$/g, "").trim();
  if (TRIVIAL_ACKS.has(normalized)) {
    return { shouldProcess: false, reason: "TRIVIAL_ACK" };
  }

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length < MIN_SUBSTANTIVE_WORDS) {
    return { shouldProcess: false, reason: "TOO_SHORT" };
  }

  return { shouldProcess: true, reason: "OK" };
}

export function buildCompactSnippet(bodyText: string, maxLength = 280): string {
  const collapsed = bodyText.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxLength - 3)}...`;
}
