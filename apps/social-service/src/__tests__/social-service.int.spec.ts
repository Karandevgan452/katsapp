import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import supertest from "supertest";
import { createPostgresClient, type PrismaClient } from "@katsapp/db-postgres";
import { createRedisClient, getCachedConversationMembers } from "@katsapp/event-bus";
import { buildSocialServiceApp } from "../app.js";

const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgresql://katsapp:testpassword@localhost:5433/katsapp_test";
const DIRECT_URL = process.env.DIRECT_URL ?? DATABASE_URL;
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6380";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPostgresPkgRoot = path.resolve(__dirname, "../../../../packages/db-postgres");

describe("@katsapp/social-service integration", () => {
  let prisma: PrismaClient;
  let redis: Redis;
  let app: FastifyInstance;
  let capturedOtp = "";

  beforeAll(async () => {
    execSync("pnpm exec prisma migrate deploy", {
      cwd: dbPostgresPkgRoot,
      env: { ...process.env, DATABASE_URL, DIRECT_URL },
      stdio: "pipe"
    });
    prisma = createPostgresClient({ datasourceUrl: DATABASE_URL });
    redis = createRedisClient(REDIS_URL);
    await prisma.$connect();
    await redis.ping();

    app = buildSocialServiceApp({
      prisma,
      redis,
      otpSender: {
        async sendOtp(_target, code) {
          capturedOtp = code;
        }
      }
    });
    await app.ready();
  });

  beforeEach(async () => {
    capturedOtp = "";
    await redis.flushdb();
    await prisma.messageEmbedding.deleteMany();
    await prisma.conversationParticipant.deleteMany();
    await prisma.userContact.deleteMany();
    await prisma.conversation.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await app?.close();
    await redis?.quit();
    await prisma?.$disconnect();
  });

  it("handles OTP rate limiting, verification, user upsert, and refresh replay detection", async () => {
    const api = supertest(app.server);
    const phone = "+919876543210";

    // Invalid OTP before requesting
    const preVerify = await api
      .post("/internal/auth/otp/verify")
      .send({ phoneOrEmail: phone, otp: "123456" });
    expect(preVerify.status).toBe(401);

    // 3 allowed OTP requests, 4th rate limited
    for (let i = 0; i < 3; i += 1) {
      const res = await api.post("/internal/auth/otp/request").send({ phoneOrEmail: phone });
      expect(res.status).toBe(200);
    }
    const rateLimited = await api.post("/internal/auth/otp/request").send({ phoneOrEmail: phone });
    expect(rateLimited.status).toBe(429);

    // Wrong OTP rejected (401)
    const wrongOtp = await api
      .post("/internal/auth/otp/verify")
      .send({ phoneOrEmail: phone, otp: capturedOtp === "000000" ? "111111" : "000000" });
    expect(wrongOtp.status).toBe(401);

    // Valid OTP creates user and issues refresh token
    const verified = await api
      .post("/internal/auth/otp/verify")
      .send({ phoneOrEmail: phone, otp: capturedOtp, displayName: "Karan" });
    expect(verified.status).toBe(200);
    expect(verified.body.user.displayName).toBe("Karan");
    const firstRefresh = verified.body.refreshToken as string;

    // Rotate refresh token once -> succeeds
    const rotated = await api.post("/internal/auth/refresh").send({ refreshToken: firstRefresh });
    expect(rotated.status).toBe(200);
    const secondRefresh = rotated.body.refreshToken as string;
    expect(secondRefresh).not.toBe(firstRefresh);

    // Replay attack: reusing old firstRefresh returns 401 and revokes entire family
    const replay = await api.post("/internal/auth/refresh").send({ refreshToken: firstRefresh });
    expect(replay.status).toBe(401);
    expect(replay.body.error).toBe("REFRESH_TOKEN_REUSE_DETECTED");

    // Subsequent use of secondRefresh from compromised family also rejected
    const familyDead = await api
      .post("/internal/auth/refresh")
      .send({ refreshToken: secondRefresh });
    expect(familyDead.status).toBe(401);
  });

  it("enforces idempotent 1:1 chats, group ADMIN RBAC, Redis cache invalidation, and blocklists", async () => {
    const api = supertest(app.server);
    const alice = await prisma.user.create({
      data: { phoneOrEmail: "alice@katsapp.dev", displayName: "Alice" }
    });
    const bob = await prisma.user.create({
      data: { phoneOrEmail: "bob@katsapp.dev", displayName: "Bob" }
    });
    const charlie = await prisma.user.create({
      data: { phoneOrEmail: "charlie@katsapp.dev", displayName: "Charlie" }
    });

    // Idempotent 1:1 chat creation
    const dm1 = await api
      .post("/internal/conversations/direct")
      .send({ userId: alice.id, targetUserId: bob.id });
    expect(dm1.status).toBe(201);
    expect(dm1.body.created).toBe(true);

    const dm2 = await api
      .post("/internal/conversations/direct")
      .send({ userId: bob.id, targetUserId: alice.id });
    expect(dm2.status).toBe(200);
    expect(dm2.body.created).toBe(false);
    expect(dm2.body.conversation.id).toBe(dm1.body.conversation.id);

    // Group creation + ADMIN RBAC + Redis cache invalidation
    const groupRes = await api.post("/internal/conversations/group").send({
      creatorId: alice.id,
      title: "Launch Squad",
      memberIds: [bob.id]
    });
    expect(groupRes.status).toBe(201);
    const groupId = groupRes.body.conversation.id as string;
    expect((await getCachedConversationMembers(redis, groupId)).sort()).toEqual(
      [alice.id, bob.id].sort()
    );

    // Non-admin Bob cannot add Charlie -> 403
    const forbiddenAdd = await api
      .post(`/internal/conversations/${groupId}/members`)
      .send({ actorUserId: bob.id, userId: charlie.id });
    expect(forbiddenAdd.status).toBe(403);

    // Admin Alice adds Charlie -> 200 & invalidates Redis cache
    const allowedAdd = await api
      .post(`/internal/conversations/${groupId}/members`)
      .send({ actorUserId: alice.id, userId: charlie.id });
    expect(allowedAdd.status).toBe(200);
    expect(await getCachedConversationMembers(redis, groupId)).toEqual([]);

    // Block enforcement: Charlie blocks Alice -> 1:1 chat creation rejected (403)
    const blockRes = await api
      .post(`/internal/contacts/${alice.id}/block`)
      .send({ ownerId: charlie.id });
    expect(blockRes.status).toBe(200);

    const blockedDm = await api
      .post("/internal/conversations/direct")
      .send({ userId: alice.id, targetUserId: charlie.id });
    expect(blockedDm.status).toBe(403);

    // User lookup by phoneOrEmail + conversation list participant user metadata + mute toggle
    const lookupRes = await api.get("/internal/users/lookup?phoneOrEmail=bob%40katsapp.dev");
    expect(lookupRes.status).toBe(200);
    expect(lookupRes.body.user.id).toBe(bob.id);

    const listRes = await api.get(`/internal/conversations?userId=${alice.id}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.conversations[0]?.participants[0]?.user?.displayName).toBeDefined();

    const muteRes = await api
      .patch(`/internal/conversations/${groupId}/mute`)
      .send({ userId: alice.id, isMuted: true });
    expect(muteRes.status).toBe(200);
    expect(muteRes.body.participant.isMuted).toBe(true);
  });
});
