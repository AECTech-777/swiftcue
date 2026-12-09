import { builtInServerUrl, isLocalServer, LEGACY_SERVER_URL, normalizeServerUrl, resolveServerUrl, type HealthResponse } from "@swiftcue/shared";
import assert from "node:assert/strict";
import test from "node:test";
import { describeServer } from "../src/account/ServerStatus.tsx";
import { readSettings } from "../src/settings/model.ts";

const BUILT_IN = "http://203.0.113.10:8787";

test("the built-in server replaces the old default, but never a server the user chose", () => {
  // A fresh install, and settings saved by older versions (which always stored the default).
  assert.deepEqual(resolveServerUrl(null, BUILT_IN), { serverUrl: BUILT_IN, custom: false });
  assert.deepEqual(resolveServerUrl({ serverUrl: LEGACY_SERVER_URL }, BUILT_IN), { serverUrl: BUILT_IN, custom: false });
  // An address someone typed in an older version is kept.
  assert.deepEqual(resolveServerUrl({ serverUrl: "https://cue.example.com/" }, BUILT_IN), { serverUrl: "https://cue.example.com", custom: true });
  // From this version on, the flag decides; localhost can be a deliberate choice.
  assert.deepEqual(resolveServerUrl({ serverUrl: LEGACY_SERVER_URL, serverUrlCustom: true }, BUILT_IN), { serverUrl: LEGACY_SERVER_URL, custom: true });
  assert.deepEqual(resolveServerUrl({ serverUrl: "https://old.example.com", serverUrlCustom: false }, BUILT_IN), { serverUrl: BUILT_IN, custom: false });
  // Junk falls back to the built-in server.
  assert.deepEqual(resolveServerUrl({ serverUrl: "ftp://nope", serverUrlCustom: true }, BUILT_IN), { serverUrl: BUILT_IN, custom: false });

  const settings = readSettings({ mode: "cloud", serverUrl: LEGACY_SERVER_URL }, BUILT_IN);
  assert.equal(settings.serverUrl, BUILT_IN);
  assert.equal(settings.serverUrlCustom, false);
});

test("server addresses are checked and tidied", () => {
  assert.equal(normalizeServerUrl(" https://cue.example.com:8443/ "), "https://cue.example.com:8443");
  assert.equal(normalizeServerUrl("http://203.0.113.10:8787"), "http://203.0.113.10:8787");
  for (const bad of ["", "cue.example.com", "ftp://x", "https://a b.com", "https://x.com/?q=1", 42, null]) assert.equal(normalizeServerUrl(bad), null);
  assert.equal(builtInServerUrl(undefined), LEGACY_SERVER_URL);
  assert.equal(builtInServerUrl("https://cue.example.com/"), "https://cue.example.com");
  assert.ok(isLocalServer("http://localhost:8787") && isLocalServer("http://127.0.0.1:9000"));
  assert.ok(!isLocalServer("http://203.0.113.10:8787") && !isLocalServer("https://localhost.example.com"));
});

test("the status line says what works, and what the user can do", () => {
  const health: HealthResponse = { ok: true, version: "0.5.1", stt: true, ai: true, accounts: false, billing: false };
  const on = (h: HealthResponse = health) => ({ state: "online" as const, health: h, checkedAt: 1 });
  const opts = { aiEnabled: true, signInNeeded: false };

  assert.equal(describeServer({ state: "off" }, opts), null);
  assert.equal(describeServer({ state: "checking" }, opts)?.tone, "checking");
  assert.deepEqual(describeServer({ state: "offline", checkedAt: 1, failures: 2 }, opts), {
    tone: "error",
    title: "Server offline",
    detail: "Can't reach the SwiftCue server. Retrying…",
  });
  assert.deepEqual(describeServer(on(), opts), { tone: "ok", title: "Server online", detail: "Transcription and AI answers are ready." });
  assert.match(describeServer(on({ ...health, ai: false }), opts)!.detail, /AI answers are off/);
  // AI off in the app: the server's missing Claude key doesn't matter.
  assert.equal(describeServer(on({ ...health, ai: false }), { aiEnabled: false, signInNeeded: false })!.tone, "ok");
  assert.match(describeServer(on({ ...health, stt: false }), opts)!.detail, /Transcription is off/);
  assert.deepEqual(describeServer(on(), { aiEnabled: true, signInNeeded: true }), { tone: "warn", title: "Server online", detail: "Sign in under Settings → Account." });
});
