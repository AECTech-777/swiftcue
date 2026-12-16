// End-to-end check of the built desktop app (apps/desktop/out), driven over the DevTools protocol.
//
//   npm run build -w @swiftcue/desktop && npx tsx tests/e2e/run.ts [session|offline|documents|ui|overlay|history|account|updates|web|webdev|loopback ...]
//
// The microphone is Chromium's fake capture device playing fixtures/question.wav (real speech),
// so audio runs the real path: getUserMedia -> AudioWorklet -> Whisper on the device -> engine -> answer card.
// Whisper tiny.en downloads from Hugging Face on the first run, then comes from tests/e2e/.output/model-cache.
// Answers, solutions and debriefs come from the real SwiftCue server, which talks to a local stand-in
// for OpenAI's Responses API. Only text reaches the server: documents and screenshots are read on the device.
import { serve } from "@hono/node-server";
import { spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, configFromEnv, type ServerConfig } from "../../apps/server/src/app.ts";
import { startMockOpenAI } from "../../apps/server/tests/mockOpenAI.ts";
import { startMockStripe } from "../../apps/server/tests/mockStripe.ts";
import Stripe from "stripe";
import { ensureFixtures } from "./fixtures/make-fixtures.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const desktop = path.join(root, "apps/desktop");
const outDir = path.join(root, "tests/e2e/.output");
const wav = path.join(root, "tests/e2e/fixtures/question.wav");
const electron = createRequire(path.join(desktop, "package.json"))("electron") as string;
/** The version the built app reports, and the "newer" one the update feed offers (next patch). */
const APP_VERSION = (JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8")) as { version: string }).version;
const NEXT_VERSION = APP_VERSION.replace(/(\d+)$/, (patch) => String(Number(patch) + 1));
/** The model the stand-in server reports; the app should show it. */
const MODEL = "gpt-e2e";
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
  async setFiles(selector: string, files: string[]) {
    const { root } = await this.send<{ root: { nodeId: number } }>("DOM.getDocument", { depth: 0 });
    const { nodeId } = await this.send<{ nodeId: number }>("DOM.querySelector", { nodeId: root.nodeId, selector });
    await this.send("DOM.setFileInputFiles", { nodeId, files });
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
  documents?: unknown[];
}

const RESUME_DOC = {
  id: "doc-resume",
  title: "Resume",
  kind: "resume",
  text: "Jordan Lee. Senior Engineer at Acme Billing, 2021 to 2025. Held a release until a retry bug was fixed; cut failed payments from 2.0% to 1.3%.",
  enabled: true,
  source: "paste",
  addedAt: 1,
};

const SOLUTION = [
  "## Problem",
  "Return the indices of the two numbers that add up to target.",
  "",
  "## Approach",
  "- One pass with a hash map from value to index.",
  "",
  "## Code",
  "```python",
  "def two_sum(nums, target):",
  "    seen = {}",
  "    for i, n in enumerate(nums):",
  "        if target - n in seen:",
  "            return [seen[target - n], i]",
  "        seen[n] = i",
  "```",
  "",
  "## Complexity",
  "- Time O(n): one pass. Space O(n): the map.",
].join("\n");

const DEBRIEF = "## Summary\nYou walked through the billing release clearly.\n\n## What went well\n- You used the 2.0% to 1.3% number.\n\n## What to improve\n- Lead with the result.";

/** The question inside an answer request's input. */
function questionOf(input: string): string {
  return /<question[^>]*>\n([\s\S]*?)\n<\/question>/.exec(input)?.[1] ?? "";
}

/** OpenAI stand-in reply: proves the profile (instructions) and the question (input) reached the model. */
function mockReply(body: Record<string, unknown>): string {
  const instructions = String(body.instructions ?? "");
  const input = String(body.input ?? "");
  if (instructions.includes("interview coach")) return DEBRIEF;
  if (input.includes("<screen_text>")) return SOLUTION;
  const fromResume = instructions.includes("Acme Billing") ? "At Acme Billing, I held the release until we fixed the retry bug." : "I would need to check.";
  return `${fromResume}\n- Asked: ${questionOf(input).slice(0, 60)}\n- Showed the failure log\n- Shipped the fix behind a flag`;
}

const isSolve = (body: Record<string, unknown>) => String(body.input ?? "").includes("<screen_text>");
const screenTextOf = (body: Record<string, unknown> | undefined) => /<screen_text>\n?([\s\S]*?)\n?<\/screen_text>/.exec(String(body?.input ?? ""))?.[1] ?? "";

/** The real SwiftCue server, talking to an OpenAI stand-in. */
async function startServer(port: number, options: { mock?: Parameters<typeof startMockOpenAI>[0]; config?: Partial<ServerConfig> } = {}) {
  const openai = await startMockOpenAI({ wordMs: 8, answer: mockReply, ...options.mock });
  const app = createApp({
    ...configFromEnv({}),
    log: null,
    crashDir: null,
    openaiApiKey: openai.apiKey,
    openaiBaseUrl: openai.baseUrl,
    openaiModel: MODEL,
    ...options.config,
  });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port });
  return {
    app,
    openai,
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      server.close();
      app.services.accounts?.close();
      await openai.close();
    },
  };
}

// Whisper's model files live in Chromium's Cache Storage. Each run starts from a fresh profile,
// so the cache is copied in before launch and saved after, to download the model only once.
const modelCache = path.join(outDir, "model-cache", "Service Worker");
function restoreModelCache(userData: string) {
  if (fs.existsSync(modelCache)) fs.cpSync(modelCache, path.join(userData, "Service Worker"), { recursive: true });
}
function saveModelCache(userData: string) {
  const cache = path.join(userData, "Service Worker");
  if (!fs.existsSync(modelCache) && fs.existsSync(cache)) {
    try {
      fs.cpSync(cache, modelCache, { recursive: true });
    } catch {
      // a locked file: the next run downloads again
    }
  }
}

