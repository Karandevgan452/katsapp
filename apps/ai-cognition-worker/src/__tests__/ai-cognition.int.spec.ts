import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";
import { connectMongo, ensureMongoIndexes, type MongoHandle, upsertMessageIdempotent } from "@katsapp/db-mongo";
import { createPostgresClient, EMBEDDING_DIMENSIONS, type PrismaClient, searchSemanticEmbeddings } from "@katsapp/db-postgres";
import { createRedisClient, publishStreamEvent, REDIS_KEYS } from "@katsapp/event-bus";
import { generateUuidV7, STREAM_NAMES } from "@katsapp/shared-types";
import { AiCognitionWorker } from "../worker.js";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://katsapp:testpassword@localhost:5433/katsapp_test";
const DIRECT_URL = process.env.DIRECT_URL ?? DATABASE_URL;
const MONGO_URI = process.env.MONGO_URI ?? "mongodb://localhost:27018/katsapp_test";
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPostgresPkgRoot = path.resolve(__dirname, "../../../../packages/db-postgres");

function makeTestVector(axis = 0): number[] {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  vec[axis] = 1;
  return vec;
}

describe("@katsapp/ai-cognition-worker integration", () => {
  let prisma: PrismaClient;
  let mongo: MongoHandle;
  let redis: Redis;
  let sub: Redis;
  let worker: AiCognitionWorker;

  const embedSpy = vi.fn(async () => makeTestVector(3));
  const extractSpy = vi.fn(async () => ({
    intent: "EVENT" as const,
    actions: [
      {
        type: "CALENDAR_EVENT" as const,
        title: "Team sync",
        startTime: "2026-12-15T10:00:00+05:30"
      }
    ]
  }));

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
    sub = createRedisClient(REDIS_URL);

    worker = new AiCognitionWorker({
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
    embedSpy.mockClear();
    extractSpy.mockClear();
    await redis.flushdb();
    await worker.ensureGroup();
    await mongo.messages.deleteMany({});
    await prisma.messageEmbedding.deleteMany();
    await prisma.conversationParticipant.deleteMany();
    await prisma.userContact.deleteMany();
    await prisma.conversation.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await worker?.stop();
    await Promise.all([redis?.quit(), sub?.quit()]);
    await mongo?.client.close();
    await prisma?.$disconnect();
  });

  it("skips trivial messages with zero AI calls and enriches substantive messages across pgvector, MongoDB, and Pub/Sub", async () => {
    const alice = await prisma.user.create({
      data: { phoneOrEmail: "alice@ai.dev", displayName: "Alice" }
    });
    const conv = await prisma.conversation.create({
      data: {
        type: "GROUP",
        title: "AI Test",
        participants: { create: [{ userId: alice.id, role: "ADMIN" }] }
      }
    });

    const trivialId = generateUuidV7(1_700_000_000_000);
    const actionableId = generateUuidV7(1_700_000_001_000);

    await upsertMessageIdempotent(mongo.messages, {
      _id: trivialId,
      convId: conv.id,
      senderId: alice.id,
      type: "TEXT",
      body: "ok",
      replyTo: null,
      media: null,
      reactions: [],
      receipts: { deliveredTo: [], readBy: [] },
      aiMeta: { status: "PENDING", intent: null, actions: [] },
      isDeleted: false,
      createdAt: new Date()
    });

    await upsertMessageIdempotent(mongo.messages, {
      _id: actionableId,
      convId: conv.id,
      senderId: alice.id,
      type: "TEXT",
      body: "Team sync tomorrow at 10 AM",
      replyTo: null,
      media: null,
      reactions: [],
      receipts: { deliveredTo: [], readBy: [] },
      aiMeta: { status: "PENDING", intent: null, actions: [] },
      isDeleted: false,
      createdAt: new Date()
    });

    const pubsubMessages: string[] = [];
    await sub.subscribe(REDIS_KEYS.pubsubConv(conv.id));
    sub.on("message", (_ch, msg) => {
      pubsubMessages.push(msg);
    });

    await publishStreamEvent(redis, STREAM_NAMES.MESSAGES_INGEST, {
      messageId: trivialId,
      conversationId: conv.id,
      senderId: alice.id,
      contentType: "TEXT",
      bodyText: "ok",
      replyToMessageId: null,
      media: null,
      createdAt: new Date().toISOString()
    });

    await publishStreamEvent(redis, STREAM_NAMES.MESSAGES_INGEST, {
      messageId: actionableId,
      conversationId: conv.id,
      senderId: alice.id,
      contentType: "TEXT",
      bodyText: "Team sync tomorrow at 10 AM",
      replyToMessageId: null,
      media: null,
      createdAt: new Date().toISOString()
    });

    const processed = await worker.processOnce();
    expect(processed).toBe(2);

    // Zero LLM/embedding calls for "ok", exactly 1 call for "Team sync tomorrow at 10 AM"
    expect(embedSpy).toHaveBeenCalledTimes(1);
    expect(extractSpy).toHaveBeenCalledTimes(1);

    const trivialDoc = await mongo.messages.findOne({ _id: trivialId });
    expect(trivialDoc?.aiMeta.status).toBe("SKIPPED");

    const enrichedDoc = await mongo.messages.findOne({ _id: actionableId });
    expect(enrichedDoc?.aiMeta.status).toBe("ENRICHED");
    expect(enrichedDoc?.aiMeta.intent).toBe("EVENT");
    expect(enrichedDoc?.aiMeta.actions[0]?.title).toBe("Team sync");

    // Embedding stored in pgvector and queryable
    const vectorHits = await searchSemanticEmbeddings(prisma, {
      userId: alice.id,
      queryEmbedding: makeTestVector(3),
      limit: 5
    });
    expect(vectorHits).toHaveLength(1);
    expect(vectorHits[0]?.messageId).toBe(actionableId);

    // Pub/Sub message:ai_enriched emitted
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(pubsubMessages).toHaveLength(1);
    const parsedEvent = JSON.parse(pubsubMessages[0] ?? "{}") as {
      event: string;
      payload: { messageId: string };
    };
    expect(parsedEvent.event).toBe("message:ai_enriched");
    expect(parsedEvent.payload.messageId).toBe(actionableId);
  });
});
