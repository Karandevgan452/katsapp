import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import supertest from "supertest";
import {
  connectMongo,
  ensureMongoIndexes,
  type MessageDocument,
  type MongoHandle,
  upsertMessageIdempotent
} from "@katsapp/db-mongo";
import {
  createPostgresClient,
  EMBEDDING_DIMENSIONS,
  type PrismaClient,
  upsertMessageEmbedding
} from "@katsapp/db-postgres";
import { createRedisClient } from "@katsapp/event-bus";
import { generateUuidV7, MAX_MEDIA_SIZE_BYTES } from "@katsapp/shared-types";
import { buildApiGatewayApp } from "../app.js";
import { signAccessToken } from "../jwt.js";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://katsapp:testpassword@localhost:5433/katsapp_test";
const DIRECT_URL = process.env.DIRECT_URL ?? DATABASE_URL;
const MONGO_URI = process.env.MONGO_URI ?? "mongodb://localhost:27018/katsapp_test";
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";
const JWT_SECRET = "integration-jwt-secret-key-minimum-32-chars";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPostgresPkgRoot = path.resolve(__dirname, "../../../../packages/db-postgres");

describe("@katsapp/api-gateway integration", () => {
  let prisma: PrismaClient;
  let mongo: MongoHandle;
  let redis: Redis;
  let app: FastifyInstance;
  const presignMock = vi.fn(async ({ key }: { key: string }) => `https://r2.example.com/${key}?sig=1`);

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

    app = buildApiGatewayApp({
      prisma,
      mongoDb: mongo.db,
      messagesCol: mongo.messages,
      redis,
      socialClient: {
        async forward() {
          return { status: 200, body: { ok: true } };
        }
      },
      r2Presigner: { presignPut: presignMock },
      jwtSecret: JWT_SECRET
    });
    await app.ready();
  });

  beforeEach(async () => {
    presignMock.mockClear();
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
    await app?.close();
    await redis?.quit();
    await mongo?.client.close();
    await prisma?.$disconnect();
  });

  it("enforces JWT auth and validates R2 media presign MIME and size constraints", async () => {
    const api = supertest(app.server);
    const unauth = await api.post("/v1/media/presign").send({});
    expect(unauth.status).toBe(401);

    const token = await signAccessToken(
      { userId: "123e4567-e89b-12d3-a456-426614174000", phoneOrEmail: "a@b.com" },
      JWT_SECRET
    );

    const badMime = await api
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${token}`)
      .send({
        fileName: "payload.exe",
        mimeType: "application/x-msdownload",
        fileSizeBytes: 1024,
        purpose: "CHAT"
      });
    expect(badMime.status).toBe(400);

    const badScript = await api
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${token}`)
      .send({
        fileName: "run.sh",
        mimeType: "application/x-sh",
        fileSizeBytes: 512,
        purpose: "CHAT"
      });
    expect(badScript.status).toBe(400);

    const tooLarge = await api
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${token}`)
      .send({
        fileName: "big.mp4",
        mimeType: "video/mp4",
        fileSizeBytes: MAX_MEDIA_SIZE_BYTES + 1,
        purpose: "CHAT"
      });
    expect(tooLarge.status).toBe(400);

    const valid = await api
      .post("/v1/media/presign")
      .set("Authorization", `Bearer ${token}`)
      .send({
        fileName: "avatar.webp",
        mimeType: "image/webp",
        fileSizeBytes: 4096,
        purpose: "AVATAR"
      });
    expect(valid.status).toBe(200);
    expect(valid.body.expiresInSeconds).toBe(60);
    expect(valid.body.r2Key).toContain("avatar/123e4567-e89b-12d3-a456-426614174000/");
    expect(valid.body.uploadUrl).toContain("https://r2.example.com/");
    expect(presignMock).toHaveBeenCalledTimes(1);
  });

  it("returns strictly scoped, chronologically ordered delta sync messages", async () => {
    const api = supertest(app.server);
    const alice = await prisma.user.create({
      data: { phoneOrEmail: "alice@sync.dev", displayName: "Alice" }
    });
    const bob = await prisma.user.create({
      data: { phoneOrEmail: "bob@sync.dev", displayName: "Bob" }
    });

    const convAlice = await prisma.conversation.create({
      data: {
        type: "DIRECT",
        participants: { create: [{ userId: alice.id }, { userId: bob.id }] }
      }
    });
    const convOther = await prisma.conversation.create({
      data: {
        type: "GROUP",
        title: "Bob Private",
        participants: { create: [{ userId: bob.id, role: "ADMIN" }] }
      }
    });

    const cursorId = generateUuidV7(1_700_000_000_000);
    const missedIds = [
      generateUuidV7(1_700_000_001_000),
      generateUuidV7(1_700_000_002_000),
      generateUuidV7(1_700_000_003_000)
    ];

    const makeDoc = (_id: string, convId: string, body: string): MessageDocument => ({
      _id,
      convId,
      senderId: bob.id,
      type: "TEXT",
      body,
      replyTo: null,
      media: null,
      reactions: [],
      receipts: { deliveredTo: [], readBy: [] },
      aiMeta: { status: "PENDING", intent: null, actions: [] },
      isDeleted: false,
      createdAt: new Date()
    });

    await upsertMessageIdempotent(mongo.messages, makeDoc(cursorId, convAlice.id, "before-cursor"));
    for (const [idx, id] of missedIds.entries()) {
      await upsertMessageIdempotent(
        mongo.messages,
        makeDoc(id, convAlice.id, `missed-${idx + 1}`)
      );
    }
    // Message in another conversation Alice is not part of
    await upsertMessageIdempotent(
      mongo.messages,
      makeDoc(generateUuidV7(1_700_000_004_000), convOther.id, "private-bob")
    );

    const token = await signAccessToken(
      { userId: alice.id, phoneOrEmail: alice.phoneOrEmail },
      JWT_SECRET
    );
    const syncRes = await api
      .get(`/v1/sync/delta?cursor=${cursorId}`)
      .set("Authorization", `Bearer ${token}`);

    expect(syncRes.status).toBe(200);
    expect(syncRes.body.messages.map((m: MessageDocument) => m._id)).toEqual(missedIds);
    expect(syncRes.body.nextCursor).toBe(missedIds[2]);

    // Push subscription registration stores subscription in Redis
    const pushRes = await api
      .post("/v1/notifications/push-subscription")
      .set("Authorization", `Bearer ${token}`)
      .send({
        endpoint: "https://push.example.com/sub/1",
        keys: { p256dh: "key-p256", auth: "key-auth" }
      });
    expect(pushRes.status).toBe(200);
    expect(await redis.get(`push:sub:${alice.id}`)).toContain("https://push.example.com/sub/1");
  });

  it("enforces authorization isolation in semantic search and summarizes unread thread catch-up", async () => {
    const api = supertest(app.server);
    const alice = await prisma.user.create({
      data: { phoneOrEmail: "alice@search.dev", displayName: "Alice" }
    });
    const bob = await prisma.user.create({
      data: { phoneOrEmail: "bob@search.dev", displayName: "Bob" }
    });
    const charlie = await prisma.user.create({
      data: { phoneOrEmail: "charlie@search.dev", displayName: "Charlie" }
    });

    const sharedConv = await prisma.conversation.create({
      data: {
        type: "GROUP",
        title: "Shared Ops",
        participants: {
          create: [
            { userId: alice.id, role: "ADMIN" },
            { userId: bob.id, role: "MEMBER" }
          ]
        }
      }
    });

    const bobPrivateConv = await prisma.conversation.create({
      data: {
        type: "GROUP",
        title: "Bob Private",
        participants: { create: [{ userId: bob.id, role: "ADMIN" }] }
      }
    });

    const sharedMsgId = generateUuidV7(1_700_000_000_000);
    const privateMsgId = generateUuidV7(1_700_000_001_000);
    const sharedVec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    // Align with deterministic fallback vector for "wifi"
    const vec = await (await import("../ai.js"))
      .createConfiguredGatewayAiService()
      .embedQuery("wifi password");

    await upsertMessageEmbedding(prisma, {
      messageId: sharedMsgId,
      conversationId: sharedConv.id,
      senderId: bob.id,
      snippet: "wifi password is emerald-2026",
      embedding: vec,
      createdAt: new Date("2026-12-14T10:00:00Z")
    });
    await upsertMessageEmbedding(prisma, {
      messageId: privateMsgId,
      conversationId: bobPrivateConv.id,
      senderId: bob.id,
      snippet: "Bob private wifi password",
      embedding: sharedVec.map((_, i) => vec[i] ?? 0),
      createdAt: new Date("2026-12-14T10:01:00Z")
    });

    const aliceToken = await signAccessToken(
      { userId: alice.id, phoneOrEmail: alice.phoneOrEmail },
      JWT_SECRET
    );
    const charlieToken = await signAccessToken(
      { userId: charlie.id, phoneOrEmail: charlie.phoneOrEmail },
      JWT_SECRET
    );

    const searchRes = await api
      .post("/v1/search/semantic")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ query: "wifi password", limit: 10 });
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.results).toHaveLength(1);
    expect(searchRes.body.results[0].messageId).toBe(sharedMsgId);

    // Seed 30 unread messages in sharedConv for Alice
    const readWatermark = generateUuidV7(1_700_000_005_000);
    await prisma.conversationParticipant.update({
      where: { conversationId_userId: { conversationId: sharedConv.id, userId: alice.id } },
      data: { lastReadMessageId: readWatermark }
    });

    for (let i = 1; i <= 30; i += 1) {
      await upsertMessageIdempotent(mongo.messages, {
        _id: generateUuidV7(1_700_000_005_000 + i * 1000),
        convId: sharedConv.id,
        senderId: bob.id,
        type: "TEXT",
        body:
          i === 1
            ? "We decided to ship v1 tomorrow @alice"
            : i === 2
              ? "Please review the deployment checklist"
              : `Update ${i}`,
        replyTo: null,
        media: null,
        reactions: [],
        receipts: { deliveredTo: [], readBy: [] },
        aiMeta: { status: "PENDING", intent: null, actions: [] },
        isDeleted: false,
        createdAt: new Date()
      });
    }

    const catchupRes = await api
      .post(`/v1/conversations/${sharedConv.id}/catchup`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({});
    expect(catchupRes.status).toBe(200);
    expect(catchupRes.body.unreadCount).toBe(30);
    expect(catchupRes.body.summary.keyDecisions.length).toBeGreaterThanOrEqual(1);
    expect(catchupRes.body.summary.actionItems.length).toBeGreaterThanOrEqual(1);
    expect(catchupRes.body.summary.mentions).toContain("@alice");

    // Non-member Charlie is rejected with 403
    const forbiddenCatchup = await api
      .post(`/v1/conversations/${sharedConv.id}/catchup`)
      .set("Authorization", `Bearer ${charlieToken}`)
      .send({});
    expect(forbiddenCatchup.status).toBe(403);
  });

  it("creates 24h stories, excludes blocked contacts from feed, deduplicates views, and serves ICE config", async () => {
    const api = supertest(app.server);
    const alice = await prisma.user.create({
      data: { phoneOrEmail: "alice@story.dev", displayName: "Alice" }
    });
    const bob = await prisma.user.create({
      data: { phoneOrEmail: "bob@story.dev", displayName: "Bob" }
    });
    const blockedUser = await prisma.user.create({
      data: { phoneOrEmail: "blocked@story.dev", displayName: "Blocked" }
    });

    await prisma.userContact.createMany({
      data: [
        { ownerId: alice.id, contactUserId: bob.id, isBlocked: false },
        { ownerId: alice.id, contactUserId: blockedUser.id, isBlocked: true }
      ]
    });

    const [aliceToken, bobToken, blockedToken] = await Promise.all([
      signAccessToken({ userId: alice.id, phoneOrEmail: alice.phoneOrEmail }, JWT_SECRET),
      signAccessToken({ userId: bob.id, phoneOrEmail: bob.phoneOrEmail }, JWT_SECRET),
      signAccessToken(
        { userId: blockedUser.id, phoneOrEmail: blockedUser.phoneOrEmail },
        JWT_SECRET
      )
    ]);

    const bobStoryRes = await api
      .post("/v1/stories")
      .set("Authorization", `Bearer ${bobToken}`)
      .send({ mediaType: "TEXT", caption: "Bob status update", bgColor: "#059669" });
    expect(bobStoryRes.status).toBe(201);
    const bobStoryId = bobStoryRes.body.story._id as string;

    const blockedStoryRes = await api
      .post("/v1/stories")
      .set("Authorization", `Bearer ${blockedToken}`)
      .send({ mediaType: "TEXT", caption: "Should be hidden" });
    expect(blockedStoryRes.status).toBe(201);

    const feedRes = await api
      .get("/v1/stories/feed")
      .set("Authorization", `Bearer ${aliceToken}`);
    expect(feedRes.status).toBe(200);
    expect(feedRes.body.stories).toHaveLength(1);
    expect(feedRes.body.stories[0]._id).toBe(bobStoryId);
    expect(feedRes.body.stories[0].author.displayName).toBe("Bob");

    const view1 = await api
      .post(`/v1/stories/${bobStoryId}/view`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({});
    expect(view1.status).toBe(200);
    expect(view1.body.newlyRecorded).toBe(true);

    const view2 = await api
      .post(`/v1/stories/${bobStoryId}/view`)
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({});
    expect(view2.status).toBe(200);
    expect(view2.body.newlyRecorded).toBe(false);

    // Blocked user cannot view Alice's story
    const aliceStoryRes = await api
      .post("/v1/stories")
      .set("Authorization", `Bearer ${aliceToken}`)
      .send({ mediaType: "TEXT", caption: "Alice private status" });
    const blockedView = await api
      .post(`/v1/stories/${aliceStoryRes.body.story._id}/view`)
      .set("Authorization", `Bearer ${blockedToken}`)
      .send({});
    expect(blockedView.status).toBe(403);

    const iceRes = await api
      .get("/v1/calls/ice-servers")
      .set("Authorization", `Bearer ${aliceToken}`);
    expect(iceRes.status).toBe(200);
    expect(iceRes.body.iceServers.length).toBeGreaterThanOrEqual(1);
  });
});
