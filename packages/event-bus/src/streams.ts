import { Redis, type RedisOptions } from "ioredis";
import { REDIS_KEYS, STREAM_MAX_LEN } from "./keys.js";

export type RedisLike = Pick<
  Redis,
  "xadd" | "xgroup" | "xreadgroup" | "xack" | "publish" | "set" | "get" | "del" | "sadd" | "srem" | "smembers" | "incr" | "expire"
>;

export interface StreamEnvelope<T> {
  entryId: string;
  payload: T;
}

export function createRedisClient(url?: string, options: RedisOptions = {}): Redis {
  const targetUrl = url ?? process.env.REDIS_URL ?? "redis://localhost:6380";
  return new Redis(targetUrl, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    ...options
  });
}

/**
 * Appends a JSON-serialized event to a capped Redis Stream (`MAXLEN ~ 10000`).
 */
export async function publishStreamEvent<T>(
  redis: Pick<Redis, "xadd">,
  stream: string,
  payload: T,
  maxLen: number = STREAM_MAX_LEN
): Promise<string> {
  const entryId = await redis.xadd(
    stream,
    "MAXLEN",
    "~",
    String(maxLen),
    "*",
    "payload",
    JSON.stringify(payload)
  );
  if (!entryId) {
    throw new Error(`Failed to append event to Redis stream ${stream}`);
  }
  return entryId;
}

/**
 * Idempotently creates a Redis Stream consumer group (ignoring BUSYGROUP if already present).
 */
export async function ensureConsumerGroup(
  redis: Pick<Redis, "xgroup">,
  stream: string,
  group: string,
  startId: "0" | "$" = "0"
): Promise<void> {
  try {
    await redis.xgroup("CREATE", stream, group, startId, "MKSTREAM");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!message.includes("BUSYGROUP")) {
      throw error;
    }
  }
}

export interface ReadConsumerGroupOptions {
  count?: number;
  blockMs?: number;
  id?: string;
}

/**
 * Reads and parses stream entries for a consumer group via XREADGROUP.
 */
export async function readConsumerGroup<T>(
  redis: Pick<Redis, "xreadgroup">,
  stream: string,
  group: string,
  consumer: string,
  options: ReadConsumerGroupOptions = {}
): Promise<StreamEnvelope<T>[]> {
  const count = options.count ?? 25;
  const blockMs = options.blockMs ?? 100;
  const id = options.id ?? ">";

  const raw = (await redis.xreadgroup(
    "GROUP",
    group,
    consumer,
    "COUNT",
    String(count),
    "BLOCK",
    String(blockMs),
    "STREAMS",
    stream,
    id
  )) as Array<[string, Array<[string, string[]]>]> | null;

  if (!raw || raw.length === 0) {
    return [];
  }

  const results: StreamEnvelope<T>[] = [];
  for (const [, entries] of raw) {
    for (const [entryId, fields] of entries) {
      const payloadIndex = fields.indexOf("payload");
      const rawJson = payloadIndex >= 0 ? fields[payloadIndex + 1] : undefined;
      if (rawJson !== undefined) {
        results.push({
          entryId,
          payload: JSON.parse(rawJson) as T
        });
      }
    }
  }
  return results;
}

export async function ackStreamMessages(
  redis: Pick<Redis, "xack">,
  stream: string,
  group: string,
  entryIds: string[]
): Promise<number> {
  if (entryIds.length === 0) {
    return 0;
  }
  return redis.xack(stream, group, ...entryIds);
}

export async function publishConversationEvent<T>(
  redis: Pick<Redis, "publish">,
  convId: string,
  event: T
): Promise<number> {
  return redis.publish(REDIS_KEYS.pubsubConv(convId), JSON.stringify(event));
}
