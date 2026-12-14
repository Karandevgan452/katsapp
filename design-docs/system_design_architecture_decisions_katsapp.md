# Katsapp — System Design, Architecture Decision Records (ADRs) & DevOps Blueprint

## 1. Exact Service Topology (6 Deployable Units)

To balance clean domain isolation with Render's deployment ergonomics and free/starter-tier efficiency, **Katsapp** consists of **6 distinct deployable services** (1 Frontend + 5 Backend Services) housed inside a **Turborepo + pnpm** monorepo.

| # | Service Name | Type (Render) | Port | Core Responsibilities | Datastores Accessed |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1** | `web-client` | Web Service (Next.js) or Static/Node | `3000` | Local-first UI (IndexedDB via Dexie.js), Zustand state store, WebSocket client, WebRTC peer media, client-side image compression. | Browser IndexedDB, Cloudflare R2 (Direct) |
| **2** | `api-gateway` | Web Service (Fastify HTTP) | `4000` | Public REST API edge, JWT authentication/rotation, rate limiting, Cloudflare R2 pre-signed URLs, Semantic Search (`/v1/search/semantic`), Thread Catch-up (`/v1/conversations/:id/catchup`). | Neon Postgres (Prisma), MongoDB Atlas, Upstash Redis |
| **3** | `realtime-gateway` | Web Service (Fastify + Socket.io) | `4001` | Persistent WSS connections, presence heartbeats, typing indicators, WebRTC SDP/ICE signaling, Redis Pub/Sub fan-out. | Upstash Redis (Pub/Sub + Streams) |
| **4** | `social-service` | Private Service (Fastify HTTP) | `4002` | User profiles, OTP verification, contact sync/blocklists, 1:1 & group creation, RBAC permissions, unread pointer updates. | Neon Postgres (Prisma), Upstash Redis |
| **5** | `messaging-service` | Background Worker (Node.js) | N/A | Consumes `stream:messages:ingest` & `stream:receipts:batch`, performs idempotent MongoDB message upserts, updates Neon conversation previews, triggers Web Push/FCM. | MongoDB Atlas, Neon Postgres (Prisma), Upstash Redis |
| **6** | `ai-cognition-worker` | Background Worker (Node.js) | N/A | Consumes `stream:messages:ingest`, runs heuristic triage gates, generates 768-dim embeddings into `pgvector`, extracts structured JSON actions (`EVENT`, `TASK`), emits `message:ai_enriched`. | MongoDB Atlas, Neon Postgres (`pgvector`), LLM Provider API |

> **Why consolidate Notifications into `messaging-service`?**
> Keeping push notification dispatch inside `messaging-service` avoids paying for or managing a 6th idle backend container while still keeping push dispatch asynchronous via internal job queues.

---

## 2. Architectural Decision Records (ADRs)

### ADR-001: Prisma ORM for Neon PostgreSQL (Replacing Drizzle)
* **Decision:** Use **Prisma ORM** (`@katsapp/db-postgres`) with `postgresqlExtensions = [pgvector]` preview/native support for all relational schemas, type-safe queries, and schema migrations.
* **Why Chosen:**
  * Declarative `schema.prisma` acts as a single source of truth with deterministic, version-controlled SQL migration files (`prisma/migrations/*`).
  * `prisma migrate deploy` integrates cleanly into CD pipelines with advisory locking to prevent concurrent migration collisions.
* **Neon Free-Tier & Connection Pooling Configuration:**
  * Neon requires **two** connection strings when using Prisma:
    1. `DATABASE_URL`: Neon's **PgBouncer pooled URL** (`-pooler.aws.neon.tech?pgbouncer=true&connection_limit=5`) used at runtime by `api-gateway`, `social-service`, `messaging-service`, and `ai-cognition-worker` so total connections across all services stay below ~25 (well under Neon's ~104 limit).
    2. `DIRECT_URL`: Neon's **direct unpooled URL** used exclusively by `npx prisma migrate deploy` in the CD pipeline (because PgBouncer transaction pooling does not support Postgres advisory locks needed for migrations).
  * **Querying `pgvector` with Prisma:** Standard CRUD uses Prisma Client; cosine similarity HNSW queries (`embedding <=> $1::vector`) use `prisma.$queryRaw` with parameterized inputs.

