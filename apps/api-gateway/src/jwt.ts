import { jwtVerify, SignJWT } from "jose";

export interface AccessTokenClaims {
  userId: string;
  phoneOrEmail: string;
}

function getSecretBytes(secret: string): Uint8Array {
  if (secret.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters long");
  }
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(
  claims: AccessTokenClaims,
  secret: string,
  expiresInSeconds = 900
): Promise<string> {
  return new SignJWT({ phoneOrEmail: claims.phoneOrEmail })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.userId)
    .setIssuedAt()
    .setExpirationTime(`${expiresInSeconds}s`)
    .sign(getSecretBytes(secret));
}

export async function verifyAccessToken(
  token: string,
  secret: string
): Promise<AccessTokenClaims> {
  const { payload } = await jwtVerify(token, getSecretBytes(secret), {
    algorithms: ["HS256"]
  });
  if (!payload.sub || typeof payload.phoneOrEmail !== "string") {
    throw new Error("Malformed JWT claims");
  }
  return {
    userId: payload.sub,
    phoneOrEmail: payload.phoneOrEmail
  };
}

export function extractBearerToken(authorizationHeader?: string): string | null {
  if (!authorizationHeader) {
    return null;
  }
  const [scheme, token] = authorizationHeader.split(" ");
  if (scheme !== "Bearer" || !token) {
    return null;
  }
  return token;
}
