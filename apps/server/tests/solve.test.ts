import { serve } from "@hono/node-server";
import { buildSolveText, SOLVE_RULES, type AnswerEvent, type SolveRequest } from "@swiftcue/shared";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createApp, type ServerConfig } from "../src/app.ts";
import { startMockAnthropic } from "./mockAnthropic.ts";

// A real 1x1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const solve = (overrides: Partial<SolveRequest> = {}): SolveRequest => ({
  model: "claude-opus-5-5",
  image: { mediaType: "image/png", data: PNG },
  language: "Python",
  note: "Only part 2",
  ...overrides,
});

function config(overrides: Partial<ServerConfig>): ServerConfig {
  return {
    deepgramApiKey: null,
    deepgramApiUrl: "",
    deepgramListenUrl: "",
    anthropicApiKey: "sk-test",
    anthropicBaseUrl: null,
    clientKey: null,
    allowedOrigins: ["app://swiftcue"],
    rateLimitPerMinute: 30,
    answerRateLimitPerMinute: 60,
    tokenTtlSeconds: 30,
    fetch: globalThis.fetch,
    ...overrides,
  };
}

async function withServer(overrides: Partial<ServerConfig>, run: (url: string) => Promise<void>) {
  const server = serve({ fetch: createApp(config(overrides)).fetch, hostname: "127.0.0.1", port: 0 });
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.close();
  }
}

const post = (url: string, body: unknown) =>
  fetch(`${url}/v1/solve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

async function readEvents(res: Response): Promise<AnswerEvent[]> {
  return (await res.text())
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)) as AnswerEvent);
}

test("a screenshot is solved through the SDK: image block, adaptive thinking, medium effort, fallback", async () => {
  const anthropic = await startMockAnthropic({ thinkingMs: 40 });
  try {
    await withServer({ anthropicBaseUrl: anthropic.url }, async (url) => {
      const res = await post(url, solve());
      assert.equal(res.status, 200);
      const events = await readEvents(res);
      assert.deepEqual(events.slice(0, 2), [{ type: "start", model: "claude-opus-5-5" }, { type: "thinking" }]);
      const text = events.filter((e) => e.type === "delta").map((e) => (e as { text: string }).text).join("");
      assert.match(text, /## Code\n```python\ndef two_sum/);
      assert.equal(events.at(-1)?.type, "done");
    });
    const body = anthropic.requests[0]!.body;
    assert.deepEqual(body.thinking, { type: "adaptive" });
    assert.deepEqual(body.output_config, { effort: "medium" });
    assert.equal(body.fallbacks, "default");
    assert.equal(body.system, SOLVE_RULES);
    const content = (body.messages as Array<{ content: Array<Record<string, unknown>> }>)[0]!.content;
    assert.deepEqual(content[0], { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } });
    assert.deepEqual(content[1], { type: "text", text: buildSolveText(solve()) });
    assert.match(String(content[1]!.text), /Write the code in Python\.[\s\S]*<candidate_note>\nOnly part 2\n<\/candidate_note>/);
  } finally {
    await anthropic.close();
  }
});

test("without a language, the model is told to match the screenshot", () => {
  assert.match(buildSolveText({ language: null, note: "" }), /Choose the code language as the rules describe/);
  assert.doesNotMatch(buildSolveText({ language: null, note: " " }), /candidate_note/);
});

test("bad screenshots are rejected before calling Claude", async () => {
  const anthropic = await startMockAnthropic();
  try {
    await withServer({ anthropicBaseUrl: anthropic.url }, async (url) => {
      assert.equal((await post(url, solve({ model: "gpt-x" }))).status, 400);
      assert.equal((await post(url, { ...solve(), image: { mediaType: "image/gif", data: PNG } })).status, 400);
      assert.equal((await post(url, solve({ image: { mediaType: "image/png", data: "not base64!" } }))).status, 400);
      assert.equal((await post(url, solve({ note: "x".repeat(501) }))).status, 400);
      const big = await post(url, solve({ image: { mediaType: "image/png", data: "A".repeat(9 * 1024 * 1024) } }));
      assert.equal(big.status, 400);
      assert.match((await big.json()).error, /too large/);
    });
    await withServer({ anthropicApiKey: null }, async (url) => {
      assert.equal((await post(url, solve())).status, 503);
    });
    assert.equal(anthropic.requests.length, 0);
  } finally {
    await anthropic.close();
  }
});
