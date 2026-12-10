import type { ApiError, SttTokenResponse } from "@swiftcue/shared";
import { authHeaders } from "../account/auth";
import { toInt16, type Channel } from "../audio/channel";
import type { Transcriber, TranscriberHandlers } from "./types";

/** Low-latency settings for conversation. See developers.deepgram.com, live streaming reference. */
export const LISTEN_PARAMS: Record<string, string> = {
  model: "nova-3",
  language: "en",
  encoding: "linear16",
  sample_rate: "16000",
  channels: "1",
  interim_results: "true",
  smart_format: "true",
  punctuate: "true",
  endpointing: "300",
  utterance_end_ms: "1000",
  vad_events: "true",
};

interface DeepgramResults {
  type: "Results";
  is_final?: boolean;
  speech_final?: boolean;
  /** Seconds from the start of the stream. */
  start?: number;
  duration?: number;
  channel?: { alternatives?: Array<{ transcript?: string }> };
}

/**
 * Turns Deepgram's message stream into utterances.
 * Joins is_final pieces until speech_final or UtteranceEnd, and shows interim words as a partial.
 */
export class UtteranceAssembler {
  private settled: string[] = [];
  /** Stream time (seconds) the utterance's first settled words started and its last ones ended. */
  private from: number | null = null;
  private to: number | null = null;

  handle(message: unknown): { text: string; final: boolean; speechMs?: number } | null {
    if (!message || typeof message !== "object") return null;
    const type = (message as { type?: unknown }).type;
    if (type === "UtteranceEnd") return this.flush();
    if (type !== "Results") return null;
    const results = message as DeepgramResults;
    const words = (results.channel?.alternatives?.[0]?.transcript ?? "").trim();
    if (results.is_final) {
      if (words) {
        this.settled.push(words);
        if (typeof results.start === "number" && typeof results.duration === "number") {
          this.from ??= results.start;
          this.to = results.start + results.duration;
        }
      }
      if (results.speech_final) return this.flush();
      const soFar = this.settled.join(" ");
      return soFar ? { text: soFar, final: false } : null;
    }
    const partial = [...this.settled, words].filter(Boolean).join(" ");
    return partial ? { text: partial, final: false } : null;
  }

  /** Ends the current utterance, if there is one. */
  flush(): { text: string; final: true; speechMs?: number } | null {
    const text = this.settled.join(" ").trim();
    const speechMs = this.from !== null && this.to !== null ? Math.round((this.to - this.from) * 1000) : undefined;
    this.settled = [];
    this.from = null;
    this.to = null;
    if (!text) return null;
    return speechMs === undefined ? { text, final: true } : { text, final: true, speechMs };
  }
}

interface Connection {
  socket: WebSocket;
  assembler: UtteranceAssembler;
  queue: ArrayBuffer[];
  attempts: number;
}

export interface DeepgramOptions {
  serverUrl: string;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  /** How often streamed time is reported to the server. Tests shorten it. */
  usageReportMs?: number;
}

const MAX_QUEUED_FRAMES = 50; // 5 s of audio while connecting
const KEEPALIVE_MS = 4_000;
const MAX_RECONNECTS = 3;
/** Streamed seconds are reported to the server this often, for plans that meter transcription. */
const USAGE_REPORT_MS = 60_000;

/** Cloud speech-to-text. One socket per channel, authenticated with a short-lived token from our server. */
export class DeepgramTranscriber implements Transcriber {
  private readonly fetchImpl: typeof fetch;
  private readonly WebSocketImpl: typeof WebSocket;
  private connections = new Map<Channel, Connection>();
  /** Audio that arrives before a channel's socket exists (while the token is fetched). */
  private early = new Map<Channel, ArrayBuffer[]>();
  private handlers: TranscriberHandlers | null = null;
  private keepAlive: ReturnType<typeof setInterval> | null = null;
  private usageTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * Audio sent since the last usage report, in samples (16 kHz), per channel.
   * Plans meter listening time, so two channels streaming for a minute report one minute.
   */
  private unreported = new Map<Channel, number>();
  private stopping = false;

  constructor(private readonly options: DeepgramOptions) {
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.WebSocketImpl = options.WebSocket ?? globalThis.WebSocket;
  }

  async start(channels: Channel[], handlers: TranscriberHandlers): Promise<void> {
    this.handlers = handlers;
    this.stopping = false;
    this.early = new Map(channels.map((channel) => [channel, []]));
    handlers.onStatus({ kind: "connecting" });
    const token = await this.fetchToken();
    await Promise.all(channels.map((channel) => this.open(channel, token, 0)));
    this.keepAlive = setInterval(() => {
      for (const { socket } of this.connections.values()) {
        if (socket.readyState === socket.OPEN) socket.send(JSON.stringify({ type: "KeepAlive" }));
      }
    }, KEEPALIVE_MS);
    this.usageTimer = setInterval(() => void this.reportUsage(), this.options.usageReportMs ?? USAGE_REPORT_MS);
    handlers.onStatus({ kind: "ready" });
  }

  push(channel: Channel, samples: Float32Array): void {
    const pcm = toInt16(samples).buffer as ArrayBuffer;
    const connection = this.connections.get(channel);
    if (!connection) {
      const early = this.early.get(channel);
      if (early) {
        early.push(pcm);
        if (early.length > MAX_QUEUED_FRAMES) early.shift();
      }
      return;
    }
    if (connection.socket.readyState === connection.socket.OPEN) {
      connection.socket.send(pcm);
      this.countSent(channel, samples.length);
    } else {
      connection.queue.push(pcm);
      if (connection.queue.length > MAX_QUEUED_FRAMES) connection.queue.shift();
    }
  }

