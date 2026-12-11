import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { configFromEnv, createApp, type ServerConfig } from "../src/app.ts";

function config(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    deepgramApiKey: "dg-key",
    deepgramApiUrl: "https://dg.test",
    deepgramListenUrl: "wss://dg.test/v1/listen",
    anthropicApiKey: null,
    anthropicBaseUrl: null,
    answerRateLimitPerMinute: 60,
    clientKey: null,
    allowedOrigins: ["app://swiftcue"],
    rateLimitPerMinute: 30,
    tokenTtlSeconds: 30,
    fetch: async () => Response.json({ access_token: "jwt-123", expires_in: 30 }),
    ...overrides,
  };
}

const post = (app: ReturnType<typeof createApp>, headers: Record<string, string> = {}) =>
  app.request("/v1/stt/token", { method: "POST", headers });

test("health reports whether cloud speech is configured", async () => {
  const on = await (await createApp(config()).request("/health")).json();
  const off = await (await createApp(config({ deepgramApiKey: null })).request("/health")).json();
  assert.equal(on.stt, true);
  assert.equal(off.stt, false);
});

test("health reports the version in the server's package.json", async () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  const health = await (await createApp(config()).request("/health")).json();
  assert.equal(health.version, pkg.version);
});

test("token endpoint calls the grant API with the server key and returns a short-lived token", async () => {
  let seen: { url: string; init?: RequestInit } | null = null;
  const app = createApp(
    config({
      fetch: async (url, init) => {
        seen = { url: String(url), init };
        return Response.json({ access_token: "jwt-123", expires_in: 30 });
      },
    }),
  );
  const res = await post(app);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { token: "jwt-123", expiresIn: 30, listenUrl: "wss://dg.test/v1/listen" });
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(seen!.url, "https://dg.test/v1/auth/grant");
  assert.equal((seen!.init!.headers as Record<string, string>).Authorization, "Token dg-key");
  assert.deepEqual(JSON.parse(String(seen!.init!.body)), { ttl_seconds: 30 });
});

test("the API key never appears in a response", async () => {
  const body = await (await post(createApp(config()))).text();
  assert.equal(body.includes("dg-key"), false);
});

test("not configured, upstream failure, and client key are reported as errors", async () => {
  assert.equal((await post(createApp(config({ deepgramApiKey: null })))).status, 503);
  assert.equal((await post(createApp(config({ fetch: async () => new Response("no", { status: 401 }) })))).status, 502);
  assert.equal((await post(createApp(config({ fetch: async () => { throw new Error("down"); } })))).status, 502);
  const locked = createApp(config({ clientKey: "secret" }));
  assert.equal((await post(locked)).status, 401);
  assert.equal((await post(locked, { Authorization: "Bearer secret" })).status, 200);
});

test("token requests are rate limited", async () => {
  const app = createApp(config({ rateLimitPerMinute: 2 }));
  assert.equal((await post(app)).status, 200);
  assert.equal((await post(app)).status, 200);
  assert.equal((await post(app)).status, 429);
});

test("behind a trusted proxy, each client gets its own limit, and forged addresses don't help", async () => {
  const app = createApp(config({ rateLimitPerMinute: 2, trustProxyHops: 1 }));
  const from = (forwarded: string) => post(app, { "X-Forwarded-For": forwarded });
  assert.equal((await from("203.0.113.1")).status, 200);
  assert.equal((await from("203.0.113.1")).status, 200);
  assert.equal((await from("203.0.113.1")).status, 429);
  assert.equal((await from("203.0.113.2")).status, 200, "another user behind the same proxy is not blocked");
  // The client put a fake address first; the proxy appended the real one.
  assert.equal((await from("198.51.100.9, 203.0.113.1")).status, 429, "only the proxy's entry counts");
});

test("without a trusted proxy, X-Forwarded-For is ignored", async () => {
  const app = createApp(config({ rateLimitPerMinute: 2 }));
  assert.equal((await post(app, { "X-Forwarded-For": "203.0.113.1" })).status, 200);
  assert.equal((await post(app, { "X-Forwarded-For": "203.0.113.2" })).status, 200);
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
