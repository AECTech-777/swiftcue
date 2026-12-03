import { serve } from "@hono/node-server";
import { PLANS } from "@swiftcue/shared";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp, configFromEnv } from "../../../apps/server/src/app.ts";
import { startMockAnthropic } from "../../../apps/server/tests/mockAnthropic.ts";
import { setAuthToken } from "../src/account/auth.ts";
import { accountApi, ServerError } from "../src/account/client.ts";
import { CloudAnswers } from "../src/answer/providers.ts";
import { coachingOf, coachingText, isEmpty, MAX_SESSIONS, newSession, readSessions, sessionMarkdown, sessionTitle, upsertSession } from "../src/history/model.ts";
import { DeepgramTranscriber } from "../src/transcribe/deepgram.ts";
import type { TranscriberStatus, TranscriptEvent } from "../src/transcribe/types.ts";
import { startMockDeepgram } from "./mockDeepgram.ts";

// ---------- Session history ----------

function sampleSession() {
  const s = newSession("cloud", Date.UTC(2026, 10, 27, 14, 0));
  s.endedAt = s.startedAt + 32 * 60_000;
  s.lines.push({ speaker: "interviewer", text: "Tell me about a time you disagreed with a product manager", at: s.startedAt + 1000 });
  s.lines.push({ speaker: "candidate", text: "Um, I held the release until we fixed the retry bug", at: s.startedAt + 9000 });
  s.questions.push({
    at: s.startedAt + 1000,
    question: "Tell me about a time you disagreed with a product manager",
    kind: "behavioral",
    story: "Billing release",
    claim: "I held the release until we fixed the retry bug.",
    answer: "I held the release.\n- Showed the log",
    answerModel: "claude-opus-5-5",
  });
  s.solves.push({ at: s.startedAt + 600_000, text: "## Code\n```python\nprint(1)\n```" });
  s.deliveries.push({ words: 11, speechMs: 4000, flags: [{ kind: "filler", detail: "Filler: “um”", evidence: "um" }] });
  return s;
}

test("history: stored sessions are validated, newest first, capped", () => {
  const good = sampleSession();
  const older = { ...newSession("local", good.startedAt - 86_400_000), lines: [{ speaker: "interviewer" as const, text: "Hi", at: 1 }] };
  const read = readSessions([older, good, { id: 3 }, null, "x", { ...good, id: "broken", lines: [{ speaker: "robot", text: "x", at: 1 }], questions: [{ question: "Q", kind: "weird" }] }]);
  assert.deepEqual(read.map((s) => s.id).slice(0, 1), [good.id]);
  assert.equal(read.length, 3);
  const broken = read.find((s) => s.id === "broken")!;
  assert.equal(broken.lines.length, 0, "unknown speakers are dropped");
  assert.equal(broken.questions[0]!.kind, "general", "unknown kinds fall back");
  assert.deepEqual(readSessions("nope"), []);

  let list = [good];
  for (let i = 0; i < MAX_SESSIONS + 5; i += 1) list = upsertSession(list, { ...newSession("cloud", good.startedAt + i + 1), lines: good.lines });
  assert.equal(list.length, MAX_SESSIONS);
  assert.equal(upsertSession(list, { ...list[3]!, report: { text: "x", model: "m", at: 1 } }).filter((s) => s.id === list[3]!.id).length, 1, "updates in place");
  assert.equal(isEmpty(newSession("cloud")), true);
});