### ADR-002: Polyglot Persistence (Neon PostgreSQL + MongoDB Atlas)
* **Decision:** Store relational identity, group RBAC, and `pgvector` embeddings in **Neon PostgreSQL**, and store high-throughput messages, reactions, and 24-hour TTL stories in **MongoDB Atlas (M0)**.
* **Why Chosen:**
  * **Cold-Start Isolation:** Neon suspends compute after 5 minutes of inactivity. Offloading chat writes and delivery receipts to always-on MongoDB Atlas keeps chat latency consistently low without waking Neon on every message.
  * **Native TTL:** MongoDB's `{ expireAfterSeconds: 86400 }` index automatically deletes 24-hour stories with zero background cron workers.

### ADR-003: Upstash Redis as Backbone & Event Bus
* **Decision:** Use Upstash Redis for ephemeral state (`presence`, `typing`, `conv:members` cache), Socket.io Pub/Sub adapter, and **Redis Streams** (`XADD` / `XREADGROUP`).
* **Why Chosen:** Eliminates separate Kafka/RabbitMQ infrastructure while providing consumer groups, message acknowledgment (`XACK`), and replayability if a worker restarts during a Render deployment.

### ADR-004: Multi-Stage Docker Builds on Render
* **Decision:** Package every service using a shared root `Dockerfile` with Turborepo pruning (`turbo prune --scope=<service> --docker`) and deploy on **Render** via `render.yaml` (Infrastructure as Code).
* **Why Chosen:**
  * `turbo prune` strips unrelated apps and devDependencies, shrinking Docker images from ~900 MB down to **~130–160 MB** (Node 20 Alpine), drastically speeding up Render deployments and CI image builds.
  * **Render Architecture Notes:**
    * Public services (`web-client`, `api-gateway`, `realtime-gateway`) expose HTTPS/WSS endpoints with Render's managed TLS.
    * `social-service` runs as a **Render Private Service** accessible only over Render's private network (`http://social-service:4002`), reducing attack surface.
    * `messaging-service` and `ai-cognition-worker` run as **Render Background Workers** (no open HTTP ports required).

---

## 3. Production & CI/CD Pipeline Architecture (GitHub Actions + Render)

### 3.1 Modular CI Strategy (`ci.yml` on Every Pull Request)
To avoid rebuilding and testing all 6 services when a PR only modifies `web-client` or `social-service`, GitHub Actions uses **Turborepo Affected Detection** (`--filter=...[origin/main]`) combined with a dynamic matrix:

1. **Job 1: `detect-changes` (Fast Path — ~15s):**
   * Runs `pnpm turbo run build --dry-run=json --filter=...[origin/main]` to compute the exact list of modified apps/packages.
   * Outputs JSON arrays for affected backend services and frontend apps.
2. **Job 2: `lint-typecheck-unit` (Parallel per affected workspace):**
   * Runs ESLint, `tsc --noEmit`, and **Vitest Unit Tests** only for affected packages/services.
3. **Job 3: `integration-contract-tests` (Service Containers):**
   * Spins up ephemeral **Postgres (`pgvector/pgvector:pg16`)**, **MongoDB (`mongo:7`)**, and **Redis (`redis:7-alpine`)** service containers inside GitHub Actions.
   * Runs `prisma migrate deploy` against the test Postgres container.
   * Executes **API & Inter-Service Integration Tests** (testing REST endpoints, WebSocket roundtrips, Redis Stream consumption, and cross-DB consistency).
4. **Job 4: `docker-build-and-verify` (Matrix across affected Docker images):**
   * Builds the production Docker image for each affected service using Docker Buildx + GitHub Actions layer caching.
   * **Container Smoke & Security Audit:**
     * Runs **Trivy** vulnerability scanner on the built Docker image (failing on `CRITICAL` OS/library CVEs).
     * Boots the built container against ephemeral test networks and hits `/healthz` (or verifies worker startup heartbeat) to guarantee the production bundle is self-contained and has no missing runtime dependencies.

### 3.2 Modular CD Strategy (`cd.yml` on Merge to `main`)
1. **Change Detection:** Identifies which services changed on `main` (or if `packages/db-postgres/prisma/migrations` changed).
2. **Database Migration Gate (Runs BEFORE Service Rollouts):**
   * If `packages/db-postgres` changed, runs `npx prisma migrate deploy` using `DIRECT_URL` against Neon PostgreSQL.
   * Ensures backward-compatible expand-and-contract migrations are applied before new service containers start receiving traffic.
