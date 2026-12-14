import { describe, expect, it } from "vitest";
import { isUuidV7 } from "@katsapp/shared-types";
import { buildOutgoingTextMessage } from "../lib/contracts.js";

describe("@katsapp/web-client unit", () => {
  it("builds valid outgoing message payloads conforming to @katsapp/shared-types", () => {
    const convId = "33333333-3333-4333-8333-333333333333";
    const msg = buildOutgoingTextMessage(convId, "Hello from web-client scaffold");

    expect(isUuidV7(msg.clientMessageId)).toBe(true);
    expect(msg.conversationId).toBe(convId);
    expect(msg.contentType).toBe("TEXT");
    expect(msg.bodyText).toBe("Hello from web-client scaffold");
  });
});
