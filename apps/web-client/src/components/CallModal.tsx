"use client";

import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff } from "lucide-react";
import type { ActiveCallState } from "../lib/webrtc/call-machine.js";

export interface CallModalProps {
  call: ActiveCallState | null;
  onAccept: () => void;
  onHangup: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
}

export function CallModal({
  call,
  onAccept,
  onHangup,
  onToggleMute,
  onToggleCamera
}: CallModalProps) {
  if (!call) return null;

  return (
    <div className="fixed inset-0 z-50 bg-emerald-950/35 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white border border-[#cde0d4] shadow-2xl p-6 text-center">
        <div className="h-16 w-16 rounded-full bg-emerald-100 text-emerald-800 border-2 border-emerald-400 mx-auto flex items-center justify-center text-lg font-semibold mb-3">
          {call.peerName.slice(0, 2).toUpperCase()}
        </div>

        <h3 className="text-base font-semibold text-[#0f291e]">{call.peerName}</h3>
        <p className="text-xs font-medium text-emerald-700 mt-1">
          {call.status === "CALLING" && `Calling (${call.kind.toLowerCase()})...`}
          {call.status === "RINGING" && `Incoming ${call.kind.toLowerCase()} call`}
          {call.status === "CONNECTED" && "Connected via WebRTC"}
        </p>

        <div className="mt-6 flex items-center justify-center gap-3">
          {call.status === "RINGING" && (
            <button
              type="button"
              onClick={onAccept}
              aria-label="Accept call"
              className="rounded-full bg-emerald-600 hover:bg-emerald-700 text-white p-3.5 shadow-md transition"
            >
              <Phone className="h-5 w-5" />
            </button>
          )}

          {call.status !== "RINGING" && (
            <>
              <button
                type="button"
                onClick={onToggleMute}
                aria-label={call.isMuted ? "Unmute mic" : "Mute mic"}
                className={`rounded-full border p-3 transition ${
                  call.isMuted
                    ? "bg-amber-50 border-amber-300 text-amber-700"
                    : "bg-[#f3f8f5] border-[#dce8e0] text-[#2c4a3c]"
                }`}
              >
                {call.isMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
              </button>

              {call.kind === "VIDEO" && (
                <button
                  type="button"
                  onClick={onToggleCamera}
                  aria-label={call.isCameraOff ? "Turn camera on" : "Turn camera off"}
                  className={`rounded-full border p-3 transition ${
                    call.isCameraOff
                      ? "bg-amber-50 border-amber-300 text-amber-700"
                      : "bg-[#f3f8f5] border-[#dce8e0] text-[#2c4a3c]"
                  }`}
                >
                  {call.isCameraOff ? (
                    <VideoOff className="h-5 w-5" />
                  ) : (
                    <Video className="h-5 w-5" />
                  )}
                </button>
              )}
            </>
          )}

          <button
            type="button"
            onClick={onHangup}
            aria-label="Hang up"
            className="rounded-full bg-rose-600 hover:bg-rose-700 text-white p-3.5 shadow-md transition"
          >
            <PhoneOff className="h-5 w-5" />
          </button>
        </div>
      </div>
    </div>
  );
}
