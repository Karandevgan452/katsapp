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

---

## Phase 2 — Core Identity, Social Graph & Real-Time Messaging Backbone (`Completed`)

### 1. What Was Built

#### `social-service` (`apps/social-service`, Private HTTP `:4002`)
- **Passwordless OTP & Refresh Token Rotation** (`src/auth-utils.ts`, `src/app.ts`):
  - `POST /internal/auth/otp/request`: Generates 6-digit OTPs, hashes with SHA-256, stores in Redis (`5m` TTL), enforces max `3` requests per `5m` window (`429` on limit).
  - `POST /internal/auth/otp/verify`: Constant-time hash check, `401` on invalid/expired OTP, upserts user in PostgreSQL (`users`), and creates a refresh token family (`<familyId>.<tokenId>.<secret>`).
  - `POST /internal/auth/refresh` & `/logout`: Rotates opaque refresh tokens; detects replay reuse of an already-rotated token (`REFRESH_TOKEN_REUSE_DETECTED`) and immediately revokes the entire token family.
- **Social Graph, Conversations & RBAC** (`src/app.ts`):
  - Profiles (`GET/PATCH /internal/users/:id`), contacts & blocklists (`GET/PUT /internal/contacts`, `POST/DELETE /internal/contacts/:contactUserId/block`).
  - Idempotent 1:1 `DIRECT` chat creation (`POST /internal/conversations/direct`), returning existing `conversationId` if already present and rejecting blocked pairs with `403`.
  - Group creation (`POST /internal/conversations/group`, assigning `ADMIN` to creator) and member mutations (`POST/DELETE /internal/conversations/:id/members`) enforcing `ADMIN` RBAC (`403` for non-admins) and populating/invalidating Redis `conv:members:{convId}`.
  - `/healthz`, access checks (`/internal/conversations/:id/access`), and unread pointer updates (`/internal/conversations/:id/read`).

#### `api-gateway` (`apps/api-gateway`, Public HTTP `:4000`)
- **JWT Auth & Cookie Edge** (`src/jwt.ts`, `src/app.ts`, `src/social-client.ts`):
  - HS256 JWT access tokens via `jose` and `HttpOnly` `katsapp_refresh` cookie rotation on `/v1/auth/otp/request`, `/v1/auth/otp/verify`, `/v1/auth/refresh`, `/v1/auth/logout`.
  - Authenticated user, contact, blocklist, and conversation routes forwarding to `social-service`.
