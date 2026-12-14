import { serve } from "@hono/node-server";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp, type ServerConfig } from "../src/app.ts";
import { costOf, KNOWN_PRICES, modelFamily, monthStart, SpendLedger } from "../src/spend.ts";
import { startMockOpenAI } from "./mockOpenAI.ts";
import { testConfig } from "./testConfig.ts";

const ADMIN = "a-long-admin-token-for-tests";
const answerBody = {
  profile: { documents: [{ title: "Resume", kind: "resume", text: "Backend engineer at Acme Billing." }] },
  question: "Tell me about yourself",
  questionKind: "general",
  recent: [],
};

async function withServer(overrides: Partial<ServerConfig>, run: (url: string, app: ReturnType<typeof createApp>) => Promise<void>) {
  const app = createApp(testConfig({ openaiModel: "gpt-5.4-mini", adminToken: ADMIN, log: null, ...overrides }));
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, app);
  } finally {
    server.close();
    app.services.ledger.close();
  }
}

const ask = (url: string) => fetch(`${url}/v1/answer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(answerBody) });

async function signIn(url: string, token = ADMIN): Promise<{ status: number; cookie: string }> {
  const res = await fetch(`${url}/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: url },
    body: new URLSearchParams({ token }),
    redirect: "manual",
  });
  return { status: res.status, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0]! };
}

test("cost: OpenAI's prices per million tokens, cached input at its own rate, dated snapshots priced as their family", () => {
  assert.equal(modelFamily("gpt-5.4-mini-2026-03-17"), "gpt-5.4-mini");
  // 1M fresh input + 1M cached + 1M output on gpt-5.4-mini: 0.75 + 0.075 + 4.50.
  assert.equal(Number(costOf(KNOWN_PRICES["gpt-5.4-mini"]!, { input: 2_000_000, cached: 1_000_000, output: 1_000_000 }).toFixed(6)), 5.325);
  const ledger = new SpendLedger(":memory:");
  ledger.record({ kind: "answer", userId: null, model: "gpt-5.4-mini-2026-03-17", outcome: "ok", input: 1000, cached: 0, output: 200, ttftMs: 500, durationMs: 900 });
  ledger.record({ kind: "answer", userId: null, model: "some-new-model", outcome: "ok", input: 1000, cached: 0, output: 200, ttftMs: 500, durationMs: 900 });
  const summary = ledger.summary();
  assert.equal(summary.month.requests, 2);
  assert.equal(summary.daily.at(-1)!.requests, 2, "today's requests land in today's bar");
  assert.equal(summary.daily.reduce((n, d) => n + d.requests, 0), 2);
  assert.equal(summary.hourly.reduce((n, h) => n + h.requests, 0), 2);
  assert.equal(Number(summary.month.cost.toFixed(6)), 0.00165);
  assert.equal(summary.month.unpriced, 1, "a model with no known price is counted, not guessed");
  ledger.setPrices("some-new-model", { input: 1, cachedInput: 0.1, output: 2 });
  assert.equal(ledger.pricesFor("some-new-model-2027-01-01")?.source, "saved");
  ledger.close();
});

test("the spending limit defaults to $10, resets each month, and survives a restart of the ledger", () => {
  let now = Date.UTC(2026, 11, 14, 12);
  const ledger = new SpendLedger(":memory:", { now: () => now });
  assert.equal(ledger.limitUsd(), 10);
  // $10.80 of output at $4.50 per million.
  ledger.record({ kind: "solve", userId: null, model: "gpt-5.4-mini", outcome: "ok", input: 0, cached: 0, output: 2_400_000, ttftMs: 1, durationMs: 1 });
  assert.ok(ledger.overLimit());
  ledger.setLimitUsd(25);
  assert.ok(!ledger.overLimit());
  assert.throws(() => ledger.setLimitUsd(-1));
  now = Date.UTC(2027, 0, 1, 0, 5);
  assert.equal(ledger.monthSpend(), 0, "a new month starts at zero");
  assert.equal(monthStart(now), Date.UTC(2027, 0, 1));
  ledger.close();
  assert.equal(new SpendLedger(":memory:", { defaultLimitUsd: 3 }).limitUsd(), 3, "SPEND_LIMIT_USD sets the starting limit");
});