3. **Targeted Render Deploy Triggers:**
   * Triggers Render Deploy Hooks **only** for the specific services affected by the commit (e.g., if only `api-gateway` changed, `realtime-gateway` stays online with zero WebSocket disconnects).
   * Polls each triggered Render deployment status via Render API until `live`, running a post-deploy `/healthz` check.

---

## 4. Comprehensive Testing Strategy (Unit, Integration & Inter-Service)

Every service and shared package uses **Vitest** + **Supertest** (HTTP) + **socket.io-client** (WebSockets) + **Testcontainers / CI Service Containers**.

### 4.1 Test Pyramid & Coverage Matrix

| Test Layer | Scope | Infrastructure | What Is Verified |
| :--- | :--- | :--- | :--- |
| **Unit Tests** (`*.spec.ts`) | Pure functions, Zod schemas, AI heuristic filters, UUIDv7 ordering, rate-limit calculators | Mocked dependencies | Edge cases, invalid payloads, boundary inputs, error codes. |
| **API & DB Integration Tests** (`*.int.spec.ts`) | Single service + real Postgres / Mongo / Redis | Ephemeral Docker Postgres + Mongo + Redis | Prisma queries, MongoDB TTL/indexes, Redis Stream consumer groups, idempotency. |
| **Inter-Service & E2E Flow Tests** (`*.e2e.spec.ts`) | Multi-service mesh (`api-gateway` + `social-service` + `realtime-gateway` + `messaging-service` + `ai-worker`) | Full Docker Compose test stack | End-to-end user journeys, cross-service auth, WebSocket fan-out, AI enrichment roundtrip. |

### 4.2 Mandatory Test Case Matrix Across All APIs & Connections

1. **Auth & Identity (`api-gateway` $\leftrightarrow$ `social-service` $\leftrightarrow$ Neon Postgres + Redis):**
   * Request OTP $\rightarrow$ verify rate limiting after 3 attempts; verify invalid/expired OTP rejection (`401`); verify valid OTP creates user in Postgres and issues JWT + HttpOnly refresh cookie.
   * Refresh token rotation $\rightarrow$ verify old refresh token cannot be reused (replay attack detection).
2. **Contacts & Groups (`api-gateway` $\leftrightarrow$ `social-service` $\leftrightarrow$ Neon Postgres + Redis Cache):**
   * Create 1:1 direct chat (idempotent—calling twice for the same pair returns existing `conversationId`).
   * Create Group chat $\rightarrow$ verify creator is `ADMIN`; test non-admin attempting to add/remove members (`403 Forbidden`); verify Redis `conv:members:{convId}` cache invalidation on membership change.
   * Blocked user enforcement $\rightarrow$ verify blocked user cannot initiate messages (`403`).
3. **Real-Time Messaging & Idempotency (`realtime-gateway` $\leftrightarrow$ Redis Streams $\leftrightarrow$ `messaging-service` $\leftrightarrow$ MongoDB):**
   * Unauthorized WebSocket handshake without JWT $\rightarrow$ immediate disconnect.
   * Send valid `message:send` with client UUIDv7 $\rightarrow$ verify `message:ack` (`SENT`) within SLA, `message:new` received by online peer, and document persisted in MongoDB.
   * **Duplicate Retry Test:** Emit the exact same `clientMessageId` twice $\rightarrow$ verify MongoDB contains only **1** document (`_id` upsert idempotency).
   * **Offline Sync Test:** Disconnect User B, send 5 messages from User A, reconnect User B, call `GET /v1/sync/delta?cursor=...` $\rightarrow$ verify all 5 messages arrive in exact chronological order.
   * **Receipt Lifecycle:** Emit `receipt:update` (`READ`) $\rightarrow$ verify MongoDB `receipts.readBy` updates and Neon `conversation_participants.last_read_message_id` advances.
4. **Media Pre-Signing (`api-gateway` $\leftrightarrow$ Cloudflare R2 SDK):**
   * Valid image/audio MIME + size $\rightarrow$ returns 60s signed `PUT` URL.
   * Disallowed executable MIME (`.exe`, `.sh`) or oversized file ($> 25\text{ MB}$) $\rightarrow$ rejected (`400 Bad Request`).
