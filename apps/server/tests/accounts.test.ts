import { serve } from "@hono/node-server";
import { CREDIT_PACK, PLANS, type AccountInfo, type AnswerRequest, type AuthResponse } from "@swiftcue/shared";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import Stripe from "stripe";
import { createApp, type ServerConfig } from "../src/app.ts";
import { startMockAnthropic } from "./mockAnthropic.ts";
import { startMockStripe } from "./mockStripe.ts";

const WEBHOOK_SECRET = "whsec_test_secret";

function config(overrides: Partial<ServerConfig>): ServerConfig {
  return {
    deepgramApiKey: "dg-key",
    deepgramApiUrl: "",
    deepgramListenUrl: "wss://example.test/v1/listen",
    anthropicApiKey: "sk-test",
    anthropicBaseUrl: null,
    clientKey: null,
    allowedOrigins: ["app://swiftcue"],
    rateLimitPerMinute: 1000,
    answerRateLimitPerMinute: 1000,
    tokenTtlSeconds: 30,
    fetch: async () => new Response(JSON.stringify({ access_token: "jwt", expires_in: 30 }), { status: 200 }),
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

const post = (url: string, body: unknown, token = "") =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

async function signUp(url: string, email = "jordan@example.com", password = "correct horse") {
  const res = await post(`${url}/v1/auth/signup`, { email, password });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as AuthResponse;
}

const account = async (url: string, token: string) =>
  (await (await fetch(`${url}/v1/account`, { headers: { Authorization: `Bearer ${token}` } })).json()) as AccountInfo;

const answerRequest = (): AnswerRequest => ({
  model: "claude-haiku-5-5",
  profile: { documents: [], stories: [], answers: [], doNotClaim: [] },
  question: "Why this role?",
  questionKind: "general",
  recent: [],
  matchedStory: null,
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
    assert.deepEqual(info.allowance, PLANS.free.monthly);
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

test("with accounts on, cloud features need a signed-in user", async () => {
  await withServer({}, async (url) => {
    for (const route of ["/v1/stt/token", "/v1/answer", "/v1/solve", "/v1/report", "/v1/stt/usage"]) {
      const res = await post(`${url}${route}`, {});
      assert.equal(res.status, 401, route);
      assert.match((await res.json()).error, /Sign in/);
    }
    const { token } = await signUp(url);
    const res = await post(`${url}/v1/stt/token`, {}, token);
    assert.equal(res.status, 200);
  });
});

// ---------- Metering ----------

test("answers count once their first words arrive, then credits take over, then a clear 402", async () => {
  const anthropic = await startMockAnthropic({ firstTokenMs: 10 });
  try {
    await withServer({ anthropicBaseUrl: anthropic.url }, async (url, app) => {
      const { token } = await signUp(url);
      const accounts = app.services.accounts!;
      const id = accounts.userForToken(token)!.id;

      await (await post(`${url}/v1/answer`, answerRequest(), token)).text();
      assert.equal((await account(url, token)).used.answer, 1);

      // Use up the monthly allowance.
      accounts.record(id, "answer", PLANS.free.monthly.answer - 1);
      const blocked = await post(`${url}/v1/answer`, answerRequest(), token);
      assert.equal(blocked.status, 402);
      const body = await blocked.json();
      assert.equal(body.code, "limit_reached");
      assert.match(body.error, /Upgrade to Pro or buy credits/);
      assert.equal(anthropic.requests.length, 1, "Claude was not called");

      accounts.addCredits(id, 2);
      await (await post(`${url}/v1/answer`, answerRequest(), token)).text();
      const after = await account(url, token);
      assert.equal(after.credits, 1, "one credit per answer beyond the allowance");
      assert.equal(after.used.answer, PLANS.free.monthly.answer + 1);
    });
  } finally {
    await anthropic.close();
  }
});

test("an answer cancelled before its first words is not counted", async () => {
  const anthropic = await startMockAnthropic({ firstTokenMs: 400 });
  try {
    await withServer({ anthropicBaseUrl: anthropic.url }, async (url) => {
      const { token } = await signUp(url);
      const controller = new AbortController();
      const res = await fetch(`${url}/v1/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(answerRequest()),
        signal: controller.signal,
      });
      await res.body!.getReader().read();
      controller.abort();
      for (let i = 0; i < 50 && !anthropic.requests[0]?.aborted; i += 1) await new Promise((r) => setTimeout(r, 20));
      assert.equal(anthropic.requests[0]!.aborted, true);
      assert.equal((await account(url, token)).used.answer, 0);
    });
  } finally {
    await anthropic.close();
  }
});

test("requests started together can't spend past the limit, and a cancelled one frees its place", async () => {
  const anthropic = await startMockAnthropic({ firstTokenMs: 300 });
  try {
    await withServer({ anthropicBaseUrl: anthropic.url }, async (url, app) => {
      const { token } = await signUp(url);
      const accounts = app.services.accounts!;
      const id = accounts.userForToken(token)!.id;
      accounts.record(id, "answer", PLANS.free.monthly.answer - 1);

      // One answer left; three asked for at once.
      const responses = await Promise.all([1, 2, 3].map(() => post(`${url}/v1/answer`, answerRequest(), token)));
      await Promise.all(responses.map((res) => res.text()));
      assert.deepEqual(responses.map((res) => res.status).sort(), [200, 402, 402]);
      assert.equal(anthropic.requests.length, 1, "only one reached Claude");
      assert.equal((await account(url, token)).used.answer, PLANS.free.monthly.answer, "counted once, not three times");

      // With one left again: a request cancelled before its first words gives its place back.
      accounts.addCredits(id, 1);
      const controller = new AbortController();
      const cancelled = await fetch(`${url}/v1/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(answerRequest()),
        signal: controller.signal,
      });
      await cancelled.body!.getReader().read();
      assert.equal((await post(`${url}/v1/answer`, answerRequest(), token)).status, 402, "its place is held while it runs");
      controller.abort();
      for (let i = 0; i < 50 && !anthropic.requests[1]?.aborted; i += 1) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 50));
      const next = await post(`${url}/v1/answer`, answerRequest(), token);
      assert.equal(next.status, 200, "freed once the cancelled request ended");
      await next.text();
      assert.equal((await account(url, token)).credits, 0, "the request that answered used the credit");
    });
  } finally {
    await anthropic.close();
  }
});

test("Free runs on its plan's model whatever the app asks for; Pro gets the model it asks for", async () => {
  const anthropic = await startMockAnthropic({ firstTokenMs: 10 });
  try {
    await withServer({ anthropicBaseUrl: anthropic.url }, async (url, app) => {
      const { token } = await signUp(url);
      const opus = { ...answerRequest(), model: "claude-opus-5-5" };
      const free = await (await post(`${url}/v1/answer`, opus, token)).text();
      assert.equal(anthropic.requests[0]!.body.model, PLANS.free.models[0]);
      assert.match(free, new RegExp(`"type":"start","model":"${PLANS.free.models[0]}"`), "the app is told which model ran");

      app.services.accounts!.setSubscription(app.services.accounts!.userForToken(token)!.id, "cus_test", "active");
      await (await post(`${url}/v1/answer`, opus, token)).text();
      assert.equal(anthropic.requests[1]!.body.model, "claude-opus-5-5");
    });
  } finally {
    await anthropic.close();
  }
});

test("transcription is metered from the app's reports, capped per report, and stops at the limit", async () => {
  await withServer({}, async (url, app) => {
    const { token } = await signUp(url);
    const id = app.services.accounts!.userForToken(token)!.id;
    const first = await post(`${url}/v1/stt/usage`, { seconds: 60 }, token);
    assert.equal((await first.json()).remainingSeconds, PLANS.free.monthly.sttSeconds - 60);
    await post(`${url}/v1/stt/usage`, { seconds: 100_000 }, token);
    assert.equal((await account(url, token)).used.sttSeconds, 60 + 75, "one report can't claim more than 75 s");
    await post(`${url}/v1/stt/usage`, { seconds: -50 }, token);
    assert.equal((await account(url, token)).used.sttSeconds, 135, "negative reports are ignored");

    app.services.accounts!.record(id, "sttSeconds", PLANS.free.monthly.sttSeconds);
    const done = await post(`${url}/v1/stt/usage`, { seconds: 30 }, token);
    assert.equal(done.status, 402);
    assert.equal((await post(`${url}/v1/stt/token`, {}, token)).status, 402, "no new connections either");
    app.services.accounts!.addCredits(id, 10);
    assert.equal((await post(`${url}/v1/stt/token`, {}, token)).status, 200, "credits buy more minutes");
  });
});

test("allowances reset each calendar month", async () => {
  let now = Date.UTC(2026, 10, 30, 23, 0);
  await withServer({ now: () => now }, async (url, app) => {
    const { token } = await signUp(url);
    const id = app.services.accounts!.userForToken(token)!.id;
    app.services.accounts!.record(id, "solve", 5);
    assert.equal((await account(url, token)).period, "2026-11");
    assert.equal((await account(url, token)).used.solve, 5);
    now = Date.UTC(2026, 11, 1, 0, 30);
    const december = await account(url, token);
    assert.equal(december.period, "2026-12");
    assert.equal(december.used.solve, 0);
  });
});

// ---------- Billing ----------

test("checkout and the portal go through Stripe; webhooks change plans and credits once", async () => {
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

      await post(`${url}/v1/billing/checkout`, { product: "credits" }, token);
      assert.equal(stripeApi.calls[1]!.form.mode, "payment");
      assert.equal(stripeApi.calls[1]!.form["metadata[credits]"], String(CREDIT_PACK.credits));
      assert.equal((await post(`${url}/v1/billing/checkout`, { product: "gold" }, token)).status, 400);
      assert.equal((await post(`${url}/v1/billing/portal`, {}, token)).status, 400, "no customer yet");

      // A forged webhook is rejected.
      const forged = await webhook(url, { id: "evt_x", type: "checkout.session.completed", data: { object: {} } }, "whsec_wrong");
      assert.equal(forged.status, 400);

      // Credits paid: added once, even if Stripe sends the event twice.
      const paid = {
        id: "evt_credits",
        object: "event",
        type: "checkout.session.completed",
        data: { object: { object: "checkout.session", mode: "payment", payment_status: "paid", client_reference_id: userId, customer: "cus_123", metadata: { kind: "credits", credits: "300" } } },
      };
      assert.equal((await webhook(url, paid)).status, 200);
      await webhook(url, paid);
      assert.equal((await account(url, token)).credits, 300);

      // Subscription: Pro, then cancelled back to Free.
      await webhook(url, {
        id: "evt_sub",
        object: "event",
        type: "checkout.session.completed",
        data: { object: { object: "checkout.session", mode: "subscription", client_reference_id: userId, customer: "cus_123", subscription: "sub_1", metadata: { kind: "pro" } } },
      });
      const proAccount = await account(url, token);
      assert.equal(proAccount.plan, "pro");
      assert.deepEqual(proAccount.allowance, PLANS.pro.monthly);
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
      assert.equal(cancelled.credits, 300, "credits stay");

      const done = await fetch(`${url}/billing/done`);
      assert.match(await done.text(), /Go back to SwiftCue/);
    });
  } finally {
    await stripeApi.close();
  }
});

test("without accounts the server works as before; billing needs accounts", async () => {
  await withServer({ accountsDb: null }, async (url) => {
    const health = await (await fetch(`${url}/health`)).json();
    assert.equal(health.accounts, false);
    assert.equal((await post(`${url}/v1/stt/token`, {})).status, 200);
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
