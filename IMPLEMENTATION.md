# Katsapp — Implementation Log & Verification Guide

This document records what was implemented in each phase, key configuration notes, and exact commands to check and verify every package and service.

---

## Phase 1 — Foundation, Monorepo, Shared Contracts & Data Layer (`Completed`)

### 1. What Was Built

#### Monorepo Root & Local Test Infrastructure
- **`package.json`**: Configured `pnpm` workspace scripts (`build`, `lint`, `typecheck`, `test:unit`, `test:integration`, `test:e2e`, `test:all`, `db:test:up`, `db:test:down`) and `pnpm.onlyBuiltDependencies` (`@prisma/client`, `@prisma/engines`, `esbuild`, `prisma`).
- **`pnpm-workspace.yaml` & `turbo.json`**: Registered `apps/*` and `packages/*` with Turborepo task dependency graph (`^build` before `lint`, `typecheck`, `test:unit`, `test:integration`, and `build` before `test:e2e`).
- **`tsconfig.base.json` & `eslint.config.mjs`**: Strict TypeScript (`NodeNext` ESM) and ESLint flat config (`typescript-eslint`).
- **`docker-compose.test.yml`**: Ephemeral Docker test stack with health checks:
  - `pgvector/pgvector:pg16` mapped to host port `5433` (avoids collision with host PostgreSQL on `5432`, overridable via `TEST_PG_PORT`).
  - `mongo:7` mapped to host port `27018` (overridable via `TEST_MONGO_PORT`).
  - `redis:7-alpine` mapped to host port `6380` (overridable via `TEST_REDIS_PORT`).

#### `@katsapp/shared-types` (`packages/shared-types`)
- **UUIDv7 utilities** (`src/uuid.ts`): `generateUuidV7`, `isUuidV7`, `extractUuidV7TimestampMs`, and chronological `compareUuidV7`.
- **REST DTO Zod schemas** (`src/rest.ts`): OTP request/verify (`PhoneOrEmailSchema`), user/auth payloads, direct & group chat creation, delta sync query, Cloudflare R2 presign validation (enforcing `ALLOWED_MEDIA_MIME_TYPES` and `MAX_MEDIA_SIZE_BYTES = 25 MB`), semantic search, thread catch-up, and story creation.
- **WebSocket frame schemas** (`src/websocket.ts`): `message:send`, `message:ack`, `message:new`, `receipt:update`, `message:ai_enriched`, `typing:update`, `presence:heartbeat`, and WebRTC signaling (`call:offer`, `call:answer`, `call:ice_candidate`, `call:hangup`).
- **Redis Stream schemas & constants** (`src/streams.ts`): `STREAM_NAMES`, `CONSUMER_GROUPS`, `StreamMessageIngestPayloadSchema`, and `StreamReceiptBatchPayloadSchema`.

#### `@katsapp/db-postgres` (`packages/db-postgres`)
- **Prisma schema & migration** (`prisma/schema.prisma`, `prisma/migrations/20261214000000_init/migration.sql`):
  - Enables `pgcrypto` and `vector` (`pgvector`) extensions.
  - Defines `users`, `user_contacts`, `conversations`, `conversation_participants`, and `message_embeddings` (`vector(768)`), including SQL `CHECK` constraints (`type IN ('DIRECT', 'GROUP')`, `role IN ('ADMIN', 'MEMBER')`) and HNSW cosine index (`idx_embeddings_hnsw` with `m = 16, ef_construction = 64`).
- **Client & resilience** (`src/client.ts`): `createPostgresClient`, `getPostgresClient`, `isRetryablePostgresError`, and `withColdStartRetry` exponential backoff helper for Neon PgBouncer wakeups.
- **Semantic vector helpers** (`src/vectors.ts`): `formatPgVector` (strict 768-dim finite-float validation), `upsertMessageEmbedding`, and `searchSemanticEmbeddings` (HNSW search joined with `conversation_participants` enforcing `cp.user_id = userId`).

#### `@katsapp/db-mongo` (`packages/db-mongo`)
- **Schemas & connection** (`src/types.ts`, `src/client.ts`): Typed `MessageDocument` (UUIDv7 `_id`) and `StoryDocument`, `connectMongo`, `ensureMongoIndexes` (`{ convId: 1, _id: -1 }` on `messages`; `{ createdAt: 1 }` with `expireAfterSeconds: 86400` and `{ userId: 1, createdAt: -1 }` on `stories`), `upsertMessageIdempotent` (`$setOnInsert`), and `findMessagesByConversation`.

#### `@katsapp/event-bus` (`packages/event-bus`)
- **Keys & TTLs** (`src/keys.ts`): Canonical keys and TTLs (`presence` 35s, `typing` 5s, `conv:members` 600s, `ratelimit:msg` 60s, `STREAM_MAX_LEN = 10000`).
- **Streams & Pub/Sub** (`src/streams.ts`): `createRedisClient`, `publishStreamEvent` (`XADD MAXLEN ~ 10000`), `ensureConsumerGroup` (idempotent `BUSYGROUP` handling), `readConsumerGroup` (`XREADGROUP`), `ackStreamMessages` (`XACK`), and `publishConversationEvent`.
- **Ephemeral state** (`src/ephemeral.ts`): `refreshPresence`, `isUserOnline`, `addUserSocket`, `removeUserSocket`, `getUserSockets`, `setTypingIndicator`, `cacheConversationMembers`, `getCachedConversationMembers`, `invalidateConversationMembers`, and `checkMessageRateLimit`.

---

### 2. How to Check & Verify Phase 1

1. **Run unit tests, lint, and typecheck (no Docker required):**
   ```bash
   pnpm build && pnpm lint && pnpm typecheck && pnpm test:unit
   ```
   Expected result:
   - `@katsapp/shared-types`: 7 unit tests pass (`src/__tests__/shared-types.spec.ts`)
   - `@katsapp/db-postgres`: 4 unit tests pass (`src/__tests__/db-postgres.spec.ts`)
   - `@katsapp/db-mongo`: 2 unit tests pass (`src/__tests__/db-mongo.spec.ts`)
   - `@katsapp/event-bus`: 4 unit tests pass (`src/__tests__/event-bus.spec.ts`)

2. **Start the Docker test databases and run the full verification gate (including integration tests):**
   ```bash
   pnpm db:test:up
   pnpm test:all
   ```
   Expected result:
   - `prisma migrate deploy` applies `20261214000000_init` cleanly on `pgvector/pgvector:pg16`.
   - `@katsapp/db-postgres`: 1 integration test passes (relational constraints, cascades, and participant-scoped HNSW vector search).
   - `@katsapp/db-mongo`: 2 integration tests pass (compound index, 86,400s TTL index, UUIDv7 upsert idempotency & pagination).
   - `@katsapp/event-bus`: 2 integration tests pass (`XADD` -> `XREADGROUP` -> `XACK`, Pub/Sub, presence, sockets, member cache, rate limits).

3. **Shut down the local test containers when done:**
   ```bash
   pnpm db:test:down
   ```
