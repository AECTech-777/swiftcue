import { serve } from "@hono/node-server";
import {
  acceleratorFromKey,
  DEFAULT_SHORTCUTS,
  isValidAccelerator,
  readShortcuts,
  SOLVE_RULES,
  type SolveRequest,
} from "@swiftcue/shared";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { configFromEnv, createApp } from "../../../apps/server/src/app.ts";
import { startMockAnthropic } from "../../../apps/server/tests/mockAnthropic.ts";
import { CloudAnswers, OllamaAnswers, type AnswerHandlers, type AnswerProvider } from "../src/answer/providers.ts";
import { readSettings } from "../src/settings/model.ts";
import { SolveController, type SolveState } from "../src/solve/controller.ts";
import type { PreparedImage } from "../src/solve/image.ts";
import { startMockOllama } from "./mockOllama.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const image: PreparedImage = { mediaType: "image/png", data: PNG, width: 1, height: 1, url: `data:image/png;base64,${PNG}` };
const solveRequest = (overrides: Partial<SolveRequest> = {}): SolveRequest => ({
  model: "claude-opus-5-5",
  image: { mediaType: "image/png", data: PNG },
  language: null,
  note: "",
  ...overrides,
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// ---------- Controller ----------

class FakeSolver implements AnswerProvider {
  readonly kind = "cloud";
  calls: Array<{ request: SolveRequest; handlers: AnswerHandlers; signal: AbortSignal; finish: () => void; fail: (e: Error) => void }> = [];
  stream(): Promise<void> {
    return Promise.reject(new Error("not used"));
  }
  report(): Promise<void> {
    return Promise.reject(new Error("not used"));
  }
  solve(request: SolveRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => this.calls.push({ request, handlers, signal, finish: resolve, fail: reject }));
  }
}

function solver(provider: AnswerProvider | null = new FakeSolver()) {
  const states: SolveState[] = [];
  let clock = 0;
  const c = new SolveController(
    () => provider,
    (img, note) => ({ model: "m", image: { mediaType: img.mediaType, data: img.data }, language: "Python", note }),
    (state) => states.push(state),
    () => clock,
  );
  return { c, states, provider: provider as unknown as FakeSolver, tick: (ms: number) => (clock += ms) };
}

test("a solve goes capturing -> waiting -> thinking -> streaming -> done, with time to first words", async () => {
  const { c, provider, tick } = solver();
  c.capturing();
  assert.equal(c.snapshot().status, "capturing");
  assert.equal(c.snapshot().run, 1);
  void c.solve(image, "only part 2");
  assert.equal(c.snapshot().status, "waiting");
  assert.equal(c.snapshot().run, 1, "the capture and its solve are one run");
  assert.equal(provider.calls[0]!.request.note, "only part 2");
  provider.calls[0]!.handlers.onThinking?.();
  assert.equal(c.snapshot().status, "thinking");
  tick(4200);
  provider.calls[0]!.handlers.onDelta("## Problem\n");
  provider.calls[0]!.handlers.onDelta("Two sum.");
  assert.equal(c.snapshot().status, "streaming");
  assert.equal(c.snapshot().ttftMs, 4200);
  provider.calls[0]!.handlers.onDone({ stopReason: "end_turn", model: "claude-opus-5-5" });
  provider.calls[0]!.finish();
  await flush();
  assert.equal(c.snapshot().status, "done");
  assert.equal(c.snapshot().text, "## Problem\nTwo sum.");
  assert.deepEqual(c.snapshot().image, { url: image.url, width: 1, height: 1 });
});

test("a new capture cancels the solve in progress, and its late words never leak in", async () => {
  const { c, provider } = solver();
  void c.solve(image);
  provider.calls[0]!.handlers.onDelta("old ");
  c.capturing();
  assert.equal(provider.calls[0]!.signal.aborted, true);
  void c.solve(image);
  provider.calls[0]!.handlers.onDelta("stale");
  provider.calls[1]!.handlers.onDelta("new");
  assert.equal(c.snapshot().text, "new");
  assert.equal(c.snapshot().run, 2);
});

test("stop keeps what arrived; errors and AI off are reported", async () => {
  const { c, provider } = solver();
  void c.solve(image);
  provider.calls[0]!.handlers.onDelta("partial");
  c.stop();
  assert.equal(provider.calls[0]!.signal.aborted, true);
  assert.equal(c.snapshot().status, "done");
  assert.equal(c.snapshot().text, "partial");

  const failing = solver();
  void failing.c.solve(image);
  failing.provider.calls[0]!.fail(new Error("Ollama: model can't read images"));
  await flush();
  assert.equal(failing.c.snapshot().status, "error");
  assert.match(failing.c.snapshot().error, /can't read images/);

  const off = solver(null);
  await off.c.solve(image);
  assert.match(off.c.snapshot().error, /AI is off/);

  const capture = solver();
  capture.c.capturing();
  capture.c.fail("No screen is available to capture.");
  assert.equal(capture.c.snapshot().status, "error");
  assert.equal(capture.c.snapshot().error, "No screen is available to capture.");
});

// ---------- Providers ----------

test("cloud solve: app -> SwiftCue server -> Claude with the screenshot, reporting the thinking phase", async () => {
  const anthropic = await startMockAnthropic({ thinkingMs: 30 });
  const server = serve({
    fetch: createApp({ ...configFromEnv({}), log: null, anthropicApiKey: anthropic.apiKey, anthropicBaseUrl: anthropic.url }).fetch,
    hostname: "127.0.0.1",
    port: 0,
  });
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const events: string[] = [];
    let text = "";
    await new CloudAnswers(url).solve(
      solveRequest(),
      { onThinking: () => events.push("thinking"), onDelta: (d) => ((text += d), events.at(-1) !== "delta" && events.push("delta")), onDone: () => events.push("done") },
      new AbortController().signal,
    );
    assert.deepEqual(events, ["thinking", "delta", "done"]);
    assert.match(text, /## Code\n```python/);
    const content = (anthropic.requests[0]!.body.messages as Array<{ content: Array<{ type: string }> }>)[0]!.content;
    assert.deepEqual(content.map((block) => block.type), ["image", "text"]);
    await assert.rejects(
      new CloudAnswers(url).solve(solveRequest({ image: { mediaType: "image/png", data: "%%%" } }), { onDelta: () => undefined, onDone: () => undefined }, new AbortController().signal),
      /not valid base64/,
    );
  } finally {
    server.close();
    await anthropic.close();
  }
});

test("local solve: Ollama gets the screenshot as an image, and a model without vision is refused clearly", async () => {
  const ollama = await startMockOllama({
    models: ["llama3.2:3b", "qwen2.5vl:7b"],
    capabilities: { "qwen2.5vl:7b": ["completion", "vision"] },
    answer: () => "## Problem\nTwo sum.",
  });
  try {
    let text = "";
    await new OllamaAnswers(ollama.url, "llama3.2:3b", undefined, "qwen2.5vl:7b").solve(
      solveRequest({ language: "Go", note: "part 2" }),
      { onDelta: (d) => (text += d), onDone: () => undefined },
      new AbortController().signal,
    );
    assert.equal(text, "## Problem\nTwo sum.");
    const chat = ollama.chats[0]!;
    assert.equal(chat.model, "qwen2.5vl:7b", "uses the vision model");
    const messages = chat.messages as Array<{ role: string; content: string; images?: string[] }>;
    assert.equal(messages[0]!.content, SOLVE_RULES);
    assert.deepEqual(messages[1]!.images, [PNG]);
    assert.match(messages[1]!.content, /Write the code in Go\.[\s\S]*part 2/);

    await assert.rejects(
      new OllamaAnswers(ollama.url, "llama3.2:3b").solve(solveRequest(), { onDelta: () => undefined, onDone: () => undefined }, new AbortController().signal),
      /llama3\.2:3b can't read images\. Pull a vision model/,
    );
    assert.equal(ollama.chats.length, 1, "a text-only model is never sent the image");
  } finally {
    await ollama.close();
  }
});

// ---------- Shortcuts and settings ----------

test("shortcuts: key presses become accelerators from the physical key; only safe ones are accepted", () => {
  const key = (code: string, mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) =>
    acceleratorFromKey({ code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });
  assert.equal(key("Space", { ctrlKey: true, shiftKey: true }), "Ctrl+Shift+Space");
  assert.equal(key("KeyH", { altKey: true }), "Alt+H");
  assert.equal(key("Digit2", { ctrlKey: true, shiftKey: true }), "Ctrl+Shift+2", "Shift does not turn 2 into @");
  assert.equal(key("ArrowUp", { ctrlKey: true }), "Ctrl+Up");
  assert.equal(key("NumpadEnter", { ctrlKey: true }), "Ctrl+Enter");
  assert.equal(key("Backslash", { metaKey: true }), "Super+\\");
  assert.equal(key("ControlLeft", { ctrlKey: true }), null, "modifiers alone are not a shortcut yet");

  assert.equal(isValidAccelerator("Ctrl+Shift+Space"), true);
  assert.equal(isValidAccelerator("F9"), true, "F-keys may stand alone");
  assert.equal(isValidAccelerator("Shift+A"), false, "would swallow typing a capital A");
  assert.equal(isValidAccelerator("A"), false);
  assert.equal(isValidAccelerator("Ctrl+Ctrl+A"), false);
  assert.equal(isValidAccelerator("Ctrl+Hyper+A"), false);
  assert.equal(isValidAccelerator("Ctrl+"), false);

  const read = readShortcuts({ capture: "Alt+S", listen: "", clear: "Shift+X", toggleOverlay: 5, extra: "Ctrl+Q" });
  assert.equal(read.capture, "Alt+S");
  assert.equal(read.listen, "", "empty turns a shortcut off");
  assert.equal(read.clear, DEFAULT_SHORTCUTS.clear, "invalid falls back to the default");
  assert.equal(read.toggleOverlay, DEFAULT_SHORTCUTS.toggleOverlay);
  assert.equal("extra" in read, false);
  for (const accelerator of Object.values(DEFAULT_SHORTCUTS)) assert.equal(isValidAccelerator(accelerator), true, accelerator);
});

test("settings: overlay and solver options are validated", () => {
  const defaults = readSettings(null);
  assert.equal(defaults.hideFromCapture, true);
  assert.equal(defaults.overlayOpacity, 0.95);
  assert.equal(defaults.codeLanguage, "auto");
  assert.deepEqual(defaults.shortcuts, DEFAULT_SHORTCUTS);
  const s = readSettings({ hideFromCapture: false, overlayOpacity: 0.1, codeLanguage: "COBOL", ollamaVisionModel: "qwen2.5vl" });
  assert.equal(s.hideFromCapture, false);
  assert.equal(s.overlayOpacity, 0.35, "never fully invisible");
  assert.equal(s.codeLanguage, "auto");
  assert.equal(s.ollamaVisionModel, "qwen2.5vl");
  assert.equal(readSettings({ codeLanguage: "C++" }).codeLanguage, "C++");
  assert.equal(readSettings({ overlayOpacity: 3 }).overlayOpacity, 1);
});
