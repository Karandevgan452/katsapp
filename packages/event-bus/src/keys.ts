export const REDIS_KEYS = {
  presence: (userId: string) => `presence:${userId}`,
  socketUser: (userId: string) => `socket:user:${userId}`,
  typing: (convId: string, userId: string) => `typing:${convId}:${userId}`,
  convMembers: (convId: string) => `conv:members:${convId}`,
  rateLimitMsg: (userId: string) => `ratelimit:msg:${userId}`,
  pubsubConv: (convId: string) => `pubsub:conv:${convId}`
} as const;

export const REDIS_TTLS = {
  PRESENCE_SEC: 35,
  TYPING_SEC: 5,
  CONV_MEMBERS_SEC: 600,
  RATE_LIMIT_MSG_SEC: 60
} as const;

export const STREAM_MAX_LEN = 10_000;
