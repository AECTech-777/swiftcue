import { useCallback, useEffect, useRef, useState } from "react";
import { AudioCapture, CaptureError } from "../audio/capture";
import type { Channel } from "../audio/channel";
import { usePlatform } from "../platform";
import type { AppSettings } from "../settings/model";
import { DeepgramTranscriber } from "../transcribe/deepgram";
import type { Transcriber, TranscriberStatus, TranscriptEvent } from "../transcribe/types";
import { WhisperTranscriber } from "../transcribe/whisper";

export type SessionPhase = "idle" | "starting" | "loading" | "live" | "reconnecting" | "error";

export interface AudioSessionState {
  phase: SessionPhase;
  channels: Channel[];
  levels: Partial<Record<Channel, number>>;
  /** Model download progress, 0..1, while phase is "loading". */
  progress: number | null;
  detail: string;
  error: string;
  startedAt: number | null;
}

const IDLE: AudioSessionState = {
  phase: "idle",
  channels: [],
  levels: {},
  progress: null,
  detail: "",
  error: "",
  startedAt: null,
};

/** Listening lifecycle: capture audio, stream it to the chosen transcriber, report transcripts. */
export function useAudioSession(settings: AppSettings, onTranscript: (event: TranscriptEvent) => void) {
  const platform = usePlatform();
  const [state, setState] = useState<AudioSessionState>(IDLE);
  const capture = useRef<AudioCapture | null>(null);
  const transcriber = useRef<Transcriber | null>(null);
  const transcriptRef = useRef(onTranscript);
  transcriptRef.current = onTranscript;
  const levels = useRef<Partial<Record<Channel, number>>>({});
  const run = useRef(0);

  // Level meters update at most ~12 times a second.
  useEffect(() => {
    if (state.phase !== "live" && state.phase !== "reconnecting") return;
    const timer = setInterval(() => setState((s) => ({ ...s, levels: { ...levels.current } })), 80);
    return () => clearInterval(timer);
  }, [state.phase]);

  const stop = useCallback(async () => {
    run.current += 1;
    const t = transcriber.current;
    const c = capture.current;
    transcriber.current = null;
    capture.current = null;
    await c?.stop();
    await t?.stop();
    levels.current = {};
    setState(IDLE);
  }, []);

  const start = useCallback(async () => {
    const id = ++run.current;
    const current = () => run.current === id;
    setState({ ...IDLE, phase: "starting", detail: "Opening audio" });

    const onStatus = (status: TranscriberStatus) => {
      if (!current()) return;
      setState((s) => {
        switch (status.kind) {
          case "loading":
            return { ...s, phase: s.phase === "live" ? s.phase : "loading", progress: status.progress, detail: status.detail };
          case "connecting":
            return { ...s, phase: "starting", detail: "Connecting to cloud transcription" };
          case "reconnecting":
            return { ...s, phase: "reconnecting", detail: `Reconnecting (attempt ${status.attempt})` };
          case "ready":
            return s.phase === "reconnecting" ? { ...s, phase: "live", detail: "" } : s;
          case "error":
            return { ...s, phase: "error", error: status.message };
        }
      });
      // A transcriber that gave up (connection lost, plan limit reached) releases the microphone too.
      if (status.kind === "error") {
        const c = capture.current;
        const t = transcriber.current;
        capture.current = null;
        transcriber.current = null;
        void c?.stop();
        void t?.stop().catch(() => undefined);
      }
    };

    const engine: Transcriber =
      settings.mode === "cloud" ? new DeepgramTranscriber({ serverUrl: settings.serverUrl }) : new WhisperTranscriber(settings.localModel);
    const audio = new AudioCapture();
    const system = settings.interviewerSource === "system";
    try {
      // Open audio first: the browser's share picker must follow the user's click.
      const channels = await audio.start(
        {
          system,
          systemMode: platform.systemAudio,
          mic: system ? settings.captureMic : true,
          micDeviceId: settings.micDeviceId,
        },
        {
          onFrame: (channel, samples) => transcriber.current?.push(channel, samples),
          onLevel: (channel, rms) => {
            levels.current[channel] = rms;
          },
          onEnded: (channel) => {
            if (!current()) return;
            setState((s) => ({
              ...s,
              phase: "error",
              error: channel === "interviewer" ? "Audio sharing stopped. Start listening again to share the meeting." : "The microphone stopped.",
            }));
          },
        },
      );
      if (!current()) return void audio.stop();
      capture.current = audio;
      // Registered before start(): both transcribers buffer audio while they connect or load.
      transcriber.current = engine;
      await engine.start(channels, {
        onTranscript: (event) => {
          if (current()) transcriptRef.current(event);
        },
        onStatus,
      });
      if (!current()) {
        await engine.stop();
        return;
      }
      setState((s) => ({ ...s, phase: "live", channels, progress: null, detail: "", startedAt: Date.now() }));
    } catch (error) {
      await audio.stop();
      await engine.stop().catch(() => undefined);
      if (!current()) return;
      capture.current = null;
      transcriber.current = null;
      const message = error instanceof CaptureError || error instanceof Error ? error.message : "Listening could not start.";
      setState({ ...IDLE, phase: "error", error: message });
    }
  }, [platform.systemAudio, settings]);

  useEffect(() => () => void stop(), [stop]);

  return { state, start, stop };
}
