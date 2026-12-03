import type { Channel } from "../audio/channel";
import type { LocalModel } from "../settings/model";
import { cleanWhisperText, SpeechSegmenter } from "./segmenter";
import type { Transcriber, TranscriberHandlers, TranscriberStatus } from "./types";
import type { WorkerRequest, WorkerResponse } from "./whisperWorker";

interface Job {
  id: number;
  channel: Channel;
  final: boolean;
  samples: Float32Array;
}

/**
 * One worker per app, kept warm between sessions so the model loads once.
 * The model files are cached by the browser after the first download.
 */
class WhisperEngine {
  private worker: Worker | null = null;
  private model = "";
  private ready: Promise<void> | null = null;
  private nextId = 1;
  private waiting = new Map<number, { resolve: (text: string) => void; reject: (error: Error) => void }>();
  private progressListeners = new Set<(status: TranscriberStatus) => void>();

  load(model: LocalModel, onStatus?: (status: TranscriberStatus) => void): Promise<void> {
    if (onStatus) this.progressListeners.add(onStatus);
    const done = () => {
      if (onStatus) this.progressListeners.delete(onStatus);
    };
    if (this.ready && this.model === model) return this.ready.finally(done);
    this.worker?.terminate();
    this.model = model;
    const worker = new Worker(new URL("./whisperWorker.ts", import.meta.url), { type: "module", name: "whisper" });
    this.worker = worker;
    this.ready = new Promise<void>((resolve, reject) => {
      worker.addEventListener("message", (event: MessageEvent<WorkerResponse>) => {
        const message = event.data;
        if (message.type === "progress") {
          for (const listener of this.progressListeners) {
            listener({ kind: "loading", progress: message.progress, detail: message.detail });
          }
        } else if (message.type === "ready") {
          resolve();
        } else if (message.type === "result") {
          this.waiting.get(message.id)?.resolve(message.text);
          this.waiting.delete(message.id);
        } else if (message.type === "error") {
          if (message.id === undefined) {
            this.ready = null;
            reject(new Error(`The local speech model could not load. ${message.message}`));
          } else {
            this.waiting.get(message.id)?.reject(new Error(message.message));
            this.waiting.delete(message.id);
          }
        }
      });
      worker.addEventListener("error", (event) => {
        this.ready = null;
        reject(new Error(`The local speech worker failed. ${event.message ?? ""}`.trim()));
      });
    });
    worker.postMessage({ type: "load", model } satisfies WorkerRequest);
    return this.ready.finally(done);
  }

  transcribe(samples: Float32Array): Promise<string> {
    if (!this.worker) return Promise.reject(new Error("The local speech model is not loaded."));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.worker!.postMessage({ type: "transcribe", id, samples } satisfies WorkerRequest, [samples.buffer]);
    });
  }
}

const engine = new WhisperEngine();

/** Downloads (or opens from cache) a local model ahead of time, for Settings. */
export function preloadLocalModel(model: LocalModel, onStatus: (status: TranscriberStatus) => void): Promise<void> {
  return engine.load(model, onStatus);
}

/** Local speech-to-text: Whisper in a worker, fed by a voice-activity segmenter per channel. */
export class WhisperTranscriber implements Transcriber {
  private segmenters = new Map<Channel, SpeechSegmenter>();
  private queue: Job[] = [];
  private busy = false;
  private handlers: TranscriberHandlers | null = null;
  private nextJob = 1;
  private idle: (() => void) | null = null;

  constructor(private readonly model: LocalModel) {}

  async start(channels: Channel[], handlers: TranscriberHandlers): Promise<void> {
    this.handlers = handlers;
    this.segmenters = new Map(channels.map((channel) => [channel, new SpeechSegmenter()]));
    handlers.onStatus({ kind: "loading", progress: null, detail: "Opening the local speech model" });
    await engine.load(this.model, handlers.onStatus);
    handlers.onStatus({ kind: "ready" });
  }

  push(channel: Channel, samples: Float32Array): void {
    const segmenter = this.segmenters.get(channel);
    if (!segmenter) return;
    for (const event of segmenter.push(samples)) this.enqueue(channel, event.type === "final", event.samples);
  }

  async stop(): Promise<void> {
    for (const [channel, segmenter] of this.segmenters) {
      const last = segmenter.flush();
      if (last) this.enqueue(channel, true, last.samples);
    }
    this.segmenters.clear();
    if (this.busy || this.queue.length > 0) {
      await Promise.race([
        new Promise<void>((resolve) => (this.idle = resolve)),
        new Promise<void>((resolve) => setTimeout(resolve, 8_000)),
      ]);
    }
    this.queue = [];
    this.handlers = null;
  }

  private enqueue(channel: Channel, final: boolean, samples: Float32Array) {
    // A newer snapshot of the same utterance makes an older pending partial pointless.
    this.queue = this.queue.filter((job) => job.final || job.channel !== channel);
    // The interviewer goes first: their question drives the cue.
    const job: Job = { id: this.nextJob++, channel, final, samples };
    if (channel === "interviewer") {
      const at = this.queue.findIndex((item) => item.channel !== "interviewer");
      if (at === -1) this.queue.push(job);
      else this.queue.splice(at, 0, job);
    } else {
      this.queue.push(job);
    }
    void this.drain();
  }

  private async drain() {
    if (this.busy) return;
    this.busy = true;
    while (this.queue.length > 0) {
      const job = this.queue.shift()!;
      try {
        const text = cleanWhisperText(await engine.transcribe(job.samples));
        if (text) {
          this.handlers?.onTranscript(
            job.final
              ? { channel: job.channel, text, final: true, speechMs: Math.round(job.samples.length / 16) }
              : { channel: job.channel, text, final: false },
          );
        }
      } catch (error) {
        this.handlers?.onStatus({ kind: "error", message: error instanceof Error ? error.message : "Transcription failed." });
      }
    }
    this.busy = false;
    this.idle?.();
    this.idle = null;
  }
}
