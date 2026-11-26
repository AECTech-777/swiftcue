export interface VadEvent {
  type: "speech_start" | "speech_end";
  atFrame: number;
}

/**
 * Energy gate over PCM frames. Runs in-process on samples the app already has.
 * No audio leaves the machine.
 */
export class LocalVad {
  private speaking = false;
  private loudRun = 0;
  private quietRun = 0;
  private frame = 0;

  constructor(
    private readonly threshold = 0.02,
    private readonly startFrames = 3,
    private readonly endFrames = 8,
  ) {}

  push(rms: number): VadEvent | null {
    this.frame += 1;
    if (rms >= this.threshold) {
      this.loudRun += 1;
      this.quietRun = 0;
      if (!this.speaking && this.loudRun >= this.startFrames) {
        this.speaking = true;
        return { type: "speech_start", atFrame: this.frame };
      }
      return null;
    }

    this.loudRun = 0;
    if (this.speaking) {
      this.quietRun += 1;
      if (this.quietRun >= this.endFrames) {
        this.speaking = false;
        this.quietRun = 0;
        return { type: "speech_end", atFrame: this.frame };
      }
    }
    return null;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }
}

export function rms(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i] ?? 0;
    sum += value * value;
  }
  return Math.sqrt(sum / samples.length);
}
