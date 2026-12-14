import { Prisma, type PrismaClient } from "@prisma/client";

export const EMBEDDING_DIMENSIONS = 768;

export interface UpsertEmbeddingInput {
  messageId: string;
  conversationId: string;
  senderId: string;
  snippet: string;
  embedding: number[];
  createdAt: Date;
}

export interface SemanticSearchParams {
  userId: string;
  queryEmbedding: number[];
  conversationId?: string;
  limit?: number;
}

export interface SemanticSearchHit {
  messageId: string;
  conversationId: string;
  snippet: string;
  score: number;
  createdAt: Date;
}

/**
 * Validates and formats a 768-dimensional embedding into pgvector literal syntax.
 */
export function formatPgVector(embedding: number[]): string {
  if (embedding.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Expected ${EMBEDDING_DIMENSIONS}-dimensional embedding, received ${embedding.length}`
    );
  }
  for (let i = 0; i < embedding.length; i += 1) {
    const val = embedding[i];
    if (val === undefined || !Number.isFinite(val)) {
      throw new Error(`Embedding contains non-finite value at index ${i}`);
    }
  }
  return `[${embedding.join(",")}]`;
}

export async function upsertMessageEmbedding(
  prisma: Pick<PrismaClient, "$executeRaw">,
  input: UpsertEmbeddingInput
): Promise<void> {
  const vectorLiteral = formatPgVector(input.embedding);
  await prisma.$executeRaw(
    Prisma.sql`
      INSERT INTO message_embeddings (
        message_id,
        conversation_id,
        sender_id,
        snippet,
        embedding,
        created_at
      )
      VALUES (
        ${input.messageId},
        ${input.conversationId}::uuid,
        ${input.senderId}::uuid,
        ${input.snippet},
        ${vectorLiteral}::vector,
        ${input.createdAt}
      )
      ON CONFLICT (message_id)
      DO UPDATE SET
        snippet = EXCLUDED.snippet,
        embedding = EXCLUDED.embedding
    `
  );
}

/**
 * Performs HNSW cosine similarity search strictly scoped to conversations the user participates in.
 */
export async function searchSemanticEmbeddings(
  prisma: Pick<PrismaClient, "$queryRaw">,
  params: SemanticSearchParams
): Promise<SemanticSearchHit[]> {
  const vectorLiteral = formatPgVector(params.queryEmbedding);
  const limit = Math.min(Math.max(params.limit ?? 15, 1), 50);

  const convFilter = params.conversationId
    ? Prisma.sql`AND me.conversation_id = ${params.conversationId}::uuid`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<
    Array<{
      message_id: string;
      conversation_id: string;
      snippet: string;
      score: number;
      created_at: Date;
    }>
  >(
    Prisma.sql`
      SELECT
        me.message_id,
        me.conversation_id::text AS conversation_id,
        me.snippet,
        1 - (me.embedding <=> ${vectorLiteral}::vector) AS score,
        me.created_at
      FROM message_embeddings me
      INNER JOIN conversation_participants cp
        ON cp.conversation_id = me.conversation_id
      WHERE cp.user_id = ${params.userId}::uuid
        ${convFilter}
      ORDER BY me.embedding <=> ${vectorLiteral}::vector ASC
      LIMIT ${limit}
    `
  );

  return rows.map((row) => ({
    messageId: row.message_id,
    conversationId: row.conversation_id,
    snippet: row.snippet,
    score: Number(row.score),
    createdAt: new Date(row.created_at)
  }));
}
