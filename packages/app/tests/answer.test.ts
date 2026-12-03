import { serve } from "@hono/node-server";
import type { RoutineAnswer, Story } from "@swiftcue/engine";
import { ANSWER_RULES, buildProfileBlock, type AnswerRequest } from "@swiftcue/shared";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { configFromEnv, createApp } from "../../../apps/server/src/app.ts";
import { startMockAnthropic } from "../../../apps/server/tests/mockAnthropic.ts";
import { AnswerController, isAnswerable, sameQuestion, type AnswerState } from "../src/answer/controller.ts";
import { buildProfile } from "../src/answer/profile.ts";
import { CloudAnswers, OllamaAnswers, sseData, type AnswerHandlers, type AnswerProvider } from "../src/answer/providers.ts";
import { cleanText, guessKind, readDocuments, type ContextDocument } from "../src/documents/model.ts";
import { startMockOllama } from "./mockOllama.ts";

// ---------- Controller ----------

/** A provider the test drives by hand. */
class FakeProvider implements AnswerProvider {
  readonly kind = "cloud";
  calls: Array<{ question: string; signal: AbortSignal; handlers: AnswerHandlers; finish: () => void }> = [];
  stream(request: AnswerRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      this.calls.push({ question: request.question, signal, handlers, finish: resolve });
    });
  }
  solve(): Promise<void> {
    return Promise.reject(new Error("not used"));
  }
  report(): Promise<void> {
    return Promise.reject(new Error("not used"));
  }
}

function controller(provider: AnswerProvider | null = new FakeProvider()) {
  const states: AnswerState[] = [];
  let clock = 0;
  const c = new AnswerController(
    () => provider,
    (question, kind) => ({ model: "m", profile: { documents: [], stories: [], answers: [], doNotClaim: [] }, question, questionKind: kind, recent: [], matchedStory: null }),
    (state) => states.push(state),
    () => clock,
  );
  return { c, states, provider: provider as unknown as FakeProvider, tick: (ms: number) => (clock += ms) };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a partial question with enough meaningful words starts early; the matching final question keeps it", async () => {
  const { c, provider, tick } = controller();
  c.heard("Tell me about a time you disagreed with", false);
  assert.equal(provider.calls.length, 0, "boilerplate words alone do not start an answer");
  c.heard("Tell me about a time you disagreed with a product manager", false);
  assert.equal(provider.calls.length, 1);
  assert.equal(c.snapshot().early, true);
  c.heard("Tell me about a time you disagreed with a product manager about a", false);
  assert.equal(provider.calls.length, 1, "no new meaningful words: keep the early answer");
  c.heard("Tell me about a time you disagreed with a product manager about a deadline", false);
  assert.equal(provider.calls.length, 1, "one new word of four is still the same question");
  tick(420);
  provider.calls[0]!.handlers.onDelta("I held ");
  assert.equal(c.snapshot().ttftMs, 420);
  c.heard("Tell me about a time you disagreed with a product manager about a deadline?", true);
  assert.equal(provider.calls.length, 1, "same question: the early answer is kept");
  assert.equal(provider.calls[0]!.signal.aborted, false);
  provider.calls[0]!.handlers.onDelta("the release.");
  provider.calls[0]!.handlers.onDone({ stopReason: "end_turn", model: "m" });
  provider.calls[0]!.finish();
  await flush();
  const s = c.snapshot();
  assert.equal(s.status, "done");
  assert.equal(s.text, "I held the release.");
  assert.equal(s.question, "Tell me about a time you disagreed with a product manager about a deadline?");
});

test("new words that change the question refresh the early answer, at most twice", () => {
  const { c, provider } = controller();
  c.heard("Tell me about a time you disagreed with a product manager", false);
  c.heard("Tell me about a time you disagreed with a product manager about a missed deadline and scope cuts", false);
  assert.equal(provider.calls.length, 2);
  assert.equal(provider.calls[0]!.signal.aborted, true);
  c.heard("Tell me about a time you disagreed with a product manager about a missed deadline and scope cuts during a migration with legal review pressure", false);
  c.heard("Tell me about a time you disagreed with a product manager about a missed deadline and scope cuts during a migration with legal review pressure from finance executives and auditors", false);
  assert.equal(provider.calls.length, 3, "bounded restarts");
  c.heard("Tell me about a time you disagreed with a product manager about a missed deadline and scope cuts during a migration with legal review pressure from finance executives and auditors?", true);
  assert.ok(provider.calls.length <= 4);
});

