import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { configFromEnv, createApp, type ServerConfig } from "../src/app.ts";

function config(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    openaiApiKey: null,
    openaiBaseUrl: null,
    openaiModel: "gpt-test",
    openaiEffort: "low",
    openaiDeepEffort: "medium",
    answerRateLimitPerMinute: 60,
    clientKey: null,
    allowedOrigins: ["app://swiftcue"],
    ...overrides,
  };
}

/**
 * An AI request on a server with no OpenAI key: 503 means it got past the caller and rate checks,
 * 429 that it was rate limited, 401 that it lacked the client key. OpenAI is never called.
 */
const post = (app: ReturnType<typeof createApp>, headers: Record<string, string> = {}) =>
  app.request("/v1/answer", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: "{}" });

test("health reports the AI, the model and the version, and no speech-to-text (it runs on the device)", async () => {
  const on = await (await createApp(config({ openaiApiKey: "sk-key" })).request("/health")).json();
  const off = await (await createApp(config()).request("/health")).json();
  assert.equal(on.ai, true);
  assert.equal(off.ai, false);
  assert.equal(on.model, "gpt-test");
  assert.equal("stt" in on, false);
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(on.version, pkg.version);
});

test("the speech token routes are gone, and the API key never appears in a response", async () => {
  const app = createApp(config({ openaiApiKey: "sk-secret-key" }));
  assert.equal((await app.request("/v1/stt/token", { method: "POST" })).status, 404);
  assert.equal((await app.request("/v1/stt/usage", { method: "POST" })).status, 404);
  for (const path of ["/health", "/v1/answer"]) {
    const body = await (await app.request(path, path === "/health" ? {} : { method: "POST", body: "{}" })).text();
    assert.equal(body.includes("sk-secret-key"), false);
  }
});

test("not configured and the client key are reported as errors", async () => {
  assert.equal((await post(createApp(config()))).status, 503);
  const locked = createApp(config({ clientKey: "secret" }));
  assert.equal((await post(locked)).status, 401);
  assert.equal((await post(locked, { Authorization: "Bearer secret" })).status, 503);
});

test("AI requests are rate limited", async () => {
  const app = createApp(config({ answerRateLimitPerMinute: 2 }));
  assert.equal((await post(app)).status, 503);
  assert.equal((await post(app)).status, 503);
  assert.equal((await post(app)).status, 429);
});

test("behind a trusted proxy, each client gets its own limit, and forged addresses don't help", async () => {
  const app = createApp(config({ answerRateLimitPerMinute: 2, trustProxyHops: 1 }));
  const from = (forwarded: string) => post(app, { "X-Forwarded-For": forwarded });
  assert.equal((await from("203.0.113.1")).status, 503);
  assert.equal((await from("203.0.113.1")).status, 503);
  assert.equal((await from("203.0.113.1")).status, 429);
  assert.equal((await from("203.0.113.2")).status, 503, "another user behind the same proxy is not blocked");
  // The client put a fake address first; the proxy appended the real one.
  assert.equal((await from("198.51.100.9, 203.0.113.1")).status, 429, "only the proxy's entry counts");
});

test("without a trusted proxy, X-Forwarded-For is ignored", async () => {
  const app = createApp(config({ answerRateLimitPerMinute: 2 }));
  assert.equal((await post(app, { "X-Forwarded-For": "203.0.113.1" })).status, 503);
  assert.equal((await post(app, { "X-Forwarded-For": "203.0.113.2" })).status, 503);
  assert.equal((await post(app, { "X-Forwarded-For": "203.0.113.3" })).status, 429);
});

test("TRUST_PROXY is read as a count of proxies", () => {
  assert.equal(configFromEnv({}).trustProxyHops, 0);
  assert.equal(configFromEnv({ TRUST_PROXY: "1" }).trustProxyHops, 1);
  assert.equal(configFromEnv({ TRUST_PROXY: "nonsense" }).trustProxyHops, 0);
  assert.equal(configFromEnv({ TRUST_PROXY: "-3" }).trustProxyHops, 0);
});

test("CORS allows only listed origins", async () => {
  const app = createApp(config());
  const ok = await app.request("/health", { headers: { Origin: "app://swiftcue" } });
  const bad = await app.request("/health", { headers: { Origin: "https://evil.example" } });
  assert.equal(ok.headers.get("Access-Control-Allow-Origin"), "app://swiftcue");
  assert.equal(bad.headers.get("Access-Control-Allow-Origin"), null);
});
