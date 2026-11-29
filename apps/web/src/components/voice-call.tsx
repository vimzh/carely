// Runs a live microphone conversation with Carely.
"use client";

import { useEffect, useRef, useState } from "react";
import { Mic, PhoneOff } from "lucide-react";

import { finishVoiceCall, startVoiceCall } from "@/app/(dashboard)/try/actions";
import { Button } from "@/components/ui/button";
import type { ConversationAction, TranscriptEntry } from "@/lib/conversation-data";
import { createCallAudio, type CallAudio } from "@/lib/voice-audio";

type CallState = "connecting" | "error" | "idle" | "listening" | "speaking" | "thinking";

type ServerEvent =
  | { type: "error"; message: string }
  | { type: "action"; action: ConversationAction }
  | { type: "audio_item"; id: string }
  | { type: "sources"; sources: string[] }
  | { type: "transcript"; entry: TranscriptEntry }
  | { type: "interrupted" | "processing" | "ready" };

const STATUS_COPY: Record<CallState, string> = {
  connecting: "Connecting…",
  error: "Call stopped",
  idle: "Ready for a voice test",
  listening: "Listening",
  speaking: "Carely is speaking",
  thinking: "Thinking…",
};

function callErrorMessage(cause: unknown) {
  if (cause instanceof DOMException) {
    if (cause.name === "NotAllowedError" || cause.name === "SecurityError") {
      return "Microphone access is blocked. Allow it in this site’s browser settings, then retry.";
    }
    if (cause.name === "NotFoundError") {
      return "No microphone was found. Connect one or choose another input, then retry.";
    }
    if (cause.name === "NotReadableError" || cause.name === "AbortError") {
      return "The microphone is busy or unavailable. Close other apps using it, then retry.";
    }
  }
  return cause instanceof Error ? cause.message : "Could not start the voice test. Check your connection, then retry.";
}

export function VoiceCall() {
  const [state, setState] = useState<CallState>("idle");
  const [error, setError] = useState("");
  const socketRef = useRef<WebSocket | null>(null);
  const audioRef = useRef<CallAudio | null>(null);
  const callIdRef = useRef<string | null>(null);
  const transcriptRef = useRef<TranscriptEntry[]>([]);
  const sourcesRef = useRef<string[]>([]);
  const actionsRef = useRef<ConversationAction[]>([]);
  const callAttempt = useRef(0);

  async function endCall(nextState: CallState = "idle") {
    callAttempt.current += 1;
    const callId = callIdRef.current;
    callIdRef.current = null;
    socketRef.current?.close(1000, "Call ended");
    socketRef.current = null;
    const audio = audioRef.current;
    audioRef.current = null;
    const conversation = {
      transcript: transcriptRef.current,
      sources: sourcesRef.current,
      actions: actionsRef.current,
    };
    setState(nextState);
    if (audio) await audio.close();
    if (callId) await finishVoiceCall(callId, conversation);
  }

  async function startCall() {
    setState("connecting");
    setError("");
    const attempt = ++callAttempt.current;
    const isCurrent = () => attempt === callAttempt.current;
    transcriptRef.current = [];
    sourcesRef.current = [];
    actionsRef.current = [];

    if (typeof AudioContext === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("Voice testing is unavailable in this browser. Use a current browser over HTTPS, then retry.");
      setState("error");
      return;
    }

    try {
      const result = await startVoiceCall();
      if (!isCurrent()) {
        if (result.ok) void finishVoiceCall(result.callId, { transcript: [], sources: [], actions: [] });
        return;
      }
      if (!result.ok) throw new Error(result.error);
      callIdRef.current = result.callId;

      let socket: WebSocket | null = null;
      let audioItemId = "";
      let providerReady = false;
      const audio = await createCallAudio(
        (pcm) => {
          if (isCurrent() && providerReady && socket?.readyState === WebSocket.OPEN) socket.send(pcm);
        },
        () => { if (isCurrent()) setState((current) => current === "speaking" ? "listening" : current); },
        result.inputSampleRate,
      );
      if (!isCurrent()) {
        await audio.close();
        return;
      }
      audioRef.current = audio;

      socket = new WebSocket(result.websocketUrl);
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;

      socket.onmessage = (event) => {
        if (!isCurrent()) return;
        if (event.data instanceof ArrayBuffer) {
          setState("speaking");
          audio.play(event.data, audioItemId);
          return;
        }

        const message = JSON.parse(event.data) as ServerEvent;
        if (message.type === "audio_item") audioItemId = message.id;
        if (message.type === "transcript") transcriptRef.current.push(message.entry);
        if (message.type === "sources") sourcesRef.current = message.sources;
        if (message.type === "action") actionsRef.current.push(message.action);
        if (message.type === "processing") setState("thinking");
        if (message.type === "ready") {
          providerReady = true;
          setState("listening");
        }
        if (message.type === "interrupted") {
          const interrupted = audio.stopPlayback();
          if (interrupted && socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ type: "audio_interrupted", ...interrupted }));
          }
          setState("listening");
        }
        if (message.type === "error") {
          setError(message.message);
          void endCall("error");
        }
      };
      socket.onerror = () => {
        if (!isCurrent()) return;
        setError("Could not connect to the voice agent.");
        void endCall("error");
      };
      socket.onclose = (event) => {
        if (isCurrent() && event.code !== 1000) {
          setError("The voice call ended unexpectedly.");
          void endCall("error");
        }
      };
    } catch (cause) {
      if (!isCurrent()) return;
      setError(callErrorMessage(cause));
      await endCall("error");
    }
  }

  useEffect(() => {
    return () => {
      callAttempt.current += 1;
      socketRef.current?.close(1000, "Page closed");
      const callId = callIdRef.current;
      callIdRef.current = null;
      if (callId) void finishVoiceCall(callId, {
        transcript: transcriptRef.current,
        sources: sourcesRef.current,
        actions: actionsRef.current,
      });
      void audioRef.current?.close();
    };
  }, []);

  const active = state !== "idle" && state !== "error";

  return (
    <div className="grid justify-items-center gap-4 text-center" aria-labelledby="voice-test-title">
      <h3 id="voice-test-title" className="sr-only">Voice test</h3>
      <p className="text-sm text-muted-foreground" aria-live="polite">{STATUS_COPY[state]}</p>
      {active ? (
        <Button type="button" variant="outline" className="min-h-11" onClick={() => void endCall()}>
          <PhoneOff aria-hidden="true" />
          End call
        </Button>
      ) : (
        <Button type="button" className="min-h-11" onClick={() => void startCall()}>
          <Mic aria-hidden="true" />
          {state === "error" ? "Retry voice test" : "Start voice test"}
        </Button>
      )}
      {error && <p className="max-w-sm text-sm text-destructive" role="alert">{error}</p>}
    </div>
  );
}
