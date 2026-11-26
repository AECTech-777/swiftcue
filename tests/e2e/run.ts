// End-to-end check of the built desktop app (apps/desktop/out), driven over the DevTools protocol.
//
//   npm run build -w @swiftcue/desktop && npx tsx tests/e2e/run.ts [cloud|local|loopback|ui ...]
//
// The microphone is Chromium's fake capture device playing fixtures/question.wav (real speech),
// so audio runs the real path: getUserMedia -> AudioWorklet -> transcriber -> engine -> cue card.
// Cloud mode talks to the real SwiftCue server, which talks to a local mock of Deepgram.
// Local mode downloads Whisper tiny.en from Hugging Face on first run.
import { serve } from "@hono/node-server";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, configFromEnv } from "../../apps/server/src/app.ts";
import { startMockDeepgram } from "../../packages/app/tests/mockDeepgram.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const desktop = path.join(root, "apps/desktop");
const outDir = path.join(root, "tests/e2e/.output");
const wav = path.join(root, "tests/e2e/fixtures/question.wav");
const electron = createRequire(path.join(desktop, "package.json"))("electron") as string;
const QUESTION_CLAIM = "I held the release until we fixed the retry bug.";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

fs.mkdirSync(outDir, { recursive: true });
const results: Array<{ name: string; ok: boolean; detail: string }> = [];
const record = (name: string, ok: boolean, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
};

// ---------- DevTools protocol ----------

class Page {
  private id = 0;
  private pending = new Map<number, (message: { result?: unknown; error?: { message: string } }) => void>();
  constructor(private ws: WebSocket) {
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data));
      this.pending.get(message.id)?.(message);
      this.pending.delete(message.id);
    });
  }
  static async connect(port: number, urlPart: string): Promise<Page> {
    for (let i = 0; i < 80; i += 1) {
      try {
        const targets = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
        const target = targets.find((t) => t.type === "page" && t.url.includes(urlPart));
        if (target) {
          const ws = new WebSocket(target.webSocketDebuggerUrl);
          await new Promise((resolve) => ws.addEventListener("open", resolve));
          return new Page(ws);
        }
      } catch {
        // not up yet
      }
      await sleep(250);
    }
    throw new Error("No DevTools page target");
  }
  send<T = unknown>(method: string, params: object = {}): Promise<T> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) =>
      this.pending.set(id, (message) => (message.error ? reject(new Error(message.error.message)) : resolve(message.result as T))),
    );
  }
  async eval<T = unknown>(expression: string): Promise<T> {
    const out = await this.send<{ result: { value?: T }; exceptionDetails?: { text: string; exception?: { description?: string } } }>("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (out.exceptionDetails) throw new Error(out.exceptionDetails.exception?.description ?? out.exceptionDetails.text);
    return out.result.value as T;
  }
  async waitFor(expression: string, ms: number): Promise<boolean> {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (await this.eval<boolean>(`Boolean(${expression})`).catch(() => false)) return true;
      await sleep(200);
    }
    return false;
  }
  click(text: string) {
    return this.eval(`(() => {
      const el = [...document.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(${JSON.stringify(text)}) && !b.closest("[hidden]"));
      if (!el) throw new Error("No button " + ${JSON.stringify(text)});
      el.click();
    })()`);
  }
  async screenshot(name: string, dark = true) {
    await this.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: dark ? "dark" : "light" }] });
    await sleep(250);
    const shot = await this.send<{ data: string }>("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(shot.data, "base64"));
  }
  close() {
    this.ws.close();
  }
}

// ---------- App launch ----------

interface Seed {
  settings: Record<string, unknown>;
}

