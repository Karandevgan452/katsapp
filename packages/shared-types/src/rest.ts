import { z } from "zod";
import { isUuidV7 } from "./uuid.js";

export const UuidSchema = z.string().uuid();

export const UuidV7Schema = z
  .string()
  .refine((val) => isUuidV7(val), { message: "Must be a valid UUIDv7" });

export const PhoneOrEmailSchema = z
  .string()
  .trim()
  .min(3)
  .max(255)
  .refine(
    (val) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val) || /^\+?[1-9]\d{6,14}$/.test(val),
    { message: "Must be a valid email address or E.164 phone number" }
  );

export const OtpRequestSchema = z.object({
  phoneOrEmail: PhoneOrEmailSchema
});

export const OtpVerifySchema = z.object({
  phoneOrEmail: PhoneOrEmailSchema,
  otp: z.string().regex(/^\d{6}$/, "OTP must be exactly 6 digits"),
  displayName: z.string().trim().min(1).max(100).optional()
});

export const AuthUserSchema = z.object({
  id: UuidSchema,
  phoneOrEmail: z.string(),
  displayName: z.string(),
  avatarR2Key: z.string().nullable(),
  bio: z.string().nullable(),
  preferredLocale: z.string(),
  aiFeaturesEnabled: z.boolean()
});

export const AuthTokenResponseSchema = z.object({
  accessToken: z.string().min(1),
  user: AuthUserSchema
});

export const ConversationTypeSchema = z.enum(["DIRECT", "GROUP"]);
export const ParticipantRoleSchema = z.enum(["ADMIN", "MEMBER"]);

export const CreateDirectChatSchema = z.object({
  targetUserId: UuidSchema
});

export const CreateGroupChatSchema = z.object({
  title: z.string().trim().min(1).max(120),
  memberIds: z.array(UuidSchema).min(1).max(256),
  avatarR2Key: z.string().max(255).optional()
});

export const UpdateGroupMemberSchema = z.object({
  userId: UuidSchema,
  role: ParticipantRoleSchema.optional()
});

export const SyncDeltaQuerySchema = z.object({
  cursor: UuidV7Schema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100)
});

export const MediaPurposeSchema = z.enum(["CHAT", "STORY", "AVATAR"]);

export const ALLOWED_MEDIA_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
  "video/mp4",
  "video/webm",
  "audio/mpeg",
  "audio/ogg",
  "audio/webm",
  "audio/mp4",
  "application/pdf"
] as const;

export const MAX_MEDIA_SIZE_BYTES = 25 * 1024 * 1024; // 25 MB

export const PresignMediaRequestSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(ALLOWED_MEDIA_MIME_TYPES),
  fileSizeBytes: z.number().int().positive().max(MAX_MEDIA_SIZE_BYTES),
  purpose: MediaPurposeSchema
});

export const PresignMediaResponseSchema = z.object({
  uploadUrl: z.string().url(),
  r2Key: z.string().min(1),
  expiresInSeconds: z.literal(60)
});

export const SemanticSearchRequestSchema = z.object({
  query: z.string().trim().min(1).max(500),
  conversationId: UuidSchema.optional(),
  limit: z.number().int().min(1).max(50).default(15)
});

export const SemanticSearchResultItemSchema = z.object({
  messageId: UuidV7Schema,
  conversationId: UuidSchema,
  snippet: z.string(),
  score: z.number(),
  createdAt: z.string().datetime()
});

export const SemanticSearchResponseSchema = z.object({
  results: z.array(SemanticSearchResultItemSchema)
});

export const ThreadCatchupResponseSchema = z.object({
  unreadCount: z.number().int().nonnegative(),
  summary: z.object({
    keyDecisions: z.array(z.string()),
    actionItems: z.array(z.string()),
    mentions: z.array(z.string())
  })
});

export const StoryMediaTypeSchema = z.enum(["TEXT", "IMAGE", "VIDEO"]);

export const CreateStoryRequestSchema = z
  .object({
    mediaType: StoryMediaTypeSchema,
    r2Key: z.string().min(1).max(255).nullable().optional(),
    caption: z.string().trim().max(500).nullable().optional(),
    bgColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional()
  })
  .refine(
    (data) => (data.mediaType === "TEXT" ? Boolean(data.caption?.length) : Boolean(data.r2Key)),
    { message: "TEXT stories require a caption; IMAGE/VIDEO stories require an r2Key" }
  );

export type OtpRequest = z.infer<typeof OtpRequestSchema>;
export type OtpVerify = z.infer<typeof OtpVerifySchema>;
export type AuthUser = z.infer<typeof AuthUserSchema>;
export type AuthTokenResponse = z.infer<typeof AuthTokenResponseSchema>;
export type ConversationType = z.infer<typeof ConversationTypeSchema>;
export type ParticipantRole = z.infer<typeof ParticipantRoleSchema>;
export type PresignMediaRequest = z.infer<typeof PresignMediaRequestSchema>;
export type PresignMediaResponse = z.infer<typeof PresignMediaResponseSchema>;
export type SemanticSearchRequest = z.infer<typeof SemanticSearchRequestSchema>;
export type SemanticSearchResponse = z.infer<typeof SemanticSearchResponseSchema>;
export type ThreadCatchupResponse = z.infer<typeof ThreadCatchupResponseSchema>;
export type CreateStoryRequest = z.infer<typeof CreateStoryRequestSchema>;
