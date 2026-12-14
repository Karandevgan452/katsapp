import type { Redis } from "ioredis";
import { REDIS_KEYS, REDIS_TTLS } from "./keys.js";

export async function refreshPresence(
  redis: Pick<Redis, "set">,
  userId: string
): Promise<void> {
  await redis.set(REDIS_KEYS.presence(userId), "1", "EX", REDIS_TTLS.PRESENCE_SEC);
}

export async function isUserOnline(
  redis: Pick<Redis, "get">,
  userId: string
): Promise<boolean> {
  const val = await redis.get(REDIS_KEYS.presence(userId));
  return val === "1";
}

export async function addUserSocket(
  redis: Pick<Redis, "sadd">,
  userId: string,
  socketId: string
): Promise<void> {
  await redis.sadd(REDIS_KEYS.socketUser(userId), socketId);
}

export async function removeUserSocket(
  redis: Pick<Redis, "srem">,
  userId: string,
  socketId: string
): Promise<void> {
  await redis.srem(REDIS_KEYS.socketUser(userId), socketId);
}

export async function getUserSockets(
  redis: Pick<Redis, "smembers">,
  userId: string
): Promise<string[]> {
  return redis.smembers(REDIS_KEYS.socketUser(userId));
}

export async function setTypingIndicator(
  redis: Pick<Redis, "set" | "del">,
  convId: string,
  userId: string,
  isTyping: boolean
): Promise<void> {
  const key = REDIS_KEYS.typing(convId, userId);
  if (isTyping) {
    await redis.set(key, "1", "EX", REDIS_TTLS.TYPING_SEC);
  } else {
    await redis.del(key);
  }
}

export async function cacheConversationMembers(
  redis: Pick<Redis, "del" | "sadd" | "expire">,
  convId: string,
  memberIds: string[]
): Promise<void> {
  const key = REDIS_KEYS.convMembers(convId);
  await redis.del(key);
  if (memberIds.length > 0) {
    await redis.sadd(key, ...memberIds);
    await redis.expire(key, REDIS_TTLS.CONV_MEMBERS_SEC);
  }
}

export async function getCachedConversationMembers(
  redis: Pick<Redis, "smembers">,
  convId: string
): Promise<string[]> {
  return redis.smembers(REDIS_KEYS.convMembers(convId));
}

export async function invalidateConversationMembers(
  redis: Pick<Redis, "del">,
  convId: string
): Promise<void> {
  await redis.del(REDIS_KEYS.convMembers(convId));
}

export interface RateLimitResult {
  allowed: boolean;
  count: number;
  limit: number;
}

export async function checkMessageRateLimit(
  redis: Pick<Redis, "incr" | "expire">,
  userId: string,
  maxPerMinute = 60
): Promise<RateLimitResult> {
  const key = REDIS_KEYS.rateLimitMsg(userId);
  const count = await redis.incr(key);
  if (count === 1) {
    await redis.expire(key, REDIS_TTLS.RATE_LIMIT_MSG_SEC);
  }
  return {
    allowed: count <= maxPerMinute,
    count,
    limit: maxPerMinute
  };
}
