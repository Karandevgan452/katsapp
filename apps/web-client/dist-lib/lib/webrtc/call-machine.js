export function transitionCallState(current, event) {
    switch (event.type) {
        case "START_OUTGOING":
            if (current)
                return current;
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
            if (current)
                return current;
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
            if (!current || current.status !== "RINGING")
                return current;
            return { ...current, status: "CONNECTED" };
        case "REMOTE_ANSWERED":
            if (!current || current.status !== "CALLING")
                return current;
            return { ...current, status: "CONNECTED" };
        case "TOGGLE_MUTE":
            if (!current)
                return null;
            return { ...current, isMuted: !current.isMuted };
        case "TOGGLE_CAMERA":
            if (!current)
                return null;
            return { ...current, isCameraOff: !current.isCameraOff };
        case "HANGUP":
            return null;
    }
}
export function createBrowserPeerConnection(iceServers, callbacks) {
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
//# sourceMappingURL=call-machine.js.map