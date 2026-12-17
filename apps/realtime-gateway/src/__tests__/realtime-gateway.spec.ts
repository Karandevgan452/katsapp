import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { WsWebRtcSignalEventSchema } from "@katsapp/shared-types";
import { extractSocketToken, unwrapWsPayload, verifySocketJwt } from "../auth.js";

const SECRET = "realtime-unit-jwt-secret-key-minimum-32-chars";

describe("@katsapp/realtime-gateway unit", () => {
  it("extracts bearer/auth tokens and verifies JWT claims", async () => {
    const token = await new SignJWT({ phoneOrEmail: "u@katsapp.dev" })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("123e4567-e89b-12d3-a456-426614174000")
      .setExpirationTime("5m")
      .sign(new TextEncoder().encode(SECRET));

    expect(extractSocketToken(token, undefined)).toBe(token);
    expect(extractSocketToken(undefined, `Bearer ${token}`)).toBe(token);
    expect(extractSocketToken(undefined, undefined)).toBeNull();

    const claims = await verifySocketJwt(token, SECRET);
    expect(claims).toEqual({
      userId: "123e4567-e89b-12d3-a456-426614174000",
      phoneOrEmail: "u@katsapp.dev"
    });
  });

  it("unwraps both raw and envelope-wrapped WS payloads and validates WebRTC signal frames", () => {
    expect(unwrapWsPayload({ bodyText: "hi" })).toEqual({ bodyText: "hi" });
    expect(unwrapWsPayload({ event: "message:send", payload: { bodyText: "hi" } })).toEqual({
      bodyText: "hi"
    });

    expect(
      WsWebRtcSignalEventSchema.safeParse({
        event: "call:offer",
        payload: {
          conversationId: "33333333-3333-4333-8333-333333333333",
          targetUserId: "22222222-2222-4222-8222-222222222222",
          callId: "44444444-4444-4444-8444-444444444444",
          sdpOrCandidate: { type: "offer", sdp: "v=0..." }
        }
      }).success
    ).toBe(true);

    expect(
      WsWebRtcSignalEventSchema.safeParse({
        event: "call:offer",
        payload: { conversationId: "bad-uuid" }
      }).success
    ).toBe(false);
  });
});