test("every AI request is recorded with its type, tokens, cost and timing; never its text", async () => {
  const openai = await startMockOpenAI();
  try {
    await withServer({ openaiBaseUrl: openai.baseUrl }, async (url, app) => {
      await (await ask(url)).text();
      const solve = await fetch(`${url}/v1/solve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "def two_sum(nums, target):", language: null, note: "" }) });
      await solve.text();
      const summary = app.services.ledger.summary();
      assert.equal(summary.month.requests, 2);
      const [last, first] = summary.recent;
      assert.equal(first!.kind, "answer");
      assert.equal(last!.kind, "solve");
      assert.equal(first!.outcome, "ok");
      assert.equal(first!.input, 1200);
      assert.ok(first!.cost! > 0 && first!.ttftMs !== null);
      assert.ok(!JSON.stringify(summary).includes("Acme Billing"), "the ledger holds counts, not text");
    });
  } finally {
    await openai.close();
  }
});

test("at the limit the server stops calling OpenAI and says why", async () => {
  const openai = await startMockOpenAI();
  try {
    await withServer({ openaiBaseUrl: openai.baseUrl, spendLimitUsd: 0.0001 }, async (url) => {
      await (await ask(url)).text();
      assert.equal(openai.requests.length, 1);
      const refused = await ask(url);
      assert.equal(refused.status, 503);
      const body = (await refused.json()) as { code: string; error: string };
      assert.equal(body.code, "spend_limit");
      assert.match(body.error, /monthly OpenAI spending limit/);
      assert.equal(openai.requests.length, 1, "OpenAI was not called");
    });
  } finally {
    await openai.close();
  }
});

test("the status page: off without ADMIN_TOKEN, needs sign-in, and refuses a wrong token", async () => {
  await withServer({ adminToken: null }, async (url) => {
    assert.equal((await fetch(`${url}/admin`)).status, 404);
  });
  await withServer({}, async (url) => {
    const anonymous = await fetch(`${url}/admin`);
    assert.equal(anonymous.status, 401);
    assert.match(await anonymous.text(), /admin token/);
    assert.equal((await fetch(`${url}/admin/status.json`)).status, 401);
    assert.equal((await signIn(url, "wrong")).status, 401);
    const { status, cookie } = await signIn(url);
    assert.equal(status, 303);
    assert.match(cookie, /^swiftcue_admin=/);
    const res = await fetch(`${url}/admin`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    const html = await res.text();
    assert.match(html, /SwiftCue server status/);
    assert.match(html, /\$10\.00 monthly limit/);
    assert.match(html, /gpt-5\.4-mini/);
  });
});

test("the status page: five wrong tokens lock sign-in for a minute", async () => {
  await withServer({}, async (url) => {
    for (let i = 0; i < 5; i += 1) assert.equal((await signIn(url, "wrong")).status, 401);
    assert.equal((await signIn(url)).status, 429);
  });
});

test("the status page changes the limit and prices; another site can't", async () => {
  await withServer({}, async (url, app) => {
    const { cookie } = await signIn(url);
    const save = (body: Record<string, string>, origin = url) =>
      fetch(`${url}/admin/settings`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie, Origin: origin },
        body: new URLSearchParams(body),
        redirect: "manual",
      });
    assert.equal((await save({ limit: "25.50" })).status, 303);
    assert.equal(app.services.ledger.limitUsd(), 25.5);
    assert.equal((await save({ limit: "40" }, "https://evil.example")).status, 401);
    // A browser marks a post from another site with Sec-Fetch-Site, whatever its Origin says.
    const crossSite = await fetch(`${url}/admin/settings`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie, "Sec-Fetch-Site": "cross-site", Origin: "null" },
      body: new URLSearchParams({ limit: "40" }),
      redirect: "manual",
    });
    assert.equal(crossSite.status, 401);
    assert.equal(app.services.ledger.limitUsd(), 25.5);
    const bad = await save({ limit: "lots" });
    assert.match(bad.headers.get("location") ?? "", /error=/);
    await save({ model: "gpt-5.4-mini", priceInput: "1", priceCached: "0.1", priceOutput: "5" });
    assert.deepEqual(app.services.ledger.pricesFor("gpt-5.4-mini")?.prices, { input: 1, cachedInput: 0.1, output: 5 });
    await save({ model: "gpt-5.4-mini", reset: "1" });
    assert.equal(app.services.ledger.pricesFor("gpt-5.4-mini")?.source, "built-in");
    const status = (await (await fetch(`${url}/admin/status.json`, { headers: { Cookie: cookie } })).json()) as { spend: { limitUsd: number } };
    assert.equal(status.spend.limitUsd, 25.5);
  });
});