async function launch(
  seed: Seed,
  port: number,
  options: { fakeMic?: boolean; keepData?: boolean; env?: Record<string, string> } = {},
): Promise<{ page: Page; proc: ChildProcess; logs: () => string; userData: string }> {
  const userData = path.join(outDir, `userdata-${port}`);
  if (!options.keepData) {
    fs.rmSync(userData, { recursive: true, force: true });
    fs.mkdirSync(userData, { recursive: true });
    restoreModelCache(userData);
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify(seed.settings));
    if (seed.documents) fs.writeFileSync(path.join(userData, "documents.json"), JSON.stringify(seed.documents));
  }
  const proc = spawn(electron, [".", `--remote-debugging-port=${port}`, "--window-size=1440,900"], {
    cwd: desktop,
    env: {
      ...process.env,
      SWIFTCUE_USER_DATA: userData,
      // The fake device also fakes video capture, so screen-capture runs go without it.
      SWIFTCUE_FAKE_MIC: options.fakeMic === false ? "" : `${wav}%noloop`,
      ELECTRON_ENABLE_LOGGING: "1",
      ...options.env,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  proc.stdout?.on("data", (d) => (log += d));
  proc.stderr?.on("data", (d) => (log += d));
  const page = await Page.connect(port, "app://swiftcue");
  await page.send("Page.enable");
  await page.waitFor(`document.querySelector(".shell")`, 10_000);
  return { page, proc, logs: () => log, userData };
}

/** Types into an input the way React sees it. */
function typeInto(page: Page, selector: string, value: string) {
  return page.eval(`(() => {
    const input = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
}

async function askTyped(page: Page, question: string) {
  await typeInto(page, 'input[aria-label="Type a question"]', question);
  await sleep(100);
  await page.click("Answer");
}

/** Pages: Ctrl+1 session, Ctrl+2 documents, Ctrl+3 history, Ctrl+4 settings. */
const goTo = (page: Page, key: string) => page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, ctrlKey: true }))`);

async function quit(proc: ChildProcess) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  proc.kill();
  await Promise.race([exited, sleep(3000)]);
  await sleep(300);
}

/** Closes SwiftCue the way a person does (closing its window), so Chromium saves its state. */
async function closeApp(page: Page, proc: ChildProcess) {
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  await Promise.race([page.eval("window.close()").catch(() => undefined), sleep(1000)]);
  await Promise.race([exited, sleep(8000)]);
  proc.kill();
  await sleep(300);
}

const rendererErrors = (logs: string) => logs.split(/\r?\n/).filter((l) => /Uncaught|Content Security Policy|Refused to/i.test(l));

const heardQuestion = `document.querySelector('[data-testid=answer-question]')?.innerText`;
const answerText = `document.querySelector('[data-testid=answer-text]')?.innerText`;
const answerDone = `document.querySelector('[data-testid=answer-card]')?.classList.contains('done')`;
const transcriptText = `document.querySelector('[data-testid=transcript]')?.innerText`;

// ---------- Scenarios ----------

/** A spoken question: Whisper on the device, the text to the server, OpenAI's answer back. */
async function sessionScenario() {
  const server = await startServer(8791, { mock: { firstTokenMs: 250, wordMs: 30 } });
  const { page, proc, logs, userData } = await launch(
    { settings: { serverUrl: server.url, localModel: "tiny.en", interviewerSource: "microphone" }, documents: [RESUME_DOC] },
    9341,
  );
  try {
    const waiting = await page.waitFor(`document.querySelector('[data-testid=answer-waiting]')`, 5000);
    record("session: the answer card waits for a question and lists what it has", waiting);
    await page.screenshot("1-session-idle-dark");
    const started = Date.now();
    await page.click("Start listening");
    await page.waitFor(`document.querySelector('[data-testid=model-loading]') || document.querySelector('[data-testid=chip-room]')`, 15_000);
    if (await page.eval<boolean>(`Boolean(document.querySelector('[data-testid=model-loading]'))`)) await page.screenshot("2-session-model-loading");
    const live = await page.waitFor(`document.querySelector('[data-testid=chip-room]')`, 240_000);
    record("session: Whisper loads on the device and listening starts", live, `${((Date.now() - started) / 1000).toFixed(1)} s`);
    // The WAV restarts when capture opens; the question ends ~7.5 s in.
    const heard = await page.waitFor(`/product manager/i.test(${transcriptText} ?? '')`, 60_000);
    record("session: Whisper transcribed the spoken question", heard, ((await page.eval<string>(transcriptText)) ?? "").replace(/\s+/g, " ").slice(0, 140));
    const shown = await page.waitFor(`/product manager/i.test(${heardQuestion} ?? '')`, 20_000);
    record("session: the answer card shows the question it heard", shown, ((await page.eval<string>(heardQuestion)) ?? "").replace(/\s+/g, " ").slice(0, 120));
    const answered = await page.waitFor(`${answerDone} && /I held the release/.test(${answerText} ?? '')`, 30_000);
    record("session: the answer streamed from OpenAI through the server", answered, ((await page.eval<string>(answerText)) ?? "no answer").split("\n")[0]!);
    const model = await page.eval<string>(`document.querySelector('[data-testid=answer-model]')?.textContent ?? ''`);
    record("session: the answer card names the server's OpenAI model", model === MODEL, model);
    const ttft = await page.eval<string>(`document.querySelector('[data-testid=answer-ttft]')?.textContent ?? ''`);
    record("session: time to first words is shown", /First words in \d+\.\d s/.test(ttft), ttft);
    const sent = server.openai.requests.at(-1)?.body;
    record(
      "session: only text went to OpenAI: rules and resume as instructions, the spoken question as input",
      String(sent?.instructions).includes("Acme Billing") && /product manager/i.test(String(sent?.input)) && !/product manager/i.test(String(sent?.instructions)),
      `${server.openai.requests.length} request(s)`,
    );
    record(
      "session: the request uses the server's model, streams, and is not stored",
      sent?.model === MODEL && sent?.stream === true && sent?.store === false,
      JSON.stringify({ model: sent?.model, effort: (sent?.reasoning as { effort?: string } | undefined)?.effort }),
    );
    await page.screenshot("3-session-answer-dark");
    await page.screenshot("3-session-answer-light", false);
    await page.click("Stop listening");
    await page.waitFor(`document.querySelector('[data-testid=listen]')?.textContent.includes('Start')`, 5000);
    const online = await page.waitFor(`document.querySelector('[data-testid=server-status]')?.dataset.tone === 'ok'`, 10_000);
    const statusText = await page.eval<string>(`document.querySelector('[data-testid=server-status]')?.innerText ?? 'none'`);
    record("server status: the sidebar shows the server online and ready", online && /Server online/.test(statusText), statusText.replace(/\n/g, " · "));
    const errors = rendererErrors(logs());
    record("session: no renderer errors or CSP violations", errors.length === 0, errors.slice(0, 2).join(" | "));
    page.close();
    await quit(proc);
    saveModelCache(userData);
  } finally {
    page.close();
    await quit(proc);
    await server.close();
  }
}

/** The server is down: the answer card says so, the sidebar offers Retry, and Retry finds it once it is back. */
async function offlineScenario() {
  const { page, proc } = await launch({ settings: { serverUrl: "http://127.0.0.1:8799", interviewerSource: "microphone" } }, 9342, { fakeMic: false });
  let server: Awaited<ReturnType<typeof startServer>> | null = null;
  try {
    await askTyped(page, "Why do you want to work here?");
    const shown = await page.waitFor(`document.querySelector('[data-testid=answer-error]')`, 10_000);
    const text = shown ? await page.eval<string>(`document.querySelector('[data-testid=answer-error]').innerText`) : "";
    record("offline: a stopped server shows a clear error on the answer card", shown && /could not be reached/.test(text), text.split("\n")[0]);
    await page.screenshot("4-session-error");

    const offline = await page.waitFor(`document.querySelector('[data-testid=server-status]')?.dataset.tone === 'error'`, 10_000);
    const retry = await page.eval<boolean>(`[...document.querySelectorAll('[data-testid=server-status] button')].some((b) => b.textContent.includes('Retry'))`);
    const lost = await page.eval<string>(`document.querySelector('[data-testid=server-notice]')?.innerText ?? ''`);
    record("server status: offline with Retry, and a notice that AI features are paused", offline && retry && /paused/.test(lost), lost.split("\n")[0]);

    server = await startServer(8799);
    await page.eval(`[...document.querySelectorAll('[data-testid=server-status] button')].find((b) => b.textContent.includes('Retry')).click()`);
    const back = await page.waitFor(`document.querySelector('[data-testid=server-status]')?.dataset.tone !== 'error'`, 10_000);
    const again = await page.eval<string>(`document.querySelector('[data-testid=server-notice]')?.innerText ?? ''`);
    record("server status: Retry reconnects, with a notice that the server is back", back && /again/.test(again), again.split("\n")[0]);
    await page.click("Regenerate");
    const answered = await page.waitFor(`${answerDone} && /work here/.test(${answerText} ?? '')`, 10_000);
    record("offline: once the server is back, Regenerate answers the question", answered);
    await page.screenshot("4-server-back");
  } finally {
    page.close();
    await quit(proc);
    await server?.close();
  }
}

/** Upload a PDF, a Word file and a picture of a job description: all read on the device. */
async function documentsScenario() {
  const { pdf, docx } = await ensureFixtures();
  const { page, proc, logs } = await launch({ settings: {} }, 9347, { fakeMic: false });
  try {
    await goTo(page, "2");
    await page.waitFor(`document.querySelector('[aria-label=Documents]:not([hidden])')`, 3000);
    await page.screenshot("5-documents-empty");
    await page.setFiles("[data-testid=document-file]", [pdf, docx]);
    const both = await page.waitFor(`document.querySelectorAll('[data-testid=document]').length === 2`, 20_000);
    const texts = await page.eval<string>(`[...document.querySelectorAll('[data-testid=document-text]')].map((n) => n.textContent).join(' | ')`);
    const kinds = await page.eval<string>(`[...document.querySelectorAll('[data-testid=document] select')].map((s) => s.value).join(',')`);
    record("documents: PDF text extracted on the device", both && /Acme Billing, Senior Engineer/.test(texts), texts.slice(0, 80));
    record("documents: Word .docx text extracted on the device", /Globex/.test(texts) && /on-call leadership/.test(texts));
    record("documents: kind guessed from the file name", kinds === "resume,job", kinds);

    // A screenshot of a job posting: drawn in the page, saved as a PNG, uploaded like any file.
    const png = await page.eval<string>(`(() => {
      const c = document.createElement('canvas'); c.width = 1200; c.height = 420;
      const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
      x.fillStyle = '#000'; x.font = 'bold 44px Arial'; x.fillText('Staff Engineer, Payments', 40, 80);
      x.font = '32px Arial';
      x.fillText('Initech is hiring an engineer to lead payment reliability.', 40, 170);
      x.fillText('You will own retries, ledgers and incident reviews.', 40, 230);
      x.fillText('Five years of backend experience required.', 40, 290);
      return c.toDataURL('image/png').split(',')[1];
    })()`);
    const pngPath = path.join(outDir, "job-posting.png");
    fs.writeFileSync(pngPath, Buffer.from(png, "base64"));
    await page.setFiles("[data-testid=document-file]", [pngPath]);
    const read = await page.waitFor(`document.querySelectorAll('[data-testid=document]').length === 3`, 90_000);
    const imageText = await page.eval<string>(`[...document.querySelectorAll('[data-testid=document-text]')].map((n) => n.textContent).find((t) => /Initech/i.test(t)) ?? ''`);
    record("documents: an image's text is read with OCR on the device", read && /Initech/i.test(imageText) && /payment reliability/i.test(imageText), imageText.slice(0, 80));
    const error = await page.eval<string>(`document.querySelector('[data-testid=document-error]')?.textContent ?? ''`);
    record("documents: no extraction errors", !error, error);
    const summary = await page.eval<string>(`document.querySelector('[data-testid=profile-summary]').innerText`);
    record("documents: profile summary counts them", /3 documents/.test(summary), summary);
    await page.screenshot("6-documents-dark");
    await page.screenshot("6-documents-light", false);
    await page.send("Page.reload");
    await sleep(500);
    await page.waitFor(`document.querySelector(".shell")`, 10_000);
    await goTo(page, "2");
    const kept = await page.waitFor(`document.querySelectorAll('[data-testid=document]').length === 3`, 5000);
    record("documents: saved and restored after a reload", kept);
    const errors = rendererErrors(logs());
    record("documents: no renderer errors or CSP violations", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    page.close();
    await quit(proc);
  }
}

async function loopbackScenario() {
  const { page, proc } = await launch({ settings: { localModel: "tiny.en", interviewerSource: "system", captureMic: true } }, 9344);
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
  const server = await startServer(8796);
  const { page, proc } = await launch({ settings: { serverUrl: server.url, interviewerSource: "system" } }, 9345, { fakeMic: false });
  try {
    const nav = await page.eval<string>(`[...document.querySelectorAll('nav button, .nav button')].map((b) => b.textContent.trim()).join(',')`);
    record("ui: no Stories page", !/Stories/i.test(nav), nav);
    await goTo(page, "2");
    record("ui: Ctrl+2 opens Documents", await page.waitFor(`document.querySelector('[aria-label=Documents]:not([hidden])')`, 3000));
    await goTo(page, "3");
    record("ui: Ctrl+3 opens History", await page.waitFor(`document.querySelector('[aria-label=History]:not([hidden])')`, 3000));
    await goTo(page, "4");
    const settingsOpen = await page.waitFor(`document.querySelector('[aria-label=Settings]:not([hidden])')`, 3000);
    record("ui: Ctrl+4 opens Settings", settingsOpen);
    const whisper = await page.waitFor(`document.querySelector('[data-testid=download-model]')`, 3000);
    record("ui: Settings offers the Whisper model download", whisper);
    const note = await page.waitFor(`/OpenAI ${MODEL}/.test(document.querySelector('[data-testid=model-note]')?.textContent ?? '')`, 5000);
    record("ui: Settings names the OpenAI model the server uses", note, await page.eval<string>(`document.querySelector('[data-testid=model-note]')?.textContent ?? ''`));
    const legacy = await page.eval<boolean>(`Boolean(document.querySelector('input[aria-label="Ollama address"]')) || /Deepgram|Claude|Ollama/.test(document.querySelector('[aria-label=Settings]').innerText)`);
    record("ui: no Ollama, Claude or Deepgram settings left", !legacy);
    await page.screenshot("8-settings-dark");
    await page.screenshot("8-settings-light", false);
    await goTo(page, "1");
    await askTyped(page, "Can you debug this retry algorithm and explain its complexity?");
    const asked = await page.waitFor(`/retry algorithm/.test(${heardQuestion} ?? '') && ${answerDone}`, 10_000);
    record("ui: a typed question is shown on the answer card and answered", asked);
    const bridge = await page.eval<string>(`document.querySelector('[data-testid=answer-bridge]')?.innerText ?? ''`);
    record("ui: an opening line for a coding question shows above the answer", /Start with/i.test(bridge) && /(problem|approach|inputs)/i.test(bridge), bridge.replace(/\s+/g, " "));
    await page.screenshot("9-typed-question");
    const calls = server.openai.requests.length;
    await askTyped(page, "Hi, how are you?");
    const greeted = await page.waitFor(`/Instant reply/.test(document.querySelector('[data-testid=answer-status]')?.textContent ?? '') && /^Say/i.test(document.querySelector('[data-testid=answer-bridge]')?.innerText ?? '')`, 3000);
    record("ui: a greeting is answered at once by its opening line, with no request", greeted && server.openai.requests.length === calls, await page.eval<string>(`document.querySelector('[data-testid=answer-bridge]')?.innerText ?? ''`));
  } finally {
    page.close();
    await quit(proc);
    await server.close();
  }
}

/** The web build (apps/web/dist) in a plain Chromium page: browser storage, no desktop bridge. */
async function webScenario(variant: "preview" | "dev" = "preview") {
  const dev = variant === "dev";
  const server = await startServer(8792);
  const viteArgs = dev ? ["--port", "5185", "--strictPort"] : ["preview", "--port", "5185", "--strictPort"];
  const preview = spawn(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), ...viteArgs], {
    cwd: path.join(root, "apps/web"),
    stdio: "ignore",
  });
  for (let i = 0; i < 60; i += 1) {
    if (await fetch("http://localhost:5185/").then((res) => res.ok, () => false)) break;
    await sleep(250);
  }
  // The profile is kept between runs so Whisper's model stays cached; settings are reset below.
  const profile = path.join(outDir, "web-profile");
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
      localStorage.clear();
      localStorage.setItem("swiftcue.settings.v1", JSON.stringify(${JSON.stringify({ serverUrl: server.url, localModel: "tiny.en", interviewerSource: "microphone" })}));
      localStorage.setItem("swiftcue.documents.v1", JSON.stringify([${JSON.stringify(RESUME_DOC)}]));
      window.__beforeReload = true;
      location.reload();
    })()`);
    await page.waitFor(`!window.__beforeReload && document.readyState === "complete" && document.querySelector(".shell")`, 15_000);
    const tag = dev ? "web (dev server)" : "web";
    record(`${tag}: no desktop bridge, no Keep on top`, await page.eval<boolean>(`!window.swiftcue && ![...document.querySelectorAll('.switch')].some(s => s.getAttribute('aria-label') === 'Keep on top')`));
    await page.click("Start listening");
    const heard = await page.waitFor(`/product manager/i.test(${heardQuestion} ?? '')`, 240_000);
    record(`${tag}: Whisper in the browser hears the spoken question`, heard, ((await page.eval<string>(heardQuestion)) ?? "nothing heard").replace(/\s+/g, " ").slice(0, 100));
    const answered = await page.waitFor(`${answerDone} && /I held the release/.test(${answerText} ?? '')`, 30_000);
    record(`${tag}: the answer streamed in the browser (SSE through CORS)`, answered);
    await page.screenshot(dev ? "11-web-dev" : "10-web-answer");
    if (!dev) {
      const shareText = await page.eval<string>(`document.querySelector('[data-testid=solve-card]')?.textContent ?? ''`);
      record("web: the screen solver says a browser can't hide from sharing", /can't hide this page from screen sharing/.test(shareText));
      await goTo(page, "4");
      const note = await page.waitFor(`/Not available in a browser/.test(document.querySelector('[aria-label=Settings] [aria-label=Overlay]')?.textContent ?? '')`, 3000);
      record("web: Settings explains the overlay is part of the Windows app", note);
      await goTo(page, "1");
      // Chromium's picker is auto-accepted here, so a shared frame should reach OCR and the solver.
      await page.eval(`document.querySelector('[data-testid=capture-solve]').click()`);
      const outcome = await page.waitFor(
        `document.querySelector('[data-testid=solve-card]')?.classList.contains('done') && /def two_sum/.test(document.querySelector('[data-testid=solve-text]')?.innerText ?? '') || document.querySelector('[data-testid=solve-error]')`,
        60_000,
      );
      const error = await page.eval<string>(`document.querySelector('[data-testid=solve-error]')?.textContent ?? ''`);
      record("web: capture reads a shared frame's text and solves it (or explains why not)", outcome, error || "solved from a shared frame");
    }
    page.close();
  } finally {
    browser.kill();
    preview.kill();
    await server.close();
    await sleep(500);
  }
}

// ---------- Overlay and screen solver ----------

/** How much of a screen rectangle looks like SwiftCue, as seen by a separate app capturing the screen. */
async function probeScreen(rect: { x: number; y: number; w: number; h: number }): Promise<number> {
  const probe = spawn(electron, [path.join(root, "tests/e2e/fixtures/screen-probe.cjs"), String(rect.x), String(rect.y), String(rect.w), String(rect.h)], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  let out = "";
  probe.stdout?.on("data", (d) => (out += d));
  await new Promise((resolve) => probe.on("exit", resolve));
  const line = /PROBE (.*)/.exec(out)?.[1];
  if (!line) throw new Error("The screen probe printed nothing");
  return (JSON.parse(line) as { swiftcue: number }).swiftcue;
}

/** Shows a coding problem on screen (another app's window), for the solver to read. */
async function showProblem(): Promise<ChildProcess> {
  const win = spawn(electron, [path.join(root, "tests/e2e/fixtures/problem-window.cjs")], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise<void>((resolve) => {
    const done = setTimeout(resolve, 8000);
    win.stdout?.on("data", (d) => {
      if (String(d).includes("READY")) {
        clearTimeout(done);
        resolve();
      }
    });
  });
  return win;
}

/** Presses keys through Windows (SendInput), as a person would: proves the global shortcut, not just the code behind it. */
function sendKeys(keys: string) {
  const ps = spawn("powershell", ["-NoProfile", "-Command", `(New-Object -ComObject WScript.Shell).SendKeys('${keys}')`], { stdio: "ignore" });
  return new Promise((resolve) => ps.on("exit", resolve));
}

async function overlayScenario() {
  const server = await startServer(8793, { mock: { thinkingMs: 400, wordMs: 12 } });
  const { page, proc, logs } = await launch(
    { settings: { serverUrl: server.url, interviewerSource: "system" }, documents: [RESUME_DOC] },
    9347,
    { fakeMic: false },
  );
  let overlay: Page | null = null;
  let problem: ChildProcess | null = null;
  const solveRequests = () => server.openai.requests.filter((r) => isSolve(r.body));
  try {
    // Global shortcuts are registered with Windows and reported in Settings.
    await goTo(page, "4");
    await page.waitFor(`document.querySelector('[data-testid=shortcut-state-toggleOverlay]')`, 5000);
    const states = await page.eval<string[]>(`[...document.querySelectorAll('[data-testid^=shortcut-state-]')].map((e) => e.dataset.testid.replace('shortcut-state-', '') + '=' + e.textContent)`);
    record("overlay: all five global shortcuts registered with Windows", states.length === 5 && states.every((s) => s.endsWith("=Active")), states.join(", "));
    await page.eval(`document.querySelector('[aria-label=Settings] [aria-label=Overlay]').scrollIntoView({ block: "start" })`);
    await page.screenshot("12-settings-overlay-shortcuts");
    await goTo(page, "1");

    // Open the overlay from the session.
    await page.eval(`document.querySelector('[data-testid=overlay-toggle]').click()`);
    overlay = await Page.connect(9347, "#overlay");
    await overlay.send("Page.enable");
    const shown = await overlay.waitFor(`document.querySelector('[data-testid=overlay] .ov-head')`, 8000);
    record("overlay: opens as its own always-on-top window", shown);
    const pressed = await page.waitFor(`document.querySelector('[data-testid=overlay-toggle]')?.getAttribute('aria-pressed') === 'true'`, 3000);
    record("overlay: the dashboard knows it is showing", pressed);
    const hidden = await overlay.waitFor(`document.querySelector('[data-testid=ov-protected]')?.textContent === 'Hidden from screen capture'`, 3000);
    record("overlay: content protection is on (excluded from screen capture)", hidden);

    // A question asked in the dashboard streams into the overlay.
    await askTyped(page, "Tell me about a time you disagreed with a product manager");
    const mirrored = await overlay.waitFor(`/I held the release/.test(document.querySelector('[data-testid=ov-answer]')?.innerText ?? '') && /product manager/.test(document.querySelector('[data-testid=ov-question]')?.textContent ?? '')`, 15_000);
    record("overlay: shows the question and the streamed AI answer", mirrored, (await overlay.eval<string>(`document.querySelector('[data-testid=ov-question]')?.textContent ?? ''`)).slice(0, 60));
    await overlay.screenshot("13-overlay-answer");

    // A coding problem on screen; the overlay's capture button reads it with OCR and sends the text.
    problem = await showProblem();
    await overlay.eval(`document.querySelector('[data-testid=ov-capture]').click()`);
    const reading = await overlay.waitFor(`/Reading the screen|Solving|Thinking/.test(document.querySelector('[data-testid=ov-body]')?.textContent ?? '')`, 8000);
    record(
      "overlay: capture switches to the solver and shows its progress",
      reading,
      reading ? "" : await page.eval<string>(`document.querySelector('[data-testid=solve-error]')?.textContent || document.querySelector('[data-testid=solve-status]')?.textContent || 'no status'`),
    );
    const solved = await overlay.waitFor(`/def two_sum/.test(document.querySelector('[data-testid=ov-solve]')?.innerText ?? '')`, 60_000);
    record("overlay: the solution streams into the overlay", solved, solved ? "" : await page.eval<string>(`document.querySelector('[data-testid=solve-error]')?.textContent ?? ''`));
    const inMain = await page.waitFor(`document.querySelector('[data-testid=solve-card]')?.classList.contains('done') && /def two_sum/.test(document.querySelector('[data-testid=solve-text]')?.innerText ?? '')`, 15_000);
    record(
      "solver: the same solution is in the dashboard, with a copyable code block",
      inMain && (await page.eval<boolean>(`[...document.querySelectorAll('[data-testid=solve-card] .code-bar button')].some((b) => b.textContent.includes('Copy'))`)),
      `${solveRequests().length} solve request(s)`,
    );
    const sent = solveRequests()[0]?.body;
    const screenText = screenTextOf(sent);
    record(
      "solver: only the text read from the screen was sent (no image), with the deeper reasoning effort",
      /two numbers/i.test(screenText) && /target/i.test(screenText) && !JSON.stringify(sent ?? {}).includes("base64") && (sent?.reasoning as { effort?: string } | undefined)?.effort === "medium",
      screenText.replace(/\s+/g, " ").slice(0, 100),
    );
    const readBlock = await page.eval<string>(`document.querySelector('[data-testid=solve-screen-text]')?.textContent ?? ''`);
    record("solver: the dashboard shows the text it read", /Two Sum/i.test(readBlock), readBlock.replace(/\s+/g, " ").slice(0, 80));
    await overlay.screenshot("14-overlay-solution");
    await page.screenshot("15-session-solver");

    // Region: drag over the top-left of the capture, where the problem's title is; solve just that.
    await page.click("Solve a region");
    await page.waitFor(`document.querySelector('.region-box img')?.complete`, 3000);
    await page.eval(`document.querySelector('.region-box').scrollIntoView({ block: "center" })`);
    await sleep(200);
    const box = await page.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('.region-box').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const mouse = (type: string, x: number, y: number) => page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    await mouse("mousePressed", box.x + 2, box.y + 2);
    await mouse("mouseMoved", box.x + box.w * 0.3, box.y + box.h * 0.3);
    await mouse("mouseMoved", box.x + box.w * 0.6, box.y + box.h * 0.5);
    await mouse("mouseReleased", box.x + box.w * 0.6, box.y + box.h * 0.5);
    await page.click("Solve selection");
    for (let i = 0; i < 300 && solveRequests().length < 2; i += 1) await sleep(100);
    await page.waitFor(`document.querySelector('[data-testid=solve-card]')?.classList.contains('done') || document.querySelector('[data-testid=solve-error]')`, 15_000);
    const regionText = screenTextOf(solveRequests()[1]?.body);
    record(
      "solver: a dragged region reads only that part",
      regionText.length > 0 && regionText.length < screenText.length,
      `${regionText.length} of ${screenText.length} characters`,
    );
    problem.kill();
    problem = null;

    // Click-through, opacity: from the overlay, reflected in the dashboard.
    await overlay.eval(`document.querySelector('[data-testid=ov-click-through]').click()`);
    const through = await overlay.waitFor(`document.querySelector('[data-testid=ov-click-through-on]')`, 3000);
    record("overlay: click-through turns on (and says how to turn it off)", through);
    await overlay.eval(`window.swiftcue.sendOverlay({ type: "clickThrough", on: false })`);
    await overlay.eval(`window.swiftcue.sendOverlay({ type: "opacity", value: 0.6 })`);
    await goTo(page, "4");
    const synced = await page.waitFor(`document.querySelector('[aria-label=Settings] input[aria-label="Overlay opacity"]')?.value === '60'`, 3000);
    record("overlay: its opacity slider is saved to Settings", synced);

    // Another app captures the screen where the overlay is: with protection on it must not see SwiftCue.
    await overlay.eval(`window.swiftcue.sendOverlay({ type: "opacity", value: 1 })`);
    await sleep(400);
    const rect = await overlay.eval<{ x: number; y: number; w: number; h: number }>(
      `({ x: window.screenX + 20, y: window.screenY + 60, w: Math.max(40, window.outerWidth - 40), h: Math.max(40, window.outerHeight - 120) })`,
    );
    const seenProtected = await probeScreen(rect);

    // Turning protection off is reflected live in the overlay.
    await page.eval(`document.querySelector('[aria-label=Settings] button[role=switch][aria-label="Hide SwiftCue from screen sharing"]').click()`);
    const visible = await overlay.waitFor(`document.querySelector('[data-testid=ov-protected]')?.textContent === 'Visible to screen capture'`, 3000);
    record("overlay: turning off 'Hide from screen sharing' removes the protection", visible);
    await sleep(400);
    const seenUnprotected = await probeScreen(rect);
    record(
      "overlay: another app's screen capture can't see it while protected, and can once protection is off",
      seenUnprotected > 0.5 && seenProtected < seenUnprotected / 2,
      `SwiftCue pixels seen: ${Math.round(seenProtected * 100)}% protected, ${Math.round(seenUnprotected * 100)}% unprotected`,
    );

    // The global shortcut, pressed through Windows, hides the overlay.
    await sendKeys("^+ ");
    const toggled = await page.waitFor(`document.querySelector('[data-testid=overlay-toggle]')?.getAttribute('aria-pressed') === 'false'`, 4000);
    record("overlay: Ctrl+Shift+Space from Windows hides it", toggled);
    await sendKeys("^+ ");
    const back = await page.waitFor(`document.querySelector('[data-testid=overlay-toggle]')?.getAttribute('aria-pressed') === 'true'`, 4000);
    record("overlay: and shows it again", back);

    const errors = rendererErrors(logs());
    record("overlay: no renderer errors or CSP violations", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    problem?.kill();
    overlay?.close();
    page.close();
    await quit(proc);
    await server.close();
  }
}

// ---------- History, accounts, updates, crash reports ----------

async function historyScenario() {
  const server = await startServer(8794);
  const { page, proc, userData } = await launch(
    { settings: { serverUrl: server.url, localModel: "tiny.en", interviewerSource: "microphone" }, documents: [RESUME_DOC] },
    9348,
  );
  try {
    await page.click("Start listening");
    const heard = await page.waitFor(`/product manager/i.test(${heardQuestion} ?? '') && ${answerDone}`, 240_000);
    record("history: the spoken question is heard and answered", heard);
    const whole = await page.waitFor(`/deadline/i.test(${transcriptText} ?? '') && /deadline/i.test(${heardQuestion} ?? '') && ${answerDone}`, 30_000);
    record(
      "history: the end of the question arrives after the early start, and the answer card follows it",
      whole,
      `${((await page.eval<string>(heardQuestion)) ?? "").replace(/\s+/g, " ").slice(0, 120)} | ${server.openai.requests.length} request(s)`,
    );
    await page.click("Stop listening");
    await page.waitFor(`document.querySelector('[data-testid=listen]')?.textContent.includes('Start')`, 5000);
    await askTyped(page, "Why do you want to work here?");
    await page.waitFor(`${answerDone} && /work here/.test(${answerText} ?? '')`, 10_000);
    await page.click("Clear");

    await goTo(page, "3");
    const listed = await page.waitFor(`document.querySelectorAll('[data-testid=history-list] li').length === 1`, 5000);
    record("history: Clear ends the session and it is listed", listed);
    const stats = await page.eval<string>(`document.querySelector('[data-testid=session-stats]')?.innerText ?? ''`);
    record("history: the report counts both questions", /Questions\s*2/i.test(stats), stats.replace(/\s+/g, " "));
    const questions = await page.eval<string>(`document.querySelector('[data-testid=history-questions]')?.innerText ?? ''`);
    record(
      "history: the questions are kept in order",
      /product manager[\s\S]*work here/i.test(questions),
      questions.replace(/\s+/g, " ").slice(0, 160),
    );

    await page.eval(`document.querySelector('[data-testid=write-debrief]').click()`);
    const debrief = await page.waitFor(`/What to improve/i.test(document.querySelector('[data-testid=debrief-text]')?.innerText ?? '') && document.querySelector('[data-testid=write-debrief]')`, 10_000);
    record("history: the AI debrief streams in", debrief);
    const sent = server.openai.requests.at(-1)!.body;
    const input = String(sent.input);
    record(
      "history: the debrief request carries the transcript and the questions, with the deeper reasoning effort",
      /<transcript>/.test(input) && /product manager/i.test(input) && /work here/.test(input) && (sent.reasoning as { effort?: string } | undefined)?.effort === "medium",
    );
    await page.screenshot("16-history-dark");
    await page.screenshot("16-history-light", false);

    // Mark the old page, so the wait below can't match it before the reload replaces it.
    await page.eval(`window.__beforeReload = true; location.reload()`);
    await page.waitFor(`!window.__beforeReload && document.querySelector(".shell")`, 10_000);
    await goTo(page, "3");
    const kept = await page.waitFor(`/What to improve/i.test(document.querySelector('[data-testid=debrief-text]')?.innerText ?? '')`, 5000);
    record("history: sessions and the debrief are kept after a restart", kept);

    await page.click("Delete");
    await page.click("Delete for good");
    const gone = await page.waitFor(`document.querySelector('[data-testid=history-empty]')`, 3000);
    record("history: delete asks twice, then removes the session", gone);
    page.close();
    await quit(proc);
    saveModelCache(userData);
  } finally {
    page.close();
    await quit(proc);
    await server.close();
  }
}

async function accountScenario() {
  const dataDir = path.join(outDir, `server-data-${Date.now()}`);
  fs.rmSync(dataDir, { recursive: true, force: true });
  const stripeApi = await startMockStripe();
  const webhookSecret = "whsec_e2e";
  const server = await startServer(8795, {
    config: {
      accountsDb: path.join(dataDir, "accounts.db"),
      crashDir: path.join(dataDir, "crashes"),
      billing: { secretKey: "sk_test_e2e", webhookSecret, pricePro: "price_pro", priceCredits: "price_credits", publicUrl: "http://127.0.0.1:8795", api: stripeApi.api },
    },
  });
  const app = server.app;
  // The spoken question plays when listening starts: plans are measured in live-session time.
  const seed = { settings: { serverUrl: server.url, localModel: "tiny.en", interviewerSource: "microphone" }, documents: [RESUME_DOC] };
  let run = await launch(seed, 9349);
  try {
    let { page } = run;
    await askTyped(page, "Why do you want to work here?");
    const refused = await page.waitFor(`/Sign in to your SwiftCue account/.test(document.querySelector('[data-testid=answer-error]')?.textContent ?? '')`, 8000);
    record("account: a server with accounts refuses AI answers until you sign in, and says so", refused);

    await goTo(page, "4");
    await page.waitFor(`document.querySelector('[data-testid=account-form]')`, 5000);
    await page.click("Create account");
    await typeInto(page, 'input[aria-label="Email"]', "e2e@example.com");
    await typeInto(page, 'input[aria-label="Password"]', "a long password");
    await page.eval(`document.querySelector('[data-testid=account-submit]').click()`);
    const signedIn = await page.waitFor(`document.querySelector('[data-testid=account-email]')?.textContent === 'e2e@example.com'`, 8000);
    record("account: create an account in Settings", signedIn, await page.eval<string>(`document.querySelector('[data-testid=account-plan]')?.textContent ?? ''`));
    await page.screenshot("17-account-free");

    const stored = fs.readFileSync(path.join(run.userData, "account.json"), "utf8");
    record("account: the sign-in token is stored encrypted (Windows DPAPI), not in plain text", /"encrypted"/.test(stored) && !stored.includes("e2e@example.com"));

    const freeTime = await page.waitFor(`/Session time\\s*0 s \\/ 15 min/.test(document.querySelector('[data-testid=account-usage]')?.innerText ?? '')`, 5000);
    record("account: Free shows 15 minutes of session time a month", freeTime, await page.eval<string>(`(document.querySelector('[data-testid=account-usage]')?.innerText ?? '').split('\\n').slice(0, 2).join(' ')`));

    await goTo(page, "1");
    await page.click("Regenerate");
    const needsSession = await page.waitFor(`/Start listening to start a session/.test(document.querySelector('[data-testid=answer-error]')?.textContent ?? '')`, 8000);
    record("account: outside a live session, answers wait and the card says to start listening", needsSession, await page.eval<string>(`document.querySelector('[data-testid=answer-error]')?.textContent ?? ''`));

    await page.click("Start listening");
    const listening = await page.waitFor(`document.querySelector('[data-testid=chip-room]')`, 240_000);
    const clock = await page.waitFor(`/^1[45] min left$/.test(document.querySelector('[data-testid=time-left]')?.textContent ?? '')`, 10_000);
    record("account: listening starts the session clock, and the time left shows", listening && clock, await page.eval<string>(`document.querySelector('[data-testid=time-left]')?.textContent ?? ''`));
    const answered = await page.waitFor(`${answerDone} && /I held the release/.test(${answerText} ?? '')`, 60_000);
    record("account: in a live session, the AI answer works", answered);
    const model = await page.eval<string>(`document.querySelector('[data-testid=answer-model]')?.textContent ?? ''`);
    record("account: the answer card names the server's model", model === MODEL, model);
    await sleep(2000);
    await page.click("Stop listening");
    await sleep(800);
    await goTo(page, "4");
    await page.click("Refresh");
    const used = await page.waitFor(`/Session time\\s*\\d+ (s|min) \\/ 15 min/.test(document.querySelector('[data-testid=account-usage]')?.innerText ?? '') && !/Session time\\s*0 s/.test(document.querySelector('[data-testid=account-usage]')?.innerText ?? '')`, 5000);
    record("account: the session's time counts against Free, not the answers in it", used, await page.eval<string>(`(document.querySelector('[data-testid=account-usage]')?.innerText ?? '').split('\\n').slice(0, 2).join(' ')`));
    const usage = await page.eval<string>(`document.querySelector('[data-testid=account-usage]')?.innerText ?? ''`);
    record("account: usage has no transcription minutes (speech to text runs on the device)", !/transcri/i.test(usage));

    // Stripe confirms a Pro subscription (signed webhook, as Stripe would send it).
    const signer = new Stripe("sk_test_e2e");
    const user = (app.services.accounts as unknown as { db: { prepare(s: string): { get(): { id: string } } } }).db.prepare("SELECT id FROM users").get();
    const payload = JSON.stringify({
      id: "evt_e2e_pro",
      object: "event",
      type: "checkout.session.completed",
      data: { object: { object: "checkout.session", mode: "subscription", client_reference_id: user.id, customer: "cus_e2e", subscription: "sub_e2e" } },
    });
    await fetch(`${server.url}/v1/billing/webhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Stripe-Signature": signer.webhooks.generateTestHeaderString({ payload, secret: webhookSecret }) },
      body: payload,
    });
    await page.click("Refresh");
    const pro = await page.waitFor(`document.querySelector('[data-testid=account-plan]')?.textContent === 'Pro' && /\\/ 3 h 00 min/.test(document.querySelector('[data-testid=account-usage]')?.innerText ?? '')`, 5000);
    record("account: after Stripe's webhook the plan shows Pro, with 3 hours a month", pro);
    await page.screenshot("18-account-pro");

    // Signed in survives a restart (the encrypted token is read back).
    await closeApp(page, run.proc);
    run = await launch(seed, 9349, { keepData: true });
    page = run.page;
    await goTo(page, "4");
    const remembered = await page.waitFor(`document.querySelector('[data-testid=account-email]')?.textContent === 'e2e@example.com'`, 8000);
    record(
      "account: still signed in after restarting SwiftCue",
      remembered,
      remembered ? "" : `${await page.eval<string>(`(document.querySelector('[aria-label=Account]')?.innerText ?? 'no account card').slice(0, 160)`)} | account.json: ${fs.existsSync(path.join(run.userData, "account.json"))}`,
    );

    // Out of time: the app says why and what to do.
    app.services.accounts!.setSubscription(user.id, "cus_e2e", "canceled");
    app.services.accounts!.charge(user.id, 100_000);
    await goTo(page, "1");
    await page.click("Start listening");
    const noTime = await page.waitFor(`document.querySelector('[data-testid=session-no-time]') && document.querySelector('[data-testid=time-left]')?.textContent === 'No time left'`, 240_000);
    if (!noTime) await page.screenshot("19-account-no-time-debug");
    record(
      "account: with no time left, listening still works and a notice says answers are paused",
      noTime,
      noTime ? "" : await page.eval<string>(`[document.querySelector('[data-testid=status]')?.textContent, document.querySelector('[data-testid=time-left]')?.textContent, document.querySelector('[data-testid=session-error]')?.textContent, document.querySelector('section.page:not([hidden])')?.getAttribute('aria-label')].join(' | ')`),
    );
    await askTyped(page, "What is your greatest strength?");
    const limit = await page.waitFor(`/used this month's session time. Upgrade to Pro or buy more minutes/.test(document.querySelector('[data-testid=answer-error]')?.textContent ?? '')`, 8000);
    record("account: at the plan limit, the answer card explains how to continue", limit, await page.eval<string>(`document.querySelector('[data-testid=answer-error]')?.textContent ?? ''`));
    await page.screenshot("19-account-no-time");
    await page.click("Stop listening");

    // Crash reports: off by default; once on, errors reach the server.
    const crashDir = path.join(dataDir, "crashes");
    await page.eval(`window.dispatchEvent(new ErrorEvent("error", { message: "e2e error before consent", error: new Error("e2e error before consent") }))`);
    await sleep(800);
    const before = fs.existsSync(crashDir) ? fs.readdirSync(crashDir).length : 0;
    await goTo(page, "4");
    await page.eval(`document.querySelector('button[role=switch][aria-label="Send crash reports"]').click()`);
    await sleep(500);
    await page.eval(`window.dispatchEvent(new ErrorEvent("error", { message: "e2e error after consent", error: new Error("e2e error after consent") }))`);
    let reports: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 30 && !reports.some((r) => r.message === "e2e error after consent"); i += 1) {
      await sleep(200);
      reports = app.services.crashes!.list();
    }
    record("crash reports: nothing is sent before you turn them on", before === 0);
    record("crash reports: once on, a JavaScript error reaches your server with version and stack", reports.some((r) => r.message === "e2e error after consent" && r.source === "renderer" && r.version === APP_VERSION && String(r.stack).includes("e2e error")));

    // A native crash: Crashpad writes a minidump and uploads it to the server.
    // A crashed page never answers, so don't wait for a reply.
    await Promise.race([page.send("Page.crash").catch(() => undefined), sleep(1000)]);
    let native = false;
    for (let i = 0; i < 50 && !native; i += 1) {
      await sleep(300);
      native = app.services.crashes!.list().some((r) => r.kind === "native");
    }
    record("crash reports: a renderer crash uploads a minidump to your server", native);
  } finally {
    run.page.close();
    await quit(run.proc);
    await server.close();
    await stripeApi.close();
  }
}

