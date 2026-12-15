import "fake-indexeddb/auto";
import { execSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import { AiCognitionWorker } from "@katsapp/ai-cognition-worker";
import { buildApiGatewayApp, createHttpSocialServiceClient } from "@katsapp/api-gateway";
import { connectMongo, ensureMongoIndexes, type MongoHandle } from "@katsapp/db-mongo";
import { createPostgresClient, EMBEDDING_DIMENSIONS, type PrismaClient } from "@katsapp/db-postgres";
import { createRedisClient } from "@katsapp/event-bus";
import { MessagingWorker } from "@katsapp/messaging-service";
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
const JWT_SECRET = "phase4-e2e-jwt-secret-key-minimum-32-chars";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPostgresPkgRoot = path.resolve(__dirname, "../../../packages/db-postgres");

function deterministicUnitVec(text: string): number[] {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const axis = text.toLowerCase().includes("wifi") ? 5 : 12;
  vec[axis] = 1;
  return vec;
}

describe("Katsapp Phase 4 AI Cognition <-> Gateway <-> Client E2E Link Suite", () => {
  let prisma: PrismaClient;
  let mongo: MongoHandle;
  let redis: Redis;

  let socialApp: FastifyInstance;
  let apiApp: FastifyInstance;
  let realtimeGw: RealtimeGatewayServer;
  let messagingWorker: MessagingWorker;
  let aiWorker: AiCognitionWorker;

  let apiUrl: string;
  let realtimeUrl: string;
  const otpMailbox = new Map<string, string>();
  const embedSpy = vi.fn(async (text: string) => deterministicUnitVec(text));
  const extractSpy = vi.fn(async (text: string) => {
    if (text.includes("tomorrow at 10 AM")) {
      return {
        intent: "EVENT" as const,
        actions: [
          {
            type: "CALENDAR_EVENT" as const,
            title: "Team sync",
            startTime: "2026-12-15T10:00:00+05:30"
          }
        ]
      };
    }
    return { intent: null, actions: [] };
  });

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
      redis,
      socialClient: createHttpSocialServiceClient(`http://127.0.0.1:${socialPort}`),
      r2Presigner: {
        async presignPut({ key }) {
          return `https://r2.e2e.local/${key}`;
        }
      },
      aiService: {
        embedQuery: embedSpy,
        async summarizeThread(msgs) {
          return {
            keyDecisions: msgs.length > 0 ? ["Proceed with v1 launch"] : [],
            actionItems: ["Run final load test"],
            mentions: ["@alice"]
          };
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

    aiWorker = new AiCognitionWorker({
      prisma,
      messagesCol: mongo.messages,
      redis,
      aiProvider: {
        embedText: embedSpy,
        extractIntentAndActions: extractSpy
      },
      blockMs: 50
    });
  });

  beforeEach(async () => {
    otpMailbox.clear();
    embedSpy.mockClear();
    extractSpy.mockClear();
    await redis.flushdb();
    await messagingWorker.ensureGroups();
    await aiWorker.ensureGroup();
    await mongo.messages.deleteMany({});
    await prisma.messageEmbedding.deleteMany();
    await prisma.conversationParticipant.deleteMany();
    await prisma.userContact.deleteMany();
    await prisma.conversation.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await aiWorker?.stop();
    await messagingWorker?.stop();
    await realtimeGw?.close();
    await apiApp?.close();
    await socialApp?.close();
    await redis?.quit();
    await mongo?.client.close();
    await prisma?.$disconnect();
  });

  it("links real-time send -> AI worker enrichment -> live WS push into client Dexie + semantic search isolation + catchup", async () => {
    const aliceApi = new KatsappApiClient({ baseUrl: apiUrl });
    const bobApi = new KatsappApiClient({ baseUrl: apiUrl });
    const charlieApi = new KatsappApiClient({ baseUrl: apiUrl });

    await aliceApi.requestOtp("alice-ai@katsapp.dev");
    const aliceAuth = await aliceApi.verifyOtp({
      phoneOrEmail: "alice-ai@katsapp.dev",
      otp: otpMailbox.get("alice-ai@katsapp.dev")!,
      displayName: "Alice"
    });

    await bobApi.requestOtp("bob-ai@katsapp.dev");
    const bobAuth = await bobApi.verifyOtp({
      phoneOrEmail: "bob-ai@katsapp.dev",
      otp: otpMailbox.get("bob-ai@katsapp.dev")!,
      displayName: "Bob"
    });

    await charlieApi.requestOtp("charlie-ai@katsapp.dev");
    const charlieAuth = await charlieApi.verifyOtp({
      phoneOrEmail: "charlie-ai@katsapp.dev",
      otp: otpMailbox.get("charlie-ai@katsapp.dev")!,
      displayName: "Charlie"
    });

    const aliceDb = createLocalDb(`alice_ai_${Math.random().toString(36).slice(2)}`);
    const aliceRt = new RealtimeClient(realtimeUrl);
    const aliceStore = createChatStore({ db: aliceDb, apiClient: aliceApi, realtime: aliceRt });
    await aliceStore.getState().initializeLocal(aliceAuth.user.id);

    const sharedConv = await aliceStore.getState().startDirectChatByLookup("bob-ai@katsapp.dev");
    const charliePrivate = await charlieApi.createGroupChat({
      title: "Charlie Secret",
      memberIds: [bobAuth.user.id]
    });

    aliceStore.getState().connectRealtime(aliceAuth.user.id, aliceAuth.accessToken);
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (aliceStore.getState().isConnected) {
          clearInterval(t);
          resolve();
        }
      }, 25);
    });

    // 1. Send trivial "ok" -> skipped by heuristic gate
    const trivialMsg = await aliceStore.getState().sendMessage({
      conversationId: sharedConv.id,
      contentType: "TEXT",
      bodyText: "ok"
    });

    // 2. Send actionable wifi + schedule message -> enriched & pushed live via WS
    const actionMsg = await aliceStore.getState().sendMessage({
      conversationId: sharedConv.id,
      contentType: "TEXT",
      bodyText: "Our wifi password is katsapp and team sync tomorrow at 10 AM"
    });

    // Wait for both messages to enter MongoDB via messagingWorker
    await new Promise((resolve) => setTimeout(resolve, 150));
    await messagingWorker.processAllOnce();
    await aiWorker.processOnce();

    // Also let Charlie send a private wifi message
    const charlieRt = new RealtimeClient(realtimeUrl);
    const charlieDb = createLocalDb(`charlie_ai_${Math.random().toString(36).slice(2)}`);
    const charlieStore = createChatStore({
      db: charlieDb,
      apiClient: charlieApi,
      realtime: charlieRt
    });
    await charlieStore.getState().initializeLocal(charlieAuth.user.id);
    charlieStore.getState().connectRealtime(charlieAuth.user.id, charlieAuth.accessToken);
    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (charlieStore.getState().isConnected) {
          clearInterval(t);
          resolve();
        }
      }, 25);
    });
    await charlieStore.getState().sendMessage({
      conversationId: charliePrivate.conversation.id,
      contentType: "TEXT",
      bodyText: "Secret wifi password for Charlie only"
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    await messagingWorker.processAllOnce();
    await aiWorker.processOnce();

    // Verify "ok" was skipped (only 2 substantive messages triggered embed/extract)
    expect(embedSpy).toHaveBeenCalledTimes(2);
    expect(extractSpy).toHaveBeenCalledTimes(2);
    const trivialMongo = await mongo.messages.findOne({ _id: trivialMsg.id });
    expect(trivialMongo?.aiMeta.status).toBe("SKIPPED");

    // Verify Alice's local Dexie message received live message:ai_enriched via WebSocket!
    await new Promise<void>((resolve) => {
      const t = setInterval(async () => {
        const m = await aliceDb.messages.get(actionMsg.id);
        if (m?.aiMeta.status === "ENRICHED") {
          clearInterval(t);
          resolve();
        }
      }, 30);
    });
    const aliceLocalMsg = await aliceDb.messages.get(actionMsg.id);
    expect(aliceLocalMsg?.aiMeta.intent).toBe("EVENT");
    expect(aliceLocalMsg?.aiMeta.actions[0]?.title).toBe("Team sync");

    // Verify Alice's semantic search never leaks Charlie's private wifi message
    const searchRes = await aliceStore.getState().searchSemantic("wifi password");
    expect(searchRes.results).toHaveLength(1);
    expect(searchRes.results[0]?.messageId).toBe(actionMsg.id);

    // Verify Bob's unread thread catchup summarizes the shared conversation
    const bobCatchup = await bobApi.catchupConversation(sharedConv.id);
    expect(bobCatchup.unreadCount).toBe(2);
    expect(bobCatchup.summary.keyDecisions).toEqual(["Proceed with v1 launch"]);

    aliceRt.disconnect();
    charlieRt.disconnect();
    await aliceDb.delete();
    await charlieDb.delete();
  });
});
