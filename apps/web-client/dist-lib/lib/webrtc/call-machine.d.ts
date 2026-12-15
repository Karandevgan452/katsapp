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
export type CallTransitionEvent = {
    type: "START_OUTGOING";
    callId: string;
    conversationId: string;
    peerUserId: string;
    peerName: string;
    kind: CallKind;
} | {
    type: "INCOMING_OFFER";
    callId: string;
    conversationId: string;
    peerUserId: string;
    peerName: string;
    kind: CallKind;
    offer: Record<string, unknown>;
} | {
    type: "ACCEPT_INCOMING";
} | {
    type: "REMOTE_ANSWERED";
} | {
    type: "TOGGLE_MUTE";
} | {
    type: "TOGGLE_CAMERA";
} | {
    type: "HANGUP";
};
export declare function transitionCallState(current: ActiveCallState | null, event: CallTransitionEvent): ActiveCallState | null;
export declare function createBrowserPeerConnection(iceServers: RTCIceServer[], callbacks: {
    onIceCandidate: (candidate: RTCIceCandidateInit) => void;
    onRemoteTrack?: (stream: MediaStream) => void;
}): RTCPeerConnection | null;
//# sourceMappingURL=call-machine.d.ts.map