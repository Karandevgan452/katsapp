import { describe, expect, it, vi } from "vitest";
import {
  EMBEDDING_DIMENSIONS,
  formatPgVector,
  isRetryablePostgresError,
  searchSemanticEmbeddings,
  upsertMessageEmbedding,
  withColdStartRetry
} from "../index.js";

describe("withColdStartRetry", () => {
  it("retries transient Neon cold-start errors with exponential backoff", async () => {
    const sleepCalls: number[] = [];
    const op = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce({ code: "P1001", message: "Can't reach database server" })
      .mockRejectedValueOnce({ code: "P1017", message: "Connection terminated" })
      .mockResolvedValueOnce("ok");

    const result = await withColdStartRetry(op, {
      maxAttempts: 3,
      baseDelayMs: 100,
      sleepFn: async (ms) => {
        sleepCalls.push(ms);
      }
    });

    expect(result).toBe("ok");
    expect(op).toHaveBeenCalledTimes(3);
    expect(sleepCalls).toEqual([100, 200]);
  });

  it("does not retry non-transient constraint errors", async () => {
    const op = vi.fn<() => Promise<string>>().mockRejectedValue({
      code: "P2002",
      message: "Unique constraint failed"
    });

    expect(isRetryablePostgresError({ code: "P2002" })).toBe(false);
    await expect(
      withColdStartRetry(op, { maxAttempts: 3, sleepFn: async () => {} })
    ).rejects.toEqual({
      code: "P2002",
      message: "Unique constraint failed"
    });
    expect(op).toHaveBeenCalledTimes(1);
  });
});

describe("pgvector helpers", () => {
  it("validates 768 dimensions and finite floats", () => {
    const valid = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => i * 0.001);
    const formatted = formatPgVector(valid);
    expect(formatted.startsWith("[0,0.001,")).toBe(true);
    expect(formatted.endsWith("]")).toBe(true);

    expect(() => formatPgVector([0.1, 0.2])).toThrow("Expected 768-dimensional embedding");

    const withNaN = [...valid];
    withNaN[10] = Number.NaN;
    expect(() => formatPgVector(withNaN)).toThrow("non-finite value at index 10");
  });

  it("executes parameterized upsert and scoped semantic search queries", async () => {
    const executeRaw = vi.fn().mockResolvedValue(1);
    const queryRaw = vi.fn().mockResolvedValue([
      {
        message_id: "0193c8a1-7b20-7000-8000-000000000001",
        conversation_id: "c8d1f2a0-4e11-4b22-9a10-112233445566",
        snippet: "wifi password is katsapp-guest",
        score: 0.94,
        created_at: new Date("2026-12-14T10:00:00Z")
      }
    ]);

    const embedding = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0.01);

    await upsertMessageEmbedding(
      { $executeRaw: executeRaw },
      {
        messageId: "0193c8a1-7b20-7000-8000-000000000001",
        conversationId: "c8d1f2a0-4e11-4b22-9a10-112233445566",
        senderId: "123e4567-e89b-12d3-a456-426614174000",
        snippet: "wifi password is katsapp-guest",
        embedding,
        createdAt: new Date("2026-12-14T10:00:00Z")
      }
    );
    expect(executeRaw).toHaveBeenCalledTimes(1);

    const hits = await searchSemanticEmbeddings(
      { $queryRaw: queryRaw },
      {
        userId: "123e4567-e89b-12d3-a456-426614174000",
        queryEmbedding: embedding,
        limit: 5
      }
    );

    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.score).toBe(0.94);
  });
});
