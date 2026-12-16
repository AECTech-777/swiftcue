import { serve } from "@hono/node-server";
import { PLANS, SESSION_HEADER, TIME_PACK, type AccountInfo, type AnswerRequest, type AuthResponse, type SessionResponse } from "@swiftcue/shared";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { gzipSync } from "node:zlib";
import Stripe from "stripe";
import { Accounts } from "../src/accounts.ts";
import { createApp, type ServerConfig } from "../src/app.ts";
import { startMockOpenAI } from "./mockOpenAI.ts";
import { startMockStripe } from "./mockStripe.ts";

const WEBHOOK_SECRET = "whsec_test_secret";

function config(overrides: Partial<ServerConfig>): ServerConfig {
  return {
    openaiApiKey: "sk-test",
    openaiBaseUrl: null,
    openaiModel: "gpt-test",
    openaiEffort: "low",
    openaiDeepEffort: "medium",
    clientKey: null,
    allowedOrigins: ["app://swiftcue"],
    answerRateLimitPerMinute: 1000,
    log: null,
    accountsDb: ":memory:",
    crashDir: null,
    ...overrides,
  };
}

async function withServer(overrides: Partial<ServerConfig>, run: (url: string, app: ReturnType<typeof createApp>) => Promise<void>) {
  const app = createApp(config(overrides));
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, app);
  } finally {
    server.close();
    app.services.accounts?.close();
  }
}

const post = (url: string, body: unknown, token = "", session = "") =>
  fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(session ? { [SESSION_HEADER]: session } : {}),
    },
    body: JSON.stringify(body),
  });

async function session(url: string, token: string, action: "start" | "beat" | "stop", id = "") {
  const res = await post(`${url}/v1/session/${action}`, action === "start" ? {} : { id }, token);
  return { status: res.status, body: (await res.json()) as SessionResponse & { code?: string; error?: string } };
}

async function signUp(url: string, email = "jordan@example.com", password = "correct horse") {
  const res = await post(`${url}/v1/auth/signup`, { email, password });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as AuthResponse;
}

const account = async (url: string, token: string) =>
  (await (await fetch(`${url}/v1/account`, { headers: { Authorization: `Bearer ${token}` } })).json()) as AccountInfo;

const answerRequest = (): AnswerRequest => ({
  profile: { documents: [] },
  question: "Why this role?",
  questionKind: "general",
  recent: [],
});

// ---------- Sign-up and sign-in ----------

test("sign up, sign in, sign out: scrypt-hashed passwords, revocable tokens, clear errors", async () => {
  await withServer({}, async (url, app) => {
    const health = await (await fetch(`${url}/health`)).json();
    assert.equal(health.accounts, true);
    assert.equal(health.billing, false);

    const { token, account: info } = await signUp(url, "Jordan@Example.com");
    assert.equal(info.email, "jordan@example.com", "emails are stored lower-case");
    assert.equal(info.plan, "free");
    assert.equal(info.allowanceSeconds, 15 * 60, "Free: 15 minutes a month");
    assert.equal(info.remainingSeconds, 15 * 60);
    assert.match(token, /^[\w-]{43}$/);

    const stored = (app.services.accounts as unknown as { db: { prepare(s: string): { get(): { password: string } } } }).db.prepare("SELECT password FROM users").get();
    assert.match(stored.password, /^scrypt\$32768\$8\$1\$/);
    assert.doesNotMatch(stored.password, /correct horse/);

    assert.equal((await post(`${url}/v1/auth/signup`, { email: "JORDAN@example.com", password: "another one" })).status, 409);
    assert.equal((await post(`${url}/v1/auth/signup`, { email: "not-an-email", password: "long enough" })).status, 400);
    assert.equal((await post(`${url}/v1/auth/signup`, { email: "a@b.co", password: "short" })).status, 400);
    const wrong = await post(`${url}/v1/auth/login`, { email: "jordan@example.com", password: "wrong password" });
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).code, "invalid_credentials");
    assert.equal((await post(`${url}/v1/auth/login`, { email: "nobody@example.com", password: "whatever1" })).status, 401);

    const login = await post(`${url}/v1/auth/login`, { email: "jordan@example.com", password: "correct horse" });
    const second = ((await login.json()) as AuthResponse).token;
    assert.notEqual(second, token, "each sign-in gets its own token");
    assert.equal((await account(url, second)).email, "jordan@example.com");

    await post(`${url}/v1/auth/logout`, {}, second);
    assert.equal((await fetch(`${url}/v1/account`, { headers: { Authorization: `Bearer ${second}` } })).status, 401);
    assert.equal((await account(url, token)).email, "jordan@example.com", "signing out one device leaves the others");
  });
});

