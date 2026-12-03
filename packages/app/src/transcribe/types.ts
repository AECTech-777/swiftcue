import type { Channel } from "../audio/channel";

export interface TranscriptEvent {
  channel: Channel;
  text: string;
  /** False while the words may still change; true once the utterance is settled. */
  final: boolean;
  /** Final only: how long the words took to say, in milliseconds, when the transcriber knows. */
  speechMs?: number;
}

export type TranscriberStatus =
  | { kind: "connecting" }
  | { kind: "loading"; progress: number | null; detail: string }
  | { kind: "ready" }
  | { kind: "reconnecting"; attempt: number }
  | { kind: "error"; message: string };

export interface TranscriberHandlers {
  onTranscript(event: TranscriptEvent): void;
  onStatus(status: TranscriberStatus): void;
}

/** Cloud and local speech-to-text implement this. */
export interface Transcriber {
  start(channels: Channel[], handlers: TranscriberHandlers): Promise<void>;
  /** 16 kHz mono samples in [-1, 1]. */
  push(channel: Channel, samples: Float32Array): void;
  /** Flushes what was heard, then releases the connection. */
  stop(): Promise<void>;
}
