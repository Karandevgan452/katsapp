# Katsapp — Low-Level Design (LLD)

## 1. Monorepo Directory Structure (`katsapp/`)

```text
katsapp/
├── package.json
├── turbo.json
├── pnpm-workspace.yaml
├── apps/
│   ├── web-client/              # Next.js (App Router) + Zustand + Dexie.js (IndexedDB)
│   ├── api-gateway/             # Fastify (REST API, JWT Auth, R2 Presigning, Search/Catchup)
│   ├── realtime-gateway/        # Fastify + Socket.io (WebSockets + Redis Pub/Sub Adapter)
│   ├── messaging-service/       # Fastify Worker (MongoDB message writes + Postgres watermarks)
│   ├── social-service/          # Fastify (Users, Contacts, Groups, RBAC in Neon Postgres)
│   └── ai-cognition-worker/     # Node.js Worker (Heuristic triage, pgvector, Action extraction)
├── packages/
│   ├── shared-types/            # Shared Zod schemas for REST DTOs, WS Frames, Stream Events
│   ├── db-postgres/             # Drizzle ORM schemas, migrations, Neon pooled client
│   ├── db-mongo/                # MongoDB Atlas connection singleton, collections, indexes
│   └── event-bus/               # Typed Upstash Redis Streams producer/consumer wrappers
```

---

## 2. Data Ownership & Polyglot Persistence Design

| Entity / Data Type | Datastore | Primary Key Strategy | Rationale |
| :--- | :--- | :--- | :--- |
| `users` | Neon PostgreSQL | `UUIDv4` (`gen_random_uuid()`) | Relational integrity, unique constraints. |
| `user_contacts` | Neon PostgreSQL | Composite `(owner_id, contact_user_id)` | Fast relational blocklist & contact checks. |
| `conversations` | Neon PostgreSQL | `UUIDv4` | Group metadata & latest message watermark. |
| `conversation_participants` | Neon PostgreSQL | Composite `(conversation_id, user_id)` | Group RBAC roles & per-user unread pointers. |
| `message_embeddings` | Neon PostgreSQL (`pgvector`) | `VARCHAR(36)` (MongoDB `messages._id`) | Hybrid SQL authorization + HNSW vector search. |
| `messages` | MongoDB Atlas (M0) | Client-generated `UUIDv7` (`_id`) | Time-sortable primary key, polymorphic attachments, in-place AI metadata updates. |
| `stories` | MongoDB Atlas (M0) | `ObjectId` + TTL Index on `createdAt` | Automatic 24-hour deletion via MongoDB background TTL thread. |

---

## 3. Neon PostgreSQL Schema (`@katsapp/db-postgres`)

```sql
-- Required Extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

-- 1. USERS
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    phone_or_email VARCHAR(255) UNIQUE NOT NULL,
    display_name VARCHAR(100) NOT NULL,
    avatar_r2_key VARCHAR(255),
    bio VARCHAR(255),
    preferred_locale VARCHAR(10) DEFAULT 'en',
    ai_features_enabled BOOLEAN DEFAULT TRUE,
    last_seen_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. CONTACTS & BLOCKLIST
CREATE TABLE user_contacts (
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    contact_user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    saved_name VARCHAR(100),
    is_blocked BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (owner_id, contact_user_id)
);

-- 3. CONVERSATIONS (1:1 & Groups)
CREATE TABLE conversations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type VARCHAR(20) NOT NULL CHECK (type IN ('DIRECT', 'GROUP')),
    title VARCHAR(120),                     -- NULL for DIRECT chats
    avatar_r2_key VARCHAR(255),
    last_message_preview VARCHAR(140),      -- Truncated text for chat list UI
    last_message_id VARCHAR(36),            -- Points to MongoDB messages._id (UUIDv7)
    last_message_at TIMESTAMPTZ DEFAULT NOW(),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 4. CONVERSATION PARTICIPANTS (Membership, RBAC & Unread Watermarks)
CREATE TABLE conversation_participants (
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role VARCHAR(20) DEFAULT 'MEMBER' CHECK (role IN ('ADMIN', 'MEMBER')),
    last_read_message_id VARCHAR(36),       -- Points to MongoDB messages._id
    last_read_at TIMESTAMPTZ DEFAULT NOW(),
    is_muted BOOLEAN DEFAULT FALSE,
    joined_at TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (conversation_id, user_id)
);

CREATE INDEX idx_participants_user_recent
ON conversation_participants(user_id, last_read_at DESC);

-- 5. SEMANTIC VECTOR INDEX (pgvector)
CREATE TABLE message_embeddings (
    message_id VARCHAR(36) PRIMARY KEY,     -- Cross-DB reference to MongoDB messages._id
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    sender_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    snippet TEXT NOT NULL,                  -- Compact text snippet for fast result rendering
    embedding vector(768) NOT NULL,         -- 768-dim embedding vector
    created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX idx_embeddings_hnsw ON message_embeddings
USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);

CREATE INDEX idx_embeddings_conv ON message_embeddings(conversation_id);
```

