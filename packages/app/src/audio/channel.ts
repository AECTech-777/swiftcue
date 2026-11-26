/**
 * Who a stream of audio belongs to.
 * - interviewer: the call's audio (system loopback, or a shared tab)
 * - you: the user's microphone while the interviewer comes from the call
 * - room: one microphone hears both people (in person or speakerphone)
 */
export type Channel = "interviewer" | "you" | "room";

export const SAMPLE_RATE = 16_000;

/** Float32 [-1, 1] to 16-bit little-endian PCM, the format streaming STT expects. */
export function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}