async function launch(seed: Seed, port: number): Promise<{ page: Page; proc: ChildProcess; logs: () => string }> {
  const userData = path.join(outDir, `userdata-${port}`);
  fs.rmSync(userData, { recursive: true, force: true });
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify(seed.settings));
  fs.writeFileSync(path.join(userData, "stories.json"), JSON.stringify([sampleStory()]));
  fs.writeFileSync(
    path.join(userData, "routine.json"),
    JSON.stringify([{ id: "about", answer: "I build billing systems that fail safely.", storyId: null }]),
  );
  // Keep the Whisper model cache between runs: Chromium keeps it under the profile's Cache Storage.
  const cache = path.join(outDir, "model-cache");
  fs.mkdirSync(cache, { recursive: true });
  const proc = spawn(electron, [".", `--remote-debugging-port=${port}`, "--window-size=1440,900"], {
    cwd: desktop,
    env: {
      ...process.env,
      SWIFTCUE_USER_DATA: userData,
      SWIFTCUE_FAKE_MIC: `${wav}%noloop`,
      ELECTRON_ENABLE_LOGGING: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  proc.stdout?.on("data", (d) => (log += d));
  proc.stderr?.on("data", (d) => (log += d));
  const page = await Page.connect(port, "app://swiftcue");
  await page.send("Page.enable");
  await page.waitFor(`document.querySelector(".shell")`, 10_000);
  return { page, proc, logs: () => log };
}

async function quit(proc: ChildProcess) {
  proc.kill();
  await sleep(600);
}

function sampleStory() {
  return {
    id: "sample-billing",
    title: "Billing release",
    claim: QUESTION_CLAIM,
    situation: "Failed payments were at 2.0% and a retry change risked a second incident.",
    action: "I showed the product manager the failure log and we shipped the fix behind a flag first.",
    result: "Failed payments fell to 1.3% and the release went out with no outage.",
    metric: "2.0% to 1.3%",
    competencies: ["disagreement", "product manager", "billing"],
    willNotClaim: ["missed deadline"],
    codeNote: "",
    kinds: ["behavioral"],
    confirmed: true,
    updatedAt: 1,
  };
}

const cueClaim = `document.querySelector('[data-testid=cue-claim]')?.textContent`;
const transcriptText = `document.querySelector('[data-testid=transcript]')?.innerText`;

// ---------- Scenarios ----------

async function cloudScenario() {
  const deepgram = await startMockDeepgram({
    apiKey: "e2e-key",
    script: ["Tell me about a time you disagreed with a product manager about a missed deadline."],
    afterMs: 1800,
    wordMs: 140,
  });
  const config = {
    ...configFromEnv({}),
    deepgramApiKey: "e2e-key",
    deepgramApiUrl: deepgram.apiUrl,
    deepgramListenUrl: deepgram.listenUrl,
  };
  const server = serve({ fetch: createApp(config).fetch, hostname: "127.0.0.1", port: 8791 });
  const { page, proc, logs } = await launch(
    { settings: { mode: "cloud", serverUrl: "http://127.0.0.1:8791", interviewerSource: "microphone" } },
    9341,
  );
  try {
    await page.screenshot("1-session-idle-dark");
    await page.click("Start listening");
    const live = await page.waitFor(`document.querySelector('[data-testid=chip-room]')`, 10_000);
    record("cloud: listening starts with the room microphone", live);
    const early = await page.waitFor(`document.querySelector('[data-testid=cue-label]')?.textContent === 'Still being asked'`, 10_000);
    record("cloud: early cue appears while the question is still arriving", early);
    if (early) await page.screenshot("2-session-early-cue");
    const cue = await page.waitFor(`${cueClaim} === ${JSON.stringify(QUESTION_CLAIM)} && document.querySelector('[data-testid=cue-label]')?.textContent === 'Say this'`, 15_000);
    record("cloud: final cue is the confirmed story", cue, (await page.eval<string>(cueClaim)) ?? "no cue");
    const withheld = await page.eval<string>(`document.querySelector('[data-testid=withheld]')?.textContent ?? ''`);
    record("cloud: 'Do not claim' warning shown", withheld.includes("missed deadline"), withheld);
    await page.screenshot("3-session-cue-dark");
    await page.screenshot("3-session-cue-light", false);
    await page.click("Stop listening");
    await page.waitFor(`document.querySelector('[data-testid=listen]')?.textContent.includes('Start')`, 5000);
    const s = deepgram.stats;
    record(
      "cloud: real mic audio streamed as 16-bit PCM",
      s.audioBytes > 16000 * 2 && s.peak > 3000,
      `${(s.audioBytes / 32000).toFixed(1)} s of audio, peak ${s.peak}`,
    );
    record("cloud: token via SwiftCue server, bearer auth on socket", s.grants >= 1 && s.protocols[0] === "bearer,jwt-test-token", `${s.grants} grant(s)`);
    record("cloud: stream closed cleanly on stop", s.closeStreams >= 1);
    const errors = logs().split(/\r?\n/).filter((l) => /Uncaught|Content Security Policy|Refused/i.test(l));
    record("cloud: no renderer errors or CSP violations", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    page.close();
    await quit(proc);
    server.close();
    await deepgram.close();
  }
}

async function cloudDownScenario() {
  const { page, proc } = await launch({ settings: { mode: "cloud", serverUrl: "http://127.0.0.1:8799", interviewerSource: "microphone" } }, 9342);
  try {
    await page.click("Start listening");
    const shown = await page.waitFor(`document.querySelector('[data-testid=session-error]')`, 10_000);
    const text = shown ? await page.eval<string>(`document.querySelector('[data-testid=session-error]').innerText`) : "";
    record("cloud: a stopped server shows a clear error", shown && /could not be reached/.test(text), text.split("\n")[0]);
    await page.screenshot("4-session-error");
  } finally {
    page.close();
    await quit(proc);
  }
}

async function localScenario() {
  const { page, proc, logs } = await launch({ settings: { mode: "local", localModel: "tiny.en", interviewerSource: "microphone" } }, 9343);
  try {
    const started = Date.now();
    await page.click("Start listening");
    const loading = await page.waitFor(`document.querySelector('[data-testid=model-loading]') || document.querySelector('[data-testid=chip-room]')`, 15_000);
    if (await page.eval<boolean>(`Boolean(document.querySelector('[data-testid=model-loading]'))`)) await page.screenshot("5-local-model-loading");
    record("local: model loads (download on first run)", loading);
    const live = await page.waitFor(`document.querySelector('[data-testid=chip-room]')`, 240_000);
    record("local: listening starts once the model is ready", live, `${((Date.now() - started) / 1000).toFixed(1)} s`);
    // The WAV restarts when capture opens; the question ends ~7.5 s in.
    const heard = await page.waitFor(`/product manager/i.test(${transcriptText} ?? '')`, 60_000);
    record("local: Whisper transcribed the spoken question", heard, ((await page.eval<string>(transcriptText)) ?? "").replace(/\s+/g, " ").slice(0, 140));
    const cue = await page.waitFor(`${cueClaim} === ${JSON.stringify(QUESTION_CLAIM)}`, 20_000);
    record("local: cue built from the spoken question", cue, (await page.eval<string>(cueClaim)) ?? "no cue");
    await page.screenshot("6-local-cue");
    await page.click("Stop listening");
    const errors = logs().split(/\r?\n/).filter((l) => /Uncaught|Content Security Policy|Refused to/i.test(l));
    record("local: no renderer errors or CSP violations", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    page.close();
    await quit(proc);
  }
}

async function loopbackScenario() {
  const { page, proc } = await launch({ settings: { mode: "local", localModel: "tiny.en", interviewerSource: "system", captureMic: true } }, 9344);
  try {
    await page.click("Start listening");
    const outcome = await page.waitFor(
      `document.querySelector('[data-testid=chip-interviewer]') || document.querySelector('[data-testid=session-error]')`,
      240_000,
    );
    const chip = await page.eval<boolean>(`Boolean(document.querySelector('[data-testid=chip-interviewer]'))`);
    const error = await page.eval<string>(`document.querySelector('[data-testid=session-error]')?.innerText ?? ''`);
    record(
      "loopback: system audio opens without a picker, or fails with a clear message",
      outcome,
      chip ? "interviewer channel live (loopback + mic)" : `error shown: ${error.split("\n")[0]}`,
    );
    await page.screenshot("7-loopback");
    if (chip) await page.click("Stop listening");
  } finally {
    page.close();
    await quit(proc);
  }
}

async function uiScenario() {
  const { page, proc } = await launch({ settings: { mode: "cloud", interviewerSource: "system" } }, 9345);
  try {
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "2", ctrlKey: true }))`);
    const stories = await page.waitFor(`document.querySelector('[aria-label=Stories]:not([hidden])')`, 3000);
    record("ui: Ctrl+2 opens Stories", stories);
    await page.eval(`[...document.querySelectorAll(".row")].find((r) => r.textContent.includes("Billing release")).click()`);
    await page.screenshot("8-stories-dark");
    await page.screenshot("8-stories-light", false);
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "3", ctrlKey: true }))`);
    await page.waitFor(`document.querySelector('[aria-label=Settings]:not([hidden])')`, 3000);
    await page.screenshot("9-settings-dark");
    await page.click("Local");
    const saved = await page.waitFor(`document.querySelector('[data-testid=download-model]')`, 3000);
    record("ui: switching to Local shows model download", saved);
    await page.screenshot("9-settings-local-light", false);
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", ctrlKey: true }))`);
    await page.eval(`(() => {
      const input = document.querySelector('input[aria-label="Type a question"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Can you debug this retry algorithm and explain its complexity?");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(100);
    await page.click("Show cue");
    const code = await page.waitFor(`document.querySelector('[data-testid=code-pane]')`, 3000);
    record("ui: typed coding question shows the code pane", code);
    await page.screenshot("10-typed-coding-question");
  } finally {
    page.close();
    await quit(proc);
  }
}

/** The web build (apps/web/dist) in a plain Chromium page: browser storage, no desktop bridge. */
async function webScenario(variant: "preview-cloud" | "dev-local" = "preview-cloud") {
  const dev = variant === "dev-local";
  const deepgram = await startMockDeepgram({
    apiKey: "e2e-key",
    script: ["Tell me about a time you disagreed with a product manager about a missed deadline."],
    afterMs: 1800,
    wordMs: 100,
  });
  const server = serve({
    fetch: createApp({ ...configFromEnv({}), deepgramApiKey: "e2e-key", deepgramApiUrl: deepgram.apiUrl, deepgramListenUrl: deepgram.listenUrl }).fetch,
    hostname: "127.0.0.1",
    port: 8792,
  });
  const viteArgs = dev ? ["--port", "5185", "--strictPort"] : ["preview", "--port", "5185", "--strictPort"];
  const preview = spawn(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), ...viteArgs], {
    cwd: path.join(root, "apps/web"),
    stdio: "ignore",
  });
  for (let i = 0; i < 60; i += 1) {
    if (await fetch("http://localhost:5185/").then((res) => res.ok, () => false)) break;
    await sleep(250);
  }
  const profile = path.join(outDir, "web-profile");
  fs.rmSync(profile, { recursive: true, force: true });
  const browser = spawn(
    electron,
    [
      "--remote-debugging-port=9346",
      `--user-data-dir=${profile}`,
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-audio-capture=${wav}%noloop`,
      "http://localhost:5185/",
    ],
    { stdio: "ignore" },
  );
  try {
    await sleep(1500);
    const page = await Page.connect(9346, "localhost:5185");
    await page.send("Page.enable");
    await page.waitFor(`document.querySelector(".shell")`, 15_000);
    await page.eval(`(() => {
      localStorage.setItem("swiftcue.settings.v1", JSON.stringify(${JSON.stringify(
        dev ? { mode: "local", localModel: "tiny.en", interviewerSource: "microphone" } : { mode: "cloud", serverUrl: "http://127.0.0.1:8792", interviewerSource: "microphone" },
      )}));
      localStorage.setItem("swiftcue.stories.v1", JSON.stringify([${JSON.stringify(sampleStory())}]));
      window.__beforeReload = true;
      location.reload();
    })()`);
    await page.waitFor(`!window.__beforeReload && document.readyState === "complete" && document.querySelector(".shell")`, 15_000);
    const tag = dev ? "web (dev server, local Whisper)" : "web";
    record(`${tag}: no desktop bridge, no Keep on top`, await page.eval<boolean>(`!window.swiftcue && ![...document.querySelectorAll('.switch')].some(s => s.getAttribute('aria-label') === 'Keep on top')`));
    await page.click("Start listening");
    const cue = await page.waitFor(`${cueClaim} === ${JSON.stringify(QUESTION_CLAIM)}`, dev ? 120_000 : 20_000);
    record(`${tag}: spoken question becomes the cue`, cue, (await page.eval<string>(cueClaim)) ?? "no cue");
    if (!dev) record("web: mic audio reached the speech service via the server (CORS)", deepgram.stats.audioBytes > 32000 && deepgram.stats.peak > 3000, `${(deepgram.stats.audioBytes / 32000).toFixed(1)} s`);
    await page.screenshot(dev ? "12-web-dev-local" : "11-web-cue");
    page.close();
  } finally {
    browser.kill();
    preview.kill();
    server.close();
    await deepgram.close();
    await sleep(500);
  }
}

const SCENARIOS: Record<string, () => Promise<void>> = {
  web: () => webScenario("preview-cloud"),
  webdev: () => webScenario("dev-local"),
  ui: uiScenario,
  cloud: async () => {
    await cloudScenario();
    await cloudDownScenario();
  },
  local: localScenario,
  loopback: loopbackScenario,
};

const chosen = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENARIOS);
for (const name of chosen) {
  try {
    await SCENARIOS[name]!();
  } catch (error) {
    record(`${name}: scenario crashed`, false, error instanceof Error ? error.message : String(error));
  }
}
const failed = results.filter((result) => !result.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots in tests/e2e/.output`);
process.exit(failed.length ? 1 : 0);
