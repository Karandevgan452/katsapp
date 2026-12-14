import type { Collection } from "mongodb";
import type { Redis } from "ioredis";
import { type MessageDocument, upsertMessageIdempotent } from "@katsapp/db-mongo";
import { type PrismaClient, withColdStartRetry } from "@katsapp/db-postgres";
import {
  ackStreamMessages,
  cacheConversationMembers,
  ensureConsumerGroup,
  getCachedConversationMembers,
  getUserSockets,
  readConsumerGroup
} from "@katsapp/event-bus";
import {
  compareUuidV7,
  CONSUMER_GROUPS,
  STREAM_NAMES,
  StreamMessageIngestPayloadSchema,
  StreamReceiptBatchPayloadSchema
} from "@katsapp/shared-types";
import {
  aggregateReceiptUpdates,
  buildMessageDocument,
  formatMessagePreview
} from "./formatters.js";

export interface PushNotificationPayload {
  recipientUserId: string;
  conversationId: string;
  messageId: string;
  senderId: string;
  preview: string;
}

export interface PushNotifier {
  sendPush(payload: PushNotificationPayload): Promise<void>;
}

export const defaultPushNotifier: PushNotifier = {
  async sendPush(payload) {
    if (process.env.NODE_ENV !== "production") {
      console.info(
        `[messaging-service] Push queued for offline user ${payload.recipientUserId}: ${payload.preview}`
      );
    }
  }
};

export interface MessagingWorkerDeps {
  prisma: PrismaClient;
  messagesCol: Collection<MessageDocument>;
  redis: Redis;
  pushNotifier?: PushNotifier;
  consumerName?: string;
  blockMs?: number;
}

export class MessagingWorker {
  private readonly prisma: PrismaClient;
  private readonly messagesCol: Collection<MessageDocument>;
  private readonly redis: Redis;
  private readonly pushNotifier: PushNotifier;
  private readonly consumerName: string;
  private readonly blockMs: number;
  private running = false;
  private loopPromise: Promise<void> | null = null;

  constructor(deps: MessagingWorkerDeps) {
    this.prisma = deps.prisma;
    this.messagesCol = deps.messagesCol;
    this.redis = deps.redis;
    this.pushNotifier = deps.pushNotifier ?? defaultPushNotifier;
    this.consumerName = deps.consumerName ?? `messaging-worker-${process.pid}`;
    this.blockMs = deps.blockMs ?? 200;
  }

  async ensureGroups(): Promise<void> {
    await Promise.all([
      ensureConsumerGroup(this.redis, STREAM_NAMES.MESSAGES_INGEST, CONSUMER_GROUPS.MESSAGING),
      ensureConsumerGroup(this.redis, STREAM_NAMES.MESSAGES_INGEST, CONSUMER_GROUPS.NOTIFICATIONS),
      ensureConsumerGroup(this.redis, STREAM_NAMES.RECEIPTS_BATCH, CONSUMER_GROUPS.RECEIPTS)
    ]);
  }

  async processMessagesOnce(): Promise<number> {
    const entries = await readConsumerGroup<unknown>(
      this.redis,
      STREAM_NAMES.MESSAGES_INGEST,
      CONSUMER_GROUPS.MESSAGING,
      this.consumerName,
      { count: 50, blockMs: this.blockMs }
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
      const doc = buildMessageDocument(payload);
      await upsertMessageIdempotent(this.messagesCol, doc);

      const preview = formatMessagePreview(payload.contentType, payload.bodyText);
      const messageTime = new Date(payload.createdAt);

      await withColdStartRetry(async () => {
        await this.prisma.conversation.updateMany({
          where: {
            id: payload.conversationId,
            OR: [{ lastMessageId: null }, { lastMessageId: { lt: payload.messageId } }]
          },
          data: {
            lastMessagePreview: preview,
            lastMessageId: payload.messageId,
            lastMessageAt: messageTime
          }
        });
      });

      ackIds.push(entry.entryId);
    }

    await ackStreamMessages(
      this.redis,
      STREAM_NAMES.MESSAGES_INGEST,
      CONSUMER_GROUPS.MESSAGING,
      ackIds
    );
    return ackIds.length;
  }

