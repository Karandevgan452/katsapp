import { describe, expect, it } from "vitest";
import { EMBEDDING_DIMENSIONS } from "@katsapp/db-postgres";
import {
  buildCatchupTranscript,
  createConfiguredGatewayAiService,
  MAX_CATCHUP_MESSAGES
} from "../ai.js";
import { extractBearerToken, signAccessToken, verifyAccessToken } from "../jwt.js";
import { buildR2ObjectKey, sanitizeFileName } from "../media.js";
import { buildIceServersConfig, filterVisibleStoryAuthors } from "../stories.js";

const TEST_SECRET = "test-jwt-secret-key-with-at-least-32-characters";

describe("@katsapp/api-gateway unit", () => {
  it("signs and verifies HS256 JWT access tokens and rejects short secrets or bad tokens", async () => {
    const token = await signAccessToken(
      { userId: "123e4567-e89b-12d3-a456-426614174000", phoneOrEmail: "karan@katsapp.dev" },
      TEST_SECRET
    );
    const claims = await verifyAccessToken(token, TEST_SECRET);
    expect(claims).toEqual({
      userId: "123e4567-e89b-12d3-a456-426614174000",
      phoneOrEmail: "karan@katsapp.dev"
    });

    await expect(verifyAccessToken(token, "different-secret-key-with-32-characters!")).rejects.toThrow();
    await expect(signAccessToken(claims, "too-short")).rejects.toThrow("at least 32 characters");
    expect(extractBearerToken(`Bearer ${token}`)).toBe(token);
    expect(extractBearerToken("Basic abc")).toBeNull();
    expect(extractBearerToken(undefined)).toBeNull();
  });

  it("sanitizes filenames and builds scoped R2 object keys", () => {
    expect(sanitizeFileName("../../etc/passwd?.png")).toBe("passwd_.png");
    const key = buildR2ObjectKey("CHAT", "user-123", "my photo!.webp");
    expect(key).toMatch(/^chat\/user-123\/[0-9a-f-]+-my_photo_.webp$/);
  });

  it("caps catchup transcripts at 150 messages and provides deterministic fallback AI service", async () => {
    const msgs = Array.from({ length: 180 }, (_, idx) => ({
      senderName: "Alice",
      body: idx === 0 ? "We decided to deploy with @bob tomorrow" : `Message ${idx}`,
      createdAt: "2026-12-14T10:00:00Z"
    }));

    const transcript = buildCatchupTranscript(msgs);
    expect(transcript.split("\n")).toHaveLength(MAX_CATCHUP_MESSAGES);

    const fallbackAi = createConfiguredGatewayAiService();
    const vec = await fallbackAi.embedQuery("wifi password");
    expect(vec).toHaveLength(EMBEDDING_DIMENSIONS);

    const summary = await fallbackAi.summarizeThread(msgs.slice(0, 3));
    expect(summary.keyDecisions.length).toBeGreaterThanOrEqual(1);
    expect(summary.mentions).toContain("@bob");
  });

  it("filters blocked authors from story visibility and builds ICE server config", () => {
    const visible = filterVisibleStoryAuthors(
      "u-me",
      ["u-friend", "u-blocked", "u-me"],
      new Set(["u-blocked"])
    );
    expect(visible).toEqual(["u-me", "u-friend"]);

    const stunOnly = buildIceServersConfig({});
    expect(stunOnly).toEqual([{ urls: "stun:stun.l.google.com:19302" }]);

    const withTurn = buildIceServersConfig({
      TURN_URL: "turn:turn.example.com:3478",
      TURN_USERNAME: "u1",
      TURN_CREDENTIAL: "p1"
    });
    expect(withTurn).toHaveLength(2);
    expect(withTurn[1]?.urls).toBe("turn:turn.example.com:3478");
  });
});
