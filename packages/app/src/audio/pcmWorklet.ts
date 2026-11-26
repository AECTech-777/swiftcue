// AudioWorklet: runs on the audio thread. The AudioContext already runs at
// 16 kHz, so this only batches mono samples into 100 ms frames and measures level.
// No imports: worklets are loaded as a standalone module.

declare const sampleRate: number;
declare function registerProcessor(name: string, ctor: unknown): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}

const FRAME_MS = 100;

class PcmTap extends AudioWorkletProcessor {
  private buffer = new Float32Array(Math.round((sampleRate * FRAME_MS) / 1000));
  private filled = 0;

  process(inputs: Float32Array[][]): boolean {
    const channels = inputs[0];
    if (!channels || channels.length === 0) return true;
    const length = channels[0]!.length;
    for (let i = 0; i < length; i += 1) {
      let sum = 0;
      for (const channel of channels) sum += channel[i] ?? 0;
      this.buffer[this.filled++] = sum / channels.length;
      if (this.filled === this.buffer.length) this.flush();
    }
    return true;
  }

  private flush() {
    const samples = this.buffer;
    // Read the length first: transferring the buffer detaches it, and its length becomes 0.
    const length = samples.length;
    let energy = 0;
    for (let i = 0; i < length; i += 1) energy += samples[i]! * samples[i]!;
    const rms = Math.sqrt(energy / length);
    this.port.postMessage({ samples, rms }, [samples.buffer]);
    this.buffer = new Float32Array(length);
    this.filled = 0;
  }
}

registerProcessor("swiftcue-pcm-tap", PcmTap);