  async processReceiptsOnce(): Promise<number> {
    const entries = await readConsumerGroup<unknown>(
      this.redis,
      STREAM_NAMES.RECEIPTS_BATCH,
      CONSUMER_GROUPS.RECEIPTS,
      this.consumerName,
      { count: 100, blockMs: this.blockMs }
    );
    if (entries.length === 0) {
      return 0;
    }

    const validPayloads = [];
    const ackIds: string[] = [];
    for (const entry of entries) {
      ackIds.push(entry.entryId);
      const parsed = StreamReceiptBatchPayloadSchema.safeParse(entry.payload);
      if (parsed.success) {
        validPayloads.push(parsed.data);
      }
    }

    const aggregated = aggregateReceiptUpdates(validPayloads);
    for (const item of aggregated) {
      const receiptField =
        item.status === "READ" ? "receipts.readBy" : "receipts.deliveredTo";

      await this.messagesCol.updateMany(
        {
          convId: item.conversationId,
          _id: { $lte: item.upToMessageId }
        },
        {
          $addToSet: { [receiptField]: item.userId }
        }
      );

      if (item.status === "READ") {
        await withColdStartRetry(async () => {
          const existing = await this.prisma.conversationParticipant.findUnique({
            where: {
              conversationId_userId: {
                conversationId: item.conversationId,
                userId: item.userId
              }
            },
            select: { lastReadMessageId: true }
          });

          if (
            existing &&
            (!existing.lastReadMessageId ||
              compareUuidV7(item.upToMessageId, existing.lastReadMessageId) > 0)
          ) {
            await this.prisma.conversationParticipant.update({
              where: {
                conversationId_userId: {
                  conversationId: item.conversationId,
                  userId: item.userId
                }
              },
              data: {
                lastReadMessageId: item.upToMessageId,
                lastReadAt: item.updatedAt
              }
            });
          }
        });
      }
    }

    await ackStreamMessages(
      this.redis,
      STREAM_NAMES.RECEIPTS_BATCH,
      CONSUMER_GROUPS.RECEIPTS,
      ackIds
    );
    return entries.length;
  }

  async processNotificationsOnce(): Promise<number> {
    const entries = await readConsumerGroup<unknown>(
      this.redis,
      STREAM_NAMES.MESSAGES_INGEST,
      CONSUMER_GROUPS.NOTIFICATIONS,
      this.consumerName,
      { count: 50, blockMs: this.blockMs }
    );
    if (entries.length === 0) {
      return 0;
    }

    const ackIds: string[] = [];
    for (const entry of entries) {
      ackIds.push(entry.entryId);
      const parsed = StreamMessageIngestPayloadSchema.safeParse(entry.payload);
      if (!parsed.success) {
        continue;
      }

      const payload = parsed.data;
      let members = await getCachedConversationMembers(this.redis, payload.conversationId);
      if (members.length === 0) {
        const rows = await this.prisma.conversationParticipant.findMany({
          where: { conversationId: payload.conversationId },
          select: { userId: true }
        });
        members = rows.map((r) => r.userId);
        if (members.length > 0) {
          await cacheConversationMembers(this.redis, payload.conversationId, members);
        }
      }

      const preview = formatMessagePreview(payload.contentType, payload.bodyText);
      for (const memberId of members) {
        if (memberId === payload.senderId) {
          continue;
        }
        const activeSockets = await getUserSockets(this.redis, memberId);
        if (activeSockets.length === 0) {
          await this.pushNotifier.sendPush({
            recipientUserId: memberId,
            conversationId: payload.conversationId,
            messageId: payload.messageId,
            senderId: payload.senderId,
            preview
          });
        }
      }
    }

    await ackStreamMessages(
      this.redis,
      STREAM_NAMES.MESSAGES_INGEST,
      CONSUMER_GROUPS.NOTIFICATIONS,
      ackIds
    );
    return ackIds.length;
  }

  async processAllOnce(): Promise<{
    messages: number;
    receipts: number;
    notifications: number;
  }> {
    const messages = await this.processMessagesOnce();
    const receipts = await this.processReceiptsOnce();
    const notifications = await this.processNotificationsOnce();
    return { messages, receipts, notifications };
  }

  async start(): Promise<void> {
    await this.ensureGroups();
    this.running = true;
    this.loopPromise = (async () => {
      while (this.running) {
        try {
          await this.processAllOnce();
        } catch (error) {
          console.error("[messaging-service] loop error", error);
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
