import { jwtVerify } from "jose";
import type { PrismaClient } from "@katsapp/db-postgres";
import { cacheConversationMembers, getCachedConversationMembers } from "@katsapp/event-bus";
import type { Redis } from "ioredis";

export interface SocketUserClaims {
  userId: string;
  phoneOrEmail: string;
}

export function extractSocketToken(
  authToken?: unknown,
  authorizationHeader?: unknown
): string | null {
  if (typeof authToken === "string" && authToken.trim().length > 0) {
    return authToken.replace(/^Bearer\s+/i, "").trim();
  }
  if (typeof authorizationHeader === "string" && authorizationHeader.startsWith("Bearer ")) {
    const token = authorizationHeader.slice(7).trim();
    return token.length > 0 ? token : null;
  }
  return null;
}

export async function verifySocketJwt(
  token: string,
  secret: string
): Promise<SocketUserClaims> {
  if (secret.length < 32) {
    throw new Error("JWT_SECRET must be at least 32 characters");
  }
  const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
    algorithms: ["HS256"]
  });
  if (!payload.sub || typeof payload.phoneOrEmail !== "string") {
    throw new Error("Malformed socket JWT claims");
  }
  return {
    userId: payload.sub,
    phoneOrEmail: payload.phoneOrEmail
  };
}

export function unwrapWsPayload(input: unknown): unknown {
  if (
    input &&
    typeof input === "object" &&
    "payload" in input &&
    (input as { payload?: unknown }).payload !== undefined
  ) {
    return (input as { payload: unknown }).payload;
  }
  return input;
}

export interface ConversationAccessResult {
  allowed: boolean;
  reason?: "NOT_MEMBER" | "USER_BLOCKED";
}

export interface ConversationAccessResolver {
  getUserConversationIds(userId: string): Promise<string[]>;
  checkAccess(userId: string, conversationId: string): Promise<ConversationAccessResult>;
}

export function createPostgresAccessResolver(
  prisma: PrismaClient,
  redis: Redis
): ConversationAccessResolver {
  return {
    async getUserConversationIds(userId: string): Promise<string[]> {
      const rows = await prisma.conversationParticipant.findMany({
        where: { userId },
        select: { conversationId: true }
      });
      return rows.map((r) => r.conversationId);
    },

    async checkAccess(userId: string, conversationId: string): Promise<ConversationAccessResult> {
      let memberIds = await getCachedConversationMembers(redis, conversationId);
      let conversationType: string | null = null;

      if (memberIds.length === 0) {
        const conv = await prisma.conversation.findUnique({
          where: { id: conversationId },
          include: { participants: { select: { userId: true } } }
        });
        if (!conv) {
          return { allowed: false, reason: "NOT_MEMBER" };
        }
        conversationType = conv.type;
        memberIds = conv.participants.map((p) => p.userId);
        await cacheConversationMembers(redis, conversationId, memberIds);
      }

      if (!memberIds.includes(userId)) {
        return { allowed: false, reason: "NOT_MEMBER" };
      }

      // Enforce blocklist on 1:1 chats (or check if any 2-member direct chat has a block)
      if (memberIds.length === 2) {
        if (!conversationType) {
          const conv = await prisma.conversation.findUnique({
            where: { id: conversationId },
            select: { type: true }
          });
          conversationType = conv?.type ?? null;
        }
        if (conversationType === "DIRECT") {
          const otherId = memberIds.find((id) => id !== userId);
          if (otherId) {
            const block = await prisma.userContact.findFirst({
              where: {
                isBlocked: true,
                OR: [
                  { ownerId: userId, contactUserId: otherId },
                  { ownerId: otherId, contactUserId: userId }
                ]
              }
            });
            if (block) {
              return { allowed: false, reason: "USER_BLOCKED" };
            }
          }
        }
      }

      return { allowed: true };
    }
  };
}