/** A local update feed in electron-updater's "generic" format, offering the next patch version. */
async function startUpdateFeed() {
  const installer = Buffer.from("not a real installer: the e2e run never installs it");
  const sha512 = createHash("sha512").update(installer).digest("base64");
  const file = `SwiftCue-Setup-${NEXT_VERSION}.exe`;
  const latest = `version: ${NEXT_VERSION}\nfiles:\n  - url: ${file}\n    sha512: ${sha512}\n    size: ${installer.length}\npath: ${file}\nsha512: ${sha512}\nreleaseDate: '2026-11-27T00:00:00.000Z'\n`;
  const hits: string[] = [];
  const feed = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    if (req.url?.startsWith("/latest.yml")) return void res.writeHead(200, { "Content-Type": "text/yaml" }).end(latest);
    if (req.url?.startsWith(`/${file}`)) return void res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Length": installer.length }).end(installer);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => feed.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(feed.address() as AddressInfo).port}`, hits, close: () => new Promise<void>((r) => feed.close(() => r())) };
}

async function updatesScenario() {
  const feed = await startUpdateFeed();
  const { page, proc } = await launch({ settings: {} }, 9350, { fakeMic: false, env: { SWIFTCUE_UPDATE_URL: feed.url } });
  try {
    const ready = await page.waitFor(`document.querySelector('[data-testid=update-ready]')`, 20_000);
    record("updates: a newer version is found, downloaded and checked (sha512)", ready, feed.hits.join(" "));
    await goTo(page, "4");
    const text = await page.eval<string>(`document.querySelector('[data-testid=update-status]')?.textContent ?? ''`);
    record(`updates: Settings offers to restart into ${NEXT_VERSION}`, text.includes(`Version ${NEXT_VERSION} is ready`), text);
    await page.eval(`document.querySelector('[aria-label=About]')?.scrollIntoView({ block: "center" })`);
    await page.screenshot("19-settings-about-update");
  } finally {
    page.close();
    await quit(proc);
    await feed.close();
  }
}

const SCENARIOS: Record<string, () => Promise<void>> = {
  session: sessionScenario,
  offline: offlineScenario,
  documents: documentsScenario,
  ui: uiScenario,
  overlay: overlayScenario,
  history: historyScenario,
  account: accountScenario,
  updates: updatesScenario,
  web: () => webScenario("preview"),
  webdev: () => webScenario("dev"),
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
