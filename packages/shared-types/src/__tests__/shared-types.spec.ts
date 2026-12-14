import { describe, expect, it } from "vitest";
import {
  compareUuidV7,
  CreateStoryRequestSchema,
  extractUuidV7TimestampMs,
  generateUuidV7,
  isUuidV7,
  MAX_MEDIA_SIZE_BYTES,
  OtpVerifySchema,
  PresignMediaRequestSchema,
  SemanticSearchRequestSchema,
  StreamMessageIngestPayloadSchema,
  StreamReceiptBatchPayloadSchema,
  WsMessageAiEnrichedEventSchema,
  WsMessageSendEventSchema,
  WsReceiptUpdateEventSchema
} from "../index.js";

describe("UUIDv7 utilities", () => {
  it("generates valid UUIDv7 values and sorts chronologically", () => {
    const t1 = 1_700_000_000_000;
    const t2 = 1_700_000_005_000;
    const id1 = generateUuidV7(t1);
    const id2 = generateUuidV7(t2);

    expect(isUuidV7(id1)).toBe(true);
    expect(isUuidV7(id2)).toBe(true);
    expect(extractUuidV7TimestampMs(id1)).toBe(t1);
    expect(extractUuidV7TimestampMs(id2)).toBe(t2);
    expect(compareUuidV7(id1, id2)).toBeLessThan(0);
    expect(compareUuidV7(id2, id1)).toBeGreaterThan(0);
    expect(compareUuidV7(id1, id1.toUpperCase())).toBe(0);
  });

  it("rejects non-v7 UUIDs (e.g., UUIDv4) and malformed strings", () => {
    const uuidv4 = "550e8400-e29b-41d4-a716-446655440000";
    expect(isUuidV7(uuidv4)).toBe(false);
    expect(isUuidV7("not-a-uuid")).toBe(false);
    expect(() => extractUuidV7TimestampMs(uuidv4)).toThrow("Invalid UUIDv7");
  });
});

describe("REST DTO schemas", () => {
  it("validates OTP verification with phone or email", () => {
    expect(
      OtpVerifySchema.safeParse({
        phoneOrEmail: "karan@example.com",
        otp: "123456"
      }).success
    ).toBe(true);

    expect(
      OtpVerifySchema.safeParse({
        phoneOrEmail: "+919876543210",
        otp: "000123"
      }).success
    ).toBe(true);

    expect(
      OtpVerifySchema.safeParse({
        phoneOrEmail: "invalid-contact",
        otp: "12345"
      }).success
    ).toBe(false);
  });

  it("enforces media MIME allowlist and 25MB limit for R2 presigning", () => {
    expect(
      PresignMediaRequestSchema.safeParse({
        fileName: "photo.webp",
        mimeType: "image/webp",
        fileSizeBytes: 1024 * 500,
        purpose: "CHAT"
      }).success
    ).toBe(true);

    expect(
      PresignMediaRequestSchema.safeParse({
        fileName: "malware.exe",
        mimeType: "application/x-msdownload",
        fileSizeBytes: 1024,
        purpose: "CHAT"
      }).success
    ).toBe(false);

    expect(
      PresignMediaRequestSchema.safeParse({
        fileName: "huge.mp4",
        mimeType: "video/mp4",
        fileSizeBytes: MAX_MEDIA_SIZE_BYTES + 1,
        purpose: "CHAT"
      }).success
    ).toBe(false);
  });

  it("validates semantic search and story creation constraints", () => {
    const searchParsed = SemanticSearchRequestSchema.parse({
      query: "wifi password shared last week"
    });
    expect(searchParsed.limit).toBe(15);

    expect(
      CreateStoryRequestSchema.safeParse({
        mediaType: "TEXT",
        caption: "Late night coding!",
        bgColor: "#111827"
      }).success
    ).toBe(true);

    expect(
      CreateStoryRequestSchema.safeParse({
        mediaType: "IMAGE",
        caption: "Missing r2Key"
      }).success
    ).toBe(false);
  });
});

describe("WebSocket & Redis Stream schemas", () => {
  const convId = "c8d1f2a0-4e11-4b22-9a10-112233445566";
  const userId = "123e4567-e89b-12d3-a456-426614174000";
  const msgId = generateUuidV7();

  it("validates message:send, receipt:update, and message:ai_enriched frames", () => {
    expect(
      WsMessageSendEventSchema.safeParse({
        event: "message:send",
        payload: {
          clientMessageId: msgId,
          conversationId: convId,
          contentType: "TEXT",
          bodyText: "Let's finalize the deployment tomorrow at 4 PM IST",
          replyToMessageId: null
        }
      }).success
    ).toBe(true);

    expect(
      WsReceiptUpdateEventSchema.safeParse({
        event: "receipt:update",
        payload: {
          conversationId: convId,
          upToMessageId: msgId,
          status: "READ"
        }
      }).success
    ).toBe(true);

    expect(
      WsMessageAiEnrichedEventSchema.safeParse({
        event: "message:ai_enriched",
        payload: {
          messageId: msgId,
          conversationId: convId,
          aiMeta: {
            status: "ENRICHED",
            intent: "EVENT",
            actions: [
              {
                type: "CALENDAR_EVENT",
                title: "Finalize deployment",
                startTime: "2026-12-15T16:00:00+05:30"
              }
            ]
          }
        }
      }).success
    ).toBe(true);
  });

  it("validates Redis Stream payloads", () => {
    expect(
      StreamMessageIngestPayloadSchema.safeParse({
        messageId: msgId,
        conversationId: convId,
        senderId: userId,
        contentType: "TEXT",
        bodyText: "Hello Katsapp",
        replyToMessageId: null,
        media: null,
        createdAt: new Date().toISOString()
      }).success
    ).toBe(true);

    expect(
      StreamReceiptBatchPayloadSchema.safeParse({
        conversationId: convId,
        userId,
        upToMessageId: msgId,
        status: "DELIVERED",
        updatedAt: new Date().toISOString()
      }).success
    ).toBe(true);
  });
});
