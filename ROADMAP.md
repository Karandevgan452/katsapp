# Katsapp — Implementation Roadmap & Progress Tracker

> **Source of Truth:** Synthesized from [`high_level_design_hld_katsapp.md`](design-docs/high_level_design_hld_katsapp.md), [`low_level_design_lld_katsapp.md`](design-docs/low_level_design_lld_katsapp.md), and [`system_design_architecture_decisions_katsapp.md`](design-docs/system_design_architecture_decisions_katsapp.md).

---

## 1. Architectural Alignment & Resolved Decisions

Before implementation, key decisions across the three design documents are reconciled here so every service follows one canonical spec:

1. **ORM Choice (ADR-001):** `@katsapp/db-postgres` uses **Prisma ORM** (replacing Drizzle mentioned in earlier HLD/LLD drafts) with `postgresqlExtensions = [pgvector]`, pooled `DATABASE_URL` (`pgbouncer=true&connection_limit=5`), and `DIRECT_URL` for `prisma migrate deploy`.
2. **Service Consolidation (System Design §1):** Katsapp comprises **6 deployable services** (1 Frontend + 5 Backend) and **4 shared workspace packages** inside a **Turborepo + pnpm** monorepo. Push notification dispatch (`notification-service` in HLD) is consolidated into `messaging-service` (`cg-notifications` / internal async queue) to avoid an extra idle container.
3. **Polyglot Persistence (ADR-002):**
   - **Neon PostgreSQL (`pgvector`):** `users`, `user_contacts`, `conversations`, `conversation_participants`, `message_embeddings` (768-dim HNSW).
   - **MongoDB Atlas (M0):** `messages` (client-generated `UUIDv7` `_id`, `{ convId: 1, _id: -1 }`) and `stories` (`ObjectId`, 86,400s TTL on `createdAt`).
   - **Upstash Redis:** Ephemeral state (`presence`, `typing`, `socket:user`, `conv:members`, `ratelimit`), Socket.io Pub/Sub adapter, and Redis Streams (`stream:messages:ingest`, `stream:receipts:batch`).
   - **Cloudflare R2:** Binary media via 60s pre-signed `PUT` URLs (`CHAT` | `STORY` | `AVATAR`).
4. **Testing & Unified Execution Standard:** Every package and service ships with **Vitest** unit tests (`*.spec.ts`), DB/API integration tests (`*.int.spec.ts`), and inter-service link/E2E tests (`*.e2e.spec.ts`).

---

## 2. Canonical Test & Verification Commands

All test suites are orchestrated from the repository root via `package.json` + `turbo.json`:

| Command | Scope | External Infra Required | What It Runs |
| :--- | :--- | :--- | :--- |
| `pnpm test:unit` | **Single command for all unit tests** | None (mocked boundaries) | `turbo run test:unit` across all `packages/*` and `apps/*` (`*.spec.ts`) |
| `pnpm test:integration` | **DB, API & single-service link tests** | Local Docker (`postgres` pgvector, `mongo:7`, `redis:7-alpine`) | `turbo run test:integration` (`*.int.spec.ts`) |
| `pnpm test:e2e` | **Cross-service link & compliance tests** | Full local Docker Compose test stack | Multi-service flow tests (`*.e2e.spec.ts`) |
| `pnpm test:all` | **Full local & CI verification gate** | Local Docker Compose test stack | `pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:integration && pnpm test:e2e` |
| `pnpm test:affected` | **PR fast-path (CI parity)** | Depends on affected targets | `turbo run lint typecheck test:unit --filter=...[origin/main]` |

---

## 3. Service & Package Inventory + Stage Allocation Matrix

### 3.1 Inventory Overview

| Type | Name | Runtime / Stack | Port | Primary Datastores / Dependencies |
| :--- | :--- | :--- | :--- | :--- |
| **Package** | `@katsapp/shared-types` | TypeScript + Zod + UUIDv7 | N/A | None (pure contracts & validators) |
| **Package** | `@katsapp/db-postgres` | Prisma ORM + `pgvector` | N/A | Neon PostgreSQL (PgBouncer + Direct) |
| **Package** | `@katsapp/db-mongo` | Official `mongodb` Driver | N/A | MongoDB Atlas (M0) |
| **Package** | `@katsapp/event-bus` | `ioredis` / Upstash Redis | N/A | Upstash Redis (Streams, Pub/Sub, Cache) |
| **Service 1** | `web-client` | Next.js (App Router), Tailwind, Zustand, Dexie.js | `3000` | Browser IndexedDB, R2 Direct, `api-gateway`, `realtime-gateway` |
| **Service 2** | `api-gateway` | Fastify HTTP + JWT + R2 SDK | `4000` | `social-service`, Neon Postgres, MongoDB, Redis, R2 |
| **Service 3** | `realtime-gateway` | Fastify + Socket.io + Redis Adapter | `4001` | Upstash Redis (Pub/Sub + Streams) |
| **Service 4** | `social-service` | Fastify Private HTTP | `4002` | Neon Postgres (Prisma), Upstash Redis |
| **Service 5** | `messaging-service` | Node.js Background Worker | N/A | Redis Streams, MongoDB, Neon Postgres, Web Push/FCM |
| **Service 6** | `ai-cognition-worker` | Node.js Background Worker + Vercel AI SDK | N/A | Redis Streams/PubSub, MongoDB, Neon `pgvector`, LLM API |

