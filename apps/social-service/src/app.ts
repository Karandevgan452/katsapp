import Fastify, { type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { z } from "zod";
import { type PrismaClient } from "@katsapp/db-postgres";
import { cacheConversationMembers, invalidateConversationMembers } from "@katsapp/event-bus";
import {
  CreateDirectChatSchema,
  CreateGroupChatSchema,
  OtpRequestSchema,
  OtpVerifySchema,
  UpdateGroupMemberSchema,
  UuidSchema,
  UuidV7Schema
} from "@katsapp/shared-types";
import {
  canManageGroupMembers,
  constantTimeEqualsHex,
  defaultOtpSender,
  generateOpaqueRefreshToken,
  generateSixDigitOtp,
  hashSecret,
  OTP_MAX_REQUESTS_PER_WINDOW,
  OTP_MAX_VERIFY_ATTEMPTS,
  OTP_TTL_SECONDS,
  type OtpSender,
  otpRateLimitKey,
  otpRecordKey,
  parseOpaqueRefreshToken,
  REFRESH_TOKEN_TTL_SECONDS,
  refreshFamilyRevokedKey,
  refreshTokenKey
} from "./auth-utils.js";

export interface SocialServiceDeps {
  prisma: PrismaClient;
  redis: Redis;
  otpSender?: OtpSender;
}

interface StoredOtpRecord {
  hash: string;
  attempts: number;
}

interface StoredRefreshRecord {
  userId: string;
  familyId: string;
  secretHash: string;
  used: boolean;
}

const UpdateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(100).optional(),
  bio: z.string().trim().max(255).nullable().optional(),
  avatarR2Key: z.string().max(255).nullable().optional(),
  preferredLocale: z.string().max(10).optional(),
  aiFeaturesEnabled: z.boolean().optional()
});

const UpsertContactSchema = z.object({
  ownerId: UuidSchema,
  contactUserId: UuidSchema,
  savedName: z.string().trim().min(1).max(100).optional()
});

const OwnerBodySchema = z.object({
  ownerId: UuidSchema
});

const RefreshBodySchema = z.object({
  refreshToken: z.string().min(10)
});

const DirectChatBodySchema = CreateDirectChatSchema.extend({
  userId: UuidSchema
});

const GroupChatBodySchema = CreateGroupChatSchema.extend({
  creatorId: UuidSchema
});

const AddGroupMemberBodySchema = UpdateGroupMemberSchema.extend({
  actorUserId: UuidSchema
});

const MarkReadBodySchema = z.object({
  userId: UuidSchema,
  lastReadMessageId: UuidV7Schema
});

