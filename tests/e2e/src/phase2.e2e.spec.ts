import { execSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { io as ioClient, type Socket } from "socket.io-client";
import supertest from "supertest";
import {
  buildApiGatewayApp,
  createHttpSocialServiceClient
} from "@katsapp/api-gateway";
import { MessagingWorker } from "@katsapp/messaging-service";
import {
  createPostgresAccessResolver,
  createRealtimeGateway,
  type RealtimeGatewayServer
} from "@katsapp/realtime-gateway";
import { buildSocialServiceApp } from "@katsapp/social-service";
import { connectMongo, ensureMongoIndexes, type MongoHandle } from "@katsapp/db-mongo";
import { createPostgresClient, type PrismaClient } from "@katsapp/db-postgres";
import { createRedisClient } from "@katsapp/event-bus";
import { generateUuidV7 } from "@katsapp/shared-types";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://katsapp:testpassword@localhost:5433/katsapp_test";
const DIRECT_URL = process.env.DIRECT_URL ?? DATABASE_URL;
const MONGO_URI = process.env.MONGO_URI ?? "mongodb://localhost:27018/katsapp_test";
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";
const JWT_SECRET = "e2e-full-stack-jwt-secret-key-minimum-32-chars";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPostgresPkgRoot = path.resolve(__dirname, "../../../packages/db-postgres");

describe("Katsapp Phase 2 Cross-Service E2E & Link Suite", () => {
  let prisma: PrismaClient;
  let mongo: MongoHandle;
  let redis: Redis;

  let socialApp: FastifyInstance;
  let apiApp: FastifyInstance;
  let realtimeGw: RealtimeGatewayServer;
  let messagingWorker: MessagingWorker;

  let realtimeUrl: string;
  const otpMailbox = new Map<string, string>();

  beforeAll(async () => {
    execSync("pnpm exec prisma migrate deploy", {
      cwd: dbPostgresPkgRoot,
      env: { ...process.env, DATABASE_URL, DIRECT_URL },
      stdio: "pipe"
    });

    prisma = createPostgresClient({ datasourceUrl: DATABASE_URL });
    mongo = await connectMongo(MONGO_URI);
    await ensureMongoIndexes(mongo.db);
    redis = createRedisClient(REDIS_URL);
    await prisma.$connect();
    await redis.ping();

    // 1. Start social-service on ephemeral port
    socialApp = buildSocialServiceApp({
      prisma,
      redis,
      otpSender: {
        async sendOtp(target, code) {
          otpMailbox.set(target, code);
        }
      }
    });
    await socialApp.listen({ port: 0, host: "127.0.0.1" });
    const socialPort = (socialApp.server.address() as AddressInfo).port;

    // 2. Start api-gateway wired to social-service over real HTTP
    apiApp = buildApiGatewayApp({
      prisma,
      mongoDb: mongo.db,
      messagesCol: mongo.messages,
      redis,
      socialClient: createHttpSocialServiceClient(`http://127.0.0.1:${socialPort}`),
      r2Presigner: {
        async presignPut({ key }) {
          return `https://r2.e2e.local/${key}`;
        }
      },
      jwtSecret: JWT_SECRET
    });
    await apiApp.ready();

    // 3. Start realtime-gateway wired to Postgres + Redis
    realtimeGw = await createRealtimeGateway({
      redis,
      accessResolver: createPostgresAccessResolver(prisma, redis),
      jwtSecret: JWT_SECRET
    });
    await realtimeGw.listen(0, "127.0.0.1");
    const rtPort = (realtimeGw.app.server.address() as AddressInfo).port;
    realtimeUrl = `http://127.0.0.1:${rtPort}`;

    // 4. Initialize messaging-service worker
    messagingWorker = new MessagingWorker({
      prisma,
      messagesCol: mongo.messages,
      redis,
      blockMs: 50
    });
  });

  beforeEach(async () => {
    otpMailbox.clear();
    await redis.flushdb();
    await messagingWorker.ensureGroups();
    await mongo.messages.deleteMany({});
    await prisma.messageEmbedding.deleteMany();
    await prisma.conversationParticipant.deleteMany();
    await prisma.userContact.deleteMany();
    await prisma.conversation.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await messagingWorker?.stop();
    await realtimeGw?.close();
    await apiApp?.close();
    await socialApp?.close();
    await redis?.quit();
    await mongo?.client.close();
    await prisma?.$disconnect();
  });

  async function authenticateViaApi(phoneOrEmail: string, displayName: string) {
    const api = supertest(apiApp.server);
    const reqRes = await api.post("/v1/auth/otp/request").send({ phoneOrEmail });
    expect(reqRes.status).toBe(200);

    const otp = otpMailbox.get(phoneOrEmail)!;
    const verifyRes = await api
      .post("/v1/auth/otp/verify")
      .send({ phoneOrEmail, otp, displayName });
    expect(verifyRes.status).toBe(200);

    const cookies = verifyRes.headers["set-cookie"] as unknown as string[] | undefined;
    return {
      accessToken: verifyRes.body.accessToken as string,
      user: verifyRes.body.user as { id: string; phoneOrEmail: string; displayName: string },
      refreshCookie: cookies?.[0] ?? ""
    };
  }

  it("links api-gateway <-> social-service for OTP auth and refresh token replay detection", async () => {
    const api = supertest(apiApp.server);
    const auth = await authenticateViaApi("e2e-auth@katsapp.dev", "AuthUser");
    expect(auth.refreshCookie).toContain("katsapp_refresh=");
    expect(auth.refreshCookie).toContain("HttpOnly");

    // Rotate once via HttpOnly cookie
    const refresh1 = await api.post("/v1/auth/refresh").set("Cookie", auth.refreshCookie);
    expect(refresh1.status).toBe(200);
    const rotatedCookie = (refresh1.headers["set-cookie"] as unknown as string[])[0]!;

    // Replay old cookie -> 401 and family revoked
    const replay = await api.post("/v1/auth/refresh").set("Cookie", auth.refreshCookie);
    expect(replay.status).toBe(401);
    expect(replay.body.error).toBe("REFRESH_TOKEN_REUSE_DETECTED");

    // Rotated cookie is now also rejected
    const afterRevoke = await api.post("/v1/auth/refresh").set("Cookie", rotatedCookie);
    expect(afterRevoke.status).toBe(401);
  });

  it("links auth, direct/group chats, block enforcement, realtime WS, worker persistence, receipts, and offline delta sync", async () => {
    const api = supertest(apiApp.server);
    const alice = await authenticateViaApi("alice-e2e@katsapp.dev", "Alice");
    const bob = await authenticateViaApi("bob-e2e@katsapp.dev", "Bob");
    const charlie = await authenticateViaApi("charlie-e2e@katsapp.dev", "Charlie");

    // 1. Idempotent 1:1 Direct chat
    const dm1 = await api
      .post("/v1/conversations/direct")
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({ targetUserId: bob.user.id });
    expect(dm1.status).toBe(201);
    const convId = dm1.body.conversation.id as string;

    // 2. Group RBAC check via api-gateway -> social-service
    const grp = await api
      .post("/v1/conversations/group")
      .set("Authorization", `Bearer ${alice.accessToken}`)
      .send({ title: "E2E Group", memberIds: [bob.user.id] });
    expect(grp.status).toBe(201);
    const groupId = grp.body.conversation.id as string;

    const bobAddForbidden = await api
      .post(`/v1/conversations/${groupId}/members`)
      .set("Authorization", `Bearer ${bob.accessToken}`)
      .send({ userId: charlie.user.id });
    expect(bobAddForbidden.status).toBe(403);

    // 3. Connect Alice & Bob over WebSocket
    const sockA: Socket = ioClient(realtimeUrl, {
      auth: { token: alice.accessToken },
      reconnection: false
    });
    const sockB: Socket = ioClient(realtimeUrl, {
      auth: { token: bob.accessToken },
      reconnection: false
    });
    await Promise.all([
      new Promise<void>((resolve) => sockA.on("connect", () => resolve())),
      new Promise<void>((resolve) => sockB.on("connect", () => resolve()))
    ]);

    // 4. Send message + duplicate retry idempotency
    const firstMsgId = generateUuidV7(1_700_000_000_000);
    const bobReceivePromise = new Promise<{ messageId: string }>((resolve) => {
      sockB.once("message:new", resolve);
    });
    const ackPromise = new Promise<{ status: string }>((resolve) => {
      sockA.once("message:ack", resolve);
    });

    const msgPayload = {
      clientMessageId: firstMsgId,
      conversationId: convId,
      contentType: "TEXT" as const,
      bodyText: "First E2E message",
      replyToMessageId: null
    };
    sockA.emit("message:send", msgPayload);
    // Duplicate retry with identical UUIDv7
    sockA.emit("message:send", msgPayload);

    const [ack, delivered] = await Promise.all([ackPromise, bobReceivePromise]);
    expect(ack.status).toBe("SENT");
    expect(delivered.messageId).toBe(firstMsgId);

    // Worker persists idempotently to MongoDB & updates Postgres watermark
    await messagingWorker.processAllOnce();
    expect(await mongo.messages.countDocuments({ _id: firstMsgId })).toBe(1);
    const convRow = await prisma.conversation.findUnique({ where: { id: convId } });
    expect(convRow?.lastMessageId).toBe(firstMsgId);

    // 5. Receipt lifecycle (READ) -> MongoDB & Postgres updated
    await new Promise<void>((resolve) => {
      sockB.emit(
        "receipt:update",
        { conversationId: convId, upToMessageId: firstMsgId, status: "READ" },
        () => resolve()
      );
    });
    await messagingWorker.processReceiptsOnce();

    const mongoMsg = await mongo.messages.findOne({ _id: firstMsgId });
    expect(mongoMsg?.receipts.readBy).toContain(bob.user.id);
    const bobPart = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId: convId, userId: bob.user.id } }
    });
    expect(bobPart?.lastReadMessageId).toBe(firstMsgId);

    // 6. Offline Delta Sync: disconnect Bob, Alice sends 5 messages, Bob syncs via REST
    sockB.close();
    const offlineMsgIds: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      const id = generateUuidV7(1_700_000_000_000 + i * 1000);
      offlineMsgIds.push(id);
      await new Promise<void>((resolve) => {
        sockA.emit(
          "message:send",
          {
            clientMessageId: id,
            conversationId: convId,
            contentType: "TEXT",
            bodyText: `Offline msg ${i}`,
            replyToMessageId: null
          },
          () => resolve()
        );
      });
    }
    await messagingWorker.processMessagesOnce();

    const syncRes = await api
      .get(`/v1/sync/delta?cursor=${firstMsgId}`)
      .set("Authorization", `Bearer ${bob.accessToken}`);
    expect(syncRes.status).toBe(200);
    expect(syncRes.body.messages.map((m: { _id: string }) => m._id)).toEqual(offlineMsgIds);

    // 7. Block enforcement: Bob blocks Alice -> Alice cannot send in 1:1 chat over WS
    const blockRes = await api
      .post(`/v1/contacts/${alice.user.id}/block`)
      .set("Authorization", `Bearer ${bob.accessToken}`);
    expect(blockRes.status).toBe(200);

    const errRes = await new Promise<{ ok: boolean; code: string }>((resolve) => {
      sockA.emit(
        "message:send",
        {
          clientMessageId: generateUuidV7(1_700_000_010_000),
          conversationId: convId,
          contentType: "TEXT",
          bodyText: "Should be blocked",
          replyToMessageId: null
        },
        resolve
      );
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.code).toBe("USER_BLOCKED");

    sockA.close();
  });
});