### 3.2 Stage-by-Stage Service Lifecycle

Legend:
- `—` Not started yet
- `Scaffold` Directory, `package.json`, TypeScript config, `/healthz` or entrypoint, & Vitest baseline
- `Core Dev` Primary domain features, unit tests, & DB/service integration tests implemented
- `Link / Extend` Cross-service integrations, advanced features (AI, Stories, WebRTC), & E2E link tests
- `Harden / Ops` Multi-stage Dockerfiles, Trivy/CI gates, Render IaC, & production smoke checks

| Component | Phase 1: Foundation & Shared Packages | Phase 2: Identity, Social & Core Messaging | Phase 3: Local-First Client & Media | Phase 4: AI Cognition & Semantic Search | Phase 5: Stories & WebRTC Calling | Phase 6: Containerization, CI/CD & Hardening | Phase 7: `post-dev-gap-fill` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Repo & Test Harness** | **Core Dev** | **Maintain** | **Maintain** | **Maintain** | **Maintain** | **Harden / Ops** | **Link / Extend** (`pnpm dev`, `.env.example`, MinIO/Ollama dev compose) |
| `@katsapp/shared-types` | **Core Dev** | **Link / Extend** (Auth/Chat DTOs) | **Link / Extend** (Media/Sync DTOs) | **Link / Extend** (AI/Search DTOs) | **Link / Extend** (Story/WebRTC DTOs) | **Harden / Ops** | **Maintain** |
| `@katsapp/db-postgres` | **Core Dev** | **Link / Extend** (Auth/RBAC queries) | **Maintain** | **Link / Extend** (`pgvector` HNSW queries) | **Maintain** | **Harden / Ops** (CD migrate gate) | **Link / Extend** (auto-migrate on dev boot) |
| `@katsapp/db-mongo` | **Core Dev** | **Link / Extend** (`messages` upserts) | **Link / Extend** (delta sync queries) | **Link / Extend** (`aiMeta` updates) | **Link / Extend** (`stories` + TTL index) | **Harden / Ops** | **Link / Extend** (reactions `$addToSet`/`$pull`) |
| `@katsapp/event-bus` | **Core Dev** | **Link / Extend** (ingest & receipt streams) | **Maintain** | **Link / Extend** (`cg-ai` + `ai_enriched`) | **Maintain** | **Harden / Ops** | **Maintain** |
| `social-service` (`:4002`) | **Scaffold** (or Phase 2 start) | **Core Dev** (OTP, users, contacts, groups, RBAC) | **Link / Extend** (profile/avatar updates) | **Maintain** | **Maintain** | **Harden / Ops** | **Link / Extend** (dev `.env` load, profile avatar UI sync) |
| `api-gateway` (`:4000`) | **Scaffold** (or Phase 2 start) | **Core Dev** (Auth proxy, JWT, R2 presign, delta sync) | **Link / Extend** (client CORS/cookies, media) | **Link / Extend** (`/v1/search/semantic`, `/catchup`) | **Link / Extend** (`/v1/stories/*`) | **Harden / Ops** | **Link / Extend** (`R2_ENDPOINT` / MinIO, `GET /v1/media/url`, reactions) |
| `realtime-gateway` (`:4001`) | `—` | **Core Dev** (WS auth, `<25ms` ack, presence, typing) | **Link / Extend** (reconnect sync, delivery acks) | **Link / Extend** (`message:ai_enriched` push) | **Link / Extend** (WebRTC SDP/ICE signaling) | **Harden / Ops** | **Link / Extend** (live presence broadcast, reaction events) |
| `messaging-service` (Worker) | `—` | **Core Dev** (Mongo upsert, Postgres watermark, receipts, push) | **Link / Extend** (offline Web Push/FCM triggers) | **Maintain** | **Maintain** | **Harden / Ops** | **Link / Extend** (`web-push` VAPID delivery using Redis `push:sub:*`) |
| `web-client` (`:3000`) | `—` | **Scaffold** (Next.js shell + shared-types check) | **Core Dev** (Dexie.js, Zustand, WS client, R2 upload) | **Link / Extend** (AI chips, semantic search, catchup UI) | **Link / Extend** (24h Stories UI, WebRTC call UI) | **Harden / Ops** | **Link / Extend** (`<img>`/audio/file preview, reactions, profile modal, virtual scroll) |
| `ai-cognition-worker` (Worker) | `—` | `—` | `—` | **Core Dev** (3-gate pipeline, embeddings, actions) | **Maintain** | **Harden / Ops** | **Link / Extend** (Ollama local LLM + 768-dim `nomic-embed-text` adapter) |

---

## 4. Detailed Phased Roadmap

### Phase 1 — Foundation, Monorepo, Shared Contracts & Data Layer
**Goal:** Establish the Turborepo + pnpm workspace, local Docker test stack, single-command Vitest execution harness, and all 4 shared packages (`shared-types`, `db-postgres`, `db-mongo`, `event-bus`).

