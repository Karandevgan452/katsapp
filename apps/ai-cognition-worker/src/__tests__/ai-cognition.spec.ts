import { describe, expect, it } from "vitest";
import { EMBEDDING_DIMENSIONS } from "@katsapp/db-postgres";
import { buildCompactSnippet, evaluateHeuristicGate } from "../heuristic.js";
import { parseExtractionSafely, validateEmbeddingDimensions } from "../providers.js";

describe("@katsapp/ai-cognition-worker unit", () => {
  it("skips trivial acks, emoji-only, short messages, and non-text frames in Gate 1", () => {
    expect(evaluateHeuristicGate("TEXT", "ok")).toEqual({
      shouldProcess: false,
      reason: "TRIVIAL_ACK"
    });
    expect(evaluateHeuristicGate("TEXT", "Thanks!")).toEqual({
      shouldProcess: false,
      reason: "TRIVIAL_ACK"
    });
    expect(evaluateHeuristicGate("TEXT", "👍👍🔥")).toEqual({
      shouldProcess: false,
      reason: "EMOJI_ONLY"
    });
    expect(evaluateHeuristicGate("TEXT", "See you soon")).toEqual({
      shouldProcess: false,
      reason: "TOO_SHORT"
    });
    expect(evaluateHeuristicGate("IMAGE", "Check this photo out right now")).toEqual({
      shouldProcess: false,
      reason: "NON_TEXT"
    });
    expect(
      evaluateHeuristicGate("TEXT", "Let's finalize the deployment tomorrow at 4 PM IST")
    ).toEqual({
      shouldProcess: true,
      reason: "OK"
    });
  });

  it("validates 768-dim vectors and safely falls back on malformed LLM extraction", () => {
    const validVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0.1);
    expect(validateEmbeddingDimensions(validVec)).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(() => validateEmbeddingDimensions([0.1, 0.2])).toThrow(
      "Expected 768-dimensional embedding"
    );

    expect(
      parseExtractionSafely({
        intent: "EVENT",
        actions: [{ type: "CALENDAR_EVENT", title: "Deployment sync" }]
      })
    ).toEqual({
      intent: "EVENT",
      actions: [{ type: "CALENDAR_EVENT", title: "Deployment sync" }]
    });

    // Malformed LLM output does not throw
    expect(parseExtractionSafely({ intent: "UNKNOWN_ENUM", actions: "bad" })).toEqual({
      intent: null,
      actions: []
    });
  });

  it("collapses whitespace and truncates compact snippets", () => {
    const snippet = buildCompactSnippet("  Hello   world \n\n  from   katsapp  ");
    expect(snippet).toBe("Hello world from katsapp");
  });
});
