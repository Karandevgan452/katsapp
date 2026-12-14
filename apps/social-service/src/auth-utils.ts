import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";

export const OTP_TTL_SECONDS = 300;
export const OTP_MAX_REQUESTS_PER_WINDOW = 3;
export const OTP_MAX_VERIFY_ATTEMPTS = 3;
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export interface OtpSender {
  sendOtp(phoneOrEmail: string, code: string): Promise<void>;
}

export const defaultOtpSender: OtpSender = {
  async sendOtp(phoneOrEmail: string, code: string): Promise<void> {
    if (process.env.NODE_ENV !== "production") {
      console.info(`[social-service] OTP dispatched to ${phoneOrEmail}: ${code}`);
    }
  }
};

export function generateSixDigitOtp(): string {
  return String(randomInt(100_000, 1_000_000));
}

export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function constantTimeEqualsHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "hex");
  const bufB = Buffer.from(b, "hex");
  if (bufA.length !== bufB.length || bufA.length === 0) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Generates an opaque refresh token formatted as `<familyId>.<tokenId>.<secret>`.
 */
export function generateOpaqueRefreshToken(familyId: string = randomUUID()): {
  rawToken: string;
  familyId: string;
  tokenId: string;
  secretHash: string;
} {
  const tokenId = randomUUID();
  const secret = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
  return {
    rawToken: `${familyId}.${tokenId}.${secret}`,
    familyId,
    tokenId,
    secretHash: hashSecret(secret)
  };
}

export function parseOpaqueRefreshToken(rawToken: string): {
  familyId: string;
  tokenId: string;
  secretHash: string;
} | null {
  const parts = rawToken.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [familyId, tokenId, secret] = parts;
  if (!familyId || !tokenId || !secret) {
    return null;
  }
  return {
    familyId,
    tokenId,
    secretHash: hashSecret(secret)
  };
}

/**
 * Returns true if the actor holds ADMIN privileges for group mutations.
 */
export function canManageGroupMembers(actorRole: string | null | undefined): boolean {
  return actorRole === "ADMIN";
}

export function otpRecordKey(phoneOrEmail: string): string {
  return `otp:record:${phoneOrEmail.toLowerCase()}`;
}

export function otpRateLimitKey(phoneOrEmail: string): string {
  return `ratelimit:otp:${phoneOrEmail.toLowerCase()}`;
}

export function refreshTokenKey(tokenId: string): string {
  return `refresh:token:${tokenId}`;
}

export function refreshFamilyRevokedKey(familyId: string): string {
  return `refresh:family:revoked:${familyId}`;
}
