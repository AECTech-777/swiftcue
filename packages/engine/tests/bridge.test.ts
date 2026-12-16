import assert from "node:assert/strict";
import test from "node:test";
import { bridgeCategory, BRIDGES, pickBridge } from "../src/bridge.ts";
import { detectQuestion } from "../src/questionDetector.ts";

const categoryOf = (question: string) => bridgeCategory(question, detectQuestion(question).kind);

test("each kind of question gets a fitting opening line", () => {
  assert.equal(categoryOf("Hello"), "greeting");
  assert.equal(categoryOf("Hi, nice to meet you."), "greeting");
  assert.equal(categoryOf("Can you hear me okay?"), "greeting");
  assert.equal(categoryOf("Hi there, how are you doing today?"), "small_talk");
  assert.equal(categoryOf("Tell me about yourself."), "introduction");
  assert.equal(categoryOf("Why do you want to work here?"), "motivation");
  assert.equal(categoryOf("What is your biggest weakness?"), "weakness");
  assert.equal(categoryOf("What are your strengths?"), "strengths");
  assert.equal(categoryOf("Where do you see yourself in five years?"), "future");
  assert.equal(categoryOf("What are your salary expectations?"), "compensation");
  assert.equal(categoryOf("Do you have any questions for us?"), "their_questions");
  assert.equal(categoryOf("Tell me about a time you disagreed with your manager."), "behavioral");
  assert.equal(categoryOf("Can you implement an LRU cache?"), "coding");
  assert.equal(categoryOf("How would you design a URL shortener?"), "system_design");
  assert.equal(categoryOf("What do you think about microservices?"), "opinion");
  assert.equal(categoryOf("Why that one?"), "follow_up");
  assert.equal(categoryOf("What is the difference between a process and a thread?"), "general");
});

test("opening lines rotate, so the same one doesn't open two answers in a row", () => {
  const first = pickBridge("Tell me about a time you failed.", "behavioral", 0);
  const second = pickBridge("Tell me about a time you led a team.", "behavioral", 1);
  assert.equal(first.category, "behavioral");
  assert.notEqual(first.text, second.text);
  assert.equal(pickBridge("Hello", "general", 7).category, "greeting");
});

test("opening lines are short, end a sentence, and claim no experience", () => {
  for (const [category, lines] of Object.entries(BRIDGES)) {
    assert.ok(lines.length >= 2 || category === "general", `${category} has variety`);
    for (const line of lines) {
      assert.ok(line.length <= 90, `short enough to say at once: ${line}`);
      assert.match(line, /[.!]$/, `a whole sentence: ${line}`);
      assert.doesNotMatch(line, /\b(years|I led|I built|I managed|at my last)\b/i, `claims nothing: ${line}`);
    }
  }
});