test("new accounts per address are capped per day; failed sign-ups and sign-ins don't count", async () => {
  await withServer({ signupsPerIpPerDay: 2 }, async (url) => {
    assert.equal((await post(`${url}/v1/auth/signup`, { email: "not-an-email", password: "long enough" })).status, 400);
    await signUp(url, "one@example.com");
    await signUp(url, "two@example.com");
    const third = await post(`${url}/v1/auth/signup`, { email: "three@example.com", password: "long enough" });
    assert.equal(third.status, 429);
    assert.match((await third.json()).error, /Too many new accounts/);
    const login = await post(`${url}/v1/auth/login`, { email: "one@example.com", password: "correct horse" });
    assert.equal(login.status, 200, "signing in still works");
  });
});

test("with accounts on, AI features need a signed-in user", async () => {
  await withServer({ openaiApiKey: null }, async (url) => {
    for (const route of ["/v1/answer", "/v1/solve", "/v1/report"]) {
      const res = await post(`${url}${route}`, {});
      assert.equal(res.status, 401, route);
      assert.match((await res.json()).error, /Sign in/);
    }
    const { token } = await signUp(url);
    const res = await post(`${url}/v1/answer`, {}, token);
    assert.equal(res.status, 503, "signed in: past the sign-in check (this server has no OpenAI key)");
  });
});

// ---------- Session time ----------

const report = {
  transcript: [{ speaker: "interviewer", text: "Tell me about a time you disagreed." }],
  questions: [{ question: "Tell me about a time you disagreed." }],
};

test("answers and solves need a running session; its time is charged between beats, not per answer", async () => {
  const openai = await startMockOpenAI({ firstTokenMs: 5 });
  let now = Date.UTC(2026, 11, 10, 12, 0);
  try {
    await withServer({ openaiBaseUrl: openai.baseUrl, now: () => now }, async (url) => {
      const { token } = await signUp(url);
      const outside = await post(`${url}/v1/answer`, answerRequest(), token);
      assert.equal(outside.status, 409);
      const refused = await outside.json();
      assert.equal(refused.code, "no_session");
      assert.match(refused.error, /Start listening/);
      assert.equal(openai.requests.length, 0, "OpenAI was not called");

      const started = await session(url, token, "start");
      assert.equal(started.status, 200);
      assert.equal(started.body.metered, true);
      assert.equal(started.body.remainingSeconds, 15 * 60);
      const id = started.body.id;

      // Five answers, a greeting among them, in the first 30 seconds: only the time counts.
      for (const question of ["Hello", "Why this role?", "Tell me about yourself.", "What are your strengths?", "Any questions for us?"]) {
        const res = await post(`${url}/v1/answer`, { ...answerRequest(), question }, token, id);
        assert.equal(res.status, 200);
        await res.text();
      }
      now += 30_000;
      assert.equal((await session(url, token, "beat", id)).body.remainingSeconds, 15 * 60 - 30);
      assert.equal((await account(url, token)).usedSeconds, 30, "five answers cost 30 seconds of session, not five answers");

      // The laptop slept for 10 minutes: answers pause, and the gap is charged 90 seconds at most.
      now += 10 * 60_000;
      const paused = await post(`${url}/v1/answer`, answerRequest(), token, id);
      assert.equal(paused.status, 409);
      assert.match((await paused.json()).error, /lost touch/);
      assert.equal((await session(url, token, "beat", id)).body.remainingSeconds, 15 * 60 - 30 - 90);
      assert.equal((await post(`${url}/v1/answer`, answerRequest(), token, id)).status, 200, "resumed after a beat");

      // Stop charges the last stretch and closes the session.
      now += 12_500;
      assert.equal((await session(url, token, "stop", id)).body.remainingSeconds, 15 * 60 - 30 - 90 - 12);
      assert.equal((await post(`${url}/v1/solve`, { text: "Two Sum", language: "auto" }, token, id)).status, 409);
      assert.equal((await session(url, token, "beat", id)).status, 409, "an ended session can't be revived");

      // Another user can't borrow the session.
      const other = await signUp(url, "sam@example.com");
      const theirs = (await session(url, other.token, "start")).body.id;
      assert.equal((await post(`${url}/v1/answer`, answerRequest(), token, theirs)).status, 409);
    });
  } finally {
    await openai.close();
  }
});