  async stop(): Promise<void> {
    const wasStopping = this.stopping;
    this.stopping = true;
    if (this.keepAlive) clearInterval(this.keepAlive);
    this.keepAlive = null;
    if (this.usageTimer) clearInterval(this.usageTimer);
    this.usageTimer = null;
    if (!wasStopping) void this.reportUsage();
    const closing = [...this.connections.values()].map(
      ({ socket }) =>
        new Promise<void>((resolve) => {
          if (socket.readyState !== socket.OPEN) {
            socket.close();
            resolve();
            return;
          }
          const timer = setTimeout(() => {
            socket.close();
            resolve();
          }, 1_500);
          socket.addEventListener("close", () => {
            clearTimeout(timer);
            resolve();
          });
          // Ask Deepgram to flush the last words, then close.
          socket.send(JSON.stringify({ type: "CloseStream" }));
        }),
    );
    await Promise.all(closing);
    for (const [channel, { assembler }] of this.connections) {
      const last = assembler.flush();
      if (last) this.handlers?.onTranscript({ channel, ...last });
    }
    this.connections.clear();
    this.early.clear();
  }

  private async fetchToken(): Promise<SttTokenResponse> {
    const base = this.options.serverUrl.replace(/\/+$/, "");
    let res: Response;
    try {
      res = await this.fetchImpl(`${base}/v1/stt/token`, { method: "POST", headers: authHeaders() });
    } catch {
      throw new Error(`The SwiftCue server at ${base} could not be reached. Start it, or switch to Local mode.`);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as ApiError | null;
      throw new Error(body?.error ?? `The SwiftCue server answered ${res.status}.`);
    }
    return (await res.json()) as SttTokenResponse;
  }

  /**
   * Tells the server how many seconds were streamed since the last report.
   * When the plan's transcription is used up, the server answers 402 and listening stops.
   */
  private async reportUsage(): Promise<void> {
    const longest = Math.max(0, ...this.unreported.values());
    const seconds = Math.round(longest / 16000);
    if (seconds <= 0) return;
    for (const [channel, samples] of this.unreported) this.unreported.set(channel, Math.max(0, samples - seconds * 16000));
    const base = this.options.serverUrl.replace(/\/+$/, "");
    try {
      const res = await this.fetchImpl(`${base}/v1/stt/usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({ seconds }),
      });
      if (res.status === 402 && !this.stopping) {
        const body = (await res.json().catch(() => null)) as ApiError | null;
        this.handlers?.onStatus({ kind: "error", message: body?.error ?? "This month's cloud transcription is used up." });
      }
    } catch {
      // A missed report is not worth interrupting the interview for.
    }
  }

  private countSent(channel: Channel, samples: number) {
    this.unreported.set(channel, (this.unreported.get(channel) ?? 0) + samples);
  }

  private open(channel: Channel, token: SttTokenResponse, attempts: number): Promise<void> {
    const url = `${token.listenUrl}?${new URLSearchParams(LISTEN_PARAMS).toString()}`;
    const socket = new this.WebSocketImpl(url, ["bearer", token.token]);
    socket.binaryType = "arraybuffer";
    const previous = this.connections.get(channel);
    const connection: Connection = {
      socket,
      assembler: previous?.assembler ?? new UtteranceAssembler(),
      queue: previous?.queue ?? this.early.get(channel) ?? [],
      attempts,
    };
    this.connections.set(channel, connection);
    this.early.delete(channel);

    return new Promise((resolve, reject) => {
      let opened = false;
      const timer = setTimeout(() => {
        if (!opened) {
          socket.close();
          reject(new Error("The speech service did not answer in time."));
        }
      }, 8_000);
      socket.addEventListener("open", () => {
        opened = true;
        clearTimeout(timer);
        connection.attempts = 0;
        for (const frame of connection.queue.splice(0)) {
          socket.send(frame);
          // Queued frames are 16-bit PCM: two bytes a sample. They count once sent.
          this.countSent(channel, frame.byteLength / 2);
        }
        resolve();
      });
      socket.addEventListener("message", (event: MessageEvent) => {
        if (typeof event.data !== "string") return;
        let message: unknown;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        const out = connection.assembler.handle(message);
        if (out) this.handlers?.onTranscript({ channel, ...out });
      });
      socket.addEventListener("close", (event: CloseEvent) => {
        clearTimeout(timer);
        if (!opened) {
          reject(new Error(closeMessage(event)));
          return;
        }
        if (this.stopping || this.connections.get(channel)?.socket !== socket) return;
        void this.reconnect(channel, connection.attempts + 1, event);
      });
    });
  }

  private async reconnect(channel: Channel, attempt: number, event: CloseEvent): Promise<void> {
    if (attempt > MAX_RECONNECTS) {
      this.handlers?.onStatus({ kind: "error", message: closeMessage(event) });
      return;
    }
    this.handlers?.onStatus({ kind: "reconnecting", attempt });
    await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    if (this.stopping) return;
    try {
      await this.open(channel, await this.fetchToken(), attempt);
      this.handlers?.onStatus({ kind: "ready" });
    } catch (error) {
      if (attempt >= MAX_RECONNECTS) {
        this.handlers?.onStatus({ kind: "error", message: error instanceof Error ? error.message : "Connection lost." });
      } else {
        await this.reconnect(channel, attempt + 1, event);
      }
    }
  }
}

function closeMessage(event: CloseEvent): string {
  if (event.code === 1008 || event.code === 4001 || event.code === 4003) return "The speech service refused the token.";
  return event.reason || `The speech service closed the connection (${event.code}).`;
}
