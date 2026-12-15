import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import type { Redis } from "ioredis";
import type { Collection, Db } from "mongodb";
import { ObjectId } from "mongodb";
import {
  createStory,
  findVisibleStories,
  type MessageDocument,
  MONGO_COLLECTIONS,
  recordStoryView,
  type StoryDocument
} from "@katsapp/db-mongo";
import { type PrismaClient, searchSemanticEmbeddings } from "@katsapp/db-postgres";
import { z } from "zod";
import {
  CreateDirectChatSchema,
  CreateGroupChatSchema,
  CreateStoryRequestSchema,
  OtpRequestSchema,
  OtpVerifySchema,
  PresignMediaRequestSchema,
  SemanticSearchRequestSchema,
  SyncDeltaQuerySchema,
  UpdateGroupMemberSchema,
  UuidSchema
} from "@katsapp/shared-types";
import {
  createConfiguredGatewayAiService,
  type GatewayAiService,
  MAX_CATCHUP_MESSAGES
} from "./ai.js";
import { type AccessTokenClaims, extractBearerToken, signAccessToken, verifyAccessToken } from "./jwt.js";
import { buildR2ObjectKey, PRESIGN_EXPIRY_SECONDS, type R2Presigner } from "./media.js";
import type { SocialServiceClient } from "./social-client.js";
import { buildIceServersConfig, resolveStoryVisibleUserIds } from "./stories.js";

export const REFRESH_COOKIE_NAME = "katsapp_refresh";

export interface ApiGatewayDeps {
  prisma: PrismaClient;
  mongoDb: Db;
  messagesCol: Collection<MessageDocument>;
  storiesCol?: Collection<StoryDocument>;
  redis: Redis;
  socialClient: SocialServiceClient;
  r2Presigner: R2Presigner;
  aiService?: GatewayAiService;
  jwtSecret: string;
  corsOrigin?: string | boolean;
  isProduction?: boolean;
}

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AccessTokenClaims;
  }
}

