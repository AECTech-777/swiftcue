import { LocalVad, rms } from "@swiftcue/engine";
import { SAMPLE_RATE } from "../audio/channel";

export interface SegmentEvent {
  /** "partial": speech is still going, transcribe what is there so far. "final": the utterance ended. */
  type: "partial" | "final";
  samples: Float32Array;
}

export interface SegmenterOptions {
  /** Minimum speech level. The live threshold also follows the background noise. */
  threshold: number;
  subframeMs: number;
  startMs: number;
  endMs: number;
  maxMs: number;
  preRollMs: number;
  partialEveryMs: number;
}

export const DEFAULT_SEGMENTER: SegmenterOptions = {
  threshold: 0.006,
  subframeMs: 20,
  startMs: 60,
  endMs: 700,
  maxMs: 15_000,
  preRollMs: 300,
  partialEveryMs: 1_500,
};

/**
 * Cuts a continuous 16 kHz stream into utterances for a non-streaming model (local Whisper).
 * Emits partial snapshots while someone talks, and one final segment when they stop.
 */
export class SpeechSegmenter {
  private readonly options: SegmenterOptions;
  private readonly subframe: number;
  private vad: LocalVad;
  private noise = 0;
  private pending = new Float32Array(0);
  private preRoll: Float32Array[] = [];
  private speech: Float32Array[] = [];
  private speechSamples = 0;
  private sinceSnapshot = 0;

  constructor(options: Partial<SegmenterOptions> = {}) {
    this.options = { ...DEFAULT_SEGMENTER, ...options };
    this.subframe = Math.round((SAMPLE_RATE * this.options.subframeMs) / 1000);
    this.vad = this.newVad(this.options.threshold);
  }

  get speaking(): boolean {
    return this.speech.length > 0;
  }

  push(samples: Float32Array): SegmentEvent[] {
    const events: SegmentEvent[] = [];
    const joined = new Float32Array(this.pending.length + samples.length);
    joined.set(this.pending);
    joined.set(samples, this.pending.length);
    let offset = 0;
    for (; offset + this.subframe <= joined.length; offset += this.subframe) {
      const event = this.step(joined.slice(offset, offset + this.subframe));
      if (event) events.push(event);
    }
    this.pending = joined.slice(offset);
    return events;
  }

  /** Ends any utterance in progress, e.g. when listening stops. */
  flush(): SegmentEvent | null {
    if (!this.speaking) return null;
    return this.finish();
  }

  private step(frame: Float32Array): SegmentEvent | null {
    const level = rms(frame);
    if (!this.speaking) {
      // Track background noise only while nobody is talking. It falls fast and rises slowly,
      // so someone already talking when listening starts is not mistaken for noise.
      this.noise = level < this.noise ? this.noise * 0.9 + level * 0.1 : this.noise * 0.995 + level * 0.005;
    }
    const vadEvent = this.vad.push(level / this.thresholdScale());

    if (!this.speaking) {
      this.preRoll.push(frame);
      const keep = Math.ceil(this.options.preRollMs / this.options.subframeMs);
      if (this.preRoll.length > keep) this.preRoll.shift();
      if (vadEvent?.type === "speech_start") {
        this.speech = this.preRoll;
        this.speechSamples = this.preRoll.reduce((sum, item) => sum + item.length, 0);
        this.preRoll = [];
        this.sinceSnapshot = 0;
      }
      return null;
    }

    this.speech.push(frame);
    this.speechSamples += frame.length;
    this.sinceSnapshot += this.options.subframeMs;
    const lengthMs = (this.speechSamples / SAMPLE_RATE) * 1000;
    if (vadEvent?.type === "speech_end" || lengthMs >= this.options.maxMs) return this.finish();
    if (this.sinceSnapshot >= this.options.partialEveryMs) {
      this.sinceSnapshot = 0;
      return { type: "partial", samples: concat(this.speech, this.speechSamples) };
    }
    return null;
  }

  private finish(): SegmentEvent {
    const samples = concat(this.speech, this.speechSamples);
    this.speech = [];
    this.speechSamples = 0;
    this.sinceSnapshot = 0;
    this.vad = this.newVad(this.options.threshold);
    return { type: "final", samples };
  }

  /** Levels are divided by this so the VAD's threshold of `threshold` sits above the noise floor. */
  private thresholdScale(): number {
    return Math.max(1, (this.noise * 3) / this.options.threshold);
  }

  private newVad(threshold: number): LocalVad {
    const start = Math.max(1, Math.round(this.options.startMs / this.options.subframeMs));
    const end = Math.max(1, Math.round(this.options.endMs / this.options.subframeMs));
    return new LocalVad(threshold, start, end);
  }
}

function concat(parts: Float32Array[], length: number): Float32Array {
  const out = new Float32Array(length);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Whisper sometimes "hears" captions or sound labels in silence. Drop those. */
export function cleanWhisperText(text: string): string {
  const stripped = text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (stripped.length < 2) return "";
  if (/^(thank you\.?|thanks for watching!?|you\.?|bye\.?)$/i.test(stripped)) return "";
  return stripped;
}
