import { Dexie, type EntityTable } from "dexie";
import type {
  AiMeta,
  ConversationType,
  MediaAttachment,
  MessageContentType,
  ParticipantRole,
  ReplyPreview,
  WsMessageSendPayload
} from "@katsapp/shared-types";

export type LocalMessageStatus = "PENDING" | "SENT" | "DELIVERED" | "READ" | "FAILED";

export interface LocalParticipant {
  userId: string;
  role: ParticipantRole;
  displayName: string;
  phoneOrEmail: string;
  avatarR2Key?: string | null;
}

export interface LocalConversation {
  id: string;
  type: ConversationType;
  title: string | null;
  avatarR2Key: string | null;
  lastMessagePreview: string | null;
  lastMessageId: string | null;
  lastMessageAt: number;
  unreadCount: number;
  isMuted: boolean;
  participants: LocalParticipant[];
}

export interface LocalMessage {
  id: string; // UUIDv7
  convId: string;
  senderId: string;
  type: MessageContentType;
  body: string | null;
  replyTo: ReplyPreview | null;
  media: MediaAttachment | null;
  reactions: Array<{ userId: string; emoji: string; at: number }>;
  status: LocalMessageStatus;
  aiMeta: AiMeta;
  createdAt: number;
}

export interface OutboxItem {
  clientMessageId: string; // UUIDv7
  conversationId: string;
  payload: WsMessageSendPayload;
  retryCount: number;
  createdAt: number;
}

export interface LocalContact {
  contactUserId: string;
  displayName: string;
  phoneOrEmail: string;
  savedName: string | null;
  isBlocked: boolean;
}

export interface SyncStateEntry {
  key: string;
  value: string;
}

export class KatsappLocalDb extends Dexie {
  conversations!: EntityTable<LocalConversation, "id">;
  messages!: EntityTable<LocalMessage, "id">;
  outbox!: EntityTable<OutboxItem, "clientMessageId">;
  contacts!: EntityTable<LocalContact, "contactUserId">;
  syncState!: EntityTable<SyncStateEntry, "key">;

  constructor(name = "katsapp_local_db") {
    super(name);
    this.version(1).stores({
      conversations: "id, lastMessageAt, type",
      messages: "id, [convId+id], convId, senderId, status, createdAt",
      outbox: "clientMessageId, conversationId, createdAt",
      contacts: "contactUserId, isBlocked",
      syncState: "key"
    });
  }
}

export function createLocalDb(name?: string): KatsappLocalDb {
  return new KatsappLocalDb(name);
}