---

## 4. MongoDB Atlas Schema (`@katsapp/db-mongo`)

### 4.1 `messages` Collection
```javascript
// Document Structure
{
  "_id": "0193c8a1-7b20-7000-8000-000000000001", // Client-generated UUIDv7 (strictly time-ordered)
  "convId": "c8d1f2a0-4e11-4b22-9a10-112233445566",
  "senderId": "u-123e4567-e89b-12d3-a456-426614174000",
  "type": "TEXT", // "TEXT" | "IMAGE" | "VIDEO" | "AUDIO" | "FILE" | "POLL" | "SYSTEM"
  "body": "Let's finalize the deployment tomorrow at 4 PM IST",
  "replyTo": {
    "msgId": "0193c890-...",
    "senderId": "u-987...",
    "preview": "When are we shipping v1?"
  },
  "media": null, // { r2Key, mime, size, width, height, durationSec, blurhash }
  "reactions": [
    { "userId": "u-987...", "emoji": "👍", "at": ISODate("2026-12-14T04:43:00Z") }
  ],
  "receipts": {
    "deliveredTo": ["u-987..."],
    "readBy": ["u-987..."]
  },
  "aiMeta": {
    "status": "ENRICHED", // "PENDING" | "SKIPPED" | "ENRICHED"
    "intent": "EVENT",    // "EVENT" | "TASK" | "QUESTION" | null
    "actions": [
      {
        "type": "CALENDAR_EVENT",
        "title": "Finalize deployment",
        "startTime": "2026-12-15T16:00:00+05:30"
      }
    ]
  },
  "isDeleted": false,
  "createdAt": ISODate("2026-12-14T04:42:00.120Z")
}

// Indexes
db.messages.createIndex({ convId: 1, _id: -1 });
```

### 4.2 `stories` Collection (24-Hour Ephemeral Statuses)
```javascript
// Document Structure
{
  "_id": ObjectId("675d1234abcd5678ef901234"),
  "userId": "u-123e4567-e89b-12d3-a456-426614174000",
  "mediaType": "IMAGE", // "TEXT" | "IMAGE" | "VIDEO"
  "r2Key": "stories/u-123/img-991.webp",
  "caption": "Late night system design session!",
  "bgColor": "#111827",
  "viewers": [
    { "userId": "u-987...", "viewedAt": ISODate("2026-12-14T04:50:00Z") }
  ],
  "createdAt": ISODate("2026-12-14T04:45:00Z")
}

// Indexes (Native TTL purges documents automatically 86,400 seconds after createdAt)
db.stories.createIndex({ createdAt: 1 }, { expireAfterSeconds: 86400 });
db.stories.createIndex({ userId: 1, createdAt: -1 });
```

---

## 5. Upstash Redis Keys & Event Streams

| Key / Stream Name | Data Type | TTL | Description |
| :--- | :--- | :--- | :--- |
| `presence:{userId}` | String (`"1"`) | `35s` | Refreshed every 20s via WebSocket heartbeat. |
| `socket:user:{userId}` | Set | None | Active `socketId`s across Web/Desktop sessions. |
| `typing:{convId}:{userId}` | String (`"1"`) | `5s` | Ephemeral typing indicator state. |
| `conv:members:{convId}` | Set | `10m` | Cached `userId` members from Neon Postgres to avoid DB lookups during fan-out. |
| `ratelimit:msg:{userId}` | Counter | `60s` | Sliding/fixed rate limiter (max 60 msgs/min). |
| `stream:messages:ingest` | Stream | MaxLen `10k` | Consumer groups: `cg-messaging`, `cg-ai`, `cg-notifications`. |
| `stream:receipts:batch` | Stream | MaxLen `10k` | Consumer group `cg-receipts` batches read/delivery updates to MongoDB. |
| `pubsub:conv:{convId}` | Pub/Sub | Ephemeral | Real-time broadcast channel across `realtime-gateway` nodes. |

---

## 6. Sequence Diagram: End-to-End Message & AI Enrichment Flow