test("history: title, coaching and the Markdown export", () => {
  const s = sampleSession();
  assert.equal(sessionTitle(s), "Tell me about a time you disagreed with a product manager");
  const coaching = coachingOf(s);
  assert.equal(coaching.wordsPerMinute, 165);
  assert.match(coachingText(coaching), /Average pace: 165 words per minute[\s\S]*Fillers: um ×1/);
  const md = sessionMarkdown({ ...s, report: { text: "## Summary\nIt went well.", model: "claude-opus-5-5", at: s.endedAt } });
  assert.match(md, /^# Tell me about a time you disagreed with a product manager\n/);
  assert.match(md, /32 min · Cloud mode/);
  assert.match(md, /## AI debrief\n\n## Summary\nIt went well\./);
  assert.match(md, /1\. \*\*Tell me about a time you disagreed with a product manager\*\* \(behavioral; story: Billing release\)/);
  assert.match(md, /## Screen solutions[\s\S]*print\(1\)/);
  assert.match(md, /- \*\*You\*\* \(.+\): Um, I held the release/);
});

// ---------- Accounts, from the app's side ----------

test("account: sign up from the app, then every cloud request carries the token", async () => {
  const anthropic = await startMockAnthropic({ answer: () => "Because I build billing systems." });
  const app = createApp({ ...configFromEnv({}), log: null, crashDir: null, accountsDb: ":memory:", anthropicApiKey: anthropic.apiKey, anthropicBaseUrl: anthropic.url });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = { model: "claude-haiku-5-5", profile: { documents: [], stories: [], answers: [], doNotClaim: [] }, question: "Why?", questionKind: "general" as const, recent: [], matchedStory: null };
  const handlers = { onDelta: () => undefined, onDone: () => undefined };
  try {
    setAuthToken("");
    assert.equal((await accountApi.health(url)).accounts, true);
    await assert.rejects(new CloudAnswers(url).stream(request, handlers, new AbortController().signal), /Sign in to your SwiftCue account/);

    const { token, account } = await accountApi.signUp(url, "app@example.com", "a good password");
    assert.equal(account.plan, "free");
    setAuthToken(token);
    let text = "";
    await new CloudAnswers(url).stream(request, { ...handlers, onDelta: (d) => (text += d) }, new AbortController().signal);
    assert.equal(text, "Because I build billing systems.");
    assert.equal((await accountApi.account(url)).used.answer, 1);

    await assert.rejects(
      accountApi.signIn(url, "app@example.com", "wrong password"),
      (error: unknown) => error instanceof ServerError && error.code === "invalid_credentials" && error.status === 401,
    );
    await accountApi.signOut(url);
    await assert.rejects(accountApi.account(url), (error: unknown) => error instanceof ServerError && error.code === "unauthorized");
  } finally {
    setAuthToken("");
    server.close();
    app.services.accounts?.close();
    await anthropic.close();
  }
});

test("cloud transcription: speech timing from Deepgram, usage reported to the server, and a clear stop at the plan limit", async () => {
  const deepgram = await startMockDeepgram({ apiKey: "dg", script: ["tell me about a time you led a team"], afterMs: 200, wordMs: 10 });
  const app = createApp({
    ...configFromEnv({}),
    log: null,
    crashDir: null,
    accountsDb: ":memory:",
    deepgramApiKey: "dg",
    deepgramApiUrl: deepgram.apiUrl,
    deepgramListenUrl: deepgram.listenUrl,
  });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const { token } = await accountApi.signUp(url, "stt@example.com", "a good password");
    setAuthToken(token);
    const events: TranscriptEvent[] = [];
    const statuses: TranscriberStatus[] = [];
    const t = new DeepgramTranscriber({ serverUrl: url });
    await t.start(["interviewer"], { onTranscript: (e) => events.push(e), onStatus: (s) => statuses.push(s) });
    for (let i = 0; i < 30; i += 1) t.push("interviewer", new Float32Array(1600).fill(0.2)); // 3 s
    for (let i = 0; i < 100 && !events.some((e) => e.final); i += 1) await new Promise((r) => setTimeout(r, 30));
    await t.stop();
    await new Promise((r) => setTimeout(r, 200));
    const final = events.find((e) => e.final)!;
    assert.equal(final.speechMs, 9 * 400, "nine words at 0.4 s each");
    assert.equal((await accountApi.account(url)).used.sttSeconds, 3, "streamed seconds were reported on stop");

    // Used up: the next report gets a 402 and listening stops with the server's message.
    const id = app.services.accounts!.userForToken(token)!.id;
    app.services.accounts!.record(id, "sttSeconds", PLANS.free.monthly.sttSeconds);
    await assert.rejects(new DeepgramTranscriber({ serverUrl: url }).start(["interviewer"], { onTranscript: () => undefined, onStatus: () => undefined }), /used this month's cloud transcription/);
  } finally {
    setAuthToken("");
    server.close();
    app.services.accounts?.close();
    await deepgram.close();
  }
});
