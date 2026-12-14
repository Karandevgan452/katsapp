# Katsapp — High-Level Design (HLD) & Master Plan

## 1. Executive Summary & Vision
**Katsapp** is a scalable, microservices-driven real-time communication platform inspired by WhatsApp, engineered for clean modularity, local-first speed, and purposeful AI integration. Unlike apps that bolt on a generic LLM chatbot, Katsapp embeds deterministic, event-driven AI cognition directly into messaging workflows—powering cross-device semantic search, unread thread catch-up digests, and structured action extraction (events, tasks, reminders).

### Core Architectural Decisions
1. **Server-Side AI Priority:** Katsapp prioritizes cross-device AI capabilities (semantic memory, thread summaries, intent triage) protected by TLS 1.3 in transit and encryption at rest.
2. **Polyglot Persistence (Free-Tier Optimized):**
   * **Neon PostgreSQL (1 GB storage, 100 CU-hours/mo):** Stores relational identity, contacts, group RBAC, unread watermarks, and `pgvector` embeddings.
   * **MongoDB Atlas M0 (512 MB storage, always-on):** Absorbs high-frequency append-heavy chat messages, polymorphic media/reaction payloads, and 24-hour TTL stories without waking Neon Postgres from idle compute sleep.
   * **Upstash Redis:** Handles ephemeral online presence, typing indicators, membership caching, and durable Redis Streams event fan-out.
   * **Cloudflare R2 (10 GB free, zero egress):** Stores binary media (images, voice notes, video, documents) via pre-signed URLs.
3. **Unified TypeScript Monorepo (Polyglot-Ready):** Built initially in TypeScript (Next.js + Fastify) for maximum velocity and shared Zod contracts, with decoupled service boundaries so CPU-bound gateways or AI pipelines can be rewritten in Go or Rust later.

---

## 2. Technology Stack Matrix

| Layer | Technology | Rationale |
| :--- | :--- | :--- |
| **Frontend Client** | Next.js (App Router), TypeScript, Tailwind CSS, Zustand, Dexie.js (IndexedDB) | Local-first IndexedDB storage gives instant UI rendering and offline resilience; Zustand manages real-time socket state. |
| **API Gateway** | Fastify (Node.js / TypeScript) | High-throughput REST edge with schema validation, JWT rotation, rate limiting, and R2 pre-signed URL generation. |
| **Real-Time Gateway** | Fastify + Socket.io + Redis Adapter | Stateless WebSocket servers horizontally scaled via Redis Pub/Sub. |
| **Domain Microservices** | Fastify Workers (`messaging-service`, `social-service`) | Clean domain separation between relational social graphs and high-throughput message persistence. |
| **AI Cognition Engine** | Node.js Worker + Vercel AI SDK + `pgvector` | Event-driven pipeline featuring heuristic triage gates, 768-dim embeddings, and strict JSON structured action extraction. |
| **Relational & Vector DB** | Neon PostgreSQL (Pooled PgBouncer + `pgvector`) | ACID guarantees for users/groups plus HNSW hybrid semantic search. |
| **Document Store** | MongoDB Atlas (M0 Free Tier) | High-throughput message storage, atomic AI metadata updates, and native TTL indexes for 24h statuses. |
| **Broker & Cache** | Upstash Redis (Pub/Sub + Streams) | Decouples WebSocket ingestion from database writes and absorbs high-frequency ephemeral presence/typing events. |
| **Media & Calling** | Cloudflare R2 + LiveKit / WebRTC (STUN/TURN) | Direct client-to-R2 uploads keep binary blobs out of databases; WebRTC handles 1:1 and group audio/video calls. |

---

## 3. System Architecture Diagram

```text
                       [ Next.js Client (IndexedDB + WebRTC + WebSocket) ]
                                │                        │                     │
                          (HTTPS/REST)            (WSS Persistent)      (Direct Upload)
                                ▼                        ▼                     ▼
               ┌──────────────────────────────────────────────────┐   ┌──────────────────┐
               │             API Gateway (Fastify)                │   │  Cloudflare R2   │
               │   (JWT Auth, Rate Limiting, R2 Presign, Search)  │   │  (Media Blobs)   │
               └────────────────┬────────────────────────┬────────┘   └──────────────────┘
                                │                        │
                                ▼                        ▼
               ┌─────────────────────────────────┐      ┌────────────────────────────────────────┐
               │    Social & Identity Service    │      │   Real-Time Gateway (Stateless WS)     │
               │ (Users, Contacts, Groups, RBAC) │      │  (Socket.io + Redis Pub/Sub Adapter)   │
               └────────────────┬────────────────┘      └────────┬───────────────────────┬───────┘
                                │                                │                       │
                                │                        (Ephemeral/Cache)        (Durable Stream)
                                │                                ▼                       ▼
                                │                       ┌─────────────────┐     ┌────────────────┐
                                │                       │  Upstash Redis  │     │ Redis Streams  │
                                │                       │ (Presence/Cache)│     │ (Event Bus)    │
                                │                       └─────────────────┘     └───────┬────────┘
                                │                                                       │
                                │                                ┌──────────────────────┼──────────────────┐
                                │                                ▼                      ▼                  ▼
                                │                       ┌─────────────────┐    ┌─────────────────┐ ┌────────────────┐
                                │                       │   Messaging     │    │  Notification   │ │  AI Cognition  │
                                │                       │    Service      │    │    Service      │ │    Worker      │
                                │                       └────────┬────────┘    └────────┬────────┘ └───────┬────────┘
                                │                                │                      │                  │
                                ▼                                ▼                      ▼                  ▼
               ┌─────────────────────────────────┐      ┌─────────────────┐    ┌─────────────────┐ ┌────────────────┐
               │        Neon PostgreSQL          │      │  MongoDB Atlas  │    │  FCM / Web Push │ │ Neon pgvector  │
               │ (Users, Groups, RBAC, Metadata) │      │ (Messages, TTL  │    │     Workers     │ │ + LLM Router   │
               └─────────────────────────────────┘      │  Stories, Logs) │    └─────────────────┘ └────────────────┘
                                                        └─────────────────┘
```