5. **AI Cognition & Semantic Search (`ai-cognition-worker` + `api-gateway` $\leftrightarrow$ MongoDB + Neon `pgvector`):**
   * **Heuristic Gate Test:** Send `"ok"` $\rightarrow$ verify `aiMeta.status === "SKIPPED"` and zero LLM/embedding API calls made.
   * **Action Extraction Test:** Send `"Team sync tomorrow at 10 AM"` (with mocked deterministic LLM response) $\rightarrow$ verify MongoDB `aiMeta.intent === "EVENT"`, embedding inserted into Neon `message_embeddings`, and `message:ai_enriched` emitted over WebSocket.
   * **Authorization Isolation in Semantic Search:** User A searches `"wifi password"` via `POST /v1/search/semantic` $\rightarrow$ verify results **only** return messages from conversations where User A is an active participant (never leaking private chats of other users).
   * **Unread Catch-Up:** Seed 30 unread messages in MongoDB, call `POST /v1/conversations/:id/catchup` $\rightarrow$ verify structured JSON summary (`keyDecisions`, `actionItems`, `mentions`) is returned.

---

## 5. GitHub Actions Workflows (`ci.yml` & `cd.yml`)

### 5.1 Pull Request CI Workflow (`.github/workflows/ci.yml`)
```yaml
name: Katsapp Modular CI

on:
  pull_request:
    branches: [main]

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

env:
  PNPM_VERSION: "9.12.0"
  NODE_VERSION: "20"

jobs:
  # 1. Detect affected apps & packages via Turborepo
  detect-changes:
    runs-on: ubuntu-latest
    outputs:
      affected_services: ${{ steps.filter.outputs.services }}
      has_changes: ${{ steps.filter.outputs.has_changes }}
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: pnpm/action-setup@v4
        with:
          version: ${{ env.PNPM_VERSION }}
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: "pnpm"
      - run: pnpm install --frozen-lockfile
      - id: filter
        run: |
          AFFECTED=$(pnpm turbo run build --dry-run=json --filter=...[origin/main] | jq -c '[.packages[] | select(. != "//" and (startswith("@katsapp/") | not))]')
          echo "services=$AFFECTED" >> $GITHUB_OUTPUT
          if [ "$AFFECTED" != "[]" ]; then
            echo "has_changes=true" >> $GITHUB_OUTPUT
          else
            echo "has_changes=false" >> $GITHUB_OUTPUT
          fi

  # 2. Typecheck, Lint & Unit Tests (Affected Only)
  unit-tests:
    needs: detect-changes
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: pnpm/action-setup@v4
        with:
          version: ${{ env.PNPM_VERSION }}
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: "pnpm"
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @katsapp/db-postgres exec prisma generate
      - run: pnpm turbo run lint typecheck test:unit --filter=...[origin/main]

  # 3. API & Inter-Service Integration Tests (With Ephemeral Postgres, Mongo & Redis)
  integration-tests:
    needs: unit-tests
    runs-on: ubuntu-latest
    services:
      postgres:
        image: pgvector/pgvector:pg16
        env:
          POSTGRES_USER: katsapp
          POSTGRES_PASSWORD: testpassword
          POSTGRES_DB: katsapp_test
        ports: ["5432:5432"]
        options: >-
          --health-cmd pg_isready
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5
      mongodb:
        image: mongo:7
        ports: ["27017:27017"]
        options: >-
          --health-cmd "mongosh --eval 'db.adminCommand(\"ping\")'"
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5
      redis:
        image: redis:7-alpine
        ports: ["6379:6379"]
        options: >-
          --health-cmd "redis-cli ping"
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5
    env:
      DATABASE_URL: postgresql://katsapp:testpassword@localhost:5432/katsapp_test
      DIRECT_URL: postgresql://katsapp:testpassword@localhost:5432/katsapp_test
      MONGO_URI: mongodb://localhost:27017/katsapp_test
      REDIS_URL: redis://localhost:6379
      JWT_SECRET: ci-test-jwt-secret-key-minimum-32-chars
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: pnpm/action-setup@v4
        with:
          version: ${{ env.PNPM_VERSION }}
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: "pnpm"
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @katsapp/db-postgres exec prisma migrate deploy
      - run: pnpm turbo run test:integration --filter=...[origin/main]

  # 4. Docker Build, Security Scan (Trivy) & Container Smoke Verification
  docker-build-and-verify:
    needs: [detect-changes, integration-tests]
    if: needs.detect-changes.outputs.has_changes == 'true'
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        service: ${{ fromJson(needs.detect-changes.outputs.affected_services) }}
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - name: Build Production Docker Image for ${{ matrix.service }}
        uses: docker/build-push-action@v6
        with:
          context: .
          file: ./Dockerfile
          build-args: |
            SERVICE_NAME=${{ matrix.service }}
          load: true
          tags: katsapp-${{ matrix.service }}:pr-${{ github.event.number }}
          cache-from: type=gha
          cache-to: type=gha,mode=max

      - name: Run Trivy Vulnerability Scan on Image
        uses: aquasecurity/trivy-action@master
        with:
          image-ref: katsapp-${{ matrix.service }}:pr-${{ github.event.number }}
          format: "table"
          exit-code: "1"
          ignore-unfixed: true
          severity: "CRITICAL"

      - name: Smoke Test Built Container Runtime
        run: |
          docker run -d --name smoke-${{ matrix.service }} \
            -e NODE_ENV=production \
            -e PORT=8080 \
            -e JWT_SECRET=smoke-test-secret-key-32-characters-long \
            -e DATABASE_URL=postgresql://dummy:dummy@localhost:5432/dummy \
            -e MONGO_URI=mongodb://localhost:27017/dummy \
            -e REDIS_URL=redis://localhost:6379 \
            katsapp-${{ matrix.service }}:pr-${{ github.event.number }}
          sleep 3
          docker ps --filter "name=smoke-${{ matrix.service }}" --filter "status=running" | grep smoke-${{ matrix.service }}
          docker rm -f smoke-${{ matrix.service }}
```