test("when the time runs out: a clear 402, then bought minutes take over", async () => {
  const openai = await startMockOpenAI({ firstTokenMs: 5 });
  let now = Date.UTC(2026, 11, 10, 12, 0);
  try {
    await withServer({ openaiBaseUrl: openai.baseUrl, now: () => now }, async (url, app) => {
      const { token } = await signUp(url);
      const accounts = app.services.accounts!;
      const userId = accounts.userForToken(token)!.id;
      accounts.charge(userId, 15 * 60 - 20);
      const id = (await session(url, token, "start")).body.id;
      now += 30_000;
      assert.equal((await session(url, token, "beat", id)).body.remainingSeconds, 0);
      assert.equal((await account(url, token)).usedSeconds, 15 * 60, "never charged past what was left");

      const blocked = await post(`${url}/v1/answer`, answerRequest(), token, id);
      assert.equal(blocked.status, 402);
      const body = await blocked.json();
      assert.equal(body.code, "limit_reached");
      assert.match(body.error, /Upgrade to Pro or buy more minutes/);
      assert.equal((await session(url, token, "start")).status, 402, "no new session without time");
      assert.equal((await post(`${url}/v1/answer`, answerRequest(), token)).status, 402, "without a session too, the reason given is the time");

      accounts.addSeconds(userId, TIME_PACK.minutes * 60);
      assert.equal((await post(`${url}/v1/answer`, answerRequest(), token, id)).status, 200);
      now += 30_000;
      await session(url, token, "beat", id);
      const after = await account(url, token);
      assert.equal(after.extraSeconds, 3600 - 30, "bought time is used after the month's minutes");
      assert.equal(after.remainingSeconds, 3600 - 30);
    });
  } finally {
    await openai.close();
  }
});

test("a debrief needs a session in the last week, and costs no session time", async () => {
  const openai = await startMockOpenAI({ firstTokenMs: 5 });
  let now = Date.UTC(2026, 11, 10, 12, 0);
  try {
    await withServer({ openaiBaseUrl: openai.baseUrl, now: () => now }, async (url) => {
      const { token } = await signUp(url);
      const none = await post(`${url}/v1/report`, report, token);
      assert.equal(none.status, 409);
      assert.match((await none.json()).error, /last 7 days/);
      const id = (await session(url, token, "start")).body.id;
      await session(url, token, "stop", id);
      now += 2 * 24 * 3600_000;
      const later = await post(`${url}/v1/report`, report, token);
      assert.equal(later.status, 200);
      await later.text();
      assert.equal((await account(url, token)).usedSeconds, 0);
      now += 6 * 24 * 3600_000;
      assert.equal((await post(`${url}/v1/report`, report, token)).status, 409);
    });
  } finally {
    await openai.close();
  }
});

test("session time resets each calendar month; Pro gets 3 hours", async () => {
  let now = Date.UTC(2026, 10, 30, 23, 0);
  await withServer({ now: () => now }, async (url, app) => {
    const { token } = await signUp(url);
    const accounts = app.services.accounts!;
    const id = accounts.userForToken(token)!.id;
    accounts.charge(id, 600);
    assert.equal((await account(url, token)).period, "2026-11");
    assert.equal((await account(url, token)).usedSeconds, 600);
    now = Date.UTC(2026, 11, 1, 0, 30);
    const december = await account(url, token);
    assert.equal(december.period, "2026-12");
    assert.equal(december.usedSeconds, 0);
    accounts.setSubscription(id, "cus_1", "active");
    assert.equal((await account(url, token)).allowanceSeconds, PLANS.pro.monthlyMinutes * 60);
    assert.equal(PLANS.pro.monthlyMinutes, 180);
  });
});