```text
Client A             Realtime GW          Redis Streams         Messaging Svc        MongoDB Atlas        AI Worker          Neon pgvector
   │                      │                     │                     │                    │                  │                    │
   │──1. message:send ───>│                     │                     │                    │                  │                    │
   │   (UUIDv7 + body)    │──2. XADD ingest ───>│                     │                    │                  │                    │
   │<─3. message:ack ─────│                     │                     │                    │                  │                    │
   │   (SENT < 25ms)      │──4. Pub/Sub ───────>│ (Broadcasts message:new to online recipients)                 │                    │
   │                      │                     │                     │                    │                  │                    │
   │                      │                     │──5. XREADGROUP ────>│                    │                  │                    │
   │                      │                     │                     │──6. Upsert Doc ───>│                  │                    │
   │                      │                     │                     │   (idempotent _id) │                  │                    │
   │                      │                     │                     │                    │                  │                    │
   │                      │                     │──7. XREADGROUP ────────────────────────────────────────────>│                    │
   │                      │                     │                     │                    │                  │──8. Heuristic Gate   │
   │                      │                     │                     │                    │                  │──9. Insert Vector ──>│
   │                      │                     │                     │                    │                  │──10. Extract Intent  │
   │                      │                     │                     │<─11. $set aiMeta ─────────────────────│                    │
   │<─12. message:ai_enriched (via Pub/Sub) ────│─────────────────────│────────────────────│──────────────────│                    │
```

---

## 7. WebSocket Event Contracts (`@katsapp/shared-types`)

### 7.1 Client $\rightarrow$ Server (`message:send`)
```json
{
  "event": "message:send",
  "payload": {
    "clientMessageId": "0193c8a1-7b20-7000-8000-000000000001",
    "conversationId": "c8d1f2a0-4e11-4b22-9a10-112233445566",
    "contentType": "TEXT",
    "bodyText": "Let's finalize the deployment tomorrow at 4 PM IST",
    "replyToMessageId": null
  }
}
```

### 7.2 Server $\rightarrow$ Client (`message:ack`)
```json
{
  "event": "message:ack",
  "payload": {
    "clientMessageId": "0193c8a1-7b20-7000-8000-000000000001",
    "status": "SENT",
    "serverTimestamp": "2026-12-14T04:42:00.120Z"
  }
}
```

### 7.3 Client $\rightarrow$ Server (`receipt:update`)
```json
{
  "event": "receipt:update",
  "payload": {
    "conversationId": "c8d1f2a0-4e11-4b22-9a10-112233445566",
    "upToMessageId": "0193c8a1-7b20-7000-8000-000000000001",
    "status": "READ"
  }
}
```

### 7.4 Server $\rightarrow$ Clients (`message:ai_enriched`)
```json
{
  "event": "message:ai_enriched",
  "payload": {
    "messageId": "0193c8a1-7b20-7000-8000-000000000001",
    "conversationId": "c8d1f2a0-4e11-4b22-9a10-112233445566",
    "aiMeta": {
      "status": "ENRICHED",
      "intent": "EVENT",
      "actions": [
        {
          "type": "CALENDAR_EVENT",
          "title": "Finalize deployment",
          "startTime": "2026-12-15T16:00:00+05:30"
        }
      ]
    }
  }
}
```

---

## 8. Core REST API Specifications (`api-gateway`)

### 8.1 Authentication & Sync
* `POST /v1/auth/otp/request` — Body: `{ phoneOrEmail }` $\rightarrow$ Dispatches 6-digit OTP (stored in Redis with 5m TTL).
* `POST /v1/auth/otp/verify` — Body: `{ phoneOrEmail, otp }` $\rightarrow$ Upserts user in Neon Postgres, returns `{ accessToken, user }` + `HttpOnly` refresh cookie.
* `GET /v1/sync/delta?cursor={lastKnownUuidV7}` — Queries MongoDB `messages` where `_id > cursor` across all `convId`s the user belongs to in Neon Postgres, returning missed messages and receipt updates.

### 8.2 Media Upload (Cloudflare R2)
* `POST /v1/media/presign` — Body: `{ fileName, mimeType, fileSizeBytes, purpose: 'CHAT' | 'STORY' | 'AVATAR' }` $\rightarrow$ Validates size/MIME and returns `{ uploadUrl, r2Key }` (60-second pre-signed PUT URL).

### 8.3 AI Semantic Search & Thread Catch-Up
* `POST /v1/search/semantic`
  * **Request:** `{ query: "wifi password shared last week", conversationId?: "optional-uuid", limit?: 15 }`
  * **Execution:**
    1. Embeds `query` into a 768-dim vector.
    2. Queries Neon Postgres `message_embeddings` joined with `conversation_participants` (enforcing `user_id = req.user.id`) ordered by cosine distance (`embedding <=> $queryVector`).
  * **Response:** `{ results: [{ messageId, conversationId, snippet, score, createdAt }] }`
* `POST /v1/conversations/:id/catchup`
  * **Execution:**
    1. Verifies membership in `conversation_participants` and fetches `last_read_message_id`.
    2. Pulls up to 150 unread messages from MongoDB (`{ convId: id, _id: { $gt: lastReadMessageId } }`).
    3. Synthesizes structured summary via LLM router.
  * **Response:** `{ unreadCount, summary: { keyDecisions: string[], actionItems: string[], mentions: string[] } }`