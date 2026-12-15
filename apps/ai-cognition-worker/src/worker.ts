import type { Collection } from "mongodb";
import type { Redis } from "ioredis";
import type { MessageDocument } from "@katsapp/db-mongo";
import {
  type PrismaClient,
  upsertMessageEmbedding,
  withColdStartRetry
} from "@katsapp/db-postgres";
import {
  ackStreamMessages,
  ensureConsumerGroup,
  publishConversationEvent,
  readConsumerGroup
} from "@katsapp/event-bus";
import {
  type AiMeta,
  CONSUMER_GROUPS,
  STREAM_NAMES,
  StreamMessageIngestPayloadSchema
} from "@katsapp/shared-types";
import { buildCompactSnippet, evaluateHeuristicGate } from "./heuristic.js";
import { type AiProvider, parseExtractionSafely, validateEmbeddingDimensions } from "./providers.js";

export interface AiCognitionWorkerDeps {
  prisma: PrismaClient;
  messagesCol: Collection<MessageDocument>;
  redis: Redis;
  aiProvider: AiProvider;
  consumerName?: string;
  blockMs?: number;
}

export class AiCognitionWorker {
  private readonly prisma: PrismaClient;
  private readonly messagesCol: Collection<MessageDocument>;
  private readonly redis: Redis;
  private readonly aiProvider: AiProvider;
  private readonly consumerName: string;
  private readonly blockMs: number;
  private running = false;
  private loopPromise: Promise<void> | null = null;

  constructor(deps: AiCognitionWorkerDeps) {
    this.prisma = deps.prisma;
    this.messagesCol = deps.messagesCol;
    this.redis = deps.redis;
    this.aiProvider = deps.aiProvider;
    this.consumerName = deps.consumerName ?? `ai-worker-${process.pid}`;
    this.blockMs = deps.blockMs ?? 200;
  }

  async ensureGroup(): Promise<void> {
    await ensureConsumerGroup(this.redis, STREAM_NAMES.MESSAGES_INGEST, CONSUMER_GROUPS.AI);
  }

  async processOnce(): Promise<number> {
    const entries = await readConsumerGroup<unknown>(
      this.redis,
      STREAM_NAMES.MESSAGES_INGEST,
      CONSUMER_GROUPS.AI,
      this.consumerName,
      { count: 25, blockMs: this.blockMs }
    );
    if (entries.length === 0) {
      return 0;
    }

    const ackIds: string[] = [];

    for (const entry of entries) {
      const parsed = StreamMessageIngestPayloadSchema.safeParse(entry.payload);
      if (!parsed.success) {
        ackIds.push(entry.entryId);
        continue;
      }

      const payload = parsed.data;
      const sender = await withColdStartRetry(() =>
        this.prisma.user.findUnique({
          where: { id: payload.senderId },
          select: { aiFeaturesEnabled: true }
        })
      );

      // Gate 1: User opt-out or Heuristic filter
      const decision = evaluateHeuristicGate(payload.contentType, payload.bodyText);
      if (sender?.aiFeaturesEnabled === false || !decision.shouldProcess) {
        const skippedMeta: AiMeta = { status: "SKIPPED", intent: null, actions: [] };
        await this.messagesCol.updateOne(
          { _id: payload.messageId },
          { $set: { aiMeta: skippedMeta } }
        );
        ackIds.push(entry.entryId);
        continue;
      }

      const body = payload.bodyText!.trim();
      const snippet = buildCompactSnippet(body);

      // Gate 2: Semantic Memory Embedding -> pgvector
      const rawVector = await this.aiProvider.embedText(body);
      const embedding = validateEmbeddingDimensions(rawVector);

      await withColdStartRetry(() =>
        upsertMessageEmbedding(this.prisma, {
          messageId: payload.messageId,
          conversationId: payload.conversationId,
          senderId: payload.senderId,
          snippet,
          embedding,
          createdAt: new Date(payload.createdAt)
        })
      );

      // Gate 3: Structured Intent & Action Extraction -> MongoDB aiMeta + Pub/Sub
      const rawExtraction = await this.aiProvider.extractIntentAndActions(body);
      const extraction = parseExtractionSafely(rawExtraction);

      const enrichedMeta: AiMeta = {
        status: "ENRICHED",
        intent: extraction.intent,
        actions: extraction.actions
      };

      await this.messagesCol.updateOne(
        { _id: payload.messageId },
        { $set: { aiMeta: enrichedMeta } }
      );

      await publishConversationEvent(this.redis, payload.conversationId, {
        event: "message:ai_enriched",
        payload: {
          messageId: payload.messageId,
          conversationId: payload.conversationId,
          aiMeta: enrichedMeta
        }
      });

      ackIds.push(entry.entryId);
    }

    await ackStreamMessages(
      this.redis,
      STREAM_NAMES.MESSAGES_INGEST,
      CONSUMER_GROUPS.AI,
      ackIds
    );
    return ackIds.length;
  }

  async start(): Promise<void> {
    await this.ensureGroup();
    this.running = true;
    this.loopPromise = (async () => {
      while (this.running) {
        try {
          await this.processOnce();
        } catch (error) {
          console.error("[ai-cognition-worker] loop error", error);
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    })();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.loopPromise) {
      await this.loopPromise;
      this.loopPromise = null;
    }
  }
}