- **Delta Sync & Media Pre-Signing** (`src/app.ts`, `src/media.ts`):
  - `GET /v1/sync/delta?cursor={lastKnownUuidV7}&limit=...`: Queries MongoDB `messages` (`_id > cursor`) scoped strictly to the user's `conversation_participants` in PostgreSQL, sorted chronologically ascending.
  - `POST /v1/media/presign`: Validates MIME allowlist and `25 MB` max size (`400` on `.exe`, `.sh`, or oversized payloads) and generates 60s Cloudflare R2 pre-signed `PUT` URLs (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`).

#### `realtime-gateway` (`apps/realtime-gateway`, Fastify + Socket.io `:4001`)
- **Stateless WebSocket & Pub/Sub Layer** (`src/app.ts`, `src/auth.ts`):
  - Authenticates Socket.io handshakes via JWT (immediately rejects unauthorized connections).
  - Scales via `@socket.io/redis-adapter`, subscribes to `pubsub:conv:*` for worker-emitted events (e.g., `message:ai_enriched`), tracks `socket:user:{userId}` and `presence:{userId}` (`35s` TTL / `presence:heartbeat`), and relays `typing:update` (`5s` TTL).
  - `message:send` validates via Zod, checks membership & blocklist (`conv:members:{convId}` cache + Postgres fallback), enforces per-user rate limiting (`60 msgs/min`), appends to `stream:messages:ingest`, emits `message:ack` (`SENT`), and broadcasts `message:new`.
  - `receipt:update` appends to `stream:receipts:batch` and emits `receipt:updated`.

#### `messaging-service` (`apps/messaging-service`, Background Worker)
- **Stream Consumers & Consolidated Push** (`src/worker.ts`, `src/formatters.ts`):
  - `cg-messaging` on `stream:messages:ingest`: Idempotently upserts `messages` into MongoDB using client-generated UUIDv7 `_id` and updates PostgreSQL `conversations` watermarks (`lastMessagePreview` capped at 140 chars, `lastMessageId`, `lastMessageAt`).
  - `cg-receipts` on `stream:receipts:batch`: Aggregates receipt batches to the latest UUIDv7 per `(conversationId, userId, status)`, updates MongoDB `receipts.deliveredTo` / `receipts.readBy`, and advances PostgreSQL `conversation_participants.lastReadMessageId` on `READ`.
  - `cg-notifications` on `stream:messages:ingest`: Checks `socket:user:{userId}` in Redis and dispatches push payloads via pluggable `PushNotifier` only for offline recipients.

#### `web-client` (`apps/web-client`, Phase 2 Scaffold)
- Minimal Next.js App Router + TypeScript shell (`src/app/page.tsx`, `src/app/api/health/route.ts`) consuming `@katsapp/shared-types` (`src/lib/contracts.ts`) with Vitest unit verification.

#### Cross-Service E2E & Link Suite (`tests/e2e`, `@katsapp/e2e-tests`)
- Added `"tests/*"` to `pnpm-workspace.yaml` and `tests/e2e/src/phase2.e2e.spec.ts` exercising the live multi-service stack (`social-service` HTTP + `api-gateway` HTTP + `realtime-gateway` Socket.io + `messaging-service` worker + Docker Postgres/MongoDB/Redis).

---

### 2. How to Check & Verify Phase 2

1. **Run unit tests, build, lint, and typecheck (no Docker required):**
   ```bash
   pnpm build && pnpm lint && pnpm typecheck && pnpm test:unit
   ```
   Observed unit test coverage (**28 unit tests across 9 workspaces**):
   - `@katsapp/shared-types`: 7 tests
   - `@katsapp/db-postgres`: 4 tests
   - `@katsapp/db-mongo`: 2 tests
   - `@katsapp/event-bus`: 4 tests
   - `@katsapp/social-service`: 3 tests
   - `@katsapp/api-gateway`: 2 tests
   - `@katsapp/realtime-gateway`: 2 tests
   - `@katsapp/messaging-service`: 3 tests
   - `@katsapp/web-client`: 1 test

2. **Start Docker test databases and run the full verification suite (`lint` + `typecheck` + `unit` + `integration` + `e2e`):**
   ```bash
   pnpm db:test:up
   pnpm test:all
   ```
   Observed integration & E2E coverage:
   - **Integration tests (12 tests across 7 workspaces):** `@katsapp/db-postgres` (1), `@katsapp/db-mongo` (2), `@katsapp/event-bus` (2), `@katsapp/social-service` (2), `@katsapp/api-gateway` (2), `@katsapp/realtime-gateway` (2), `@katsapp/messaging-service` (1).
   - **E2E / Link tests (2 tests in `tests/e2e/src/phase2.e2e.spec.ts`):**
     1. `api-gateway` ↔ `social-service` OTP auth, `HttpOnly` refresh rotation, and refresh-token replay family revocation.
     2. End-to-end 1:1 & group RBAC, block enforcement (`USER_BLOCKED`), WebSocket `message:send` -> `message:ack`/`message:new`, duplicate UUIDv7 retry idempotency, `READ` receipt persistence across MongoDB + Postgres, and offline 5-message delta sync ordering via `GET /v1/sync/delta`.

3. **Tear down test containers:**
   ```bash
   pnpm db:test:down
   ```

---

## Phase 3 — Local-First Next.js Client (`web-client`), Light-Green UI & Direct Media Uploads (`Completed`)

### 1. What Was Built

#### Backend Link Extensions (`social-service`, `api-gateway`, `realtime-gateway`)
- **User Lookup, Participant Metadata & Mute/Push Endpoints:**
  - `social-service`: Added `GET /internal/users/lookup?phoneOrEmail=...`, enriched `/internal/conversations` participant rows with `user` (`id`, `displayName`, `phoneOrEmail`, `avatarR2Key`), and added `PATCH /internal/conversations/:id/mute`.
  - `api-gateway`: Exposed `GET /v1/users/lookup`, `PATCH /v1/conversations/:id/mute`, and `POST /v1/notifications/push-subscription` (storing Web Push keys in Redis under `push:sub:{userId}`).
  - `realtime-gateway`: Registered all Socket.io event listeners synchronously on `connection` before async Redis/Postgres presence & room joins so immediate `flushOutbox()` emits upon `connect` are never dropped.

#### Local-First Storage & Client SDK (`apps/web-client/src/lib/`)
- **Dexie.js IndexedDB Layer** (`src/lib/db/schema.ts`, `src/lib/db/repositories.ts`):
  - `KatsappLocalDb` with tables `conversations`, `messages` (`[convId+id]` UUIDv7 compound index), `outbox` (`clientMessageId`), `contacts`, and `syncState` (`deltaCursor`).
  - Transactional repositories for optimistic `PENDING` outbox queuing, `SENT` ack cleanup, non-downgrading receipt progression (`PENDING -> SENT -> DELIVERED -> READ`), and `GET /v1/sync/delta` merging.
- **API, Direct R2 Media & Web Push Clients** (`src/lib/api/client.ts`, `src/lib/media/upload.ts`, `src/lib/notifications/push.ts`, `public/sw.js`):
  - `KatsappApiClient` with memory-stored JWT, `credentials: "include"` cookie transport, and single-flight 401 refresh retry.
  - `validateMediaFile`, `compressImageToWebp` (browser Canvas WebP resize/compression), and `uploadMediaDirectToR2` (`POST /v1/media/presign` -> direct `PUT` to R2).
  - Service Worker (`public/sw.js`) and `registerServiceWorkerAndPush`.
- **Zustand + Socket.io State Layer** (`src/lib/realtime/socket.ts`, `src/stores/auth-store.ts`, `src/stores/chat-store.ts`):
  - Reconnect-triggered outbox flush + server delta sync, live typing indicators, mute/block actions, and optimistic message rendering.

#### Sleek Light-Theme Greenish UI (`apps/web-client/src/components/` & `src/app/globals.css`)
- **Palette:** Soft sage-tinted alabaster background (`#f4f8f5`), crisp white cards (`#ffffff`) with sage hairline borders (`#dce8e0`), emerald primary actions (`#10b981` / `#059669`), soft mint active rows (`emerald-50/90`), and light mint outgoing bubbles (`#d9fbe8` with `#064e3b` text).
- **Components:** `OtpLoginView.tsx`, `ChatSidebar.tsx`, `MessageThread.tsx`, `NewChatModal.tsx`, and `KatsappShell.tsx`.

---

### 2. How to Check & Verify Phase 3

1. **Run unit tests, Next.js build, lint, and typecheck (no Docker required):**
   ```bash
   pnpm build && pnpm lint && pnpm typecheck && pnpm test:unit
   ```
   Observed unit test coverage (**37 unit tests across 13 test files**):
   - `@katsapp/web-client`: 10 tests (`dexie.spec.ts` 3, `stores.spec.ts` 1, `ui.spec.tsx` 3, `media.spec.ts` 2, `contracts.spec.ts` 1)
   - All Phase 1 & Phase 2 packages/services: 27 tests

2. **Start Docker test databases and run the full verification suite:**
   ```bash
   pnpm db:test:up
   pnpm test:all
   ```
   Observed integration & E2E coverage:
   - **Integration tests (13 tests across 8 workspaces):** Includes `@katsapp/web-client` (`client-links.int.spec.ts` testing 401 single-flight refresh retry, delta sync into Dexie, and direct R2 `PUT` upload) plus all backend service integration suites.
   - **E2E / Link tests (3 tests across 2 files):**
     - `tests/e2e/src/phase2.e2e.spec.ts` (2 tests)
     - `tests/e2e/src/phase3.e2e.spec.ts` (1 test: `KatsappApiClient` OTP auth -> user lookup -> direct chat -> direct R2 `PUT` upload -> offline Dexie outbox queue -> WebSocket reconnect flush -> `messaging-service` persistence -> peer `syncFromServer()` into Dexie)

3. **Run the UI locally (optional manual inspection):**
   ```bash
   pnpm --filter @katsapp/web-client dev
   ```
   Open `http://localhost:3000` (with `api-gateway` on `:4000`, `realtime-gateway` on `:4001`, `social-service` on `:4002`, and `messaging-service` running).

4. **Shut down test containers:**
   ```bash
   pnpm db:test:down
   ```

---

## Planned: Phase 7 — `post-dev-gap-fill` (Local Full-Stack Parity & UX Gap Closure)

All runtime, local-environment, and UX gaps identified during the Phase 3 readiness audit are queued into **Phase 7 (`post-dev-gap-fill`)** in [ROADMAP.md](ROADMAP.md) to be resolved together after Phases 4–6:
1. **One-Command Local Dev Boot:** `.env.example`, `docker-compose.dev.yml` (Postgres + Mongo + Redis + MinIO), auto-migrations, `.env` loading in backend entrypoints, and root `pnpm dev`.
2. **Local S3/R2 Media Parity & Previews:** `R2_ENDPOINT` / path-style override for MinIO, `GET /v1/media/url` signed read endpoint, and inline `<img>` / audio / video / file rendering in `web-client`.
3. **Zero-Cost Local AI Option:** Ollama adapter (`nomic-embed-text` 768-dim + local chat model) alongside free-tier cloud providers.
4. **Real Web Push Delivery:** `web-push` VAPID integration in `messaging-service` consuming `push:sub:{userId}` from Redis.
5. **UX Completeness:** Emoji reactions (`message:reaction`), profile edit modal, online/last-seen presence badges in thread headers, and virtualized scrolling.

---

## Phase 4 — Asynchronous AI Cognition Pipeline & Semantic Search (`Completed`)

### 1. What Was Built

#### `ai-cognition-worker` (`apps/ai-cognition-worker`, Background Worker)
- **Gate 1 — Heuristic Filter** (`src/heuristic.ts`): Skips non-text frames, empty messages, emoji/punctuation-only messages, common acknowledgments (`"ok"`, `"thanks"`, `"lol"`, etc.), and messages under `4` words; marks MongoDB `aiMeta.status = "SKIPPED"` with zero embedding/LLM API calls, and respects user `aiFeaturesEnabled = false`.
- **Gate 2 — Semantic Memory Indexing** (`src/providers.ts`, `src/worker.ts`): Consumes `stream:messages:ingest` (`cg-ai`), validates 768-dimensional vectors via Vercel AI SDK (`@ai-sdk/google` / `@ai-sdk/openai` or deterministic fallback), and upserts compact snippets + embeddings into PostgreSQL `message_embeddings` (`pgvector`).
- **Gate 3 — Structured Intent & Action Extraction** (`src/providers.ts`, `src/worker.ts`): Strictly validates extracted `{ intent, actions }` via Zod (`parseExtractionSafely`), updates MongoDB `aiMeta.status = "ENRICHED"`, and publishes `message:ai_enriched` over Redis Pub/Sub (`pubsub:conv:{convId}`).

#### `api-gateway` AI Endpoints (`apps/api-gateway`)
- **Semantic Search & Unread Catch-Up** (`src/ai.ts`, `src/app.ts`):
  - `POST /v1/search/semantic`: Embeds query into 768 dimensions and executes participant-scoped HNSW cosine similarity search (`searchSemanticEmbeddings`), preventing cross-conversation leakage.
  - `POST /v1/conversations/:id/catchup`: Verifies `conversation_participants` membership (`403` for non-members), fetches up to `150` unread MongoDB messages after `lastReadMessageId`, and returns `{ unreadCount, summary: { keyDecisions, actionItems, mentions } }`.

#### `web-client` AI UI & State (`apps/web-client`)
- **Dexie & Store Updates** (`src/lib/db/repositories.ts`, `src/lib/api/client.ts`, `src/stores/chat-store.ts`): Added `applyMessageAiEnriched`, `semanticSearch`, `catchupConversation`, and live Socket.io `onAiEnriched` -> `handleAiEnriched`.
- **Light-Emerald AI Components** (`src/components/SemanticSearchModal.tsx`, `src/components/ThreadCatchupPanel.tsx`, `src/components/ChatSidebar.tsx`, `src/components/MessageThread.tsx`, `src/components/KatsappShell.tsx`):
  - One-tap AI action chips on enriched messages (`CalendarPlus` / `CheckSquare` with saved feedback).
  - Semantic Search modal accessible from the sidebar header.
  - `"Catch Up AI"` header action opening the 3-column summary panel (`Key Decisions`, `Action Items`, `Mentions`).

#### Cross-Service Phase 4 E2E Link Suite (`tests/e2e/src/phase4.e2e.spec.ts`)
- Verifies live `realtime-gateway` -> `messaging-service` + `ai-cognition-worker` -> heuristic skip for `"ok"` -> 768-dim `pgvector` upsert + MongoDB `aiMeta` enrichment -> live `message:ai_enriched` WebSocket delivery into client Dexie -> participant-scoped semantic search isolation -> unread thread catch-up.

---

### 2. How to Check & Verify Phase 4

1. **Run unit tests, build, lint, and typecheck (no Docker required):**
   ```bash
   pnpm build && pnpm lint && pnpm typecheck && pnpm test:unit
   ```
   Observed unit test coverage (**42 unit tests across 14 test files**):
   - `@katsapp/ai-cognition-worker`: 3 tests (`src/__tests__/ai-cognition.spec.ts`)
   - `@katsapp/api-gateway`: 3 tests (including 150-msg catchup cap & deterministic fallback AI)
   - `@katsapp/web-client`: 11 tests (including AI action chips, `SemanticSearchModal`, `ThreadCatchupPanel`, Dexie & Zustand `handleAiEnriched`)
   - All Phase 1–3 workspaces: 25 tests

2. **Start Docker test databases and run the full verification suite (`lint` + `typecheck` + `unit` + `integration` + `e2e`):**
   ```bash
   pnpm db:test:up
   pnpm test:all
   ```
   Observed integration & E2E coverage:
   - **Integration tests (15 tests across 9 workspaces):** Includes `@katsapp/ai-cognition-worker` (heuristic skip with 0 AI calls, `pgvector` upsert, MongoDB `aiMeta`, Pub/Sub `message:ai_enriched`) and `@katsapp/api-gateway` (semantic search authorization isolation + 30-message unread catch-up & `403` non-member guard).
   - **E2E / Link tests (4 tests across 3 files):** `phase2.e2e.spec.ts` (2), `phase3.e2e.spec.ts` (1), `phase4.e2e.spec.ts` (1).

3. **Shut down test containers:**
   ```bash
   pnpm db:test:down
   ```

---

## Phase 5 — Rich Features: 24-Hour Ephemeral Stories & WebRTC Calling (`Completed`)

### 1. What Was Built

#### `@katsapp/db-mongo` Story Repositories (`packages/db-mongo/src/client.ts`)
- Added `createStory`, `findVisibleStories` (enforcing the 24-hour `createdAt >= now - 86400s` window alongside the MongoDB TTL index), and `recordStoryView` (deduplicating viewers by `viewerUserId`).

#### `api-gateway` Stories & ICE Endpoints (`apps/api-gateway/src/stories.ts`, `src/app.ts`)
- `POST /v1/stories`: Validates `CreateStoryRequestSchema` and persists 24-hour stories in MongoDB.
- `GET /v1/stories/feed`: Resolves visible contacts & conversation peers via `resolveStoryVisibleUserIds`, strictly excluding any blocked relationships in either direction, and enriches stories with author display metadata.
- `POST /v1/stories/:id/view`: Enforces blocklist checks (`403 USER_BLOCKED`) and records deduplicated story views.
- `GET /v1/calls/ice-servers`: Serves WebRTC STUN/TURN ICE server configuration (`buildIceServersConfig`).

#### `realtime-gateway` WebRTC Signaling (`apps/realtime-gateway/src/app.ts`)
- Added uniform signaling relay for `call:offer`, `call:answer`, `call:ice_candidate`, and `call:hangup` validated via `WsWebRtcSignalEventSchema`.
- Enforces membership and blocklist checks (`accessResolver.checkAccess`) for **both** caller and target user before forwarding frames to `user:{targetUserId}`.

#### `web-client` Stories & Calling UI (`apps/web-client`)
- **WebRTC Call State Machine & Socket Wiring** (`src/lib/webrtc/call-machine.ts`, `src/lib/realtime/socket.ts`, `src/stores/chat-store.ts`): Implemented `transitionCallState` (`CALLING` / `RINGING` -> `CONNECTED` -> `ENDED`), `createBrowserPeerConnection`, `RealtimeClient.sendCallSignal`, and Zustand actions (`loadStoriesFeed`, `createStory`, `markStoryViewed`, `startCall`, `acceptCall`, `hangupCall`, `toggleCallMute`, `toggleCallCamera`).
- **Light-Emerald UI Components** (`src/components/StoriesBar.tsx`, `src/components/StoryModal.tsx`, `src/components/CallModal.tsx`, `ChatSidebar.tsx`, `MessageThread.tsx`, `KatsappShell.tsx`): Emerald-ringed story strip, 24h status composer & viewer modal, audio/video call buttons on 1:1 headers, and `CallModal` overlay.

#### Cross-Service Phase 5 E2E Link Suite (`tests/e2e/src/phase5.e2e.spec.ts`)
- Verifies Alice posting a story -> Bob loading the feed & recording a view in MongoDB -> ICE server lookup -> live WebSocket WebRTC `call:offer` -> `call:answer` -> `call:hangup` state synchronization across two `web-client` Zustand stores.

---

### 2. How to Check & Verify Phase 5

1. **Run unit tests, build, lint, and typecheck (no Docker required):**
   ```bash
   pnpm build && pnpm lint && pnpm typecheck && pnpm test:unit
   ```
   Observed unit test coverage (**47 unit tests across 15 test files**):
   - `@katsapp/db-mongo`: 3 tests (including story creation & viewer deduplication)
   - `@katsapp/api-gateway`: 4 tests (including blocked-author story filtering & ICE config)
   - `@katsapp/realtime-gateway`: 2 tests (including `WsWebRtcSignalEventSchema` validation)
   - `@katsapp/web-client`: 14 tests (including `webrtc.spec.ts` call machine, `stores.spec.ts` call lifecycle, and `StoriesBar` / `StoryModal` / `CallModal` RTL tests)
   - All Phase 1–4 workspaces: 24 tests

2. **Start Docker test databases and run the full verification suite (`lint` + `typecheck` + `unit` + `integration` + `e2e`):**
   ```bash
   pnpm db:test:up
   pnpm test:all
   ```
   Observed integration & E2E coverage:
   - **Integration tests (18 tests across 9 workspaces):** Includes `@katsapp/db-mongo` (3), `@katsapp/api-gateway` (4, including Stories block-exclusion & deduplicated views), and `@katsapp/realtime-gateway` (3, including WebRTC offer/answer/ICE/hangup relay & `NOT_MEMBER` rejection).
   - **E2E / Link tests (5 tests across 4 files):** `phase2.e2e.spec.ts` (2), `phase3.e2e.spec.ts` (1), `phase4.e2e.spec.ts` (1), `phase5.e2e.spec.ts` (1).

3. **Shut down test containers:**
   ```bash
   pnpm db:test:down
   ```