test("an early answer that finished before the question did is still kept", async () => {
  const { c, provider } = controller();
  c.heard("Tell me about a time you disagreed with a product manager", false);
  provider.calls[0]!.handlers.onDelta("Done fast.");
  provider.calls[0]!.handlers.onDone({ stopReason: "end_turn", model: "m" });
  provider.calls[0]!.finish();
  await flush();
  c.heard("Tell me about a time you disagreed with a product manager?", true);
  assert.equal(provider.calls.length, 1);
  assert.equal(c.snapshot().text, "Done fast.");
});

test("when the finished question differs, the early answer is cancelled and a new one starts", () => {
  const { c, provider } = controller();
  c.heard("Tell me about a time you disagreed with a product manager", false);
  c.heard("How would you design a rate limiter for a public API?", true);
  assert.equal(provider.calls.length, 2);
  assert.equal(provider.calls[0]!.signal.aborted, true);
  assert.equal(c.snapshot().early, false);
  assert.equal(c.snapshot().question, "How would you design a rate limiter for a public API?");
});

test("late words from a cancelled answer never leak into the new one", async () => {
  const { c, provider } = controller();
  c.ask("Why this role?");
  c.ask("What is your biggest weakness?");
  provider.calls[0]!.handlers.onDelta("stale");
  provider.calls[1]!.handlers.onDelta("fresh");
  assert.equal(c.snapshot().text, "fresh");
});

test("statements and small talk do not trigger answers; follow-ups and routine prompts do", () => {
  const { c, provider } = controller();
  c.heard("Thanks for joining us today.", true);
  c.heard("Great, that makes sense.", true);
  assert.equal(provider.calls.length, 0);
  assert.equal(isAnswerable("Why that approach?"), true);
  assert.equal(isAnswerable("Tell me about yourself"), true);
  assert.equal(isAnswerable("Okay."), false);
});

test("errors, stop, reset, and AI turned off", async () => {
  const { c, provider } = controller();
  c.ask("Why this role?");
  provider.calls[0]!.handlers.onDelta("Because");
  c.stop();
  assert.equal(provider.calls[0]!.signal.aborted, true);
  assert.equal(c.snapshot().status, "done");
  assert.equal(c.snapshot().stopReason, "stopped");
  c.reset();
  assert.equal(c.snapshot().status, "idle");

  const failing: AnswerProvider = { kind: "cloud", stream: async () => Promise.reject(new Error("Server down")), solve: async () => undefined, report: async () => undefined };
  const f = controller(failing);
  f.c.ask("Why this role?");
  await flush();
  assert.equal(f.c.snapshot().status, "error");
  assert.equal(f.c.snapshot().error, "Server down");

  const off = controller(null);
  off.c.ask("Why this role?");
  assert.equal(off.c.snapshot().status, "idle");
});

test("question similarity tolerates recognition drift, not a different question", () => {
  assert.equal(sameQuestion("tell me about a time you disagreed with a product manager", "Tell me about a time you disagreed with your product manager about scope?"), true);
  assert.equal(sameQuestion("tell me about a time you disagreed with a product manager", "How do you scale a database?"), false);
});

// ---------- Profile ----------

test("the profile holds confirmed stories, written answers, enabled documents, and every 'do not claim'", () => {
  const story = (id: string, confirmed: boolean, willNotClaim: string[]): Story => ({
    id, title: id, claim: "c", situation: "s", action: "a", result: "r", metric: "", competencies: [], willNotClaim, codeNote: "", kinds: ["behavioral"], confirmed, updatedAt: 1,
  });
  const routine: RoutineAnswer[] = [
    { id: "about", prompt: "Tell me about yourself", answer: "I build things.", storyId: null },
    { id: "weakness", prompt: "What is a weakness", answer: " ", storyId: null },
  ];
  const doc = (id: string, kind: ContextDocument["kind"], enabled: boolean, addedAt: number): ContextDocument => ({
    id, title: id, kind, text: `${id} text`, enabled, source: "paste", addedAt,
  });
  const profile = buildProfile(
    [story("b", true, ["led a team of 50"]), story("a", false, ["missed deadline"])],
    routine,
    [doc("notes1", "notes", true, 1), doc("jd", "job", true, 2), doc("cv", "resume", true, 3), doc("old", "resume", false, 0)],
  );
  assert.deepEqual(profile.stories.map((s) => s.title), ["b"]);
  assert.deepEqual(profile.answers.map((a) => a.prompt), ["Tell me about yourself"]);
  assert.deepEqual(profile.documents.map((d) => d.title), ["cv", "jd", "notes1"], "resume, then job, then notes");
  assert.deepEqual(profile.doNotClaim, ["led a team of 50", "missed deadline"]);
});

