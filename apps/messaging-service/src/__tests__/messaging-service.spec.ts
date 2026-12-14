import { describe, expect, it } from "vitest";
import { generateUuidV7 } from "@katsapp/shared-types";
import {
  aggregateReceiptUpdates,
  buildMessageDocument,
  formatMessagePreview,
  MAX_PREVIEW_LENGTH
} from "../formatters.js";

describe("@katsapp/messaging-service unit", () => {
  it("formats message previews with 140-char truncation and media fallbacks", () => {
    const longText = "a".repeat(200);
    const preview = formatMessagePreview("TEXT", longText);
    expect(preview.length).toBe(MAX_PREVIEW_LENGTH);
    expect(preview.endsWith("...")).toBe(true);

    expect(formatMessagePreview("IMAGE", null)).toBe("[Image]");
    expect(formatMessagePreview("AUDIO", "   ")).toBe("[Voice Note]");
    expect(formatMessagePreview("TEXT", "  Hello  ")).toBe("Hello");
  });

  it("builds MongoDB MessageDocument with UUIDv7 _id and PENDING aiMeta", () => {
    const msgId = generateUuidV7();
    const doc = buildMessageDocument({
      messageId: msgId,
      conversationId: "33333333-3333-4333-8333-333333333333",
      senderId: "11111111-1111-4111-8111-111111111111",
      contentType: "TEXT",
      bodyText: "Deploy at 4 PM",
      replyToMessageId: null,
      media: null,
      createdAt: "2026-12-14T10:00:00.000Z"
    });

    expect(doc._id).toBe(msgId);
    expect(doc.aiMeta).toEqual({ status: "PENDING", intent: null, actions: [] });
    expect(doc.receipts).toEqual({ deliveredTo: [], readBy: [] });
  });

  it("aggregates batched receipt updates keeping the newest UUIDv7 per user/conv/status", () => {
    const olderId = generateUuidV7(1_700_000_000_000);
    const newerId = generateUuidV7(1_700_000_005_000);
    const convId = "33333333-3333-4333-8333-333333333333";
    const userId = "22222222-2222-4222-8222-222222222222";

    const result = aggregateReceiptUpdates([
      {
        conversationId: convId,
        userId,
        upToMessageId: olderId,
        status: "READ",
        updatedAt: "2026-12-14T10:00:00.000Z"
      },
      {
        conversationId: convId,
        userId,
        upToMessageId: newerId,
        status: "READ",
        updatedAt: "2026-12-14T10:00:05.000Z"
      },
      {
        conversationId: convId,
        userId,
        upToMessageId: olderId,
        status: "READ",
        updatedAt: "2026-12-14T10:00:01.000Z"
      }
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]?.upToMessageId).toBe(newerId);
  });
});
