import { serve } from "@hono/node-server";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp, configFromEnv } from "../../../apps/server/src/app.ts";
import { startMockOpenAI } from "../../../apps/server/tests/mockOpenAI.ts";
import { setAuthToken, setSessionId } from "../src/account/auth.ts";
import { accountApi, ServerError } from "../src/account/client.ts";
import { ServerAnswers } from "../src/answer/providers.ts";
import { coachingOf, coachingText, isEmpty, MAX_SESSIONS, newSession, readSessions, revisesQuestion, sessionMarkdown, sessionTitle, upsertSession } from "../src/history/model.ts";

// ---------- Session history ----------

function sampleSession() {
  const s = newSession(Date.UTC(2026, 10, 27, 14, 0));
  s.endedAt = s.startedAt + 32 * 60_000;
  s.lines.push({ speaker: "interviewer", text: "Tell me about a time you disagreed with a product manager", at: s.startedAt + 1000 });
  s.lines.push({ speaker: "candidate", text: "Um, I held the release until we fixed the retry bug", at: s.startedAt + 9000 });
  s.questions.push({
    at: s.startedAt + 1000,
    question: "Tell me about a time you disagreed with a product manager",
    kind: "behavioral",
    answer: "I held the release.\n- Showed the log",
    answerModel: "gpt-test",
  });
  s.solves.push({ at: s.startedAt + 600_000, text: "## Code\n```python\nprint(1)\n```" });
  s.deliveries.push({ words: 11, speechMs: 4000, flags: [{ kind: "filler", detail: "Filler: “um”", evidence: "um" }] });
  return s;
}

test("history: stored sessions are validated, newest first, capped", () => {
  const good = sampleSession();
  const older = { ...newSession(good.startedAt - 86_400_000), lines: [{ speaker: "interviewer" as const, text: "Hi", at: 1 }] };
  const read = readSessions([older, good, { id: 3 }, null, "x", { ...good, id: "broken", lines: [{ speaker: "robot", text: "x", at: 1 }], questions: [{ question: "Q", kind: "weird" }] }]);
  assert.deepEqual(read.map((s) => s.id).slice(0, 1), [good.id]);
  assert.equal(read.length, 3);
  const broken = read.find((s) => s.id === "broken")!;
  assert.equal(broken.lines.length, 0, "unknown speakers are dropped");
  assert.equal(broken.questions[0]!.kind, "general", "unknown kinds fall back");
  assert.deepEqual(readSessions("nope"), []);

  let list = [good];
  for (let i = 0; i < MAX_SESSIONS + 5; i += 1) list = upsertSession(list, { ...newSession(good.startedAt + i + 1), lines: good.lines });
  assert.equal(list.length, MAX_SESSIONS);
  assert.equal(upsertSession(list, { ...list[3]!, report: { text: "x", model: "m", at: 1 } }).filter((s) => s.id === list[3]!.id).length, 1, "updates in place");
  assert.equal(isEmpty(newSession()), true);
});

test("history: title, coaching and the Markdown export", () => {
  const s = sampleSession();
  assert.equal(sessionTitle(s), "Tell me about a time you disagreed with a product manager");
  const coaching = coachingOf(s);
  assert.equal(coaching.wordsPerMinute, 165);
  assert.match(coachingText(coaching), /Average pace: 165 words per minute[\s\S]*Fillers: um ×1/);
  const md = sessionMarkdown({ ...s, report: { text: "## Summary\nIt went well.", model: "gpt-test", at: s.endedAt } });
  assert.match(md, /^# Tell me about a time you disagreed with a product manager\n/);
  assert.match(md, /32 min\n/);
  assert.match(md, /## AI debrief\n\n## Summary\nIt went well\./);
  assert.match(md, /1\. \*\*Tell me about a time you disagreed with a product manager\*\* \(behavioral\)\n/);
  assert.match(md, /## Screen solutions[\s\S]*print\(1\)/);
  assert.match(md, /- \*\*You\*\* \(.+\): Um, I held the release/);
});

// ---------- Accounts, from the app's side ----------

test("history: a fuller version of the last question revises it; a new question does not", () => {
  const last = { question: "Tell me about a time you disagreed with the product manager of a...", at: 1000 };
  assert.ok(revisesQuestion(last, "Tell me about a time you disagreed with a product manager about a missed deadline.", 4000));
  assert.ok(!revisesQuestion(last, "Why do you want to work here?", 4000));
  // Too late to be the same question being finished.
  assert.ok(!revisesQuestion(last, "Tell me about a time you led a project.", 60_000));
  // Too short to judge by its opening words.
  assert.ok(!revisesQuestion({ question: "Why?", at: 1000 }, "Why this company?", 2000));
  assert.ok(revisesQuestion({ question: "Why?", at: 1000 }, "Why?", 90_000));
});

test("account: sign up from the app, then every AI request carries the token and the live session", async () => {
  const openai = await startMockOpenAI({ answer: () => "Because I build billing systems." });
  const app = createApp({ ...configFromEnv({}), log: null, crashDir: null, accountsDb: ":memory:", openaiApiKey: openai.apiKey, openaiBaseUrl: openai.baseUrl });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = { profile: { documents: [] }, question: "Why?", questionKind: "general" as const, recent: [] };
  const handlers = { onDelta: () => undefined, onDone: () => undefined };
  try {
    setAuthToken("");
    assert.equal((await accountApi.health(url)).accounts, true);
    await assert.rejects(new ServerAnswers(url).stream(request, handlers, new AbortController().signal), /Sign in to your SwiftCue account/);

    const { token, account } = await accountApi.signUp(url, "app@example.com", "a good password");
    assert.equal(account.plan, "free");
    setAuthToken(token);
    await assert.rejects(new ServerAnswers(url).stream(request, handlers, new AbortController().signal), /Start listening to start a session/);
    const session = await accountApi.session(url, "start");
    assert.deepEqual([session.metered, session.remainingSeconds], [true, 15 * 60]);
    setSessionId(session.id);
    let text = "";
    await new ServerAnswers(url).stream(request, { ...handlers, onDelta: (d) => (text += d) }, new AbortController().signal);
    assert.equal(text, "Because I build billing systems.");
    assert.equal((await accountApi.session(url, "stop", session.id)).remainingSeconds, 15 * 60, "no time has passed");
    setSessionId("");
    assert.equal((await accountApi.account(url)).usedSeconds, 0, "an answer costs no time of its own");

    await assert.rejects(
      accountApi.signIn(url, "app@example.com", "wrong password"),
      (error: unknown) => error instanceof ServerError && error.code === "invalid_credentials" && error.status === 401,
    );
    await accountApi.signOut(url);
    await assert.rejects(accountApi.account(url), (error: unknown) => error instanceof ServerError && error.code === "unauthorized");
  } finally {
    setAuthToken("");
    setSessionId("");
    server.close();
    app.services.accounts?.close();
    await openai.close();
  }
});
