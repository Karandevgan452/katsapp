import { describe, expect, it } from "vitest";
import { transitionCallState } from "../lib/webrtc/call-machine.js";

describe("@katsapp/web-client WebRTC call state machine", () => {
  it("transitions CALLING -> CONNECTED -> ENDED for outgoing calls", () => {
    const calling = transitionCallState(null, {
      type: "START_OUTGOING",
      callId: "call-1",
      conversationId: "conv-1",
      peerUserId: "u2",
      peerName: "Bob",
      kind: "AUDIO"
    });
    expect(calling?.status).toBe("CALLING");
    expect(calling?.isCameraOff).toBe(true);

    const muted = transitionCallState(calling, { type: "TOGGLE_MUTE" });
    expect(muted?.isMuted).toBe(true);

    const connected = transitionCallState(muted, { type: "REMOTE_ANSWERED" });
    expect(connected?.status).toBe("CONNECTED");

    const ended = transitionCallState(connected, { type: "HANGUP" });
    expect(ended).toBeNull();
  });

  it("transitions RINGING -> CONNECTED -> ENDED for incoming video calls", () => {
    const ringing = transitionCallState(null, {
      type: "INCOMING_OFFER",
      callId: "call-2",
      conversationId: "conv-1",
      peerUserId: "u1",
      peerName: "Alice",
      kind: "VIDEO",
      offer: { type: "offer", sdp: "sdp" }
    });
    expect(ringing?.status).toBe("RINGING");
    expect(ringing?.isCameraOff).toBe(false);

    const accepted = transitionCallState(ringing, { type: "ACCEPT_INCOMING" });
    expect(accepted?.status).toBe("CONNECTED");

    const camOff = transitionCallState(accepted, { type: "TOGGLE_CAMERA" });
    expect(camOff?.isCameraOff).toBe(true);
  });
});
