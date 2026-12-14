import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { LocalPipeline } from "../src/pipeline.ts";
import { detectQuestion, isCommonQuestion, isFollowUp } from "../src/questionDetector.ts";
import { LocalVad } from "../src/vad.ts";
import { encodeWav16k } from "../src/wav.ts";

test("a partial question is heard early and settles when it is finished", () => {
  const pipeline = new LocalPipeline();
  assert.equal(pipeline.pushPartial("interviewer", "So").question, null);
  const early = pipeline.pushPartial("interviewer", "Tell me about a time you disagreed with a product manager");
  assert.equal(early.state, "hearing");
  assert.equal(early.early, true);
  assert.equal(early.question?.kind, "behavioral");
  const done = pipeline.pushFinal("interviewer", "Tell me about a time you disagreed with a product manager about billing?");
  assert.equal(done.state, "ready");
  assert.equal(done.early, false);
  assert.deepEqual(done.question, { text: "Tell me about a time you disagreed with a product manager about billing?", kind: "behavioral", followUp: false });
});

test("common questions count even when they are not phrased as questions", () => {
  assert.equal(detectQuestion("Tell me about yourself").isQuestion, false);
  assert.equal(isCommonQuestion("Tell me about yourself"), true);
  assert.equal(isCommonQuestion("What is your biggest weakness?"), true);
  assert.equal(isCommonQuestion("Tell me about a time you showed your strengths"), false, "behavioral wording is a specific question");
  const pipeline = new LocalPipeline();
  assert.equal(pipeline.pushPartial("interviewer", "Tell me about yourself").question?.text, "Tell me about yourself");
});

test("a follow-up keeps the previous question's kind", () => {
  const pipeline = new LocalPipeline();
  pipeline.pushFinal("interviewer", "How would you design a rate limiter for an API?");
  const early = pipeline.pushPartial("interviewer", "Why that approach?");
  assert.equal(early.question?.followUp, true);
  const follow = pipeline.pushFinal("interviewer", "Why that approach?");
  assert.deepEqual(follow.question, { text: "Why that approach?", kind: "system_design", followUp: true });
  assert.equal(isFollowUp("Why would you use a microservices architecture?"), false);
});

test("a new question after a settled one is not a follow-up", () => {
  const pipeline = new LocalPipeline();
  pipeline.pushFinal("interviewer", "What is your biggest weakness?");
  pipeline.pushPartial("interviewer", "Can you implement a function that reverses a linked list");
  const next = pipeline.pushFinal("interviewer", "Can you implement a function that reverses a linked list?");
  assert.equal(next.question?.followUp, false);
  assert.equal(next.question?.kind, "coding");
});

test("candidate speech is checked locally and does not replace the question", () => {
  const pipeline = new LocalPipeline();
  pipeline.pushFinal("interviewer", "Tell me about a time you disagreed with a product manager about billing");
  const spoken = pipeline.pushFinal("candidate", "I kind of fixed a lot of the billing issue.", 4_000);
  assert.equal(spoken.question?.kind, "behavioral");
  const kinds = spoken.speech?.flags.map((flag) => flag.kind) ?? [];
  assert.equal(kinds.includes("filler"), true);
  assert.equal(kinds.includes("vague"), true);
});

test("voice activity detects a local burst and then silence", () => {
  const vad = new LocalVad();
  assert.equal(vad.push(0.001), null);
  assert.equal(vad.push(0.2)?.type, undefined);
  assert.equal(vad.push(0.2)?.type, undefined);
  assert.equal(vad.push(0.2)?.type, "speech_start");
  for (let i = 0; i < 7; i += 1) assert.equal(vad.push(0), null);
  assert.equal(vad.push(0)?.type, "speech_end");
});

test("wav header is 16 kHz mono pcm", () => {
  const bytes = new Uint8Array(encodeWav16k(new Float32Array([0, 0.5, -0.5, 0.25]), 48_000));
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...bytes.slice(8, 12)), "WAVE");
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint32(24, true), 16_000);
  assert.equal(view.getUint16(22, true), 1);
});

test("question detector hears a question and a coding ask", () => {
  const behavioral = detectQuestion("Tell me about a time you disagreed");
  assert.equal(behavioral.isQuestion, true);
  assert.equal(behavioral.kind, "behavioral");
  const coding = detectQuestion("Can you implement this algorithm and explain the complexity?");
  assert.equal(coding.kind, "coding");
});

test("analysis source never calls the network", () => {
  const root = join(import.meta.dirname, "..", "src");
  const files = walk(root).filter((file) => file.endsWith(".ts"));
  assert.ok(files.length >= 7);
  const banned = [/fetch\s*\(/, /XMLHttpRequest/, /https?:\/\//, /openai/i, /axios/];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const pattern of banned) {
      assert.equal(pattern.test(source), false, `${file} matched ${pattern}`);
    }
  }
});

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}
