import { execSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateUuidV7 } from "@katsapp/shared-types";
import {
  createPostgresClient,
  EMBEDDING_DIMENSIONS,
  type PrismaClient,
  searchSemanticEmbeddings,
  upsertMessageEmbedding
} from "../index.js";

const DEFAULT_TEST_PG = "postgresql://katsapp:testpassword@localhost:5433/katsapp_test";
const DATABASE_URL = process.env.DATABASE_URL ?? DEFAULT_TEST_PG;
const DIRECT_URL = process.env.DIRECT_URL ?? DATABASE_URL;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "../..");

function makeUnitVector(axis: number): number[] {
  const vec = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0);
  vec[axis] = 1;
  return vec;
}

describe("@katsapp/db-postgres integration", () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    execSync("pnpm exec prisma migrate deploy", {
      cwd: pkgRoot,
      env: { ...process.env, DATABASE_URL, DIRECT_URL },
      stdio: "pipe"
    });
    prisma = createPostgresClient({ datasourceUrl: DATABASE_URL });
    await prisma.$connect();
  });

  beforeEach(async () => {
    await prisma.messageEmbedding.deleteMany();
    await prisma.conversationParticipant.deleteMany();
    await prisma.userContact.deleteMany();
    await prisma.conversation.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("enforces relational constraints, cascade deletes, and HNSW participant-scoped vector search", async () => {
    const userA = await prisma.user.create({
      data: { phoneOrEmail: "+911111111111", displayName: "Alice" }
    });
    const userB = await prisma.user.create({
      data: { phoneOrEmail: "+912222222222", displayName: "Bob" }
    });

    const sharedConv = await prisma.conversation.create({
      data: {
        type: "DIRECT",
        participants: {
          create: [
            { userId: userA.id, role: "MEMBER" },
            { userId: userB.id, role: "MEMBER" }
          ]
        }
      }
    });

    const privateConvB = await prisma.conversation.create({
      data: {
        type: "GROUP",
        title: "Bob Private",
        participants: {
          create: [{ userId: userB.id, role: "ADMIN" }]
        }
      }
    });

    const sharedMsgId = generateUuidV7(1_700_000_000_000);
    const privateMsgId = generateUuidV7(1_700_000_001_000);

    await upsertMessageEmbedding(prisma, {
      messageId: sharedMsgId,
      conversationId: sharedConv.id,
      senderId: userB.id,
      snippet: "Shared wifi password is alpha",
      embedding: makeUnitVector(0),
      createdAt: new Date("2026-12-14T10:00:00Z")
    });

    // Even closer or identical vector in Bob's private conversation must NOT leak to Alice
    await upsertMessageEmbedding(prisma, {
      messageId: privateMsgId,
      conversationId: privateConvB.id,
      senderId: userB.id,
      snippet: "Secret admin token",
      embedding: makeUnitVector(0),
      createdAt: new Date("2026-12-14T10:01:00Z")
    });

    const aliceHits = await searchSemanticEmbeddings(prisma, {
      userId: userA.id,
      queryEmbedding: makeUnitVector(0),
      limit: 10
    });

    expect(aliceHits).toHaveLength(1);
    expect(aliceHits[0]?.messageId).toBe(sharedMsgId);
    expect(aliceHits[0]?.conversationId).toBe(sharedConv.id);

    // Verify invalid conversation type violates CHECK constraint
    await expect(
      prisma.conversation.create({ data: { type: "INVALID" } })
    ).rejects.toThrow();

    // Verify cascade delete removes conversation embeddings
    await prisma.conversation.delete({ where: { id: sharedConv.id } });
    const remainingForShared = await prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*) AS count FROM message_embeddings WHERE message_id = ${sharedMsgId}
    `;
    expect(Number(remainingForShared[0]?.count ?? 0)).toBe(0);
  });
});
