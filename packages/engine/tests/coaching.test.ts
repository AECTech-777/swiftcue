import assert from "node:assert/strict";
import test from "node:test";
import { LocalPipeline, reflect, summarizeCoaching, type Story } from "../src/index.ts";

const story: Story = {
  id: "s1",
  title: "Billing release",
  claim: "I held the release until we fixed the retry bug.",
  situation: "Failed payments were at 2.0%.",
  action: "I showed the PM the failure log.",
  result: "Failed payments fell to 1.3%.",
  metric: "2.0% to 1.3%",
  competencies: ["disagreement", "product manager"],
  willNotClaim: [],
  codeNote: "",
  kinds: ["behavioral"],
  confirmed: true,
  updatedAt: 1,
};

test("pace comes from the transcriber's timestamps when it has them", () => {
  const pipeline = new LocalPipeline();
  pipeline.setStories([story]);
  pipeline.pushFinal("interviewer", "Tell me about a time you disagreed with a product manager");
  // 30 words said in 9 seconds = 200 wpm, though the final arrived only 1 s after the first partial.
  const answer = "I held the release and showed the failure log to the product manager so we could agree on the fix and ship it behind a flag first which cut failures to 1.3 percent";
  pipeline.pushPartial("candidate", "I held", 1000);
  const snap = pipeline.pushFinal("candidate", answer, 2000, 9000);
  assert.equal(snap.speech?.wordsPerMinute, Math.round((answer.split(" ").length / 9000) * 60000));
  assert.ok(snap.speech!.flags.some((f) => f.kind === "pace" && /Slow/.test(f.detail)));
});

test("session coaching rolls answers up into pace, fillers, vague words and missing numbers", () => {
  const cue = null;
  const answers = [
    reflect("Um so basically I kind of led the migration and it went well, you know", cue, 6000),
    reflect("We did a lot of things and some stuff improved, um, significantly", cue, 9000),
    reflect("I shipped the fix and failures fell from two percent to one point three", cue, 4000),
  ].map((report, i) => ({ words: report.words, speechMs: [6000, 9000, 4000][i]!, flags: report.flags }));
  answers[2]!.flags.push({ kind: "missing_number", detail: "", evidence: "" });

  const summary = summarizeCoaching(answers);
  assert.equal(summary.answers, 3);
  assert.equal(summary.words, answers.reduce((n, a) => n + a.words, 0));
  assert.equal(summary.wordsPerMinute, Math.round((summary.words / 19000) * 60000));
  assert.deepEqual(summary.fillers[0], { word: "um", count: 2 });
  assert.ok(summary.fillers.some((f) => f.word === "kind of"));
  assert.ok(summary.vague.some((v) => v.word === "a lot"));
  assert.equal(summary.missingNumbers, 1);
  assert.equal(summary.longestSeconds, 9);
  assert.match(summary.notes.join("\n"), /left out the number/);
  assert.match(summary.notes.join("\n"), /Fillers: “um” \(2\)/);
});

test("with no answers captured, coaching says how to turn it on", () => {
  const summary = summarizeCoaching([]);
  assert.equal(summary.wordsPerMinute, null);
  assert.match(summary.notes[0]!, /Hear my answers/);
});
