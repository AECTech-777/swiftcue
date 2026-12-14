import { serve } from "@hono/node-server";
import { acceleratorFromKey, DEFAULT_SHORTCUTS, isValidAccelerator, readShortcuts, SOLVE_LIMITS, SOLVE_RULES, type SolveRequest } from "@swiftcue/shared";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { configFromEnv, createApp } from "../../../apps/server/src/app.ts";
import { startMockOpenAI } from "../../../apps/server/tests/mockOpenAI.ts";
import { ServerAnswers, type AnswerHandlers, type AnswerProvider } from "../src/answer/providers.ts";
import { readSettings } from "../src/settings/model.ts";
import { SolveController, tidyScreenText, type SolveState } from "../src/solve/controller.ts";
import type { PreparedImage } from "../src/solve/image.ts";

const SCREEN = "1. Two Sum\nGiven an array of integers nums and an integer target,\nreturn indices of the two numbers that add up to target.";
const image: PreparedImage = { canvas: {} as HTMLCanvasElement, width: 1, height: 1, url: "data:image/jpeg;base64,AAAA" };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

// ---------- Controller ----------

class FakeSolver implements AnswerProvider {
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

function solver(provider: AnswerProvider | null = new FakeSolver(), read: (image: PreparedImage) => Promise<string> = async () => SCREEN) {
  const states: SolveState[] = [];
  let clock = 0;
  const reads: PreparedImage[] = [];
  const c = new SolveController(
    () => provider,
    (img) => {
      reads.push(img);
      return read(img);
    },
    (text, note) => ({ text, language: "Python", note }),
    (state) => states.push(state),
    () => clock,
  );
  return { c, states, reads, provider: provider as unknown as FakeSolver, tick: (ms: number) => (clock += ms) };
}

test("a solve goes capturing -> reading -> waiting -> thinking -> streaming -> done; only the text read is sent", async () => {
  const { c, provider, tick, reads } = solver();
  c.capturing();
  assert.equal(c.snapshot().status, "capturing");
  assert.equal(c.snapshot().run, 1);
  void c.solve(image, "only part 2");
  assert.equal(c.snapshot().status, "reading", "the text is read on the device first");
  assert.equal(reads[0], image);
  await flush();
  assert.equal(c.snapshot().status, "waiting");
  assert.equal(c.snapshot().run, 1, "the capture and its solve are one run");
  assert.equal(c.snapshot().screenText, SCREEN, "the user can see exactly what was sent");
  assert.deepEqual(provider.calls[0]!.request, { text: SCREEN, language: "Python", note: "only part 2" });
  provider.calls[0]!.handlers.onThinking?.();
  assert.equal(c.snapshot().status, "thinking");
  tick(4200);
  provider.calls[0]!.handlers.onDelta("## Problem\n");
  provider.calls[0]!.handlers.onDelta("Two sum.");
  assert.equal(c.snapshot().status, "streaming");
  assert.equal(c.snapshot().ttftMs, 4200);
  provider.calls[0]!.handlers.onDone({ stopReason: "end_turn", model: "gpt-test" });
  provider.calls[0]!.finish();
  await flush();
  assert.equal(c.snapshot().status, "done");
  assert.equal(c.snapshot().text, "## Problem\nTwo sum.");
  assert.equal(c.snapshot().model, "gpt-test");
  assert.deepEqual(c.snapshot().image, { url: image.url, width: 1, height: 1 });
});

test("a new capture cancels the solve in progress, and its late words never leak in", async () => {
  const { c, provider } = solver();
  void c.solve(image);
  await flush();
  provider.calls[0]!.handlers.onDelta("old ");
  c.capturing();
  assert.equal(provider.calls[0]!.signal.aborted, true);
  void c.solve(image);
  await flush();
  provider.calls[0]!.handlers.onDelta("stale");
  provider.calls[1]!.handlers.onDelta("new");
  assert.equal(c.snapshot().text, "new");
  assert.equal(c.snapshot().run, 2);
});

test("a capture with no readable text, or a reader that fails, never reaches the server", async () => {
  const blank = solver(new FakeSolver(), async () => " \n | \n ");
  await blank.c.solve(image);
  assert.equal(blank.c.snapshot().status, "error");
  assert.match(blank.c.snapshot().error, /No text could be read/);
  assert.equal(blank.provider.calls.length, 0);

  const broken = solver(new FakeSolver(), async () => Promise.reject(new Error("The text could not be read from the image.")));
  await broken.c.solve(image);
  assert.match(broken.c.snapshot().error, /could not be read/);
  assert.equal(broken.provider.calls.length, 0);

  // Cancelled while reading: the late text is not sent.
  let release: (text: string) => void = () => undefined;
  const slow = solver(new FakeSolver(), () => new Promise((resolve) => (release = resolve)));
  const pending = slow.c.solve(image);
  slow.c.stop();
  release(SCREEN);
  await pending;
  assert.equal(slow.provider.calls.length, 0);
});

test("screen text is tidied and kept within the server's limit", () => {
  assert.equal(tidyScreenText("def f():   \r\n    return 1\r\n\r\n\r\n\r\nprint(f())  "), "def f():\n    return 1\n\nprint(f())");
  assert.equal(tidyScreenText("x".repeat(SOLVE_LIMITS.textChars + 50)).length, SOLVE_LIMITS.textChars);
});

test("stop keeps what arrived; errors and AI off are reported", async () => {
  const { c, provider } = solver();
  void c.solve(image);
  await flush();
  provider.calls[0]!.handlers.onDelta("partial");
  c.stop();
  assert.equal(provider.calls[0]!.signal.aborted, true);
  assert.equal(c.snapshot().status, "done");
  assert.equal(c.snapshot().text, "partial");

  const failing = solver();
  void failing.c.solve(image);
  await flush();
  failing.provider.calls[0]!.fail(new Error("OpenAI is rate limited right now"));
  await flush();
  assert.equal(failing.c.snapshot().status, "error");
  assert.match(failing.c.snapshot().error, /rate limited/);

  const off = solver(null);
  await off.c.solve(image);
  assert.match(off.c.snapshot().error, /AI is off/);
  assert.equal(off.reads.length, 0, "nothing is read when it can't be sent");

  const capture = solver();
  capture.c.capturing();
  capture.c.fail("No screen is available to capture.");
  assert.equal(capture.c.snapshot().status, "error");
  assert.equal(capture.c.snapshot().error, "No screen is available to capture.");
});

// ---------- Provider ----------

test("solve: app -> SwiftCue server -> OpenAI with the screen text, reporting the thinking phase", async () => {
  const openai = await startMockOpenAI({ thinkingMs: 30 });
  const server = serve({
    fetch: createApp({ ...configFromEnv({}), log: null, crashDir: null, openaiApiKey: openai.apiKey, openaiBaseUrl: openai.baseUrl }).fetch,
    hostname: "127.0.0.1",
    port: 0,
  });
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const events: string[] = [];
    let text = "";
    await new ServerAnswers(url).solve(
      { text: SCREEN, language: "Go", note: "part 2" },
      { onThinking: () => events.push("thinking"), onDelta: (d) => ((text += d), events.at(-1) !== "delta" && events.push("delta")), onDone: () => events.push("done") },
      new AbortController().signal,
    );
    assert.deepEqual(events, ["thinking", "delta", "done"]);
    assert.match(text, /## Code\n```python/);
    const body = openai.requests[0]!.body;
    assert.equal(body.instructions, SOLVE_RULES);
    assert.match(String(body.input), /<screen_text>\n1\. Two Sum[\s\S]*Write the code in Go\.[\s\S]*part 2/);
    await assert.rejects(
      new ServerAnswers(url).solve({ text: "", language: null, note: "" }, { onDelta: () => undefined, onDone: () => undefined }, new AbortController().signal),
      /No text was read/,
    );
  } finally {
    server.close();
    await openai.close();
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
  const s = readSettings({ hideFromCapture: false, overlayOpacity: 0.1, codeLanguage: "COBOL", ollamaVisionModel: "qwen2.5vl", mode: "local" });
  assert.equal(s.hideFromCapture, false);
  assert.equal(s.overlayOpacity, 0.35, "never fully invisible");
  assert.equal(s.codeLanguage, "auto");
  assert.equal("ollamaVisionModel" in s, false, "settings from older versions are dropped");
  assert.equal("mode" in s, false);
  assert.equal(readSettings({ codeLanguage: "C++" }).codeLanguage, "C++");
  assert.equal(readSettings({ overlayOpacity: 3 }).overlayOpacity, 1);
});