export function buildApiGatewayApp(deps: ApiGatewayDeps): FastifyInstance {
  const app = Fastify({ logger: false });
  const isProd = deps.isProduction ?? process.env.NODE_ENV === "production";
  const aiService = deps.aiService ?? createConfiguredGatewayAiService();
  const storiesCol =
    deps.storiesCol ?? deps.mongoDb.collection<StoryDocument>(MONGO_COLLECTIONS.STORIES);

  app.register(cookie);
  app.register(cors, {
    origin: deps.corsOrigin ?? true,
    credentials: true
  });

  const requireAuth = async (request: FastifyRequest, reply: FastifyReply) => {
    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      return reply.code(401).send({ error: "UNAUTHORIZED" });
    }
    try {
      request.authUser = await verifyAccessToken(token, deps.jwtSecret);
    } catch {
      return reply.code(401).send({ error: "UNAUTHORIZED" });
    }
  };

  const setRefreshCookie = (reply: FastifyReply, refreshToken: string) => {
    reply.setCookie(REFRESH_COOKIE_NAME, refreshToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: isProd,
      path: "/v1/auth",
      maxAge: 30 * 24 * 60 * 60
    });
  };

  app.get("/healthz", async (_request, reply) => {
    try {
      await deps.prisma.$queryRaw`SELECT 1`;
      await deps.mongoDb.command({ ping: 1 });
      await deps.redis.ping();
      return { status: "ok", service: "api-gateway" };
    } catch (error) {
      return reply.code(503).send({
        status: "degraded",
        error: error instanceof Error ? error.message : "Dependency check failed"
      });
    }
  });

  // 1. Auth Endpoints
  app.post("/v1/auth/otp/request", async (request, reply) => {
    const parsed = OtpRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const res = await deps.socialClient.forward("POST", "/internal/auth/otp/request", parsed.data);
    return reply.code(res.status).send(res.body);
  });

  app.post("/v1/auth/otp/verify", async (request, reply) => {
    const parsed = OtpVerifySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const res = await deps.socialClient.forward("POST", "/internal/auth/otp/verify", parsed.data);
    if (res.status !== 200) {
      return reply.code(res.status).send(res.body);
    }

    const data = res.body as {
      user: { id: string; phoneOrEmail: string } & Record<string, unknown>;
      refreshToken: string;
    };
    const accessToken = await signAccessToken(
      { userId: data.user.id, phoneOrEmail: data.user.phoneOrEmail },
      deps.jwtSecret
    );
    setRefreshCookie(reply, data.refreshToken);
    return reply.code(200).send({ accessToken, user: data.user });
  });

  app.post("/v1/auth/refresh", async (request, reply) => {
    const refreshToken = request.cookies[REFRESH_COOKIE_NAME];
    if (!refreshToken) {
      return reply.code(401).send({ error: "MISSING_REFRESH_COOKIE" });
    }
    const res = await deps.socialClient.forward("POST", "/internal/auth/refresh", {
      refreshToken
    });
    if (res.status !== 200) {
      reply.clearCookie(REFRESH_COOKIE_NAME, { path: "/v1/auth" });
      return reply.code(res.status).send(res.body);
    }

    const data = res.body as {
      user: { id: string; phoneOrEmail: string } & Record<string, unknown>;
      refreshToken: string;
    };
    const accessToken = await signAccessToken(
      { userId: data.user.id, phoneOrEmail: data.user.phoneOrEmail },
      deps.jwtSecret
    );
    setRefreshCookie(reply, data.refreshToken);
    return reply.code(200).send({ accessToken, user: data.user });
  });

  app.post("/v1/auth/logout", async (request, reply) => {
    const refreshToken = request.cookies[REFRESH_COOKIE_NAME];
    if (refreshToken) {
      await deps.socialClient.forward("POST", "/internal/auth/logout", { refreshToken });
    }
    reply.clearCookie(REFRESH_COOKIE_NAME, { path: "/v1/auth" });
    return reply.code(200).send({ loggedOut: true });
  });

  // 2. Profile, Lookup, Contacts & Conversations (Authenticated via JWT -> social-service)
  app.get("/v1/users/lookup", { preHandler: requireAuth }, async (request, reply) => {
    const { phoneOrEmail } = request.query as { phoneOrEmail?: string };
    const res = await deps.socialClient.forward(
      "GET",
      `/internal/users/lookup?phoneOrEmail=${encodeURIComponent(phoneOrEmail ?? "")}`
    );
    return reply.code(res.status).send(res.body);
  });

  app.get("/v1/users/me", { preHandler: requireAuth }, async (request, reply) => {
    const res = await deps.socialClient.forward(
      "GET",
      `/internal/users/${request.authUser!.userId}`
    );
    return reply.code(res.status).send(res.body);
  });

  app.patch("/v1/users/me", { preHandler: requireAuth }, async (request, reply) => {
    const res = await deps.socialClient.forward(
      "PATCH",
      `/internal/users/${request.authUser!.userId}`,
      request.body
    );
    return reply.code(res.status).send(res.body);
  });

  app.get("/v1/contacts", { preHandler: requireAuth }, async (request, reply) => {
    const res = await deps.socialClient.forward(
      "GET",
      `/internal/contacts?ownerId=${encodeURIComponent(request.authUser!.userId)}`
    );
    return reply.code(res.status).send(res.body);
  });

  app.put("/v1/contacts", { preHandler: requireAuth }, async (request, reply) => {
    const body = typeof request.body === "object" && request.body !== null ? request.body : {};
    const res = await deps.socialClient.forward("PUT", "/internal/contacts", {
      ...body,
      ownerId: request.authUser!.userId
    });
    return reply.code(res.status).send(res.body);
  });

  app.post(
    "/v1/contacts/:contactUserId/block",
    { preHandler: requireAuth },
    async (request, reply) => {
      const { contactUserId } = request.params as { contactUserId: string };
      const res = await deps.socialClient.forward(
        "POST",
        `/internal/contacts/${encodeURIComponent(contactUserId)}/block`,
        { ownerId: request.authUser!.userId }
      );
      return reply.code(res.status).send(res.body);
    }
  );

  app.delete(
    "/v1/contacts/:contactUserId/block",
    { preHandler: requireAuth },
    async (request, reply) => {
      const { contactUserId } = request.params as { contactUserId: string };
      const res = await deps.socialClient.forward(
        "DELETE",
        `/internal/contacts/${encodeURIComponent(contactUserId)}/block`,
        { ownerId: request.authUser!.userId }
      );
      return reply.code(res.status).send(res.body);
    }
  );

  app.get("/v1/conversations", { preHandler: requireAuth }, async (request, reply) => {
    const res = await deps.socialClient.forward(
      "GET",
      `/internal/conversations?userId=${encodeURIComponent(request.authUser!.userId)}`
    );
    return reply.code(res.status).send(res.body);
  });

  app.post("/v1/conversations/direct", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = CreateDirectChatSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const res = await deps.socialClient.forward("POST", "/internal/conversations/direct", {
      userId: request.authUser!.userId,
      targetUserId: parsed.data.targetUserId
    });
    return reply.code(res.status).send(res.body);
  });

  app.post("/v1/conversations/group", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = CreateGroupChatSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }
    const res = await deps.socialClient.forward("POST", "/internal/conversations/group", {
      ...parsed.data,
      creatorId: request.authUser!.userId
    });
    return reply.code(res.status).send(res.body);
  });

  app.post("/v1/conversations/:id/members", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = UpdateGroupMemberSchema.safeParse(request.body);
    if (!parsed.success || !UuidSchema.safeParse(id).success) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }
    const res = await deps.socialClient.forward(
      "POST",
      `/internal/conversations/${id}/members`,
      {
        ...parsed.data,
        actorUserId: request.authUser!.userId
      }
    );
    return reply.code(res.status).send(res.body);
  });

  app.delete(
    "/v1/conversations/:id/members/:targetUserId",
    { preHandler: requireAuth },
    async (request, reply) => {
      const { id, targetUserId } = request.params as { id: string; targetUserId: string };
      if (!UuidSchema.safeParse(id).success || !UuidSchema.safeParse(targetUserId).success) {
        return reply.code(400).send({ error: "INVALID_INPUT" });
      }
      const res = await deps.socialClient.forward(
        "DELETE",
        `/internal/conversations/${id}/members/${targetUserId}`,
        { actorUserId: request.authUser!.userId }
      );
      return reply.code(res.status).send(res.body);
    }
  );

  app.patch("/v1/conversations/:id/mute", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = z.object({ isMuted: z.boolean() }).safeParse(request.body);
    if (!parsed.success || !UuidSchema.safeParse(id).success) {
      return reply.code(400).send({ error: "INVALID_INPUT" });
    }
    const res = await deps.socialClient.forward("PATCH", `/internal/conversations/${id}/mute`, {
      userId: request.authUser!.userId,
      isMuted: parsed.data.isMuted
    });
    return reply.code(res.status).send(res.body);
  });

  // 3. Offline Delta Sync
  app.get("/v1/sync/delta", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = SyncDeltaQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }

    const participations = await deps.prisma.conversationParticipant.findMany({
      where: { userId: request.authUser!.userId },
      select: { conversationId: true }
    });
    const convIds = participations.map((p) => p.conversationId);
    if (convIds.length === 0) {
      return { messages: [], nextCursor: parsed.data.cursor ?? null };
    }

    const filter = {
      convId: { $in: convIds },
      ...(parsed.data.cursor ? { _id: { $gt: parsed.data.cursor } } : {})
    };

    const messages = await deps.messagesCol
      .find(filter)
      .sort({ _id: 1 })
      .limit(parsed.data.limit)
      .toArray();

    const lastMsg = messages[messages.length - 1];
    return {
      messages,
      nextCursor: lastMsg?._id ?? parsed.data.cursor ?? null
    };
  });

  // 4. Cloudflare R2 Pre-Signed Media Upload URL
  app.post("/v1/media/presign", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = PresignMediaRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_MEDIA_REQUEST", details: parsed.error.flatten() });
    }
    const r2Key = buildR2ObjectKey(
      parsed.data.purpose,
      request.authUser!.userId,
      parsed.data.fileName
    );
    const uploadUrl = await deps.r2Presigner.presignPut({
      key: r2Key,
      mimeType: parsed.data.mimeType,
      fileSizeBytes: parsed.data.fileSizeBytes
    });

    return reply.code(200).send({
      uploadUrl,
      r2Key,
      expiresInSeconds: PRESIGN_EXPIRY_SECONDS
    });
  });

  // 5. Web Push Subscription Registration
  const PushSubscriptionSchema = z.object({
    endpoint: z.string().url(),
    keys: z.object({
      p256dh: z.string().min(1),
      auth: z.string().min(1)
    })
  });

  app.post(
    "/v1/notifications/push-subscription",
    { preHandler: requireAuth },
    async (request, reply) => {
      const parsed = PushSubscriptionSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "INVALID_PUSH_SUBSCRIPTION" });
      }
      await deps.redis.set(
        `push:sub:${request.authUser!.userId}`,
        JSON.stringify(parsed.data),
        "EX",
        30 * 24 * 60 * 60
      );
      return reply.code(200).send({ saved: true });
    }
  );

  // 6. AI Semantic Search & Unread Thread Catch-Up
  app.post("/v1/search/semantic", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = SemanticSearchRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_INPUT", details: parsed.error.flatten() });
    }

    const queryEmbedding = await aiService.embedQuery(parsed.data.query);
    const hits = await searchSemanticEmbeddings(deps.prisma, {
      userId: request.authUser!.userId,
      queryEmbedding,
      ...(parsed.data.conversationId ? { conversationId: parsed.data.conversationId } : {}),
      limit: parsed.data.limit
    });

    return reply.code(200).send({
      results: hits.map((h) => ({
        ...h,
        createdAt: h.createdAt.toISOString()
      }))
    });
  });

  app.post(
    "/v1/conversations/:id/catchup",
    { preHandler: requireAuth },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      if (!UuidSchema.safeParse(id).success) {
        return reply.code(400).send({ error: "INVALID_CONVERSATION_ID" });
      }

      const participant = await deps.prisma.conversationParticipant.findUnique({
        where: {
          conversationId_userId: {
            conversationId: id,
            userId: request.authUser!.userId
          }
        },
        select: { lastReadMessageId: true }
      });

      if (!participant) {
        return reply.code(403).send({ error: "FORBIDDEN_NOT_PARTICIPANT" });
      }

      const filter = {
        convId: id,
        ...(participant.lastReadMessageId
          ? { _id: { $gt: participant.lastReadMessageId } }
          : {})
      };

      const unreadDocs = await deps.messagesCol
        .find(filter)
        .sort({ _id: 1 })
        .limit(MAX_CATCHUP_MESSAGES)
        .toArray();

      if (unreadDocs.length === 0) {
        return reply.code(200).send({
          unreadCount: 0,
          summary: { keyDecisions: [], actionItems: [], mentions: [] }
        });
      }

      const senderIds = Array.from(new Set(unreadDocs.map((d) => d.senderId)));
      const users = await deps.prisma.user.findMany({
        where: { id: { in: senderIds } },
        select: { id: true, displayName: true }
      });
      const nameById = new Map(users.map((u) => [u.id, u.displayName]));

      const transcriptMessages = unreadDocs
        .filter((d) => Boolean(d.body?.trim()))
        .map((d) => ({
          senderName: nameById.get(d.senderId) ?? "Member",
          body: d.body!.trim(),
          createdAt: d.createdAt.toISOString()
        }));

      const summary = await aiService.summarizeThread(transcriptMessages);
      return reply.code(200).send({
        unreadCount: unreadDocs.length,
        summary
      });
    }
  );

  // 7. 24-Hour Ephemeral Stories
  app.post("/v1/stories", { preHandler: requireAuth }, async (request, reply) => {
    const parsed = CreateStoryRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "INVALID_STORY_REQUEST", details: parsed.error.flatten() });
    }
    const created = await createStory(storiesCol, {
      userId: request.authUser!.userId,
      mediaType: parsed.data.mediaType,
      r2Key: parsed.data.r2Key ?? null,
      caption: parsed.data.caption ?? null,
      bgColor: parsed.data.bgColor ?? "#10b981"
    });
    return reply.code(201).send({
      story: {
        ...created,
        _id: created._id.toHexString(),
        createdAt: created.createdAt.toISOString()
      }
    });
  });

  app.get("/v1/stories/feed", { preHandler: requireAuth }, async (request) => {
    const visibleUserIds = await resolveStoryVisibleUserIds(deps.prisma, request.authUser!.userId);
    const stories = await findVisibleStories(storiesCol, visibleUserIds);
    const authorIds = Array.from(new Set(stories.map((s) => s.userId)));
    const users =
      authorIds.length > 0
        ? await deps.prisma.user.findMany({
            where: { id: { in: authorIds } },
            select: { id: true, displayName: true, phoneOrEmail: true, avatarR2Key: true }
          })
        : [];
    const authorMap = new Map(users.map((u) => [u.id, u]));

    return {
      stories: stories.map((s) => ({
        ...s,
        _id: s._id.toHexString(),
        createdAt: s.createdAt.toISOString(),
        author: authorMap.get(s.userId) ?? null
      }))
    };
  });

  app.post("/v1/stories/:id/view", { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (!ObjectId.isValid(id)) {
      return reply.code(400).send({ error: "INVALID_STORY_ID" });
    }
    const story = await storiesCol.findOne({ _id: new ObjectId(id) });
    if (!story) {
      return reply.code(404).send({ error: "STORY_NOT_FOUND" });
    }

    if (story.userId !== request.authUser!.userId) {
      const blocked = await deps.prisma.userContact.findFirst({
        where: {
          isBlocked: true,
          OR: [
            { ownerId: story.userId, contactUserId: request.authUser!.userId },
            { ownerId: request.authUser!.userId, contactUserId: story.userId }
          ]
        }
      });
      if (blocked) {
        return reply.code(403).send({ error: "USER_BLOCKED" });
      }
    }

    const newlyRecorded = await recordStoryView(storiesCol, id, request.authUser!.userId);
    return reply.code(200).send({ viewed: true, newlyRecorded });
  });

  // 8. WebRTC ICE Server Configuration
  app.get("/v1/calls/ice-servers", { preHandler: requireAuth }, async () => {
    return { iceServers: buildIceServersConfig() };
  });

  return app;
}
