import { describe, expect, it } from "vitest";
import {
  canManageGroupMembers,
  constantTimeEqualsHex,
  generateOpaqueRefreshToken,
  generateSixDigitOtp,
  hashSecret,
  parseOpaqueRefreshToken
} from "../auth-utils.js";

describe("@katsapp/social-service unit", () => {
  it("generates 6-digit OTPs and hashes consistently with constant-time comparison", () => {
    const otp = generateSixDigitOtp();
    expect(otp).toMatch(/^\d{6}$/);

    const h1 = hashSecret(otp);
    const h2 = hashSecret(otp);
    const hWrong = hashSecret("000000");

    expect(constantTimeEqualsHex(h1, h2)).toBe(true);
    if (otp !== "000000") {
      expect(constantTimeEqualsHex(h1, hWrong)).toBe(false);
    }
    expect(constantTimeEqualsHex("abcd", "ab")).toBe(false);
  });

  it("generates and parses opaque refresh tokens preserving familyId", () => {
    const t1 = generateOpaqueRefreshToken();
    const parsed1 = parseOpaqueRefreshToken(t1.rawToken);
    expect(parsed1).toEqual({
      familyId: t1.familyId,
      tokenId: t1.tokenId,
      secretHash: t1.secretHash
    });

    const t2 = generateOpaqueRefreshToken(t1.familyId);
    expect(t2.familyId).toBe(t1.familyId);
    expect(t2.tokenId).not.toBe(t1.tokenId);
    expect(parseOpaqueRefreshToken("malformed")).toBeNull();
  });

  it("enforces ADMIN RBAC check for group mutations", () => {
    expect(canManageGroupMembers("ADMIN")).toBe(true);
    expect(canManageGroupMembers("MEMBER")).toBe(false);
    expect(canManageGroupMembers(null)).toBe(false);
    expect(canManageGroupMembers(undefined)).toBe(false);
  });
});
