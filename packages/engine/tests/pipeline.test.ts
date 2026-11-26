import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { storyOwnsCue } from "../src/cueComposer.ts";
import { detectQuestion, isFollowUp } from "../src/questionDetector.ts";
import { LocalPipeline } from "../src/pipeline.ts";
import { matchRoutine, mergeRoutine } from "../src/routine.ts";
import { confirmBlock } from "../src/storyRules.ts";
import { sameStem } from "../src/text.ts";
import type { Story } from "../src/types.ts";
import { LocalVad } from "../src/vad.ts";
import { encodeWav16k } from "../src/wav.ts";

const billing = story({
  id: "billing",
  title: "Billing release",
  claim: "I held the release until we fixed the retry bug.",
  situation: "Failed payments were at 2.0% and a retry change risked a second incident.",
  action: "I showed the product manager the failure log and we shipped the fix behind a flag first.",
  result: "Failed payments fell to 1.3% and the release went out with no outage.",
  metric: "2.0% to 1.3%",
  competencies: ["disagreement", "product manager", "billing"],
  willNotClaim: ["missed deadline"],
  confirmed: true,
  kinds: ["behavioral"],
});

const design = story({
  id: "design",
  title: "Design disagreement",
  claim: "I pushed for a smaller design cut.",
  situation: "The product manager wanted the whole redesign in one release.",
  action: "I showed the design risk and we shipped the smaller cut first.",
  result: "The smaller cut shipped and the rest waited for the next cycle.",
  metric: "",
  competencies: ["disagreement", "product manager", "design"],
  willNotClaim: [],
  confirmed: true,
  kinds: ["behavioral"],
});

const unconfirmed = story({
  id: "deadline",
  title: "Missed deadline",
  claim: "I missed a deadline on the React migration.",
  situation: "The React migration slipped past the date we told sales.",
  action: "I shipped it late.",
  result: "The deadline was missed.",
  metric: "two weeks late",
  competencies: ["deadline"],
  willNotClaim: [],
  confirmed: false,
  kinds: ["behavioral"],
});

test("same stem links disagreed with disagreement and ignores product versus production", () => {
  assert.equal(sameStem("disagreed", "disagreement"), true);
  assert.equal(sameStem("product", "production"), false);
});

test("a partial question surfaces the claim before the question is finished", () => {
  const pipeline = new LocalPipeline([billing]);
  const earlyText = "Tell me about a time you disagreed with a product";
  const early = pipeline.pushPartial("interviewer", earlyText);
  assert.equal(early.state, "hearing");
  assert.equal(early.early, true);
  assert.equal(early.cue?.status, "ready");
  if (early.cue?.status === "ready") {
    assert.equal(early.cue.claim, billing.claim);
    assert.equal(early.cue.number, "2.0% to 1.3%");
    assert.deepEqual(early.cue.beats, [
      "Failed payments were at 2.0% and a retry change risked a second incident.",
      "I showed the product manager the failure log and we shipped the fix behind a flag first.",
      "Failed payments fell to 1.3% and the release went out with no outage.",
    ]);
    assert.equal(storyOwnsCue(billing, early.cue), true);
  }

  const locked = pipeline.pushFinal(
    "interviewer",
    "Tell me about a time you disagreed with a product manager",
  );
  assert.equal(locked.state, "ready");
  assert.equal(locked.early, false);
  assert.equal(locked.cue?.status, "ready");
});

test("a question with no confirmed story stays empty and does not borrow an unconfirmed one", () => {
  const pipeline = new LocalPipeline([billing, unconfirmed]);
  const snap = pipeline.pushFinal("interviewer", "Tell me about a time you missed a deadline");
  assert.equal(snap.cue?.status, "no_story");
  const blob = JSON.stringify(snap.cue);
  assert.equal(blob.includes("React"), false);
  assert.equal(blob.includes("two weeks"), false);
  assert.equal(blob.includes("Helio"), false);
  assert.equal(blob.includes("30%"), false);
  if (snap.cue?.status === "no_story") {
    assert.equal(snap.cue.notice, "No story on file for this question.");
    assert.deepEqual(
      snap.cue.slots.map((slot) => slot.text),
      ["", "", ""],
    );
  }
});

test("a routine answer is required even when no story is attached", () => {
  const pipeline = new LocalPipeline([billing]);
  const missing = pipeline.pushFinal("interviewer", "Tell me about yourself");
  assert.equal(missing.cue?.status, "missing");
  if (missing.cue?.status === "missing") {
    assert.match(missing.cue.notice, /Tell me about yourself/);
  }
  assert.equal(JSON.stringify(missing.cue).includes(billing.claim), false);
  assert.equal(matchRoutine("Tell me about a time you disagreed"), null);

  const answer = "I build billing systems and stay for the hard releases.";
  const ready = pipeline.setRoutine(mergeRoutine([{ id: "about", answer, storyId: null }]));
  assert.equal(ready.cue?.status, "ready");
  if (ready.cue?.status === "ready") {
    assert.equal(ready.cue.claim, answer);
    assert.equal(ready.cue.showBeats, false);
  }

  const accompanied = pipeline.setRoutine(mergeRoutine([{ id: "about", answer, storyId: "billing" }]));
  assert.equal(accompanied.cue?.status, "ready");
  if (accompanied.cue?.status === "ready") {
    assert.equal(accompanied.cue.claim, answer);
    assert.equal(accompanied.cue.showBeats, true);
    assert.equal(accompanied.cue.beats[1], billing.action);
    assert.notEqual(accompanied.cue.claim, billing.claim);
  }
});

