-- Required Extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "vector";

-- 1. USERS
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "phone_or_email" VARCHAR(255) NOT NULL,
    "display_name" VARCHAR(100) NOT NULL,
    "avatar_r2_key" VARCHAR(255),
    "bio" VARCHAR(255),
    "preferred_locale" VARCHAR(10) NOT NULL DEFAULT 'en',
    "ai_features_enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_seen_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "users_phone_or_email_key" ON "users"("phone_or_email");

-- 2. CONTACTS & BLOCKLIST
CREATE TABLE "user_contacts" (
    "owner_id" UUID NOT NULL,
    "contact_user_id" UUID NOT NULL,
    "saved_name" VARCHAR(100),
    "is_blocked" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT "user_contacts_pkey" PRIMARY KEY ("owner_id", "contact_user_id"),
    CONSTRAINT "user_contacts_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "user_contacts_contact_user_id_fkey" FOREIGN KEY ("contact_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- 3. CONVERSATIONS (1:1 & Groups)
CREATE TABLE "conversations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "type" VARCHAR(20) NOT NULL CHECK ("type" IN ('DIRECT', 'GROUP')),
    "title" VARCHAR(120),
    "avatar_r2_key" VARCHAR(255),
    "last_message_preview" VARCHAR(140),
    "last_message_id" VARCHAR(36),
    "last_message_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- 4. CONVERSATION PARTICIPANTS (Membership, RBAC & Unread Watermarks)
CREATE TABLE "conversation_participants" (
    "conversation_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" VARCHAR(20) NOT NULL DEFAULT 'MEMBER' CHECK ("role" IN ('ADMIN', 'MEMBER')),
    "last_read_message_id" VARCHAR(36),
    "last_read_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "is_muted" BOOLEAN NOT NULL DEFAULT false,
    "joined_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT "conversation_participants_pkey" PRIMARY KEY ("conversation_id", "user_id"),
    CONSTRAINT "conversation_participants_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "conversation_participants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "idx_participants_user_recent" ON "conversation_participants"("user_id", "last_read_at" DESC);

-- 5. SEMANTIC VECTOR INDEX (pgvector)
CREATE TABLE "message_embeddings" (
    "message_id" VARCHAR(36) NOT NULL,
    "conversation_id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "snippet" TEXT NOT NULL,
    "embedding" vector(768) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "message_embeddings_pkey" PRIMARY KEY ("message_id"),
    CONSTRAINT "message_embeddings_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "message_embeddings_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "idx_embeddings_hnsw" ON "message_embeddings"
USING hnsw ("embedding" vector_cosine_ops) WITH (m = 16, ef_construction = 64);

CREATE INDEX "idx_embeddings_conv" ON "message_embeddings"("conversation_id");