#### Services / Packages Active in Phase 1
- Root monorepo (`package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, ESLint/Prettier, `docker-compose.test.yml`)
- `@katsapp/shared-types`
- `@katsapp/db-postgres`
- `@katsapp/db-mongo`
- `@katsapp/event-bus`

#### Implementation Tasks
- [x] Configure workspace root (`pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.mjs`) and root `package.json` with `test:unit`, `test:integration`, `test:e2e`, `test:all`, `lint`, and `typecheck` (connected to `origin` `https://github.com/Karandevgan452/katsapp.git`).
- [x] Add `docker-compose.test.yml` spinning up ephemeral `pgvector/pgvector:pg16` (`5433`), `mongo:7` (`27018`), and `redis:7-alpine` (`6380`) for local integration & link tests.
- [x] Implement `@katsapp/shared-types`:
  - [x] UUIDv7 generator & timestamp-ordering validator.
  - [x] Zod schemas for REST DTOs (OTP request/verify, media presign, delta sync, semantic search, thread catch-up, story DTOs).
  - [x] Zod schemas for WebSocket frames (`message:send`, `message:ack`, `message:new`, `receipt:update`, `message:ai_enriched`, `typing:update`, `presence:heartbeat`, WebRTC signaling).
  - [x] Zod schemas for Redis Stream events (`stream:messages:ingest`, `stream:receipts:batch`).
- [x] Implement `@katsapp/db-postgres`:
  - [x] `prisma/schema.prisma` with `pgcrypto` + `vector` (`pgvector`) extensions, `users`, `user_contacts`, `conversations`, `conversation_participants`, and `message_embeddings` (`Unsupported("vector(768)")`).
  - [x] Initial SQL migration including HNSW index (`idx_embeddings_hnsw` with `m = 16, ef_construction = 64`), `idx_embeddings_conv`, and `idx_participants_user_recent`.
  - [x] Pooled Prisma client singleton (`DATABASE_URL` with exponential retry/cold-start resilience) + `DIRECT_URL` config for migrations + typed `pgvector` raw query helpers.
- [x] Implement `@katsapp/db-mongo`:
  - [x] Connection singleton with clean connect/disconnect lifecycle.
  - [x] `messages` & `stories` collection accessors, TypeScript document interfaces, and idempotent `ensureIndexes()` (`{ convId: 1, _id: -1 }`, `{ createdAt: 1 }` with `expireAfterSeconds: 86400`, `{ userId: 1, createdAt: -1 }`).
- [x] Implement `@katsapp/event-bus`:
  - [x] Typed Redis Streams producer (`XADD` with `MAXLEN ~ 10000`) & consumer group runner (`XGROUP CREATE ... MKSTREAM`, `XREADGROUP`, `XACK`, pending recovery).
  - [x] Ephemeral key helpers: `presence:{userId}` (35s TTL), `socket:user:{userId}` (Set), `typing:{convId}:{userId}` (5s TTL), `conv:members:{convId}` (10m TTL), `ratelimit:msg:{userId}` (60s TTL), and `pubsub:conv:{convId}`.

#### Testing & Link Verification (Phase 1)
- [x] **Unit Tests (`*.spec.ts`):**
  - `@katsapp/shared-types`: Valid/invalid payload rejection across all REST/WS/Stream Zod schemas; UUIDv7 monotonic sort order verification.
  - `@katsapp/db-postgres`: Connection URL validation, retry backoff calculator, parameterized `pgvector` SQL query builder unit tests (mocked Prisma).
  - `@katsapp/db-mongo`: Document serialization, index definition assertions, TTL configuration checks (mocked driver).
  - `@katsapp/event-bus`: Stream payload serialization/deserialization, TTL key naming & rate-limit window logic (mocked `ioredis`).
- [x] **Integration / Link Tests (`*.int.spec.ts`):**
  - `@katsapp/db-postgres`: Run `prisma migrate deploy` against `pgvector/pgvector:pg16`, verify extensions, constraints, cascade deletes, and HNSW vector similarity query.
  - `@katsapp/db-mongo`: Connect to `mongo:7`, run `ensureIndexes()`, verify UUIDv7 `_id` sort without in-memory sort errors, verify `stories` TTL index metadata (`expireAfterSeconds === 86400`).
  - `@katsapp/event-bus`: Connect to `redis:7-alpine`, test `XADD` -> `XREADGROUP` -> `XACK` delivery, Pub/Sub fan-out, and TTL expiration.
- [x] **Exit Gate:** `pnpm test:unit` and `pnpm test:integration` pass 100% for all 4 packages.

---

### Phase 2 — Core Identity, Social Graph & Real-Time Messaging Backbone
**Goal:** Build and connect the 4 core backend services (`social-service`, `api-gateway`, `realtime-gateway`, `messaging-service`) so users can authenticate, manage contacts/groups, exchange real-time messages with `<25ms` acks, track receipts, and perform offline delta sync.

#### Services Active in Phase 2
- `social-service` (`apps/social-service`, Fastify Private HTTP `:4002`)
- `api-gateway` (`apps/api-gateway`, Fastify Public HTTP `:4000`)
- `realtime-gateway` (`apps/realtime-gateway`, Fastify + Socket.io `:4001`)
- `messaging-service` (`apps/messaging-service`, Node.js Worker)
- `web-client` (`apps/web-client` — minimal Next.js scaffold + health/typecheck baseline)

#### Implementation Tasks
- [x] **`social-service` (`apps/social-service`):**
  - [x] Passwordless OTP generation & Redis storage (`5m` TTL, max 3 attempts rate limit) + verification (`401` on invalid/expired) + user upsert in Postgres.
  - [x] Refresh token issuance & rotation store (replay attack detection invalidating token family).
  - [x] User profiles (`GET/PATCH /internal/users/:id`), contact sync & blocklist management (`user_contacts`, `is_blocked`).
  - [x] Idempotent 1:1 `DIRECT` chat creation (same user pair returns existing `conversationId`).
  - [x] `GROUP` creation (`ADMIN` role for creator), RBAC enforcement (`403` for non-admin member mutations), and Redis `conv:members:{convId}` cache population & invalidation on membership changes.
  - [x] Unread pointer updates (`last_read_message_id`, `last_read_at`) and `/healthz`.
- [x] **`api-gateway` (`apps/api-gateway`):**
  - [x] JWT access middleware & `HttpOnly` refresh cookie handling (`POST /v1/auth/otp/request`, `POST /v1/auth/otp/verify`, `POST /v1/auth/refresh`, `POST /v1/auth/logout`).
  - [x] Authenticated proxy/orchestration routes to `social-service` for profiles, contacts, blocklists, and conversations/groups.
  - [x] Rate limiting & CORS/cookie handling (`@fastify/cors`, `@fastify/cookie`).
  - [x] `GET /v1/sync/delta?cursor={lastKnownUuidV7}` querying MongoDB `messages` (`_id > cursor`) scoped strictly to user's `conversation_participants` in Postgres.
  - [x] `POST /v1/media/presign` (`CHAT` | `STORY` | `AVATAR`) with MIME allowlist (blocking `.exe`, `.sh`, etc.) and `25 MB` max size validation returning 60s Cloudflare R2 pre-signed `PUT` URLs.
  - [x] `/healthz` endpoint checking downstream readiness.
- [x] **`realtime-gateway` (`apps/realtime-gateway`):**
  - [x] Socket.io server with `@socket.io/redis-adapter` + Fastify `/healthz`.
  - [x] JWT handshake authentication middleware (immediate disconnect on missing/invalid JWT).
  - [x] Connection lifecycle managing `socket:user:{userId}` Set and `presence:{userId}` (`35s` TTL, `presence:heartbeat`).
  - [x] `message:send` handler: Zod validation, blocklist/membership check (via `conv:members:{convId}` cache + Postgres fallback), per-user rate limit (`60 msgs/min`), `XADD stream:messages:ingest`, immediate `message:ack` (`SENT`), and room broadcast (`message:new`) + `pubsub:conv:*` listener.
  - [x] `typing:update` (`5s` TTL) & `receipt:update` (`XADD stream:receipts:batch`).
- [x] **`messaging-service` (`apps/messaging-service`):**
  - [x] Consumer group `cg-messaging` on `stream:messages:ingest`: idempotent MongoDB `messages` upsert (`_id: clientMessageId`), Neon Postgres `conversations` watermark update (`last_message_preview`, `last_message_id`, `last_message_at`), and `XACK`.
  - [x] Consumer group `cg-receipts` on `stream:receipts:batch`: batched `receipts.deliveredTo` / `receipts.readBy` `$addToSet` updates in MongoDB and `last_read_message_id` advancement in Postgres.
  - [x] Consumer group `cg-notifications` (consolidated push dispatch): checks `socket:user:{userId}` in Redis and dispatches Web Push / FCM payload for offline recipients (with pluggable provider interface).
- [x] **`web-client` (`apps/web-client` — Phase 2 Scaffold):**
  - [x] Scaffold Next.js App Router + TypeScript + Vitest baseline (`pnpm test:unit` & `next build` pass; Tailwind UI added in Phase 3).

#### Testing & Link Verification (Phase 2)
- [x] **Unit Tests (`*.spec.ts`):**
  - `social-service`: OTP generation/expiry logic, refresh-token replay detector, RBAC guard rules, 1:1 pair canonical key logic.
  - `api-gateway`: JWT verification, MIME/size validator for R2 presign (`.exe`/`.sh` & `>25 MB` rejected with `400`), delta sync cursor validation.
  - `realtime-gateway`: WS JWT parser, rate-limit check, frame validation, presence/typing key helpers.
  - `messaging-service`: Preview truncation (`140` chars), idempotent upsert payload builder, receipt batch aggregator, offline-recipient filter.
  - `web-client`: Smoke unit test for shared-types contract consumption.
- [x] **Integration Tests (`*.int.spec.ts` — Supertest / socket.io-client + Docker DBs):**
  - `social-service`: OTP rate limit (3 attempts), user upsert, idempotent 1:1 chat, group `ADMIN` vs `MEMBER` (`403`), Redis `conv:members:{convId}` invalidation.
  - `api-gateway`: Mocked R2 SDK presign URL test (`200` valid vs `400` invalid MIME/size), JWT auth middleware, delta sync query ordering.
  - `realtime-gateway`: Unauthorized socket rejected; valid JWT connects, `message:send` yields `message:ack` (`SENT`) and `XADD` entry.
  - `messaging-service`: Duplicate `clientMessageId` emitted twice results in **1** MongoDB document; receipt batch updates both MongoDB & Postgres.
- [x] **Inter-Service Link / E2E Tests (`*.e2e.spec.ts`):**
  - **Auth Link (`api-gateway` ↔ `social-service` ↔ Postgres + Redis):** Request OTP -> Verify -> Refresh rotation -> Replay rejection.
  - **Messaging Roundtrip (`realtime-gateway` ↔ Redis Streams ↔ `messaging-service` ↔ MongoDB + Postgres):** User A sends message -> User B receives `message:new` -> MongoDB doc + Postgres watermark updated -> User B sends `READ` receipt -> DBs updated.
  - **Blocked User Enforcement:** Blocked user attempting to send is rejected (`USER_BLOCKED`).
  - **Offline Delta Sync:** Disconnect User B -> User A sends 5 messages -> User B calls `GET /v1/sync/delta` -> receives all 5 in exact UUIDv7 order.
- [x] **Exit Gate:** `pnpm test:unit && pnpm test:integration && pnpm test:e2e` pass across all Phase 2 services.

---

### Phase 3 — Local-First Next.js Client (`web-client`) & Direct Media Uploads
**Goal:** Build the full local-first WhatsApp-grade Next.js frontend with Dexie.js (IndexedDB), Zustand real-time state, optimistic messaging UI, WebSocket reconnection delta sync, and direct-to-R2 compressed media uploads.

#### Services Active in Phase 3
- `web-client` (`apps/web-client`, Core Dev)
- `api-gateway` & `realtime-gateway` & `social-service` & `messaging-service` (Link / Extend for CORS, cookies, media metadata, Web Push subscription endpoint)

#### Implementation Tasks
- [x] **Local-First Storage (`Dexie.js` / IndexedDB):**
  - [x] IndexedDB schema mirroring conversations, messages (indexed by `[convId+id]` UUIDv7), pending outbox queue, contacts, and sync cursor.
  - [x] Outbox worker flushes queued offline messages on WebSocket reconnect without duplicates (using client-generated UUIDv7).
- [x] **State & Real-Time Layer (`Zustand` + `socket.io-client`):**
  - [x] Auth store (access token in memory, silent refresh via `HttpOnly` cookie & single-flight retry).
  - [x] Chat store with optimistic `PENDING` -> `SENT` (`message:ack`) -> `DELIVERED` / `READ` transitions.
  - [x] Reconnection hook triggering `GET /v1/sync/delta?cursor={lastKnownUuidV7}` and merging into Dexie.
  - [x] Live typing indicators and live sync / offline queue status badges.
- [x] **UI Components (Next.js App Router + Tailwind CSS v4 — Light Emerald Green Theme):**
  - [x] Passwordless OTP login flow & optional display name onboarding.
  - [x] Chat sidebar (sorted by `lastMessageAt`, unread emerald badges, mute/block controls, contact lookup & group creation modal).
  - [x] Message thread view (scrollable light-green bubbles, reply previews, media attachments, delivery ticks).
  - [x] Client-side image compression (WebP) -> `POST /v1/media/presign` -> direct `PUT` to Cloudflare R2 -> send `IMAGE`/`VIDEO`/`AUDIO`/`FILE` message frame.
  - [x] Service Worker (`public/sw.js`) + `POST /v1/notifications/push-subscription` registration for Web Push notifications.

#### Testing & Link Verification (Phase 3)
- [x] **Unit Tests (`*.spec.ts` / `*.spec.tsx` — Vitest + React Testing Library + `fake-indexeddb`):**
  - Dexie repository CRUD, UUIDv7 cursor ordering, and offline outbox deduplication.
  - Zustand store state transitions (optimistic send -> `message:ack` -> `receipt:update`, delta merge).
  - Client media compression & file-size/MIME pre-flight validation + R2 direct `PUT`.
  - Core UI component tests (`OtpLoginView`, `ChatSidebar` sorting/search/badges, `MessageThread` ticks/typing/send).
- [x] **Integration / Link Tests (`*.int.spec.ts` / `*.e2e.spec.ts`):**
  - Client API/R2/Dexie integration (`client-links.int.spec.ts`) + full Phase 3 E2E stack (`phase3.e2e.spec.ts`: OTP login, lookup, direct R2 upload, offline outbox flush, and delta sync into Dexie).
- [x] **Exit Gate:** `pnpm test:unit` (including frontend RTL + `fake-indexeddb` tests), `pnpm test:integration`, and `pnpm test:e2e` pass.

---

### Phase 4 — Asynchronous AI Cognition Pipeline & Semantic Search
**Goal:** Build `ai-cognition-worker` and wire semantic search + unread thread catch-up into `api-gateway`, `realtime-gateway`, and `web-client` without adding latency to message delivery.

#### Services Active in Phase 4
- `ai-cognition-worker` (`apps/ai-cognition-worker`, Core Dev)
- `api-gateway` (`POST /v1/search/semantic`, `POST /v1/conversations/:id/catchup`)
- `realtime-gateway` (`message:ai_enriched` Pub/Sub relay)
- `web-client` (AI action chips, Semantic Search modal, Thread Catch-Up drawer)
- `@katsapp/db-postgres` (`pgvector` similarity queries) & `@katsapp/db-mongo` (`aiMeta` updates)

#### Implementation Tasks
- [x] **`ai-cognition-worker` (`apps/ai-cognition-worker`):**
  - [x] Consumer group `cg-ai` on `stream:messages:ingest` respecting user `ai_features_enabled` preference.
  - [x] **Gate 1 — Heuristic Filter:** Skip trivial messages (`< 4` words, emoji-only, acks like `"ok"`, `"thanks"`, `"lol"`), mark MongoDB `aiMeta.status = "SKIPPED"`, zero LLM/embedding cost.
  - [x] **Gate 2 — Semantic Memory Indexing:** Generate 768-dim embeddings via Vercel AI SDK provider interface and upsert into Neon `message_embeddings` (`pgvector`).
  - [x] **Gate 3 — Structured Intent & Action Extraction:** Strict Zod-validated JSON output (`EVENT`, `TASK`, `QUESTION`, `CALENDAR_EVENT` payload), `$set` MongoDB `aiMeta` (`status: "ENRICHED"`), and publish `message:ai_enriched` to Redis Pub/Sub.
- [x] **`api-gateway` AI Endpoints:**
  - [x] `POST /v1/search/semantic`: Embed query (768-dim) -> query Neon `message_embeddings` joined with `conversation_participants` (`user_id = req.user.id`) ordered by `embedding <=> $queryVector`.
  - [x] `POST /v1/conversations/:id/catchup`: Verify `conversation_participants` membership, read `last_read_message_id`, fetch up to 150 unread messages from MongoDB, synthesize `{ keyDecisions, actionItems, mentions }` via LLM router.
- [x] **`realtime-gateway` & `web-client` AI Integration:**
  - [x] Relay `message:ai_enriched` events over Pub/Sub to conversation participants.
  - [x] Render one-tap AI action chips on enriched messages, Semantic Search UI, and Unread Thread Catch-Up panel.

#### Testing & Link Verification (Phase 4)
- [x] **Unit Tests (`*.spec.ts`):**
  - `ai-cognition-worker`: Heuristic filter edge cases (`"ok"`, emojis, 3-word vs 4-word substantive text, non-text); strict Zod schema validation & malformed LLM output fallback; embedding vector dimension (`768`) guard.
  - `api-gateway`: Catch-up prompt builder & 150-message cap; semantic search & fallback summarizer validation.
  - `web-client`: AI action chip rendering & click, Semantic Search modal, Catch-Up summary panel, Dexie & Zustand `handleAiEnriched` tests.
- [x] **Integration & Link Tests (`*.int.spec.ts` / `*.e2e.spec.ts`):**
  - **Heuristic Skip Test:** Send `"ok"` -> verify `aiMeta.status === "SKIPPED"` in MongoDB and 0 mocked LLM/embedding calls.
  - **Enrichment Roundtrip Test:** Send `"Team sync tomorrow at 10 AM"` (deterministic mocked LLM + embedding) -> verify MongoDB `aiMeta.intent === "EVENT"`, Neon `message_embeddings` row inserted, and `message:ai_enriched` received on client WebSocket & Dexie store.
  - **Authorization Isolation Test:** User A calls `POST /v1/search/semantic` -> verify HNSW results **never** return messages from conversations User A is not a member of.
  - **Unread Catch-Up Test:** Seed 30 unread messages in MongoDB -> call `POST /v1/conversations/:id/catchup` -> verify structured JSON summary (`keyDecisions`, `actionItems`, `mentions`) and `403` for non-members.
- [x] **Exit Gate:** All AI unit, `pgvector` integration, and end-to-end enrichment/authorization tests pass.

---

### Phase 5 — Rich Features: 24-Hour Ephemeral Stories & WebRTC Calling
**Goal:** Add 24-hour TTL Stories (MongoDB TTL collection) and 1:1 / group WebRTC audio/video calling signaling across backend and frontend.

#### Services Active in Phase 5
- `api-gateway` (Stories REST endpoints + TURN credential/ICE config endpoint)
- `realtime-gateway` (WebRTC `call:offer`, `call:answer`, `call:ice_candidate`, `call:hangup` signaling)
- `@katsapp/db-mongo` (`stories` queries & viewer tracking)
- `web-client` (Stories viewer/composer UI + WebRTC peer connection manager & call UI)

#### Implementation Tasks
- [x] **24-Hour TTL Stories:**
  - [x] `POST /v1/stories`, `GET /v1/stories/feed` (scoped to non-blocked contacts), `POST /v1/stories/:id/view` in `api-gateway` backed by MongoDB `stories` collection (`expireAfterSeconds: 86400`).
  - [x] `web-client` Stories ring (`StoriesBar`), 24h text status composer (`StoryComposerModal`), and story viewer (`StoryViewerModal` with view count).
- [x] **WebRTC Audio/Video Calling:**
  - [x] `realtime-gateway` WebRTC signaling relay (participant authorization + blocklist check before relaying SDP/ICE frames) + `GET /v1/calls/ice-servers`.
  - [x] `web-client` WebRTC peer manager & state machine (`call-machine.ts`, mute/camera/accept/hangup controls, `CallModal`, and 1:1 call buttons).

#### Testing & Link Verification (Phase 5)
- [x] **Unit Tests (`*.spec.ts`):**
  - Story visibility filter (excludes blocked users), story DTO & Mongo viewer deduplication, WebRTC signaling state machine & client call store tests, StoriesBar/StoryModal/CallModal RTL tests.
- [x] **Integration & Link Tests (`*.int.spec.ts` / `*.e2e.spec.ts`):**
  - Story creation, feed visibility for contacts vs blocked users, `$addToSet`-equivalent deduplicated viewer recording, 24h TTL index & expiration filtering.
  - Two `socket.io-client` peers exchanging `call:offer` -> `call:answer` -> `call:ice_candidate` -> `call:hangup` through `realtime-gateway` (plus unauthorized non-member rejection) and `phase5.e2e.spec.ts` full link suite.
- [x] **Exit Gate:** `pnpm test:all` passes with Stories and WebRTC signaling verified.

---

### Phase 6 — Multi-Stage Docker, Modular CI/CD & Production Hardening
**Goal:** Package all 6 deployable services with Turborepo-pruned Dockerfiles, wire GitHub Actions CI/CD (affected detection, Trivy scan, container smoke test, Neon migration gate), and configure Render IaC.

#### Services Active in Phase 6
- All 6 deployable services (`web-client`, `api-gateway`, `realtime-gateway`, `social-service`, `messaging-service`, `ai-cognition-worker`)
- Infrastructure & CI/CD (`Dockerfile`, `render.yaml`, `.github/workflows/ci.yml`, `.github/workflows/cd.yml`)

#### Implementation Tasks
- [ ] Root multi-stage `Dockerfile` using `turbo prune --scope=${SERVICE_NAME} --docker` targeting Node 20 Alpine (~130–160 MB runtime images).
- [ ] `render.yaml` Blueprint defining the 6 Render services (3 Web Services, 1 Private Service `social-service:4002`, 2 Background Workers) with environment variable groups.
- [ ] `.github/workflows/ci.yml`: `detect-changes` (`--filter=...[origin/main]`), `unit-tests`, `integration-tests` (Postgres `pgvector`, MongoDB 7, Redis 7 service containers), `docker-build-and-verify` (Buildx + Trivy `CRITICAL` scan + container `/healthz`/heartbeat smoke test).
- [ ] `.github/workflows/cd.yml`: `plan-deployment`, `migrate-neon-postgres` (`DIRECT_URL` `prisma migrate deploy` gate), and targeted `deploy-render-services` hooks.
- [ ] Production readiness audit: structured logging, graceful `SIGTERM` shutdown across Fastify & Stream workers, Neon cold-start retry verification.

#### Testing & Verification (Phase 6)
- [ ] Build Docker images for all 6 services locally and verify container startup smoke tests (`/healthz` for HTTP/WS services, worker startup heartbeat for workers).
- [ ] Run full `pnpm test:all` suite on clean checkout.
- [ ] **Exit Gate:** All 6 images build, pass Trivy `CRITICAL` scan, pass smoke boot checks, and `pnpm test:all` is green.

---

### Phase 7 — `post-dev-gap-fill` (Full Local Parity, Media Rendering & UX Gap Closure)
**Goal:** Close every practical runtime, developer-ergonomics, and UX gap discovered across Phases 1–6 so the entire Katsapp stack runs and behaves end-to-end on `localhost` with zero paid cloud dependencies, while remaining production-ready for Neon/Mongo Atlas/Upstash/R2/Render.

#### Gaps Targeted in `post-dev-gap-fill`
1. **One-Command Local Dev Boot & `.env` Management:**
   - Currently no root `pnpm dev`, `.env.example`, or `.env` loader in backend `src/index.ts` entrypoints (`DATABASE_URL`, `MONGO_URI`, `REDIS_URL`, `JWT_SECRET`), and no automatic `prisma migrate deploy` on dev startup.
2. **Local S3/R2 Storage Parity & Media Rendering (`api-gateway` + `web-client`):**
   - [media.ts](apps/api-gateway/src/media.ts) currently hardcodes `https://${accountId}.r2.cloudflarestorage.com` (blocking local uploads without an R2 account), and [MessageThread.tsx](apps/web-client/src/components/MessageThread.tsx) renders a text badge (`Attachment: image/webp (X KB)`) instead of `<img>` / `<audio>` / `<video>` / file download links via signed `GET` URLs.
3. **Zero-Cost Local AI Provider Parity (`ai-cognition-worker` + `api-gateway`):**
   - Support **Ollama** (local LLM + 768-dim `nomic-embed-text`) alongside free-tier cloud keys (Gemini/OpenAI) and deterministic fallback so semantic search, action chips, and thread catch-up run 100% locally.
4. **Web Push Delivery Wiring (`messaging-service`):**
   - Replace non-prod stdout stub in `defaultPushNotifier` with real `web-push` VAPID dispatch reading subscriptions stored by `api-gateway` (`push:sub:{userId}` in Redis).
5. **Remaining UX Polish & Interactive Completeness (`web-client` + Backend):**
   - Interactive emoji reactions (`message:reaction` WS event + MongoDB `reactions` `$addToSet`/`$pull`), profile edit drawer (display name, bio, avatar upload), online/last-seen presence indicator in `MessageThread` header, and virtualized message list rendering for long threads.
6. **Clean-Room Local Browser Verification:**
   - Start entire stack via `pnpm dev` and verify real multi-tab flows at `http://localhost:3000` (OTP login from console, 1:1 & group chats, image upload & preview, AI chips/search/catch-up, 24h stories, WebRTC audio/video call).

#### Implementation Tasks
- [ ] **Local Dev Stack & Env Configuration:**
  - [ ] Add `.env.example` with local defaults for Postgres, MongoDB, Redis, MinIO, JWT, VAPID, and Ollama/Gemini.
  - [ ] Add `docker-compose.dev.yml` (Postgres `pgvector:pg16`, MongoDB 7, Redis 7, and **MinIO** S3-compatible object store with auto-created bucket `katsapp-media`).
  - [ ] Load `.env` cleanly in all backend services and add root `pnpm dev` (`db:dev:up` + `prisma migrate deploy` + `turbo run dev --parallel`).
- [ ] **Media Endpoint Override & In-App Preview (`api-gateway` + `web-client`):**
  - [ ] Add optional `R2_ENDPOINT` / `R2_FORCE_PATH_STYLE` support in `createR2Presigner` (`apps/api-gateway/src/media.ts`) so MinIO works locally with zero code changes for Cloudflare R2 in production.
  - [ ] Add authenticated `GET /v1/media/url?key=...` endpoint generating short-lived signed `GET` URLs (`GetObjectCommand`) with conversation/story access checks.
  - [ ] Render inline image previews (`<img>`), audio/video players, and document download links in `MessageThread.tsx` and `Stories`.
- [ ] **Local AI & Web Push Parity:**
  - [ ] Add Ollama provider option (`AI_PROVIDER=ollama`, `OLLAMA_BASE_URL`, `nomic-embed-text` 768-dim) in `ai-cognition-worker` & `api-gateway`.
  - [ ] Wire `web-push` in `messaging-service` (`cg-notifications`) reading `push:sub:{userId}` from Redis when `VAPID_PUBLIC_KEY` & `VAPID_PRIVATE_KEY` are configured.
- [ ] **UX Completeness (`web-client` + `realtime-gateway` + `messaging-service`):**
  - [ ] Emoji reaction toggle (`message:reaction` WS event + MongoDB update + UI reaction pills).
  - [ ] User profile edit modal (`PATCH /v1/users/me` + avatar R2 upload).
  - [ ] Online/last-seen presence subscription & badge in `MessageThread` header + virtualized message scrolling.

#### Testing & Verification (`post-dev-gap-fill`)
- [ ] **Unit Tests (`*.spec.ts`):**
  - `api-gateway`: `R2_ENDPOINT` path-style config + signed `GET` URL builder tests.
  - `messaging-service`: `web-push` VAPID notifier payload formatting & invalid-subscription cleanup (`410 Gone` handling).
  - `ai-cognition-worker`: Ollama embedding/chat adapter response parsing & 768-dim validation.
  - `web-client`: Media `<img>`/audio/file preview rendering, reaction pill toggle, and profile edit form tests.
- [ ] **Integration & E2E Tests (`*.int.spec.ts` / `*.e2e.spec.ts`):**
  - End-to-end MinIO / S3 `PUT` -> `GET /v1/media/url` -> download byte-equality test.
  - Reaction broadcast & MongoDB persistence link test.
  - Full `pnpm test:all` + local `pnpm dev` smoke boot verification across all 6 services (`:3000`, `:4000`, `:4001`, `:4002`, and both workers).
- [ ] **Exit Gate:** `pnpm test:all` passes 100%, and every feature in Katsapp works interactively on `http://localhost:3000`.

---

## 5. Progress Summary Tracker

| Phase | Description | Status | Exit Gate Command |
| :--- | :--- | :--- | :--- |
| **Phase 1** | Monorepo, Test Harness & 4 Shared Packages | `Completed` | `pnpm test:unit && pnpm test:integration` |
| **Phase 2** | `social-service`, `api-gateway`, `realtime-gateway`, `messaging-service` + `web-client` scaffold | `Completed` | `pnpm test:all` |
| **Phase 3** | `web-client` Local-First (Dexie.js, Zustand, WS, R2 Media) | `Completed` | `pnpm test:all` |
| **Phase 4** | `ai-cognition-worker` + Semantic Search & Thread Catch-Up | `Completed` | `pnpm test:all` |
| **Phase 5** | 24h TTL Stories & WebRTC Calling Signaling | `Completed` | `pnpm test:all` |
| **Phase 6** | Multi-Stage Docker, Render IaC & Modular CI/CD | `Not Started` | `pnpm test:all` + Docker smoke tests |
| **Phase 7 (`post-dev-gap-fill`)** | Local Full-Stack Parity (`pnpm dev`, MinIO, Media Previews, Ollama, `web-push`, UX polish) | `Not Started` | `pnpm test:all` + local browser verification |
