import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Redis } from "ioredis";
import { connectMongo, ensureMongoIndexes, type MongoHandle } from "@katsapp/db-mongo";
import { createPostgresClient, type PrismaClient } from "@katsapp/db-postgres";
import { addUserSocket, createRedisClient, publishStreamEvent } from "@katsapp/event-bus";
import { generateUuidV7, STREAM_NAMES } from "@katsapp/shared-types";
import { MessagingWorker, type PushNotificationPayload } from "../worker.js";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://katsapp:testpassword@localhost:5433/katsapp_test";
const DIRECT_URL = process.env.DIRECT_URL ?? DATABASE_URL;
const MONGO_URI = process.env.MONGO_URI ?? "mongodb://localhost:27018/katsapp_test";
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPostgresPkgRoot = path.resolve(__dirname, "../../../../packages/db-postgres");

describe("@katsapp/messaging-service integration", () => {
  let prisma: PrismaClient;
  let mongo: MongoHandle;
  let redis: Redis;
  let worker: MessagingWorker;
  const pushSpy = vi.fn<(p: PushNotificationPayload) => Promise<void>>(async () => {});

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

    worker = new MessagingWorker({
      prisma,
      messagesCol: mongo.messages,
      redis,
      pushNotifier: { sendPush: pushSpy },
      blockMs: 50
    });
  });

  beforeEach(async () => {
    pushSpy.mockClear();
    await redis.flushdb();
    await worker.ensureGroups();
    await mongo.messages.deleteMany({});
    await prisma.messageEmbedding.deleteMany();
    await prisma.conversationParticipant.deleteMany();
    await prisma.userContact.deleteMany();
    await prisma.conversation.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await worker?.stop();
    await redis?.quit();
    await mongo?.client.close();
    await prisma?.$disconnect();
  });

  it("persists messages idempotently, updates Postgres watermarks, batches receipts, and pushes to offline users", async () => {
    const alice = await prisma.user.create({
      data: { phoneOrEmail: "alice@msg.dev", displayName: "Alice" }
    });
    const bob = await prisma.user.create({
      data: { phoneOrEmail: "bob@msg.dev", displayName: "Bob" }
    });
    const carol = await prisma.user.create({
      data: { phoneOrEmail: "carol@msg.dev", displayName: "Carol" }
    });

    const conv = await prisma.conversation.create({
      data: {
        type: "GROUP",
        title: "Engineering",
        participants: {
          create: [
            { userId: alice.id, role: "ADMIN" },
            { userId: bob.id, role: "MEMBER" },
            { userId: carol.id, role: "MEMBER" }
          ]
        }
      }
    });

    // Bob is online (has active socket); Carol is offline (no sockets)
    await addUserSocket(redis, bob.id, "sock-bob-1");

    const msgId = generateUuidV7(1_700_000_000_000);
    const eventPayload = {
      messageId: msgId,
      conversationId: conv.id,
      senderId: alice.id,
      contentType: "TEXT",
      bodyText: "Idempotent message body",
      replyToMessageId: null,
      media: null,
      createdAt: "2026-12-14T10:00:00.000Z"
    };

    // Emit duplicate stream events with the same client UUIDv7
    await publishStreamEvent(redis, STREAM_NAMES.MESSAGES_INGEST, eventPayload);
    await publishStreamEvent(redis, STREAM_NAMES.MESSAGES_INGEST, eventPayload);

    const processedMsgs = await worker.processMessagesOnce();
    expect(processedMsgs).toBe(2);

    // Only 1 document in MongoDB despite 2 events
    const mongoDocs = await mongo.messages.find({ convId: conv.id }).toArray();
    expect(mongoDocs).toHaveLength(1);
    expect(mongoDocs[0]?._id).toBe(msgId);

    // Neon Postgres conversation watermark updated
    const updatedConv = await prisma.conversation.findUnique({ where: { id: conv.id } });
    expect(updatedConv?.lastMessageId).toBe(msgId);
    expect(updatedConv?.lastMessagePreview).toBe("Idempotent message body");

    // Offline push triggered only for Carol (not Alice sender, not online Bob)
    await worker.processNotificationsOnce();
    expect(pushSpy).toHaveBeenCalledTimes(2); // 2 events -> both check offline Carol; never Bob or Alice
    for (const call of pushSpy.mock.calls) {
      expect(call[0].recipientUserId).toBe(carol.id);
    }

    // Receipt update (READ) advances MongoDB receipts.readBy and Postgres lastReadMessageId
    await publishStreamEvent(redis, STREAM_NAMES.RECEIPTS_BATCH, {
      conversationId: conv.id,
      userId: bob.id,
      upToMessageId: msgId,
      status: "READ",
      updatedAt: "2026-12-14T10:01:00.000Z"
    });
    await worker.processReceiptsOnce();

    const docAfterReceipt = await mongo.messages.findOne({ _id: msgId });
    expect(docAfterReceipt?.receipts.readBy).toContain(bob.id);

    const bobParticipant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId: conv.id, userId: bob.id } }
    });
    expect(bobParticipant?.lastReadMessageId).toBe(msgId);
  });
});
