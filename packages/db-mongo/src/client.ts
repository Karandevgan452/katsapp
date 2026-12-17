import { type Collection, type Db, MongoClient, ObjectId } from "mongodb";
import type { MessageDocument, StoryDocument } from "./types.js";

export const MONGO_COLLECTIONS = {
  MESSAGES: "messages",
  STORIES: "stories"
} as const;

export const STORY_TTL_SECONDS = 86_400; // 24 hours

export interface MongoHandle {
  client: MongoClient;
  db: Db;
  messages: Collection<MessageDocument>;
  stories: Collection<StoryDocument>;
}

export async function connectMongo(uri: string, dbName?: string): Promise<MongoHandle> {
  const client = new MongoClient(uri);
  await client.connect();
  const db = dbName ? client.db(dbName) : client.db();
  return {
    client,
    db,
    messages: db.collection<MessageDocument>(MONGO_COLLECTIONS.MESSAGES),
    stories: db.collection<StoryDocument>(MONGO_COLLECTIONS.STORIES)
  };
}

/**
 * Creates required indexes idempotently (UUIDv7 message pagination + 24h TTL stories).
 */
export async function ensureMongoIndexes(db: Pick<Db, "collection">): Promise<void> {
  const messages = db.collection<MessageDocument>(MONGO_COLLECTIONS.MESSAGES);
  const stories = db.collection<StoryDocument>(MONGO_COLLECTIONS.STORIES);

  await messages.createIndex({ convId: 1, _id: -1 }, { name: "idx_messages_conv_id_desc" });

  await stories.createIndex(
    { createdAt: 1 },
    { name: "idx_stories_ttl_24h", expireAfterSeconds: STORY_TTL_SECONDS }
  );
  await stories.createIndex({ userId: 1, createdAt: -1 }, { name: "idx_stories_user_recent" });
}

/**
 * Inserts a message idempotently using client-generated UUIDv7 as `_id`.
 * Returns true if a new document was inserted, false if it already existed.
 */
export async function upsertMessageIdempotent(
  messages: Pick<Collection<MessageDocument>, "updateOne">,
  doc: MessageDocument
): Promise<boolean> {
  const result = await messages.updateOne(
    { _id: doc._id },
    { $setOnInsert: doc },
    { upsert: true }
  );
  return result.upsertedCount > 0;
}

/**
 * Queries conversation messages sorted newest-first using the { convId: 1, _id: -1 } index.
 */
export async function findMessagesByConversation(
  messages: Collection<MessageDocument>,
  convId: string,
  options: { beforeId?: string; limit?: number } = {}
): Promise<MessageDocument[]> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const filter = options.beforeId ? { convId, _id: { $lt: options.beforeId } } : { convId };
  return messages.find(filter).sort({ _id: -1 }).limit(limit).toArray();
}

export interface CreateStoryInput {
  userId: string;
  mediaType: "TEXT" | "IMAGE" | "VIDEO";
  r2Key?: string | null;
  caption?: string | null;
  bgColor?: string | null;
  createdAt?: Date;
}

export async function createStory(
  stories: Pick<Collection<StoryDocument>, "insertOne">,
  input: CreateStoryInput
): Promise<StoryDocument & { _id: ObjectId }> {
  const doc: StoryDocument = {
    userId: input.userId,
    mediaType: input.mediaType,
    r2Key: input.r2Key ?? null,
    caption: input.caption ?? null,
    bgColor: input.bgColor ?? "#10b981",
    viewers: [],
    createdAt: input.createdAt ?? new Date()
  };
  const result = await stories.insertOne(doc);
  return { ...doc, _id: result.insertedId };
}

export async function findVisibleStories(
  stories: Collection<StoryDocument>,
  visibleUserIds: string[],
  now = new Date()
): Promise<Array<StoryDocument & { _id: ObjectId }>> {
  if (visibleUserIds.length === 0) {
    return [];
  }
  const cutoff = new Date(now.getTime() - STORY_TTL_SECONDS * 1000);
  return stories
    .find({
      userId: { $in: visibleUserIds },
      createdAt: { $gte: cutoff }
    })
    .sort({ createdAt: -1 })
    .limit(200)
    .toArray() as Promise<Array<StoryDocument & { _id: ObjectId }>>;
}

/**
 * Records a story view idempotently (at most once per viewerUserId).
 */
export async function recordStoryView(
  stories: Pick<Collection<StoryDocument>, "updateOne">,
  storyId: string,
  viewerUserId: string,
  viewedAt = new Date()
): Promise<boolean> {
  if (!ObjectId.isValid(storyId)) {
    return false;
  }
  const result = await stories.updateOne(
    { _id: new ObjectId(storyId), "viewers.userId": { $ne: viewerUserId } },
    { $push: { viewers: { userId: viewerUserId, viewedAt } } }
  );
  return result.modifiedCount > 0;
}