test("credits from before time-based plans become minutes once", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swiftcue-accounts-"));
  const file = path.join(dir, "accounts.db");
  try {
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, password TEXT NOT NULL, created_at INTEGER NOT NULL,
      plan TEXT NOT NULL DEFAULT 'free', credits INTEGER NOT NULL DEFAULT 0, stripe_customer TEXT, subscription_status TEXT)`);
    old.prepare("INSERT INTO users (id, email, password, created_at, credits) VALUES ('u1', 'old@example.com', 'x', 0, 300)").run();
    old.close();
    const first = new Accounts(file);
    assert.equal(first.user("u1")!.extraSeconds, 3600, "a 300-credit pack is worth the 60-minute pack");
    first.close();
    const again = new Accounts(file);
    assert.equal(again.user("u1")!.extraSeconds, 3600, "converted only once");
    again.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("every plan runs on the server's model, and the cache key is per user and not reversible", async () => {
  const openai = await startMockOpenAI({ firstTokenMs: 10 });
  try {
    await withServer({ openaiBaseUrl: openai.baseUrl }, async (url, app) => {
      const { token } = await signUp(url);
      const id = (await session(url, token, "start")).body.id;
      const free = await (await post(`${url}/v1/answer`, { ...answerRequest(), model: "gpt-expensive" }, token, id)).text();
      assert.equal(openai.requests[0]!.body.model, "gpt-test");
      assert.match(free, /"type":"start","model":"gpt-test"/, "the app is told which model ran");
      const userId = app.services.accounts!.userForToken(token)!.id;
      const key = String(openai.requests[0]!.body.prompt_cache_key);
      assert.match(key, /^swiftcue-[0-9a-f]{24}$/);
      assert.equal(key.includes(userId), false);
      await (await post(`${url}/v1/answer`, answerRequest(), token, id)).text();
      assert.equal(openai.requests[1]!.body.prompt_cache_key, key, "the same user keeps the same key");
    });
  } finally {
    await openai.close();
  }
});

// ---------- Billing ----------

test("checkout and the portal go through Stripe; webhooks change plans and add minutes once", async () => {
  const stripeApi = await startMockStripe();
  const billing = { secretKey: "sk_test_mock", webhookSecret: WEBHOOK_SECRET, pricePro: "price_pro", priceCredits: "price_credits", publicUrl: "https://api.swiftcue.test", api: stripeApi.api };
  const signer = new Stripe("sk_test_mock");
  const webhook = (url: string, event: object, secret = WEBHOOK_SECRET) => {
    const payload = JSON.stringify(event);
    return fetch(`${url}/v1/billing/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Stripe-Signature": signer.webhooks.generateTestHeaderString({ payload, secret }) },
      body: payload,
    });
  };
  try {
    await withServer({ billing }, async (url, app) => {
      assert.equal((await (await fetch(`${url}/health`)).json()).billing, true);
      const { token } = await signUp(url);
      const userId = app.services.accounts!.userForToken(token)!.id;

      const pro = await post(`${url}/v1/billing/checkout`, { product: "pro" }, token);
      assert.equal((await pro.json()).url, "https://checkout.stripe.test/c/pay/cs_test_1");
      const proCall = stripeApi.calls[0]!;
      assert.equal(proCall.auth, "Bearer sk_test_mock");
      assert.equal(proCall.form.mode, "subscription");
      assert.equal(proCall.form["line_items[0][price]"], "price_pro");
      assert.equal(proCall.form.client_reference_id, userId);
      assert.equal(proCall.form.customer_email, "jordan@example.com");
      assert.equal(proCall.form.success_url, "https://api.swiftcue.test/billing/done");

      await post(`${url}/v1/billing/checkout`, { product: "time" }, token);
      assert.equal(stripeApi.calls[1]!.form.mode, "payment");
      assert.equal(stripeApi.calls[1]!.form["metadata[seconds]"], String(TIME_PACK.minutes * 60));
      assert.equal((await post(`${url}/v1/billing/checkout`, { product: "gold" }, token)).status, 400);
      assert.equal((await post(`${url}/v1/billing/portal`, {}, token)).status, 400, "no customer yet");

      // A forged webhook is rejected.
      const forged = await webhook(url, { id: "evt_x", type: "checkout.session.completed", data: { object: {} } }, "whsec_wrong");
      assert.equal(forged.status, 400);

      // Minutes paid: added once, even if Stripe sends the event twice.
      const paid = {
        id: "evt_time",
        object: "event",
        type: "checkout.session.completed",
        data: { object: { object: "checkout.session", mode: "payment", payment_status: "paid", client_reference_id: userId, customer: "cus_123", metadata: { kind: "time", seconds: "3600" } } },
      };
      assert.equal((await webhook(url, paid)).status, 200);
      await webhook(url, paid);
      assert.equal((await account(url, token)).extraSeconds, 3600);

      // Subscription: Pro, then cancelled back to Free.
      await webhook(url, {
        id: "evt_sub",
        object: "event",
        type: "checkout.session.completed",
        data: { object: { object: "checkout.session", mode: "subscription", client_reference_id: userId, customer: "cus_123", subscription: "sub_1", metadata: { kind: "pro" } } },
      });
      const proAccount = await account(url, token);
      assert.equal(proAccount.plan, "pro");
      assert.equal(proAccount.allowanceSeconds, PLANS.pro.monthlyMinutes * 60);
      assert.equal((await post(`${url}/v1/billing/checkout`, { product: "pro" }, token)).status, 400, "already Pro");

      const portal = await post(`${url}/v1/billing/portal`, {}, token);
      assert.equal((await portal.json()).url, "https://billing.stripe.test/p/session/bps_test_1");
      assert.equal(stripeApi.calls.at(-1)!.form.customer, "cus_123");

      await webhook(url, { id: "evt_past_due", object: "event", type: "customer.subscription.updated", data: { object: { object: "subscription", customer: "cus_123", status: "past_due" } } });
      assert.equal((await account(url, token)).plan, "pro", "a late payment keeps Pro while Stripe retries");
      await webhook(url, { id: "evt_cancel", object: "event", type: "customer.subscription.deleted", data: { object: { object: "subscription", customer: "cus_123", status: "canceled" } } });
      const cancelled = await account(url, token);
      assert.equal(cancelled.plan, "free");
      assert.equal(cancelled.subscriptionStatus, "canceled");
      assert.equal(cancelled.extraSeconds, 3600, "bought minutes stay");

      const done = await fetch(`${url}/billing/done`);
      assert.match(await done.text(), /Go back to SwiftCue/);
    });
  } finally {
    await stripeApi.close();
  }
});

