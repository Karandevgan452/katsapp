import "fake-indexeddb/auto";
import { execSync } from "node:child_process";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { buildApiGatewayApp, createHttpSocialServiceClient } from "@katsapp/api-gateway";
import { connectMongo, ensureMongoIndexes, type MongoHandle } from "@katsapp/db-mongo";
import { createPostgresClient, type PrismaClient } from "@katsapp/db-postgres";
import { createRedisClient } from "@katsapp/event-bus";
import { MessagingWorker } from "@katsapp/messaging-service";
import { createPostgresAccessResolver, createRealtimeGateway, type RealtimeGatewayServer } from "@katsapp/realtime-gateway";
import { buildSocialServiceApp } from "@katsapp/social-service";
import {
  createChatStore,
  createLocalDb,
  getMessagesForConversation,
  getPendingOutbox,
  KatsappApiClient,
  RealtimeClient,
  uploadMediaDirectToR2
} from "@katsapp/web-client";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://katsapp:testpassword@localhost:5433/katsapp_test";
const DIRECT_URL = process.env.DIRECT_URL ?? DATABASE_URL;
const MONGO_URI = process.env.MONGO_URI ?? "mongodb://localhost:27018/katsapp_test";
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";
const JWT_SECRET = "phase3-e2e-jwt-secret-key-minimum-32-chars";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPostgresPkgRoot = path.resolve(__dirname, "../../../packages/db-postgres");

describe("Katsapp Phase 3 Local-First Client <-> Backend E2E Link Suite", () => {
  let prisma: PrismaClient;
  let mongo: MongoHandle;
  let redis: Redis;

  let socialApp: FastifyInstance;
  let apiApp: FastifyInstance;
  let realtimeGw: RealtimeGatewayServer;
  let messagingWorker: MessagingWorker;
  let mockR2Server: http.Server;

  let apiUrl: string;
  let realtimeUrl: string;
  let r2BaseUrl: string;
  const uploadedBlobs = new Map<string, Buffer>();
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

    mockR2Server = http.createServer((req, res) => {
      if (req.method === "PUT" && req.url) {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          uploadedBlobs.set(req.url!, Buffer.concat(chunks));
          res.writeHead(200);
          res.end();
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockR2Server.listen(0, "127.0.0.1", () => resolve()));
    r2BaseUrl = `http://127.0.0.1:${(mockR2Server.address() as AddressInfo).port}`;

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

    apiApp = buildApiGatewayApp({
      prisma,
      mongoDb: mongo.db,
      messagesCol: mongo.messages,
      redis,
      socialClient: createHttpSocialServiceClient(`http://127.0.0.1:${socialPort}`),
      r2Presigner: {
        async presignPut({ key }) {
          return `${r2BaseUrl}/${key}`;
        }
      },
      jwtSecret: JWT_SECRET
    });
    await apiApp.listen({ port: 0, host: "127.0.0.1" });
    apiUrl = `http://127.0.0.1:${(apiApp.server.address() as AddressInfo).port}`;

    realtimeGw = await createRealtimeGateway({
      redis,
      accessResolver: createPostgresAccessResolver(prisma, redis),
      jwtSecret: JWT_SECRET
    });
    await realtimeGw.listen(0, "127.0.0.1");
    realtimeUrl = `http://127.0.0.1:${(realtimeGw.app.server.address() as AddressInfo).port}`;

    messagingWorker = new MessagingWorker({
      prisma,
      messagesCol: mongo.messages,
      redis,
      blockMs: 50
    });
  });

  beforeEach(async () => {
    otpMailbox.clear();
    uploadedBlobs.clear();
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
    await new Promise<void>((resolve) => mockR2Server?.close(() => resolve()));
    await redis?.quit();
    await mongo?.client.close();
    await prisma?.$disconnect();
  });

  it("executes full web-client SDK flow: OTP login, lookup, direct R2 upload, offline outbox flush, and delta sync into Dexie", async () => {
    const aliceApi = new KatsappApiClient({ baseUrl: apiUrl });
    const bobApi = new KatsappApiClient({ baseUrl: apiUrl });

    await aliceApi.requestOtp("alice-p3@katsapp.dev");
    const aliceAuth = await aliceApi.verifyOtp({
      phoneOrEmail: "alice-p3@katsapp.dev",
      otp: otpMailbox.get("alice-p3@katsapp.dev")!,
      displayName: "Alice"
    });

    await bobApi.requestOtp("bob-p3@katsapp.dev");
    const bobAuth = await bobApi.verifyOtp({
      phoneOrEmail: "bob-p3@katsapp.dev",
      otp: otpMailbox.get("bob-p3@katsapp.dev")!,
      displayName: "Bob"
    });

    const aliceDb = createLocalDb(`alice_e2e_${Math.random().toString(36).slice(2)}`);
    const bobDb = createLocalDb(`bob_e2e_${Math.random().toString(36).slice(2)}`);

    const aliceRealtime = new RealtimeClient(realtimeUrl);
    const bobRealtime = new RealtimeClient(realtimeUrl);

    const aliceStore = createChatStore({
      db: aliceDb,
      apiClient: aliceApi,
      realtime: aliceRealtime
    });
    const bobStore = createChatStore({
      db: bobDb,
      apiClient: bobApi,
      realtime: bobRealtime
    });

    await aliceStore.getState().initializeLocal(aliceAuth.user.id);
    await bobStore.getState().initializeLocal(bobAuth.user.id);

    // 1. Alice looks up Bob and starts 1:1 chat via REST -> Dexie
    const conv = await aliceStore.getState().startDirectChatByLookup("bob-p3@katsapp.dev");

    // 2. Alice uploads a WebP image directly to mock R2 via presigned URL
    const attachment = await uploadMediaDirectToR2(
      aliceApi,
      {
        name: "photo.webp",
        type: "image/webp",
        size: 128,
        async arrayBuffer() {
          return new Uint8Array(128).fill(42).buffer;
        }
      },
      "CHAT"
    );
    expect(uploadedBlobs.get(`/${attachment.r2Key}`)?.length).toBe(128);

    // 3. Alice sends message while socket is offline -> stored as PENDING in Dexie outbox
    const queued = await aliceStore.getState().sendMessage({
      conversationId: conv.id,
      contentType: "IMAGE",
      bodyText: "Check this sleek green theme!",
      media: attachment
    });
    expect(queued.status).toBe("PENDING");
    expect(await getPendingOutbox(aliceDb)).toHaveLength(1);

    // 4. Alice connects WebSocket -> outbox flushes -> server acks SENT -> worker persists
    aliceStore.getState().connectRealtime(aliceAuth.user.id, aliceAuth.accessToken);
    await new Promise<void>((resolve) => {
      const check = setInterval(async () => {
        const msg = await aliceDb.messages.get(queued.id);
        if (msg?.status === "SENT") {
          clearInterval(check);
          resolve();
        }
      }, 30);
    });
    expect(await getPendingOutbox(aliceDb)).toHaveLength(0);

    await messagingWorker.processAllOnce();

    // 5. Bob connects later -> syncFromServer pulls missed message + media into Bob's Dexie DB
    await bobStore.getState().syncFromServer();
    const bobMessages = await getMessagesForConversation(bobDb, conv.id);
    expect(bobMessages).toHaveLength(1);
    expect(bobMessages[0]?.body).toBe("Check this sleek green theme!");
    expect(bobMessages[0]?.media?.r2Key).toBe(attachment.r2Key);

    aliceRealtime.disconnect();
    bobRealtime.disconnect();
    await aliceDb.delete();
    await bobDb.delete();
  });
});
