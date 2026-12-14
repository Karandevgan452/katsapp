import type { ObjectId } from "mongodb";
import type {
  AiMeta,
  MediaAttachment,
  MessageContentType,
  ReplyPreview
} from "@katsapp/shared-types";

export interface MessageReaction {
  userId: string;
  emoji: string;
  at: Date;
}

export interface MessageReceipts {
  deliveredTo: string[];
  readBy: string[];
}

export interface MessageDocument {
  _id: string; // Client-generated UUIDv7
  convId: string;
  senderId: string;
  type: MessageContentType;
  body: string | null;
  replyTo: ReplyPreview | null;
  media: MediaAttachment | null;
  reactions: MessageReaction[];
  receipts: MessageReceipts;
  aiMeta: AiMeta;
  isDeleted: boolean;
  createdAt: Date;
}

export interface StoryViewer {
  userId: string;
  viewedAt: Date;
}

export interface StoryDocument {
  _id?: ObjectId;
  userId: string;
  mediaType: "TEXT" | "IMAGE" | "VIDEO";
  r2Key: string | null;
  caption: string | null;
  bgColor: string | null;
  viewers: StoryViewer[];
  createdAt: Date;
}