test("an early cue is replaced when the finished question is a different story", () => {
  const pipeline = new LocalPipeline([billing]);
  const early = pipeline.pushPartial("interviewer", "Tell me about a time you disagreed with a product");
  assert.equal(early.cue?.status, "ready");
  const locked = pipeline.pushFinal("interviewer", "Tell me about a time you missed a deadline");
  assert.equal(locked.cue?.status, "no_story");
  assert.equal(JSON.stringify(locked.cue).includes(billing.claim), false);
});

test("close matches wait instead of guessing an early cue", () => {
  const pipeline = new LocalPipeline([billing, design]);
  const early = pipeline.pushPartial(
    "interviewer",
    "Tell me about a time you disagreed with a product manager",
  );
  assert.equal(early.state, "hearing");
  assert.equal(early.cue, null);

  const locked = pipeline.pushFinal(
    "interviewer",
    "Tell me about a time you disagreed with a product manager",
  );
  assert.equal(locked.cue?.status, "ready");
  if (locked.cue?.status === "ready") {
    const owner = locked.cue.sources[0]?.id === design.id ? design : billing;
    assert.equal(storyOwnsCue(owner, locked.cue), true);
  }
});

test("a withheld claim is shown and is not turned into the story", () => {
  const pipeline = new LocalPipeline([billing]);
  const snap = pipeline.pushFinal(
    "interviewer",
    "Tell me about a time you disagreed with a product manager about a missed deadline",
  );
  assert.equal(snap.cue?.status, "ready");
  if (snap.cue?.status === "ready") {
    assert.deepEqual(snap.cue.withheld, ["missed deadline"]);
    assert.equal(snap.cue.beats.some((beat) => beat.toLowerCase().includes("missed deadline")), false);
    assert.equal(storyOwnsCue(billing, snap.cue), true);
  }
});

test("a follow-up keeps the locked story", () => {
  const pipeline = new LocalPipeline([billing, design]);
  pipeline.pushFinal("interviewer", "Tell me about a time you disagreed with a product manager about billing");
  const follow = pipeline.pushFinal("interviewer", "Why that approach?");
  assert.equal(follow.cue?.status, "ready");
  if (follow.cue?.status === "ready") {
    assert.equal(follow.cue.followUp, true);
    assert.equal(follow.cue.sources[0]?.id, "billing");
    assert.equal(follow.cue.claim, billing.claim);
  }
  assert.equal(isFollowUp("Why would you use a microservices architecture?"), false);
});

test("candidate speech is checked locally and does not replace the cue", () => {
  const pipeline = new LocalPipeline([billing]);
  const locked = pipeline.pushFinal(
    "interviewer",
    "Tell me about a time you disagreed with a product manager about billing",
  );
  const spoken = pipeline.pushFinal(
    "candidate",
    "I kind of fixed a lot of the billing issue.",
    4_000,
  );
  assert.equal(spoken.cue?.status, "ready");
  if (locked.cue?.status === "ready" && spoken.cue?.status === "ready") {
    assert.equal(spoken.cue.claim, locked.cue.claim);
  }
  const kinds = spoken.speech?.flags.map((flag) => flag.kind) ?? [];
  assert.equal(kinds.includes("filler"), true);
  assert.equal(kinds.includes("vague"), true);
  assert.equal(kinds.includes("missing_number"), true);
});

test("an empty metric stays empty", () => {
  const pipeline = new LocalPipeline([design, billing]);
  const snap = pipeline.pushFinal("interviewer", "Tell me about a time you disagreed on the design cut");
  assert.equal(snap.cue?.status, "ready");
  if (snap.cue?.status === "ready") {
    assert.equal(snap.cue.sources[0]?.id, "design");
    assert.equal(snap.cue.number, null);
    assert.equal(JSON.stringify(snap.cue).includes("%"), false);
  }
});

test("coding questions keep the code note out of the spoken beats", () => {
  const coded = story({
    ...billing,
    id: "code",
    kinds: ["coding"],
    competencies: ["debug", "retry"],
    codeNote: "while left < right: trap += height",
    claim: "I debug the retry loop before changing the release.",
  });
  const pipeline = new LocalPipeline([coded]);
  const snap = pipeline.pushFinal("interviewer", "Can you debug this retry algorithm and its complexity?");
  assert.equal(snap.cue?.status, "ready");
  if (snap.cue?.status === "ready") {
    assert.equal(snap.cue.questionKind, "coding");
    assert.equal(snap.cue.codeNote, "while left < right: trap += height");
    assert.equal(snap.cue.beats.some((beat) => beat.includes("trap")), false);
  }
});

test("confirmation requires a claim and one beat", () => {
  assert.match(confirmBlock({ claim: "", situation: "", action: "", result: "" }) ?? "", /sentence/);
  assert.equal(
    confirmBlock({ claim: "I held the release.", situation: "", action: "I waited.", result: "" }),
    null,
  );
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
  assert.ok(files.length >= 8);
  const banned = [/fetch\s*\(/, /XMLHttpRequest/, /https?:\/\//, /openai/i, /axios/];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const pattern of banned) {
      assert.equal(pattern.test(source), false, `${file} matched ${pattern}`);
    }
  }
});

function story(partial: Omit<Story, "codeNote" | "updatedAt"> & { codeNote?: string }): Story {
  return {
    codeNote: "",
    updatedAt: 1,
    ...partial,
  };
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}
