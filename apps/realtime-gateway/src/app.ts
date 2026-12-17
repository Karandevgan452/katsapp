import Fastify, { type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { Server as SocketIOServer } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import {
  addUserSocket,
  checkMessageRateLimit,
  publishStreamEvent,
  refreshPresence,
  removeUserSocket,
  setTypingIndicator
} from "@katsapp/event-bus";
import {
  STREAM_NAMES,
  type StreamMessageIngestPayload,
  type StreamReceiptBatchPayload,
  UuidSchema,
  WsMessageSendPayloadSchema,
  WsReceiptUpdatePayloadSchema,
  WsTypingUpdatePayloadSchema,
  WsWebRtcSignalEventSchema
} from "@katsapp/shared-types";
import {
  type ConversationAccessResolver,
  extractSocketToken,
  type SocketUserClaims,
  unwrapWsPayload,
  verifySocketJwt
} from "./auth.js";

export interface RealtimeGatewayDeps {
  redis: Redis;
  pubClient?: Redis;
  subClient?: Redis;
  eventSubClient?: Redis;
  accessResolver: ConversationAccessResolver;
  jwtSecret: string;
  corsOrigin?: string | string[] | boolean;
  rateLimitPerMinute?: number;
}

export interface RealtimeGatewayServer {
  app: FastifyInstance;
  io: SocketIOServer;
  listen(port: number, host?: string): Promise<string>;
  close(): Promise<void>;
}

export async function createRealtimeGateway(
  deps: RealtimeGatewayDeps
): Promise<RealtimeGatewayServer> {
  const app = Fastify({ logger: false });
  const pubClient = deps.pubClient ?? deps.redis.duplicate();
  const subClient = deps.subClient ?? deps.redis.duplicate();
  const eventSubClient = deps.eventSubClient ?? deps.redis.duplicate();
  const maxMsgsPerMin = deps.rateLimitPerMinute ?? 60;

  await Promise.all([
    pubClient.ping(),
    subClient.ping(),
    eventSubClient.ping()
  ]);

  app.get("/healthz", async (_request, reply) => {
    try {
      await deps.redis.ping();
      return { status: "ok", service: "realtime-gateway" };
    } catch (error) {
      return reply.code(503).send({
        status: "degraded",
        error: error instanceof Error ? error.message : "Redis check failed"
      });
    }
  });

  const io = new SocketIOServer(app.server, {
    cors: {
      origin: deps.corsOrigin ?? true,
      credentials: true
    },
    adapter: createAdapter(pubClient, subClient)
  });

  // Subscribe to worker-originated conversation events (e.g., message:ai_enriched)
  await eventSubClient.psubscribe("pubsub:conv:*");
  eventSubClient.on("pmessage", (_pattern, channel, message) => {
    const convId = channel.replace(/^pubsub:conv:/, "");
    try {
      const parsed = JSON.parse(message) as { event?: string; payload?: unknown };
      if (parsed.event && parsed.payload !== undefined) {
        io.to(`conv:${convId}`).emit(parsed.event, parsed.payload);
      }
    } catch {
      // Ignore malformed pubsub JSON frames
    }
  });

  // Authenticate every WebSocket handshake via JWT
  io.use(async (socket, next) => {
    const token = extractSocketToken(
      socket.handshake.auth?.token,
      socket.handshake.headers?.authorization
    );
    if (!token) {
      return next(new Error("UNAUTHORIZED"));
    }
    try {
      const claims = await verifySocketJwt(token, deps.jwtSecret);
      socket.data.user = claims;
      return next();
    } catch {
      return next(new Error("UNAUTHORIZED"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.data.user as SocketUserClaims;

    socket.on("conversation:join", async (rawPayload, ack?: (res: unknown) => void) => {
      const payload = unwrapWsPayload(rawPayload) as { conversationId?: string };
      if (!payload?.conversationId || !UuidSchema.safeParse(payload.conversationId).success) {
        ack?.({ ok: false, error: "INVALID_CONVERSATION_ID" });
        return;
      }
      const access = await deps.accessResolver.checkAccess(user.userId, payload.conversationId);
      if (!access.allowed) {
        ack?.({ ok: false, error: access.reason ?? "FORBIDDEN" });
        return;
      }
      await socket.join(`conv:${payload.conversationId}`);
      ack?.({ ok: true });
    });

    socket.on("presence:heartbeat", async () => {
      await refreshPresence(deps.redis, user.userId);
    });

    socket.on("typing:update", async (rawPayload) => {
      const parsed = WsTypingUpdatePayloadSchema.safeParse(unwrapWsPayload(rawPayload));
      if (!parsed.success) {
        return;
      }
      const access = await deps.accessResolver.checkAccess(
        user.userId,
        parsed.data.conversationId
      );
      if (!access.allowed) {
        return;
      }
      await setTypingIndicator(
        deps.redis,
        parsed.data.conversationId,
        user.userId,
        parsed.data.isTyping
      );
      socket.to(`conv:${parsed.data.conversationId}`).emit("typing:update", {
        conversationId: parsed.data.conversationId,
        userId: user.userId,
        isTyping: parsed.data.isTyping
      });
    });

    socket.on("message:send", async (rawPayload, ack?: (res: unknown) => void) => {
      const parsed = WsMessageSendPayloadSchema.safeParse(unwrapWsPayload(rawPayload));
      if (!parsed.success) {
        const errRes = { code: "INVALID_PAYLOAD", details: parsed.error.flatten() };
        socket.emit("message:error", errRes);
        ack?.({ ok: false, ...errRes });
        return;
      }

      const data = parsed.data;
      const access = await deps.accessResolver.checkAccess(user.userId, data.conversationId);
      if (!access.allowed) {
        const errRes = {
          code: access.reason ?? "FORBIDDEN",
          clientMessageId: data.clientMessageId
        };
        socket.emit("message:error", errRes);
        ack?.({ ok: false, ...errRes });
        return;
      }

      const rl = await checkMessageRateLimit(deps.redis, user.userId, maxMsgsPerMin);
      if (!rl.allowed) {
        const errRes = { code: "RATE_LIMITED", clientMessageId: data.clientMessageId };
        socket.emit("message:error", errRes);
        ack?.({ ok: false, ...errRes });
        return;
      }

      const nowIso = new Date().toISOString();
      const ingestEvent: StreamMessageIngestPayload = {
        messageId: data.clientMessageId,
        conversationId: data.conversationId,
        senderId: user.userId,
        contentType: data.contentType,
        bodyText: data.bodyText ?? null,
        replyToMessageId: data.replyToMessageId ?? null,
        media: data.media ?? null,
        createdAt: nowIso
      };

      await publishStreamEvent(deps.redis, STREAM_NAMES.MESSAGES_INGEST, ingestEvent);

      const ackPayload = {
        clientMessageId: data.clientMessageId,
        status: "SENT" as const,
        serverTimestamp: nowIso
      };
      socket.emit("message:ack", ackPayload);
      ack?.({ ok: true, ...ackPayload });

      // Ensure sender is in room even if conversation was just created
      await socket.join(`conv:${data.conversationId}`);
      io.to(`conv:${data.conversationId}`).emit("message:new", {
        messageId: data.clientMessageId,
        conversationId: data.conversationId,
        senderId: user.userId,
        contentType: data.contentType,
        bodyText: data.bodyText ?? null,
        replyToMessageId: data.replyToMessageId ?? null,
        media: data.media ?? null,
        createdAt: nowIso
      });
    });

    socket.on("receipt:update", async (rawPayload, ack?: (res: unknown) => void) => {
      const parsed = WsReceiptUpdatePayloadSchema.safeParse(unwrapWsPayload(rawPayload));
      if (!parsed.success) {
        ack?.({ ok: false, code: "INVALID_PAYLOAD" });
        return;
      }
      const access = await deps.accessResolver.checkAccess(
        user.userId,
        parsed.data.conversationId
      );
      if (!access.allowed) {
        ack?.({ ok: false, code: access.reason ?? "FORBIDDEN" });
        return;
      }

      const receiptEvent: StreamReceiptBatchPayload = {
        conversationId: parsed.data.conversationId,
        userId: user.userId,
        upToMessageId: parsed.data.upToMessageId,
        status: parsed.data.status,
        updatedAt: new Date().toISOString()
      };
      await publishStreamEvent(deps.redis, STREAM_NAMES.RECEIPTS_BATCH, receiptEvent);

      io.to(`conv:${parsed.data.conversationId}`).emit("receipt:updated", receiptEvent);
      ack?.({ ok: true });
    });

    // WebRTC 1:1 & Group Calling Signaling (with membership + blocklist authorization)
    const WEBRTC_EVENTS = [
      "call:offer",
      "call:answer",
      "call:ice_candidate",
      "call:hangup"
    ] as const;

    for (const signalEvent of WEBRTC_EVENTS) {
      socket.on(signalEvent, async (rawPayload, ack?: (res: unknown) => void) => {
        const parsed = WsWebRtcSignalEventSchema.safeParse({
          event: signalEvent,
          payload: unwrapWsPayload(rawPayload)
        });
        if (!parsed.success) {
          ack?.({ ok: false, code: "INVALID_SIGNAL_PAYLOAD" });
          return;
        }

        const { conversationId, targetUserId, callId, sdpOrCandidate } = parsed.data.payload;
        if (targetUserId === user.userId) {
          ack?.({ ok: false, code: "CANNOT_SIGNAL_SELF" });
          return;
        }

        const [senderAccess, targetAccess] = await Promise.all([
          deps.accessResolver.checkAccess(user.userId, conversationId),
          deps.accessResolver.checkAccess(targetUserId, conversationId)
        ]);
        if (!senderAccess.allowed || !targetAccess.allowed) {
          ack?.({
            ok: false,
            code: senderAccess.reason ?? targetAccess.reason ?? "FORBIDDEN"
          });
          return;
        }

        io.to(`user:${targetUserId}`).emit(signalEvent, {
          fromUserId: user.userId,
          conversationId,
          targetUserId,
          callId,
          ...(sdpOrCandidate ? { sdpOrCandidate } : {})
        });
        ack?.({ ok: true });
      });
    }

    socket.on("disconnect", async () => {
      await removeUserSocket(deps.redis, user.userId, socket.id);
    });

    void (async () => {
      try {
        await Promise.all([
          addUserSocket(deps.redis, user.userId, socket.id),
          refreshPresence(deps.redis, user.userId),
          socket.join(`user:${user.userId}`)
        ]);
        const convIds = await deps.accessResolver.getUserConversationIds(user.userId);
        for (const convId of convIds) {
          await socket.join(`conv:${convId}`);
        }
      } catch {
        // Non-fatal; client may also join rooms via conversation:join
      }
    })();
  });

  return {
    app,
    io,
    async listen(port: number, host = "0.0.0.0") {
      return app.listen({ port, host });
    },
    async close() {
      await io.close();
      await app.close();
      await Promise.allSettled([
        eventSubClient.punsubscribe(),
        eventSubClient.quit(),
        pubClient.quit(),
        subClient.quit()
      ]);
    }
  };
}
