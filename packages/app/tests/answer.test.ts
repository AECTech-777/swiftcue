import { serve } from "@hono/node-server";
import { ANSWER_RULES, buildProfileBlock, type AnswerRequest } from "@swiftcue/shared";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { configFromEnv, createApp } from "../../../apps/server/src/app.ts";
import { startMockOpenAI } from "../../../apps/server/tests/mockOpenAI.ts";
import { AnswerController, isAnswerable, sameQuestion, type AnswerState } from "../src/answer/controller.ts";
import { buildProfile } from "../src/answer/profile.ts";
import { ServerAnswers, sseData, type AnswerHandlers, type AnswerProvider } from "../src/answer/providers.ts";
import { cleanText, guessKind, readDocuments, type ContextDocument } from "../src/documents/model.ts";

// ---------- Controller ----------

/** A provider the test drives by hand. */
class FakeProvider implements AnswerProvider {
  calls: Array<{ question: string; request: AnswerRequest; signal: AbortSignal; handlers: AnswerHandlers; finish: () => void }> = [];
  stream(request: AnswerRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      this.calls.push({ question: request.question, request, signal, handlers, finish: resolve });
    });
  }
  solve(): Promise<void> {
    return Promise.reject(new Error("not used"));
  }
  report(): Promise<void> {
    return Promise.reject(new Error("not used"));
  }
}

function controller(provider: AnswerProvider | null = new FakeProvider(), bridges = true) {
  const states: AnswerState[] = [];
  let clock = 0;
  const c = new AnswerController(
    () => provider,
    (question, kind, opener) => ({ profile: { documents: [] }, question, questionKind: kind, recent: [], ...(opener ? { opener } : {}) }),
    (state) => states.push(state),
    () => clock,
    () => bridges,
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

test("statements and small talk do not trigger answers; follow-ups and common questions do", () => {
  const { c, provider } = controller();
  c.heard("Thanks for joining us today.", true);
  c.heard("Great, that makes sense.", true);
  assert.equal(provider.calls.length, 0);
  assert.equal(isAnswerable("Why that approach?"), true);
  assert.equal(isAnswerable("Tell me about yourself"), true);
  assert.equal(isAnswerable("What is your biggest weakness"), true);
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

  const failing: AnswerProvider = { stream: async () => Promise.reject(new Error("Server down")), solve: async () => undefined, report: async () => undefined };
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

test("the profile holds the enabled documents: resume, then job description, then notes", () => {
  const doc = (id: string, kind: ContextDocument["kind"], enabled: boolean, addedAt: number): ContextDocument => ({
    id, title: id, kind, text: `${id} text`, enabled, source: "paste", addedAt,
  });
  const profile = buildProfile([doc("notes1", "notes", true, 1), doc("jd", "job", true, 2), doc("cv", "resume", true, 3), doc("old", "resume", false, 0)]);
  assert.deepEqual(profile.documents.map((d) => d.title), ["cv", "jd", "notes1"]);
  assert.deepEqual(Object.keys(profile), ["documents"], "only text from documents; no stories");
});

test("documents: stored data is validated, text is tidied, kinds are guessed from names", () => {
  assert.deepEqual(readDocuments("nope"), []);
  assert.equal(readDocuments([{ id: "i", title: "Job post", text: "x", kind: "job", source: "image" }])[0]!.source, "image");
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

test("answers: app -> SwiftCue server -> OpenAI (official SDK) -> streamed text; only text is sent", async () => {
  const openai = await startMockOpenAI({ answer: () => "I held the release.\n- Showed the log\n- Shipped behind a flag" });
  const server = serve({
    fetch: createApp({ ...configFromEnv({}), openaiApiKey: openai.apiKey, openaiBaseUrl: openai.baseUrl, openaiModel: "gpt-test", crashDir: null, log: null }).fetch,
    hostname: "127.0.0.1",
    port: 0,
  });
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let text = "";
    let done: { stopReason: string; model: string } | null = null;
    const profile = { documents: [{ title: "CV", kind: "resume" as const, text: "Engineer at Acme." }] };
    await new ServerAnswers(url).stream(
      { profile, question: "Why?", questionKind: "general", recent: [] },
      { onDelta: (delta) => (text += delta), onDone: (info) => (done = info) },
      new AbortController().signal,
    );
    assert.equal(text, "I held the release.\n- Showed the log\n- Shipped behind a flag");
    assert.deepEqual(done, { stopReason: "end_turn", model: "gpt-test" });
    assert.equal(openai.requests[0]!.body.instructions, `${ANSWER_RULES}\n\n${buildProfileBlock(profile)}`);

    await assert.rejects(
      new ServerAnswers(url).stream({ question: " " } as AnswerRequest, { onDelta: () => undefined, onDone: () => undefined }, new AbortController().signal),
      /question is empty/,
    );
  } finally {
    server.close();
    await openai.close();
  }
  await assert.rejects(
    new ServerAnswers("http://127.0.0.1:9").stream({} as AnswerRequest, { onDelta: () => undefined, onDone: () => undefined }, new AbortController().signal),
    /could not be reached/,
  );
});

test("an opening line shows at once, is sent with the request, and stays through restarts of the same question", async () => {
  const { c, provider, states } = controller();
  c.ask("Tell me about a time you disagreed with your manager.");
  const waiting = states.at(-1)!;
  assert.equal(waiting.status, "waiting");
  assert.ok(waiting.bridge.length > 0, "the line is there before any network reply");
  assert.equal(provider.calls[0]!.request.opener, waiting.bridge, "the server is told what was already said");
  c.regenerate();
  assert.equal(c.snapshot().bridge, waiting.bridge, "Regenerate keeps the line the candidate may be saying");

  c.heard("Can you implement a function that reverses a linked list?", false);
  assert.equal(c.snapshot().early, true, "started early");
  const early = c.snapshot().bridge;
  assert.notEqual(early, waiting.bridge, "a new question gets its own line");
  c.heard("Can you implement a function that reverses a linked list in place and explain the complexity?", true);
  assert.equal(c.snapshot().bridge, early, "the finished question keeps the line shown while it was asked");

  c.ask("Tell me about a time you missed a deadline.");
  assert.notEqual(c.snapshot().bridge, waiting.bridge, "two behavioral questions in a row open differently");
});

test("with opening lines off, nothing is shown or sent", () => {
  const { c, provider } = controller(new FakeProvider(), false);
  c.ask("Hello, how are you?");
  assert.equal(c.snapshot().bridge, "");
  assert.equal(provider.calls[0]!.request.opener, undefined);
});

test("a greeting is answered by its opening line alone, with no request; Regenerate still asks the AI", () => {
  const { c, provider } = controller();
  c.ask("Hello, nice to meet you.");
  const state = c.snapshot();
  assert.equal(state.status, "done");
  assert.equal(state.stopReason, "opening_line");
  assert.ok(state.bridge.length > 0);
  assert.equal(provider.calls.length, 0, "no network wait at all");
  c.regenerate();
  assert.equal(provider.calls.length, 1);
  assert.equal(provider.calls[0]!.request.opener, state.bridge);
});