### 5.2 Production CD Workflow (`.github/workflows/cd.yml`)
```yaml
name: Katsapp Modular CD (Neon Migrate + Render Deploy)

on:
  push:
    branches: [main]

jobs:
  plan-deployment:
    runs-on: ubuntu-latest
    outputs:
      affected_services: ${{ steps.plan.outputs.services }}
      db_changed: ${{ steps.plan.outputs.db_changed }}
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - uses: pnpm/action-setup@v4
        with:
          version: "9.12.0"
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
          cache: "pnpm"
      - run: pnpm install --frozen-lockfile
      - id: plan
        run: |
          AFFECTED=$(pnpm turbo run build --dry-run=json --filter=...[HEAD^1] | jq -c '[.packages[] | select(. != "//" and (startswith("@katsapp/") | not))]')
          echo "services=$AFFECTED" >> $GITHUB_OUTPUT
          if git diff --name-only HEAD^1 HEAD | grep -q "^packages/db-postgres/prisma/"; then
            echo "db_changed=true" >> $GITHUB_OUTPUT
          else
            echo "db_changed=false" >> $GITHUB_OUTPUT
          fi

  migrate-neon-postgres:
    needs: plan-deployment
    if: needs.plan-deployment.outputs.db_changed == 'true'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
        with:
          version: "9.12.0"
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
          cache: "pnpm"
      - run: pnpm install --frozen-lockfile
      - name: Deploy Prisma Migrations to Neon (Direct Connection)
        env:
          DATABASE_URL: ${{ secrets.NEON_DATABASE_URL }}
          DIRECT_URL: ${{ secrets.NEON_DIRECT_URL }}
        run: pnpm --filter @katsapp/db-postgres exec prisma migrate deploy

  deploy-render-services:
    needs: [plan-deployment, migrate-neon-postgres]
    if: always() && needs.plan-deployment.outputs.affected_services != '[]' && (needs.migrate-neon-postgres.result == 'success' || needs.migrate-neon-postgres.result == 'skipped')
    runs-on: ubuntu-latest
    strategy:
      matrix:
        service: ${{ fromJson(needs.plan-deployment.outputs.affected_services) }}
    steps:
      - name: Trigger Render Deploy Hook for ${{ matrix.service }}
        run: |
          SECRET_NAME="RENDER_DEPLOY_HOOK_$(echo '${{ matrix.service }}' | tr '[:lower:]-' '[:upper:]_')"
          HOOK_URL="${!SECRET_NAME}"
          if [ -z "$HOOK_URL" ]; then
            echo "Missing deploy hook secret: $SECRET_NAME"
            exit 1
          fi
          curl -fsS -X POST "$HOOK_URL"
```

---

## 6. Next Implementation Step
With **HLD**, **LLD**, and **System Design** finalized, we are ready to start writing code. The cleanest starting point is **Phase 1: Monorepo & Core Packages**:
1. Root `package.json`, `turbo.json`, `pnpm-workspace.yaml`, multi-stage `Dockerfile`, and `render.yaml`.
2. `packages/db-postgres` (Prisma schema with `pgvector`, pooled + direct client setup).
3. `packages/db-mongo` & `packages/event-bus` & `packages/shared-types`.

Ready to scaffold Phase 1?