test("documents: stored data is validated, text is tidied, kinds are guessed from names", () => {
  assert.deepEqual(readDocuments("nope"), []);
  const docs = readDocuments([{ id: "1", title: "CV", text: "x", kind: "weird" }, { id: 2 }]);
  assert.equal(docs.length, 1);
  assert.equal(docs[0]!.kind, "notes");
  assert.equal(docs[0]!.enabled, true);
  assert.equal(cleanText("a  b \r\n\r\n\r\n\nc  "), "a b\n\nc");
  assert.equal(guessKind("Jane_Doe_Resume_2026.pdf"), "resume");
  assert.equal(guessKind("Senior Engineer - Job Description.docx"), "job");
  assert.equal(guessKind("prep.md"), "notes");
});

// ---------- Providers ----------

test("SSE parsing handles events split across chunks and CRLF line endings", async () => {
  const parts = ['data: {"a":', '1}\r\n\r\ndata: {"b":2}\n', "\n", 'event: x\ndata: {"c":3}\n\n'];
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  });
  const out: string[] = [];
  for await (const data of sseData(body)) out.push(data);
  assert.deepEqual(out, ['{"a":1}', '{"b":2}', '{"c":3}']);
});

test("cloud answers: app -> SwiftCue server -> Claude (official SDK) -> streamed text", async () => {
  const anthropic = await startMockAnthropic({ answer: () => "I held the release.\n- Showed the log\n- Shipped behind a flag" });
  const server = serve({
    fetch: createApp({ ...configFromEnv({}), anthropicApiKey: anthropic.apiKey, anthropicBaseUrl: anthropic.url }).fetch,
    hostname: "127.0.0.1",
    port: 0,
  });
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let text = "";
    let done: { stopReason: string; model: string } | null = null;
    await new CloudAnswers(url).stream(
      { model: "claude-sonnet-5-5", profile: { documents: [], stories: [], answers: [], doNotClaim: [] }, question: "Why?", questionKind: "general", recent: [], matchedStory: null },
      { onDelta: (delta) => (text += delta), onDone: (info) => (done = info) },
      new AbortController().signal,
    );
    assert.equal(text, "I held the release.\n- Showed the log\n- Shipped behind a flag");
    assert.deepEqual(done, { stopReason: "end_turn", model: "claude-sonnet-5-5" });

    await assert.rejects(
      new CloudAnswers(url).stream({ model: "nope" } as AnswerRequest, { onDelta: () => undefined, onDone: () => undefined }, new AbortController().signal),
      /Unknown model/,
    );
  } finally {
    server.close();
    await anthropic.close();
  }
  await assert.rejects(
    new CloudAnswers("http://127.0.0.1:9").stream({} as AnswerRequest, { onDelta: () => undefined, onDone: () => undefined }, new AbortController().signal),
    /could not be reached/,
  );
});

test("local answers: Ollama gets the same rules and profile as a cached system prompt, with a larger context", async () => {
  const ollama = await startMockOllama();
  try {
    const profile = { documents: [{ title: "CV", kind: "resume" as const, text: "Engineer at Acme." }], stories: [], answers: [], doNotClaim: ["managed people"] };
    let text = "";
    let done: { stopReason: string; model: string } | null = null;
    await new OllamaAnswers(ollama.url, "").stream(
      { model: "", profile, question: "What did you do at Acme?", questionKind: "general", recent: [], matchedStory: null },
      { onDelta: (delta) => (text += delta), onDone: (info) => (done = info) },
      new AbortController().signal,
    );
    assert.equal(text, "Local answer from my resume.\n- First point\n- Second point");
    assert.deepEqual(done, { stopReason: "stop", model: "llama3.2:3b" });
    const chat = ollama.chats[0]!;
    assert.equal(chat.model, "llama3.2:3b", "picks the first installed model");
    const messages = chat.messages as Array<{ role: string; content: string }>;
    assert.equal(messages[0]!.content, `${ANSWER_RULES}\n\n${buildProfileBlock(profile)}`);
    assert.match(messages[1]!.content, /What did you do at Acme\?/);
    assert.deepEqual(chat.options, { num_ctx: 16384 });

    await assert.rejects(
      new OllamaAnswers(ollama.url, "missing-model").stream({ ...({} as AnswerRequest), profile, question: "q", questionKind: "general", recent: [], matchedStory: null, model: "" }, { onDelta: () => undefined, onDone: () => undefined }, new AbortController().signal),
      /not found, try pulling it/,
    );
  } finally {
    await ollama.close();
  }
  await assert.rejects(
    new OllamaAnswers("http://127.0.0.1:9", "x").stream({ profile: { documents: [], stories: [], answers: [], doNotClaim: [] }, question: "q", questionKind: "general", recent: [], matchedStory: null, model: "x" }, { onDelta: () => undefined, onDone: () => undefined }, new AbortController().signal),
    /Ollama is not running/,
  );
});
