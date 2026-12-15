export type CallKind = "AUDIO" | "VIDEO";
export type CallStatus = "CALLING" | "RINGING" | "CONNECTED";

export interface ActiveCallState {
  callId: string;
  conversationId: string;
  peerUserId: string;
  peerName: string;
  kind: CallKind;
  status: CallStatus;
  isMuted: boolean;
  isCameraOff: boolean;
  remoteOffer?: Record<string, unknown>;
}

export type CallTransitionEvent =
  | {
      type: "START_OUTGOING";
      callId: string;
      conversationId: string;
      peerUserId: string;
      peerName: string;
      kind: CallKind;
    }
  | {
      type: "INCOMING_OFFER";
      callId: string;
      conversationId: string;
      peerUserId: string;
      peerName: string;
      kind: CallKind;
      offer: Record<string, unknown>;
    }
  | { type: "ACCEPT_INCOMING" }
  | { type: "REMOTE_ANSWERED" }
  | { type: "TOGGLE_MUTE" }
  | { type: "TOGGLE_CAMERA" }
  | { type: "HANGUP" };

export function transitionCallState(
  current: ActiveCallState | null,
  event: CallTransitionEvent
): ActiveCallState | null {
  switch (event.type) {
    case "START_OUTGOING":
      if (current) return current;
      return {
        callId: event.callId,
        conversationId: event.conversationId,
        peerUserId: event.peerUserId,
        peerName: event.peerName,
        kind: event.kind,
        status: "CALLING",
        isMuted: false,
        isCameraOff: event.kind === "AUDIO"
      };
    case "INCOMING_OFFER":
      if (current) return current;
      return {
        callId: event.callId,
        conversationId: event.conversationId,
        peerUserId: event.peerUserId,
        peerName: event.peerName,
        kind: event.kind,
        status: "RINGING",
        isMuted: false,
        isCameraOff: event.kind === "AUDIO",
        remoteOffer: event.offer
      };
    case "ACCEPT_INCOMING":
      if (!current || current.status !== "RINGING") return current;
      return { ...current, status: "CONNECTED" };
    case "REMOTE_ANSWERED":
      if (!current || current.status !== "CALLING") return current;
      return { ...current, status: "CONNECTED" };
    case "TOGGLE_MUTE":
      if (!current) return null;
      return { ...current, isMuted: !current.isMuted };
    case "TOGGLE_CAMERA":
      if (!current) return null;
      return { ...current, isCameraOff: !current.isCameraOff };
    case "HANGUP":
      return null;
  }
}

export function createBrowserPeerConnection(
  iceServers: RTCIceServer[],
  callbacks: {
    onIceCandidate: (candidate: RTCIceCandidateInit) => void;
    onRemoteTrack?: (stream: MediaStream) => void;
  }
): RTCPeerConnection | null {
  if (typeof RTCPeerConnection === "undefined") {
    return null;
  }
  const pc = new RTCPeerConnection({ iceServers });
  pc.onicecandidate = (ev) => {
    if (ev.candidate) {
      callbacks.onIceCandidate(ev.candidate.toJSON());
    }
  };
  pc.ontrack = (ev) => {
    const stream = ev.streams[0];
    if (stream) {
      callbacks.onRemoteTrack?.(stream);
    }
  };
  return pc;
}