test("without accounts the server works as before; billing needs accounts", async () => {
  await withServer({ accountsDb: null, openaiApiKey: null }, async (url) => {
    const health = await (await fetch(`${url}/health`)).json();
    assert.equal(health.accounts, false);
    assert.equal((await post(`${url}/v1/answer`, answerRequest())).status, 503, "no sign-in or session needed (and no OpenAI key here)");
    const started = await session(url, "", "start");
    assert.equal(started.status, 200);
    assert.deepEqual([started.body.metered, started.body.remainingSeconds], [false, null], "sessions work, and nothing is counted");
    assert.equal((await post(`${url}/v1/auth/signup`, { email: "a@b.co", password: "long enough" })).status, 503);
  });
});

// ---------- Crash reports ----------

test("crash reports: Electron minidumps (plain and gzipped) and JavaScript errors are saved on this server", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "swiftcue-crash-"));
  try {
    await withServer({ crashDir: dir }, async (url, app) => {
      const form = () => {
        const f = new FormData();
        f.set("_productName", "SwiftCue");
        f.set("_version", "0.5.0");
        f.set("process_type", "renderer");
        f.set("upload_file_minidump", new Blob([Buffer.from("MDMP fake dump")]), "dump.dmp");
        return f;
      };
      const plain = await fetch(`${url}/v1/crash`, { method: "POST", body: form() });
      assert.equal(plain.status, 200);
      const id = await plain.text();
      assert.ok(fs.existsSync(path.join(dir, `${id}.dmp`)));

      const encoded = new Request("http://x/", { method: "POST", body: form() });
      const raw = Buffer.from(await encoded.arrayBuffer());
      const gz = await fetch(`${url}/v1/crash`, {
        method: "POST",
        headers: { "Content-Type": encoded.headers.get("content-type")!, "Content-Encoding": "gzip" },
        body: gzipSync(raw),
      });
      assert.equal(gz.status, 200);
      assert.equal((await fetch(`${url}/v1/crash`, { method: "POST", body: new FormData() })).status, 400);

      const js = await post(`${url}/v1/errors`, { message: "boom", stack: "Error: boom\n  at x", source: "renderer", version: "0.5.0", platform: "win32" });
      assert.equal(js.status, 200);
      assert.equal((await post(`${url}/v1/errors`, { message: "x", source: "elsewhere" })).status, 400);

      const reports = app.services.crashes!.list();
      assert.equal(reports.length, 3);
      assert.deepEqual(reports.map((r) => r.kind).sort(), ["javascript", "native", "native"]);
      assert.equal(reports.find((r) => r.kind === "native")!.version, "0.5.0");
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