export function buildSocialServiceApp(deps: SocialServiceDeps): FastifyInstance {
  const app = Fastify({ logger: false });
  const otpSender = deps.otpSender ?? defaultOtpSender;

  app.get("/healthz", async (_request, reply) => {
    try {
      await deps.prisma.$queryRaw`SELECT 1`;
      await deps.redis.ping();
      return { status: "ok", service: "social-service" };
    } catch (error) {
      return reply.code(503).send({
        status: "degraded",
        error: error instanceof Error ? error.message : "Dependency check failed"
      });
    }
  });

  // 1. OTP Request (3 attempts / 5m window)
  app.post("/internal/auth/otp/request", async (request, reply) => {
    const parsed = OtpRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const { phoneOrEmail } = parsed.data;
    const rlKey = otpRateLimitKey(phoneOrEmail);
    const count = await deps.redis.incr(rlKey);
    if (count === 1) {
      await deps.redis.expire(rlKey, OTP_TTL_SECONDS);
    }
    if (count > OTP_MAX_REQUESTS_PER_WINDOW) {
      return reply.code(429).send({
        error: "OTP_RATE_LIMITED",
        message: "Too many OTP requests. Please wait 5 minutes."
      });
    }

    const code = generateSixDigitOtp();
    const record: StoredOtpRecord = { hash: hashSecret(code), attempts: 0 };
    await deps.redis.set(
      otpRecordKey(phoneOrEmail),
      JSON.stringify(record),
      "EX",
      OTP_TTL_SECONDS
    );
    await otpSender.sendOtp(phoneOrEmail, code);

    return reply.code(200).send({ sent: true, expiresInSeconds: OTP_TTL_SECONDS });
  });

  // 2. OTP Verify -> User Upsert + Refresh Token Family Issuance
  app.post("/internal/auth/otp/verify", async (request, reply) => {
    const parsed = OtpVerifySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const { phoneOrEmail, otp, displayName } = parsed.data;
    const key = otpRecordKey(phoneOrEmail);
    const raw = await deps.redis.get(key);
    if (!raw) {
      return reply.code(401).send({ error: "OTP_INVALID_OR_EXPIRED" });
    }

    const record = JSON.parse(raw) as StoredOtpRecord;
    const expectedHash = hashSecret(otp);
    if (!constantTimeEqualsHex(record.hash, expectedHash)) {
      record.attempts += 1;
      if (record.attempts >= OTP_MAX_VERIFY_ATTEMPTS) {
        await deps.redis.del(key);
      } else {
        const ttl = await deps.redis.ttl(key);
        await deps.redis.set(key, JSON.stringify(record), "EX", Math.max(ttl, 1));
      }
      return reply.code(401).send({ error: "OTP_INVALID_OR_EXPIRED" });
    }

    await deps.redis.del(key);

    const fallbackName = phoneOrEmail.includes("@")
      ? (phoneOrEmail.split("@")[0] ?? "Katsapp User").slice(0, 100)
      : phoneOrEmail;

    const user = await deps.prisma.user.upsert({
      where: { phoneOrEmail },
      update: {
        lastSeenAt: new Date(),
        ...(displayName ? { displayName } : {})
      },
      create: {
        phoneOrEmail,
        displayName: displayName ?? fallbackName
      }
    });

    const tokenInfo = generateOpaqueRefreshToken();
    const refreshRecord: StoredRefreshRecord = {
      userId: user.id,
      familyId: tokenInfo.familyId,
      secretHash: tokenInfo.secretHash,
      used: false
    };
    await deps.redis.set(
      refreshTokenKey(tokenInfo.tokenId),
      JSON.stringify(refreshRecord),
      "EX",
      REFRESH_TOKEN_TTL_SECONDS
    );

    return reply.code(200).send({
      user,
      refreshToken: tokenInfo.rawToken
    });
  });

  // 3. Refresh Token Rotation with Replay Attack Detection
  app.post("/internal/auth/refresh", async (request, reply) => {
    const parsed = RefreshBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }
    const parsedToken = parseOpaqueRefreshToken(parsed.data.refreshToken);
    if (!parsedToken) {
      return reply.code(401).send({ error: "INVALID_REFRESH_TOKEN" });
    }

    const revoked = await deps.redis.get(refreshFamilyRevokedKey(parsedToken.familyId));
    if (revoked === "1") {
      return reply.code(401).send({ error: "REFRESH_TOKEN_REUSE_DETECTED" });
    }

    const key = refreshTokenKey(parsedToken.tokenId);
    const raw = await deps.redis.get(key);
    if (!raw) {
      return reply.code(401).send({ error: "INVALID_REFRESH_TOKEN" });
    }

    const record = JSON.parse(raw) as StoredRefreshRecord;
    if (!constantTimeEqualsHex(record.secretHash, parsedToken.secretHash)) {
      return reply.code(401).send({ error: "INVALID_REFRESH_TOKEN" });
    }

    if (record.used) {
      // Replay detected: revoke the entire token family immediately
      await deps.redis.set(
        refreshFamilyRevokedKey(record.familyId),
        "1",
        "EX",
        REFRESH_TOKEN_TTL_SECONDS
      );
      await deps.redis.del(key);
      return reply.code(401).send({ error: "REFRESH_TOKEN_REUSE_DETECTED" });
    }

    // Mark current token used while keeping its record for replay detection
    const remainingTtl = await deps.redis.ttl(key);
    record.used = true;
    await deps.redis.set(key, JSON.stringify(record), "EX", Math.max(remainingTtl, 60));

    const user = await deps.prisma.user.findUnique({ where: { id: record.userId } });
    if (!user) {
      return reply.code(401).send({ error: "USER_NOT_FOUND" });
    }

    const nextToken = generateOpaqueRefreshToken(record.familyId);
    const nextRecord: StoredRefreshRecord = {
      userId: user.id,
      familyId: nextToken.familyId,
      secretHash: nextToken.secretHash,
      used: false
    };
    await deps.redis.set(
      refreshTokenKey(nextToken.tokenId),
      JSON.stringify(nextRecord),
      "EX",
      REFRESH_TOKEN_TTL_SECONDS
    );

    return reply.code(200).send({
      user,
      refreshToken: nextToken.rawToken
    });
  });

  // 4. Logout / Revoke Token Family
  app.post("/internal/auth/logout", async (request, reply) => {
    const parsed = RefreshBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(200).send({ loggedOut: true });
    }
    const parsedToken = parseOpaqueRefreshToken(parsed.data.refreshToken);
    if (parsedToken) {
      await deps.redis.set(
        refreshFamilyRevokedKey(parsedToken.familyId),
        "1",
        "EX",
        REFRESH_TOKEN_TTL_SECONDS
      );
      await deps.redis.del(refreshTokenKey(parsedToken.tokenId));
    }
    return reply.code(200).send({ loggedOut: true });
  });

  // 5. User Profiles & Lookup
  app.get("/internal/users/lookup", async (request, reply) => {
    const { phoneOrEmail } = request.query as { phoneOrEmail?: string };
    if (!phoneOrEmail || phoneOrEmail.trim().length < 3) {
      return reply.code(400).send({ error: "INVALID_QUERY" });
    }
    const user = await deps.prisma.user.findUnique({
      where: { phoneOrEmail: phoneOrEmail.trim() },
      select: {
        id: true,
        phoneOrEmail: true,
        displayName: true,
        avatarR2Key: true,
        bio: true,
        preferredLocale: true,
        aiFeaturesEnabled: true
      }
    });
    if (!user) {
      return reply.code(404).send({ error: "USER_NOT_FOUND" });
    }
    return { user };
  });

  app.get("/internal/users/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UuidSchema.safeParse(id).success) {
      return reply.code(400).send({ error: "INVALID_USER_ID" });
    }
    const user = await deps.prisma.user.findUnique({ where: { id } });
    if (!user) {
      return reply.code(404).send({ error: "USER_NOT_FOUND" });
    }
    return { user };
  });

  app.patch("/internal/users/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!UuidSchema.safeParse(id).success) {
      return reply.code(400).send({ error: "INVALID_USER_ID" });
    }
    const parsed = UpdateProfileSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const user = await deps.prisma.user.update({
      where: { id },
      data: parsed.data
    });
    return { user };
  });

  // 6. Contacts & Blocklists
  app.get("/internal/contacts", async (request, reply) => {
    const { ownerId } = request.query as { ownerId?: string };
    if (!ownerId || !UuidSchema.safeParse(ownerId).success) {
      return reply.code(400).send({ error: "INVALID_OWNER_ID" });
    }
    const contacts = await deps.prisma.userContact.findMany({
      where: { ownerId },
      include: { contactUser: true }
    });
    return { contacts };
  });

  app.put("/internal/contacts", async (request, reply) => {
    const parsed = UpsertContactSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const { ownerId, contactUserId, savedName } = parsed.data;
    if (ownerId === contactUserId) {
      return reply.code(400).send({ error: "CANNOT_ADD_SELF" });
    }
    const contact = await deps.prisma.userContact.upsert({
      where: { ownerId_contactUserId: { ownerId, contactUserId } },
      update: { ...(savedName !== undefined ? { savedName } : {}) },
      create: { ownerId, contactUserId, ...(savedName !== undefined ? { savedName } : {}) }
    });
    return { contact };
  });

  app.post("/internal/contacts/:contactUserId/block", async (request, reply) => {
    const { contactUserId } = request.params as { contactUserId: string };
    const parsed = OwnerBodySchema.safeParse(request.body);
    if (!parsed.success || !UuidSchema.safeParse(contactUserId).success) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }
    const contact = await deps.prisma.userContact.upsert({
      where: { ownerId_contactUserId: { ownerId: parsed.data.ownerId, contactUserId } },
      update: { isBlocked: true },
      create: { ownerId: parsed.data.ownerId, contactUserId, isBlocked: true }
    });
    return { contact };
  });

  app.delete("/internal/contacts/:contactUserId/block", async (request, reply) => {
    const { contactUserId } = request.params as { contactUserId: string };
    const parsed = OwnerBodySchema.safeParse(request.body);
    if (!parsed.success || !UuidSchema.safeParse(contactUserId).success) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }
    const contact = await deps.prisma.userContact.upsert({
      where: { ownerId_contactUserId: { ownerId: parsed.data.ownerId, contactUserId } },
      update: { isBlocked: false },
      create: { ownerId: parsed.data.ownerId, contactUserId, isBlocked: false }
    });
    return { contact };
  });

  // 7. Conversations: Idempotent 1:1 Direct Chat Creation
  app.post("/internal/conversations/direct", async (request, reply) => {
    const parsed = DirectChatBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const { userId, targetUserId } = parsed.data;
    if (userId === targetUserId) {
      return reply.code(400).send({ error: "CANNOT_CHAT_WITH_SELF" });
    }

    const blockedRelation = await deps.prisma.userContact.findFirst({
      where: {
        isBlocked: true,
        OR: [
          { ownerId: userId, contactUserId: targetUserId },
          { ownerId: targetUserId, contactUserId: userId }
        ]
      }
    });
    if (blockedRelation) {
      return reply.code(403).send({ error: "USER_BLOCKED" });
    }

    const existing = await deps.prisma.conversation.findFirst({
      where: {
        type: "DIRECT",
        AND: [
          { participants: { some: { userId } } },
          { participants: { some: { userId: targetUserId } } }
        ]
      },
      include: { participants: true }
    });

    if (existing) {
      await cacheConversationMembers(
        deps.redis,
        existing.id,
        existing.participants.map((p) => p.userId)
      );
      return reply.code(200).send({ conversation: existing, created: false });
    }

    const conversation = await deps.prisma.conversation.create({
      data: {
        type: "DIRECT",
        participants: {
          create: [
            { userId, role: "MEMBER" },
            { userId: targetUserId, role: "MEMBER" }
          ]
        }
      },
      include: { participants: true }
    });

    await cacheConversationMembers(deps.redis, conversation.id, [userId, targetUserId]);
    return reply.code(201).send({ conversation, created: true });
  });

  // 8. Group Creation (Creator = ADMIN)
  app.post("/internal/conversations/group", async (request, reply) => {
    const parsed = GroupChatBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const { creatorId, title, memberIds, avatarR2Key } = parsed.data;
    const uniqueOtherIds = Array.from(new Set(memberIds)).filter((id) => id !== creatorId);

    const conversation = await deps.prisma.conversation.create({
      data: {
        type: "GROUP",
        title,
        ...(avatarR2Key ? { avatarR2Key } : {}),
        participants: {
          create: [
            { userId: creatorId, role: "ADMIN" },
            ...uniqueOtherIds.map((memberId) => ({ userId: memberId, role: "MEMBER" }))
          ]
        }
      },
      include: { participants: true }
    });

    await cacheConversationMembers(
      deps.redis,
      conversation.id,
      conversation.participants.map((p) => p.userId)
    );
    return reply.code(201).send({ conversation });
  });

  // 9. List Conversations for User
  app.get("/internal/conversations", async (request, reply) => {
    const { userId } = request.query as { userId?: string };
    if (!userId || !UuidSchema.safeParse(userId).success) {
      return reply.code(400).send({ error: "INVALID_USER_ID" });
    }
    const conversations = await deps.prisma.conversation.findMany({
      where: { participants: { some: { userId } } },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true,
                displayName: true,
                phoneOrEmail: true,
                avatarR2Key: true
              }
            }
          }
        }
      },
      orderBy: { lastMessageAt: "desc" }
    });
    return { conversations };
  });

  // 10. Group Member Management (ADMIN RBAC + Cache Invalidation)
  app.post("/internal/conversations/:id/members", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = AddGroupMemberBodySchema.safeParse(request.body);
    if (!parsed.success || !UuidSchema.safeParse(id).success) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }
    const { actorUserId, userId, role } = parsed.data;

    const conversation = await deps.prisma.conversation.findUnique({ where: { id } });
    if (!conversation || conversation.type !== "GROUP") {
      return reply.code(404).send({ error: "GROUP_NOT_FOUND" });
    }

    const actor = await deps.prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: actorUserId } }
    });
    if (!canManageGroupMembers(actor?.role)) {
      return reply.code(403).send({ error: "FORBIDDEN_ADMIN_REQUIRED" });
    }

    const participant = await deps.prisma.conversationParticipant.upsert({
      where: { conversationId_userId: { conversationId: id, userId } },
      update: { role: role ?? "MEMBER" },
      create: { conversationId: id, userId, role: role ?? "MEMBER" }
    });

    await invalidateConversationMembers(deps.redis, id);
    return reply.code(200).send({ participant });
  });

  app.delete("/internal/conversations/:id/members/:targetUserId", async (request, reply) => {
    const { id, targetUserId } = request.params as { id: string; targetUserId: string };
    const actorUserId =
      (request.body as { actorUserId?: string } | undefined)?.actorUserId ??
      (request.query as { actorUserId?: string } | undefined)?.actorUserId;

    if (
      !UuidSchema.safeParse(id).success ||
      !UuidSchema.safeParse(targetUserId).success ||
      !actorUserId ||
      !UuidSchema.safeParse(actorUserId).success
    ) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }

    const actor = await deps.prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId: id, userId: actorUserId } }
    });
    if (!canManageGroupMembers(actor?.role)) {
      return reply.code(403).send({ error: "FORBIDDEN_ADMIN_REQUIRED" });
    }

    await deps.prisma.conversationParticipant.deleteMany({
      where: { conversationId: id, userId: targetUserId }
    });
    await invalidateConversationMembers(deps.redis, id);
    return reply.code(200).send({ removed: true });
  });

  // 11. Conversation Access & Block Check
  app.get("/internal/conversations/:id/access", async (request, reply) => {
    const { id } = request.params as { id: string };
    const { userId } = request.query as { userId?: string };
    if (!UuidSchema.safeParse(id).success || !userId || !UuidSchema.safeParse(userId).success) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }

    const conversation = await deps.prisma.conversation.findUnique({
      where: { id },
      include: { participants: true }
    });
    if (!conversation) {
      return reply.code(404).send({ error: "CONVERSATION_NOT_FOUND" });
    }

    const memberIds = conversation.participants.map((p) => p.userId);
    const isMember = memberIds.includes(userId);
    if (!isMember) {
      return { isMember: false, isBlocked: false, memberIds };
    }

    let isBlocked = false;
    if (conversation.type === "DIRECT") {
      const otherId = memberIds.find((m) => m !== userId);
      if (otherId) {
        const block = await deps.prisma.userContact.findFirst({
          where: {
            isBlocked: true,
            OR: [
              { ownerId: userId, contactUserId: otherId },
              { ownerId: otherId, contactUserId: userId }
            ]
          }
        });
        isBlocked = Boolean(block);
      }
    }

    await cacheConversationMembers(deps.redis, id, memberIds);
    return { isMember, isBlocked, memberIds };
  });

  // 12. Unread Pointer & Mute Updates
  app.patch("/internal/conversations/:id/mute", async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = request.body as { userId?: string; isMuted?: boolean } | undefined;
    if (
      !UuidSchema.safeParse(id).success ||
      !body?.userId ||
      !UuidSchema.safeParse(body.userId).success ||
      typeof body.isMuted !== "boolean"
    ) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }
    const participant = await deps.prisma.conversationParticipant.update({
      where: { conversationId_userId: { conversationId: id, userId: body.userId } },
      data: { isMuted: body.isMuted }
    });
    return { participant };
  });

  app.post("/internal/conversations/:id/read", async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = MarkReadBodySchema.safeParse(request.body);
    if (!parsed.success || !UuidSchema.safeParse(id).success) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }
    const updated = await deps.prisma.conversationParticipant.update({
      where: {
        conversationId_userId: { conversationId: id, userId: parsed.data.userId }
      },
      data: {
        lastReadMessageId: parsed.data.lastReadMessageId,
        lastReadAt: new Date()
      }
    });
    return { participant: updated };
  });

  return app;
}