---

## 4. Microservices Breakdown

### 4.1 Real-Time Gateway (`realtime-gateway`)
* **Stateless Connection Layer:** Authenticates WebSocket handshakes via JWT, maps `userId -> socketIds` in Redis, and subscribes to conversation Pub/Sub channels.
* **Sub-25ms Ack Loop:** Validates incoming message frames, appends them to `stream:messages:ingest`, broadcasts `message:new` to online participants, and emits `message:ack` (`SENT`) back to the sender immediately.
* **WebRTC Signaling:** Relays SDP offers/answers and ICE candidates between peers for 1:1 and group audio/video calls.

### 4.2 Messaging Service (`messaging-service`)
* **Idempotent Persistence:** Consumes `stream:messages:ingest` and performs upserts into MongoDB using client-generated **UUIDv7** identifiers (`_id`), preventing duplicates on network retries.
* **Receipt Batching:** Aggregates `DELIVERED` and `READ` events from `stream:receipts:batch` to minimize MongoDB write operations.
* **Conversation Watermarking:** Updates `last_message_preview` and `last_message_at` in Neon PostgreSQL so chat lists sort accurately across devices.

### 4.3 Social & Identity Service (`social-service`)
* **Authentication & Profiles:** Manages passwordless OTP/OAuth logins, JWT access/refresh token rotation, user profiles, and privacy preferences.
* **Graph & RBAC:** Manages contact syncing, blocklists, group creation, member roles (`ADMIN` / `MEMBER`), and caches group membership sets in Redis (`conv:members:{convId}`).

### 4.4 AI Cognition Worker (`ai-cognition-worker`)
Operates asynchronously on `stream:messages:ingest` without adding latency to message delivery:
1. **Gate 1 — Heuristic Filter:** Skips trivial messages (e.g., $< 4$ words, emojis, acknowledgments like *"ok"*) to cut ~65% of unnecessary AI compute.
2. **Gate 2 — Semantic Memory Indexing:** Generates 768-dimensional embeddings for substantive messages and upserts them into Neon's `pgvector` table (`message_embeddings`).
3. **Gate 3 — Structured Intent & Action Extraction:** Classifies actionable messages (`EVENT`, `TASK`, `QUESTION`) using structured JSON schema outputs, updates `aiMeta` in MongoDB, and pushes a live `message:ai_enriched` event to clients to render one-tap action chips.
4. **On-Demand Thread Catch-Up:** Summarizes unread stretches ($> 20$ messages) into **Key Decisions**, **Action Items**, and **Mentions**.

### 4.5 Notification & Presence Service (`notification-service`)
* **Ephemeral Presence:** Tracks active users via 35-second TTL keys in Redis (`presence:{userId}`), eliminating database writes for online/offline heartbeats.
* **Offline Push:** Triggers Web Push / FCM notifications whenever a target recipient has no active sockets in Redis.

---

## 5. Free-Tier Guardrails & Operational Resilience
1. **Neon Cold-Start Protection:** Neon suspends compute after 5 minutes of inactivity (~500ms–1s wake time). All Postgres clients use Neon's `-pooler` (PgBouncer) endpoint with a 3-second connection timeout and exponential retry backoff.
2. **Storage Hygiene:** Binary files never touch Postgres or MongoDB. Images are compressed to WebP/AVIF on the client before uploading to Cloudflare R2.
3. **MongoDB M0 Sort Safety:** Every message uses a time-sortable **UUIDv7** as `_id` with a compound `{ convId: 1, _id: -1 }` index so paginated queries never trigger in-memory sorts exceeding MongoDB's 32 MB M0 limit.

---

## 6. Phased Implementation Plan

* **Phase 1 — Foundation & Monorepo Setup:**
  * Initialize Turborepo + pnpm workspace (`apps/*` and `packages/*`).
  * Configure `@katsapp/shared-types` (Zod schemas), `@katsapp/db-postgres` (Drizzle ORM + Neon), `@katsapp/db-mongo` (MongoDB Atlas), and `@katsapp/event-bus` (Upstash Redis Streams).
* **Phase 2 — Core Identity & Real-Time Messaging:**
  * Build `api-gateway` (OTP auth, JWT middleware, R2 pre-signed URLs) and `social-service` (users, contacts, 1:1 & group creation).
  * Build `realtime-gateway` and `messaging-service` with UUIDv7 idempotency, delivery/read receipts, and offline delta sync.
* **Phase 3 — Local-First Next.js Client:**
  * Implement Dexie.js (IndexedDB) message store, optimistic UI updates, WebSocket reconnection sync, and Cloudflare R2 media uploads.
* **Phase 4 — Precise AI Cognition Pipeline:**
  * Build `ai-cognition-worker` with heuristic filtering, `pgvector` semantic search (`/v1/search/semantic`), structured action chips, and unread thread catch-up (`/v1/conversations/:id/catchup`).
* **Phase 5 — Rich Features & Calling:**
  * Add 24-hour TTL Stories (MongoDB TTL collection) and WebRTC 1:1 / group audio-video calling signaling.