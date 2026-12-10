import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { toInt16 } from "../src/audio/channel.ts";
import { readSettings, DEFAULT_SETTINGS } from "../src/settings/model.ts";
import { DeepgramTranscriber, LISTEN_PARAMS, UtteranceAssembler } from "../src/transcribe/deepgram.ts";
import { cleanWhisperText, SpeechSegmenter } from "../src/transcribe/segmenter.ts";
import type { TranscriptEvent } from "../src/transcribe/types.ts";
import { startMockDeepgram } from "./mockDeepgram.ts";

const results = (transcript: string, is_final: boolean, speech_final = false) => ({
  type: "Results",
  is_final,
  speech_final,
  channel: { alternatives: [{ transcript }] },
});

test("assembler shows interim words, joins final pieces, and ends on speech_final", () => {
  const a = new UtteranceAssembler();
  assert.deepEqual(a.handle(results("tell me", false)), { text: "tell me", final: false });
  assert.deepEqual(a.handle(results("tell me about", true)), { text: "tell me about", final: false });
  assert.deepEqual(a.handle(results("a time", false)), { text: "tell me about a time", final: false });
  assert.deepEqual(a.handle(results("a time you failed", true, true)), { text: "tell me about a time you failed", final: true });
  assert.equal(a.handle(results("", false)), null);
});

test("assembler ends an utterance on UtteranceEnd and ignores other messages", () => {
  const a = new UtteranceAssembler();
  a.handle(results("why that approach", true));
  assert.deepEqual(a.handle({ type: "UtteranceEnd", last_word_end: 2.1 }), { text: "why that approach", final: true });
  assert.equal(a.handle({ type: "UtteranceEnd" }), null);
  assert.equal(a.handle({ type: "SpeechStarted" }), null);
  assert.equal(a.handle({ type: "Metadata" }), null);
  assert.equal(a.handle("garbage"), null);
});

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
  const parsed = readSettings({ mode: "local", serverUrl: "ftp://nope", localModel: "huge", interviewerSource: "microphone", alwaysOnTop: true });
  assert.equal(parsed.mode, "local");
  assert.equal(parsed.serverUrl, DEFAULT_SETTINGS.serverUrl);
  assert.equal(parsed.localModel, DEFAULT_SETTINGS.localModel);
  assert.equal(parsed.interviewerSource, "microphone");
  assert.equal(parsed.alwaysOnTop, true);
});

test("cloud transcriber: token from our server, bearer auth, PCM out, transcripts back, clean close", async () => {
  const deepgram = await startMockDeepgram({ script: ["tell me about a time you led a team"], afterMs: 300, wordMs: 10 });
  const tokenServer = await serveToken(deepgram.listenUrl);
  const events: TranscriptEvent[] = [];
  const t = new DeepgramTranscriber({ serverUrl: tokenServer.url });
  try {
    await t.start(["interviewer"], { onTranscript: (event) => events.push(event), onStatus: () => undefined });
    for (let i = 0; i < 8; i += 1) t.push("interviewer", tone(100, 0.3));
    await waitFor(() => events.some((event) => event.final));
    await t.stop();
  } finally {
    await tokenServer.close();
    await deepgram.close();
  }
  assert.equal(deepgram.stats.sockets, 1);
  assert.equal(deepgram.stats.protocols[0], "bearer,jwt-test-token");
  assert.deepEqual(deepgram.stats.params[0], LISTEN_PARAMS);
  assert.equal(deepgram.stats.audioBytes, 8 * 1600 * 2, "every 100 ms frame arrives as 16-bit PCM");
  assert.ok(deepgram.stats.peak > 9000, "audio is not silent");
  assert.equal(deepgram.stats.closeStreams, 1);
  assert.ok(events.some((event) => !event.final), "interim words arrive as partials");
  assert.equal(events.find((event) => event.final)?.text, "tell me about a time you led a team");
});

test("cloud transcriber reports listening time, not the sum of its channels", async () => {
  const deepgram = await startMockDeepgram();
  const reports: number[] = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.url === "/v1/stt/usage") reports.push((JSON.parse(body) as { seconds: number }).seconds);
      const reply = req.url === "/v1/stt/usage" ? { remainingSeconds: 1000 } : { token: "jwt-test-token", expiresIn: 30, listenUrl: deepgram.listenUrl };
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const t = new DeepgramTranscriber({ serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
  try {
    await t.start(["interviewer", "you"], { onTranscript: () => undefined, onStatus: () => undefined });
    // Two seconds on each channel, side by side: two seconds of listening.
    for (let i = 0; i < 20; i += 1) {
      t.push("interviewer", tone(100, 0.3));
      t.push("you", tone(100, 0.3));
    }
    await t.stop();
    await waitFor(() => reports.length > 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await deepgram.close();
  }
  assert.equal(deepgram.stats.sockets, 2);
  assert.deepEqual(reports, [2]);
});

test("cloud transcriber reports a server that is down, and one without a Deepgram key", async () => {
  const down = new DeepgramTranscriber({ serverUrl: "http://127.0.0.1:9" });
  await assert.rejects(down.start(["interviewer"], { onTranscript: () => undefined, onStatus: () => undefined }), /could not be reached/);
  const notConfigured = await serveRaw(503, { error: "Cloud transcription is not configured on this server.", code: "not_configured" });
  try {
    const t = new DeepgramTranscriber({ serverUrl: notConfigured.url });
    await assert.rejects(t.start(["interviewer"], { onTranscript: () => undefined, onStatus: () => undefined }), /not configured/);
  } finally {
    await notConfigured.close();
  }
});

function tone(ms: number, amplitude: number): Float32Array {
  const out = new Float32Array(Math.round((16000 * ms) / 1000));
  for (let i = 0; i < out.length; i += 1) out[i] = amplitude * Math.sin((2 * Math.PI * 220 * i) / 16000);
  return out;
}

async function waitFor(check: () => boolean, ms = 5000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function serveToken(listenUrl: string) {
  return serveRaw(200, { token: "jwt-test-token", expiresIn: 30, listenUrl });
}

async function serveRaw(status: number, body: object) {
  const server = http.createServer((_req, res) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}
