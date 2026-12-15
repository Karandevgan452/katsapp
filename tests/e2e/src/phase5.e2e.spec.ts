import "fake-indexeddb/auto";
import { execSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { ObjectId } from "mongodb";
import { buildApiGatewayApp, createHttpSocialServiceClient } from "@katsapp/api-gateway";
import { connectMongo, ensureMongoIndexes, type MongoHandle } from "@katsapp/db-mongo";
import { createPostgresClient, type PrismaClient } from "@katsapp/db-postgres";
import { createRedisClient } from "@katsapp/event-bus";
import {
  createPostgresAccessResolver,
  createRealtimeGateway,
  type RealtimeGatewayServer
} from "@katsapp/realtime-gateway";
import { buildSocialServiceApp } from "@katsapp/social-service";
import {
  createChatStore,
  createLocalDb,
  KatsappApiClient,
  RealtimeClient
} from "@katsapp/web-client";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://katsapp:testpassword@localhost:5433/katsapp_test";
const DIRECT_URL = process.env.DIRECT_URL ?? DATABASE_URL;
const MONGO_URI = process.env.MONGO_URI ?? "mongodb://localhost:27018/katsapp_test";
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";
const JWT_SECRET = "phase5-e2e-jwt-secret-key-minimum-32-chars";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPostgresPkgRoot = path.resolve(__dirname, "../../../packages/db-postgres");

describe("Katsapp Phase 5 Stories & WebRTC Signaling E2E Link Suite", () => {
  let prisma: PrismaClient;
  let mongo: MongoHandle;
  let redis: Redis;
  let socialApp: FastifyInstance;
  let apiApp: FastifyInstance;
  let realtimeGw: RealtimeGatewayServer;
  let apiUrl: string;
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
      storiesCol: mongo.stories,
      redis,
      socialClient: createHttpSocialServiceClient(`http://127.0.0.1:${socialPort}`),
      r2Presigner: {
        async presignPut({ key }) {
          return `https://r2.e2e.local/${key}`;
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
  });

  beforeEach(async () => {
    otpMailbox.clear();
    await redis.flushdb();
    await mongo.messages.deleteMany({});
    await mongo.stories.deleteMany({});
    await prisma.messageEmbedding.deleteMany();
    await prisma.conversationParticipant.deleteMany();
    await prisma.userContact.deleteMany();
    await prisma.conversation.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await realtimeGw?.close();
    await apiApp?.close();
    await socialApp?.close();
    await redis?.quit();
    await mongo?.client.close();
    await prisma?.$disconnect();
  });

  it("links Stories feed/view tracking and WebRTC call signaling across client stores, api-gateway, and realtime-gateway", async () => {
    const aliceApi = new KatsappApiClient({ baseUrl: apiUrl });
    const bobApi = new KatsappApiClient({ baseUrl: apiUrl });

    await aliceApi.requestOtp("alice-p5@katsapp.dev");
    const aliceAuth = await aliceApi.verifyOtp({
      phoneOrEmail: "alice-p5@katsapp.dev",
      otp: otpMailbox.get("alice-p5@katsapp.dev")!,
      displayName: "Alice"
    });

    await bobApi.requestOtp("bob-p5@katsapp.dev");
    const bobAuth = await bobApi.verifyOtp({
      phoneOrEmail: "bob-p5@katsapp.dev",
      otp: otpMailbox.get("bob-p5@katsapp.dev")!,
      displayName: "Bob"
    });

    const aliceDb = createLocalDb(`alice_p5_${Math.random().toString(36).slice(2)}`);
    const bobDb = createLocalDb(`bob_p5_${Math.random().toString(36).slice(2)}`);
    const aliceRt = new RealtimeClient(realtimeUrl);
    const bobRt = new RealtimeClient(realtimeUrl);

    const aliceStore = createChatStore({ db: aliceDb, apiClient: aliceApi, realtime: aliceRt });
    const bobStore = createChatStore({ db: bobDb, apiClient: bobApi, realtime: bobRt });

    await aliceStore.getState().initializeLocal(aliceAuth.user.id);
    await bobStore.getState().initializeLocal(bobAuth.user.id);

    const conv = await aliceStore.getState().startDirectChatByLookup("bob-p5@katsapp.dev");
    await bobStore.getState().syncFromServer();

    // 1. Alice posts a 24h story; Bob loads feed and marks viewed
    const story = await aliceStore.getState().createStory({
      mediaType: "TEXT",
      caption: "Hello from Phase 5 E2E!",
      bgColor: "#059669"
    });
    await bobStore.getState().loadStoriesFeed();
    expect(bobStore.getState().stories).toHaveLength(1);
    expect(bobStore.getState().stories[0]?._id).toBe(story._id);

    await bobStore.getState().markStoryViewed(story._id);
    const mongoStory = await mongo.stories.findOne({ _id: new ObjectId(story._id) });
    expect(bobStore.getState().stories[0]?.viewers[0]?.userId).toBe(bobAuth.user.id);
    expect(mongoStory?.viewers[0]?.userId).toBe(bobAuth.user.id);

    // 2. ICE server config endpoint
    const ice = await aliceApi.getIceServers();
    expect(ice.iceServers[0]?.urls).toContain("stun:");

    // 3. Connect both WebSocket clients and complete WebRTC call offer -> answer -> hangup
    aliceStore.getState().connectRealtime(aliceAuth.user.id, aliceAuth.accessToken);
    bobStore.getState().connectRealtime(bobAuth.user.id, bobAuth.accessToken);
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (aliceStore.getState().isConnected && bobStore.getState().isConnected) {
          clearInterval(t);
          resolve();
        }
      }, 25);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    aliceStore.getState().startCall(conv.id, bobAuth.user.id, "Bob", "VIDEO");
    expect(aliceStore.getState().activeCall?.status).toBe("CALLING");

    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (bobStore.getState().activeCall?.status === "RINGING") {
          clearInterval(t);
          resolve();
        }
      }, 25);
    });

    bobStore.getState().acceptCall();
    expect(bobStore.getState().activeCall?.status).toBe("CONNECTED");

    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (aliceStore.getState().activeCall?.status === "CONNECTED") {
          clearInterval(t);
          resolve();
        }
      }, 25);
    });

    bobStore.getState().hangupCall();
    expect(bobStore.getState().activeCall).toBeNull();
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (aliceStore.getState().activeCall === null) {
          clearInterval(t);
          resolve();
        }
      }, 25);
    });

    aliceRt.disconnect();
    bobRt.disconnect();
    await aliceDb.delete();
    await bobDb.delete();
  });
});
