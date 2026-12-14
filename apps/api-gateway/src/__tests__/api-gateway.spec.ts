import { describe, expect, it } from "vitest";
import { extractBearerToken, signAccessToken, verifyAccessToken } from "../jwt.js";
import { buildR2ObjectKey, sanitizeFileName } from "../media.js";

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
});
