import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { toInt16 } from "../src/audio/channel.ts";
import { readSettings, DEFAULT_SETTINGS } from "../src/settings/model.ts";
import { cleanWhisperText, SpeechSegmenter } from "../src/transcribe/segmenter.ts";

test("PCM conversion clamps and scales to 16-bit", () => {
  assert.deepEqual([...toInt16(new Float32Array([0, 1, -1, 2, -2, 0.5]))], [0, 32767, -32768, 32767, -32768, 16384]);
});

test("segmenter emits partial snapshots during speech and one final after silence", () => {
  const seg = new SpeechSegmenter({ partialEveryMs: 500 });
  const events = [
    ...seg.push(tone(300, 0.0005)), // quiet room
    ...seg.push(tone(1600, 0.2)), // 1.6 s of speech
    ...seg.push(tone(1000, 0.0005)), // pause
  ];
  const partials = events.filter((event) => event.type === "partial");
  const finals = events.filter((event) => event.type === "final");
  assert.ok(partials.length >= 2, `expected partials, got ${partials.length}`);
  assert.equal(finals.length, 1);
  const seconds = finals[0]!.samples.length / 16000;
  assert.ok(seconds > 1.6 && seconds < 3, `final covers the speech plus pre-roll, got ${seconds}s`);
  assert.equal(seg.flush(), null);
});

test("segmenter ignores steady background noise and cuts very long speech", () => {
  const noisy = new SpeechSegmenter();
  assert.equal(noisy.push(tone(3000, 0.004)).length, 0);
  const long = new SpeechSegmenter({ maxMs: 2000, partialEveryMs: 99_999 });
  const finals = long.push(tone(5000, 0.2)).filter((event) => event.type === "final");
  assert.ok(finals.length >= 2);
});

test("whisper captions and sound labels are dropped", () => {
  assert.equal(cleanWhisperText(" [BLANK_AUDIO] "), "");
  assert.equal(cleanWhisperText("(music)"), "");
  assert.equal(cleanWhisperText(" Thank you."), "");
  assert.equal(cleanWhisperText(" Tell me about a time [inaudible] you led."), "Tell me about a time you led.");
});

test("settings fall back to defaults for missing or invalid values", () => {
  assert.deepEqual(readSettings(null), DEFAULT_SETTINGS);
  const parsed = readSettings({ mode: "local", cloudModel: "claude-opus-5-5", serverUrl: "ftp://nope", localModel: "huge", interviewerSource: "microphone", alwaysOnTop: true });
  assert.equal("mode" in parsed || "cloudModel" in parsed, false, "settings from older versions are dropped");
  assert.equal(readSettings({ localModel: "tiny.en" }).localModel, "tiny.en");
  assert.equal(parsed.serverUrl, DEFAULT_SETTINGS.serverUrl);
  assert.equal(parsed.localModel, DEFAULT_SETTINGS.localModel);
  assert.equal(parsed.interviewerSource, "microphone");
  assert.equal(parsed.alwaysOnTop, true);
});

test("speech-to-text always runs on the device: the session only ever creates the Whisper transcriber", () => {
  const source = readFileSync(new URL("../src/session/useAudioSession.ts", import.meta.url), "utf8");
  assert.match(source, /new WhisperTranscriber\(settings\.localModel\)/);
  assert.doesNotMatch(source, /deepgram|WebSocket|fetch\(/i);
});

function tone(ms: number, amplitude: number): Float32Array {
  const out = new Float32Array(Math.round((16000 * ms) / 1000));
  for (let i = 0; i < out.length; i += 1) out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / 16000);
  return out;
}
