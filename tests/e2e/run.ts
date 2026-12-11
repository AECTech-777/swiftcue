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
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, configFromEnv } from "../../apps/server/src/app.ts";
import { startMockAnthropic } from "../../apps/server/tests/mockAnthropic.ts";
import { startMockStripe } from "../../apps/server/tests/mockStripe.ts";
import Stripe from "stripe";
import { startMockDeepgram } from "../../packages/app/tests/mockDeepgram.ts";
import { startMockOllama } from "../../packages/app/tests/mockOllama.ts";
import { ensureFixtures } from "./fixtures/make-fixtures.ts";

const root = fileURLToPath(new URL("../..", import.meta.url));
const desktop = path.join(root, "apps/desktop");
const outDir = path.join(root, "tests/e2e/.output");
const wav = path.join(root, "tests/e2e/fixtures/question.wav");
const electron = createRequire(path.join(desktop, "package.json"))("electron") as string;
/** The version the built app reports, and the "newer" one the update feed offers (next patch). */
const APP_VERSION = (JSON.parse(fs.readFileSync(path.join(desktop, "package.json"), "utf8")) as { version: string }).version;
const NEXT_VERSION = APP_VERSION.replace(/(\d+)$/, (patch) => String(Number(patch) + 1));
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
  text: "Jordan Lee. Senior Engineer at Acme Billing, 2021 to 2025. Cut failed payments from 2.0% to 1.3%.",
  enabled: true,
  source: "paste",
  addedAt: 1,
};

/** Claude/Ollama stand-in answer: proves the profile and the question reached the model. */
function systemText(body: Record<string, unknown>): string {
  return (body.system as Array<{ text: string }>).map((block) => block.text).join("\n");
}

function groundedAnswer(system: string, question: string): string {
  const fromResume = system.includes("Acme Billing") ? "At Acme Billing, " : "";
  const fromStory = system.includes('<story title="Billing release">') ? "I held the release until we fixed the retry bug." : "I would need to check.";
  return `${fromResume}${fromStory}\n- Asked: ${question.slice(0, 60)}\n- Showed the failure log\n- Shipped the fix behind a flag`;
}

function questionOf(text: string): string {
  return /<question[^>]*>\n([\s\S]*?)\n<\/question>/.exec(text)?.[1] ?? "";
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
    fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify(seed.settings));
    fs.writeFileSync(path.join(userData, "stories.json"), JSON.stringify([sampleStory()]));
    if (seed.documents) fs.writeFileSync(path.join(userData, "documents.json"), JSON.stringify(seed.documents));
    fs.writeFileSync(
      path.join(userData, "routine.json"),
      JSON.stringify([{ id: "about", answer: "I build billing systems that fail safely.", storyId: null }]),
    );
  }
  // Keep the Whisper model cache between runs: Chromium keeps it under the profile's Cache Storage.
  const cache = path.join(outDir, "model-cache");
  fs.mkdirSync(cache, { recursive: true });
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
  await page.click("Show cue");
}

const goTo = (page: Page, key: string) => page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(key)}, ctrlKey: true }))`);

async function quit(proc: ChildProcess) {
  proc.kill();
  await sleep(600);
}

/** Closes SwiftCue the way a person does (closing its window), so Chromium saves its state. */
async function closeApp(page: Page, proc: ChildProcess) {
  const exited = new Promise((resolve) => proc.once("exit", resolve));
  await Promise.race([page.eval("window.close()").catch(() => undefined), sleep(1000)]);
  await Promise.race([exited, sleep(8000)]);
  proc.kill();
  await sleep(300);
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
const answerText = `document.querySelector('[data-testid=answer-text]')?.innerText`;
const answerDone = `document.querySelector('[data-testid=answer-card]')?.classList.contains('done')`;
const transcriptText = `document.querySelector('[data-testid=transcript]')?.innerText`;

// ---------- Scenarios ----------

async function cloudScenario() {
  const deepgram = await startMockDeepgram({
    apiKey: "e2e-key",
    script: ["Tell me about a time you disagreed with a product manager about a missed deadline."],
    afterMs: 1800,
    wordMs: 140,
  });
  const anthropic = await startMockAnthropic({
    firstTokenMs: 250,
    wordMs: 30,
    answer: (body) => groundedAnswer(systemText(body), questionOf((body.messages as Array<{ content: string }>)[0]!.content)),
  });
  const config = {
    ...configFromEnv({}),
    deepgramApiKey: "e2e-key",
    deepgramApiUrl: deepgram.apiUrl,
    deepgramListenUrl: deepgram.listenUrl,
    anthropicApiKey: anthropic.apiKey,
    anthropicBaseUrl: anthropic.url,
  };
  const server = serve({ fetch: createApp(config).fetch, hostname: "127.0.0.1", port: 8791 });
  const { page, proc, logs } = await launch(
    { settings: { mode: "cloud", serverUrl: "http://127.0.0.1:8791", interviewerSource: "microphone" }, documents: [RESUME_DOC] },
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
    const answered = await page.waitFor(`${answerDone} && /I held the release/.test(${answerText} ?? '')`, 15_000);
    record("cloud AI: answer streamed from Claude through the server", answered, ((await page.eval<string>(answerText)) ?? "no answer").split("\n")[0]!);
    record("cloud AI: answer grounded in the uploaded resume and the confirmed story", /At Acme Billing, I held the release/.test((await page.eval<string>(answerText)) ?? ""));
    const startedEarly = await page.eval<boolean>(`[...document.querySelectorAll('[data-testid=answer-card] .tag')].some((t) => t.textContent === 'Started early')`);
    record("cloud AI: started from the partial question, at most one refresh", startedEarly && anthropic.requests.length <= 2, `${anthropic.requests.length} request(s), early=${startedEarly}`);
    const ttft = await page.eval<string>(`document.querySelector('[data-testid=answer-ttft]')?.textContent ?? ''`);
    record("cloud AI: time to first words is shown", /First words in \d+\.\d s/.test(ttft), ttft);
    const sent = anthropic.requests.at(-1)?.body;
    const system = JSON.stringify(sent?.system ?? "");
    record(
      "cloud AI: request carries rules, profile (cached), do-not-claim, and the question",
      system.includes("never present it as the candidate") && system.includes("ephemeral") && system.includes("missed deadline") && /product manager/.test(JSON.stringify(sent?.messages)),
    );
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
    const online = await page.waitFor(`document.querySelector('[data-testid=server-status]')?.dataset.tone === 'ok'`, 10_000);
    const statusText = await page.eval<string>(`document.querySelector('[data-testid=server-status]')?.innerText ?? 'none'`);
    record("server status: the sidebar shows the server online and ready", online && /Server online/.test(statusText), statusText.replace(/\n/g, " · "));
    const errors = logs().split(/\r?\n/).filter((l) => /Uncaught|Content Security Policy|Refused/i.test(l));
    record("cloud: no renderer errors or CSP violations", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    page.close();
    await quit(proc);
    server.close();
    await deepgram.close();
    await anthropic.close();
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

    // The sidebar says the server is offline, offers Retry, and a notice says what is paused.
    const offline = await page.waitFor(`document.querySelector('[data-testid=server-status]')?.dataset.tone === 'error'`, 10_000);
    const retry = await page.eval<boolean>(`[...document.querySelectorAll('[data-testid=server-status] button')].some((b) => b.textContent.includes('Retry'))`);
    const lost = await page.eval<string>(`document.querySelector('[data-testid=server-notice]')?.innerText ?? ''`);
    record("server status: offline with Retry, and a notice that cloud features are paused", offline && retry && /paused/.test(lost), lost.split("\n")[0]);

    // The server comes up: Retry finds it, and a notice says it is back.
    const server = serve({ fetch: createApp({ ...configFromEnv({}), deepgramApiKey: "e2e-key" }).fetch, hostname: "127.0.0.1", port: 8799 });
    try {
      await page.eval(`[...document.querySelectorAll('[data-testid=server-status] button')].find((b) => b.textContent.includes('Retry')).click()`);
      const back = await page.waitFor(`document.querySelector('[data-testid=server-status]')?.dataset.tone !== 'error'`, 10_000);
      const again = await page.eval<string>(`document.querySelector('[data-testid=server-notice]')?.innerText ?? ''`);
      record("server status: Retry reconnects, with a notice that the server is back", back && /again/.test(again), again.split("\n")[0]);
      await page.screenshot("4-server-back");
    } finally {
      server.close();
    }
  } finally {
    page.close();
    await quit(proc);
  }
}

async function localScenario() {
  const ollama = await startMockOllama({
    models: ["llama3.2:3b"],
    wordMs: 20,
    answer: (body) => {
      const messages = body.messages as Array<{ content: string }>;
      return groundedAnswer(messages[0]!.content, questionOf(messages[1]!.content));
    },
  });
  const { page, proc, logs } = await launch(
    { settings: { mode: "local", localModel: "tiny.en", interviewerSource: "microphone", ollamaUrl: ollama.url }, documents: [RESUME_DOC] },
    9343,
  );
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
    const answered = await page.waitFor(`${answerDone} && /I held the release/.test(${answerText} ?? '')`, 60_000);
    record("local AI: Ollama answered the spoken question, grounded in the profile", answered, ((await page.eval<string>(answerText)) ?? "no answer").split("\n")[0]!);
    const chat = ollama.chats.at(-1);
    record("local AI: the transcribed question reached Ollama", /product manager/i.test(JSON.stringify(chat?.messages ?? "")), `${ollama.chats.length} chat request(s)`);
    await page.screenshot("6-local-cue");
    await page.click("Stop listening");
    const errors = logs().split(/\r?\n/).filter((l) => /Uncaught|Content Security Policy|Refused to/i.test(l));
    record("local: no renderer errors or CSP violations", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    page.close();
    await quit(proc);
    await ollama.close();
  }
}

/** Upload a PDF and a Word file through the real file input; text is extracted on the device. */
async function documentsScenario() {
  const { pdf, docx } = await ensureFixtures();
  const { page, proc, logs } = await launch({ settings: { mode: "cloud" } }, 9347);
  try {
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "3", ctrlKey: true }))`);
    await page.waitFor(`document.querySelector('[aria-label=Documents]:not([hidden])')`, 3000);
    await page.screenshot("13-documents-empty");
    await page.setFiles("[data-testid=document-file]", [pdf, docx]);
    const both = await page.waitFor(`document.querySelectorAll('[data-testid=document]').length === 2`, 20_000);
    const texts = await page.eval<string>(`[...document.querySelectorAll('[data-testid=document-text]')].map((n) => n.textContent).join(' | ')`);
    const kinds = await page.eval<string>(`[...document.querySelectorAll('[data-testid=document] select')].map((s) => s.value).join(',')`);
    record("documents: PDF text extracted on the device", both && /Acme Billing, Senior Engineer/.test(texts), texts.slice(0, 80));
    record("documents: Word .docx text extracted on the device", /Globex/.test(texts) && /on-call leadership/.test(texts));
    record("documents: kind guessed from the file name", kinds === "resume,job", kinds);
    const error = await page.eval<string>(`document.querySelector('[data-testid=document-error]')?.textContent ?? ''`);
    record("documents: no extraction errors", !error, error);
    const summary = await page.eval<string>(`document.querySelector('[data-testid=profile-summary]').innerText`);
    record("documents: profile summary counts them", /2 documents/.test(summary), summary);
    await page.screenshot("14-documents-dark");
    await page.screenshot("14-documents-light", false);
    await page.send("Page.reload");
    await sleep(500);
    await page.waitFor(`document.querySelector(".shell")`, 10_000);
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "3", ctrlKey: true }))`);
    const kept = await page.waitFor(`document.querySelectorAll('[data-testid=document]').length === 2`, 5000);
    record("documents: saved and restored after a reload", kept);
    const errors = logs().split(/\r?\n/).filter((l) => /Uncaught|Content Security Policy|Refused to/i.test(l));
    record("documents: no renderer errors or CSP violations", errors.length === 0, errors.slice(0, 2).join(" | "));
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
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "5", ctrlKey: true }))`);
    const settingsOpen = await page.waitFor(`document.querySelector('[aria-label=Settings]:not([hidden])')`, 3000);
    record("ui: Ctrl+5 opens Settings", settingsOpen);
    await page.screenshot("9-settings-dark");
    await page.click("Local");
    const saved = await page.waitFor(`document.querySelector('[data-testid=download-model]')`, 3000);
    record("ui: switching to Local shows model download", saved);
    const ollamaRow = await page.eval<boolean>(`Boolean(document.querySelector('input[aria-label="Ollama address"]'))`);
    record("ui: Local mode shows the Ollama settings", ollamaRow);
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
  const anthropic = await startMockAnthropic({
    answer: (body) => {
      const content = (body.messages as Array<{ content: unknown }>)[0]!.content;
      return typeof content === "string" ? groundedAnswer(systemText(body), questionOf(content)) : SOLUTION;
    },
  });
  const server = serve({
    fetch: createApp({
      ...configFromEnv({}),
      deepgramApiKey: "e2e-key",
      deepgramApiUrl: deepgram.apiUrl,
      deepgramListenUrl: deepgram.listenUrl,
      anthropicApiKey: anthropic.apiKey,
      anthropicBaseUrl: anthropic.url,
    }).fetch,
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
    if (!dev) {
      record("web: mic audio reached the speech service via the server (CORS)", deepgram.stats.audioBytes > 32000 && deepgram.stats.peak > 3000, `${(deepgram.stats.audioBytes / 32000).toFixed(1)} s`);
      const answered = await page.waitFor(`${answerDone} && /I held the release/.test(${answerText} ?? '')`, 15_000);
      record("web: AI answer streamed in the browser (SSE through CORS)", answered);
    }
    await page.screenshot(dev ? "12-web-dev-local" : "11-web-cue");
    if (!dev) {
      const shareText = await page.eval<string>(`document.querySelector('[data-testid=solve-card]')?.textContent ?? ''`);
      record("web: the screen solver says a browser can't hide from sharing", /can't hide this page from screen sharing/.test(shareText));
      await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "5", ctrlKey: true }))`);
      const note = await page.waitFor(`/Not available in a browser/.test(document.querySelector('[aria-label=Settings] [aria-label=Overlay]')?.textContent ?? '')`, 3000);
      record("web: Settings explains the overlay is part of the Windows app", note);
      await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", ctrlKey: true }))`);
      // Chromium's picker is auto-accepted here, so a shared frame should reach the solver.
      await page.eval(`document.querySelector('[data-testid=capture-solve]').click()`);
      const outcome = await page.waitFor(
        `document.querySelector('[data-testid=solve-card]')?.classList.contains('done') && /def two_sum/.test(document.querySelector('[data-testid=solve-text]')?.innerText ?? '') || document.querySelector('[data-testid=solve-error]')`,
        15_000,
      );
      const error = await page.eval<string>(`document.querySelector('[data-testid=solve-error]')?.textContent ?? ''`);
      record("web: capture takes a frame from a shared screen and solves it (or explains why not)", outcome, error || "solved from a shared frame");
    }
    page.close();
  } finally {
    browser.kill();
    preview.kill();
    server.close();
    await deepgram.close();
    await anthropic.close();
    await sleep(500);
  }
}

// ---------- Overlay and screen solver ----------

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

/** Width and height from a base64 PNG's IHDR chunk. */
function pngSize(base64: string): { width: number; height: number } {
  const bytes = Buffer.from(base64.slice(0, 64), "base64");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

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

/** Presses keys through Windows (SendInput), as a person would: proves the global shortcut, not just the code behind it. */
function sendKeys(keys: string) {
  const ps = spawn("powershell", ["-NoProfile", "-Command", `(New-Object -ComObject WScript.Shell).SendKeys('${keys}')`], { stdio: "ignore" });
  return new Promise((resolve) => ps.on("exit", resolve));
}

async function overlayScenario() {
  const anthropic = await startMockAnthropic({
    thinkingMs: 400,
    wordMs: 12,
    answer: (body) => {
      const content = (body.messages as Array<{ content: unknown }>)[0]!.content;
      return typeof content === "string" ? groundedAnswer(systemText(body), questionOf(content)) : SOLUTION;
    },
  });
  const server = serve({
    fetch: createApp({ ...configFromEnv({}), log: null, anthropicApiKey: anthropic.apiKey, anthropicBaseUrl: anthropic.url }).fetch,
    hostname: "127.0.0.1",
    port: 8793,
  });
  const { page, proc, logs } = await launch(
    { settings: { mode: "cloud", serverUrl: "http://127.0.0.1:8793", interviewerSource: "system" }, documents: [RESUME_DOC] },
    9347,
    { fakeMic: false },
  );
  let overlay: Page | null = null;
  const solveRequests = () => anthropic.requests.filter((r) => typeof (r.body.messages as Array<{ content: unknown }>)[0]!.content !== "string");
  try {
    // Global shortcuts are registered with Windows and reported in Settings.
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "5", ctrlKey: true }))`);
    await page.waitFor(`document.querySelector('[data-testid=shortcut-state-toggleOverlay]')`, 5000);
    const states = await page.eval<string[]>(`[...document.querySelectorAll('[data-testid^=shortcut-state-]')].map((e) => e.dataset.testid.replace('shortcut-state-', '') + '=' + e.textContent)`);
    record("overlay: all five global shortcuts registered with Windows", states.length === 5 && states.every((s) => s.endsWith("=Active")), states.join(", "));
    await page.eval(`document.querySelector('[aria-label=Settings] [aria-label=Overlay]').scrollIntoView({ block: "start" })`);
    await page.screenshot("13-settings-overlay-shortcuts");
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", ctrlKey: true }))`);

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
    await page.eval(`(() => {
      const input = document.querySelector('input[aria-label="Type a question"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Tell me about a time you disagreed with a product manager");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await sleep(100);
    await page.click("Show cue");
    const mirrored = await overlay.waitFor(`/I held the release/.test(document.querySelector('[data-testid=ov-answer]')?.innerText ?? '') && document.querySelector('[data-testid=ov-cue]')`, 15_000);
    record("overlay: shows the cue and the streamed AI answer", mirrored, (await overlay.eval<string>(`document.querySelector('[data-testid=ov-question]')?.textContent ?? ''`)).slice(0, 60));
    await overlay.screenshot("14-overlay-answer");

    // The overlay's capture button: a real screen capture goes to the solver.
    await overlay.eval(`document.querySelector('[data-testid=ov-capture]').click()`);
    const thinking = await overlay.waitFor(`/Thinking/.test(document.querySelector('[data-testid=ov-body]')?.textContent ?? '')`, 8000);
    record(
      "overlay: capture switches to the solver and shows the thinking phase",
      thinking,
      thinking ? "" : await page.eval<string>(`document.querySelector('[data-testid=solve-error]')?.textContent || document.querySelector('[data-testid=solve-status]')?.textContent || 'no status'`),
    );
    const solved = await overlay.waitFor(`/def two_sum/.test(document.querySelector('[data-testid=ov-solve]')?.innerText ?? '')`, 15_000);
    record("overlay: the solution streams into the overlay", solved);
    const t0 = Date.now();
    const inMain = await page.waitFor(`document.querySelector('[data-testid=solve-card]')?.classList.contains('done') && /def two_sum/.test(document.querySelector('[data-testid=solve-text]')?.innerText ?? '')`, 15_000);
    record(
      "solver: the same solution is in the dashboard, with a copyable code block",
      inMain && (await page.eval<boolean>(`[...document.querySelectorAll('[data-testid=solve-card] .code-bar button')].some((b) => b.textContent.includes('Copy'))`)),
      `done after ${Date.now() - t0} ms, ${solveRequests().length} solve request(s), aborted: ${solveRequests().map((r) => r.aborted).join(",")}`,
    );
    const sent = solveRequests()[0];
    const block = (sent?.body.messages as Array<{ content: Array<{ type: string; source?: { media_type: string; data: string } }> }> | undefined)?.[0]?.content[0];
    const size = block?.source ? pngSize(block.source.data) : { width: 0, height: 0 };
    record(
      "solver: a real PNG screenshot, at most 1920 px, with adaptive thinking and medium effort",
      block?.type === "image" && block.source?.media_type === "image/png" && size.width > 200 && Math.max(size.width, size.height) <= 1920 &&
        JSON.stringify(sent?.body.thinking) === '{"type":"adaptive"}' && JSON.stringify(sent?.body.output_config) === '{"effort":"medium"}',
      `${size.width}x${size.height}`,
    );
    const lit = await page.eval<number>(`(async () => {
      const img = document.querySelector('[data-testid=solve-image]');
      await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const d = x.getImageData(0, 0, c.width, c.height).data;
      let lit = 0, n = 0;
      for (let i = 0; i < d.length; i += 4 * 101) { n++; if (d[i] + d[i + 1] + d[i + 2] > 60) lit++; }
      return lit / n;
    })()`);
    record("solver: the capture is a real picture of the screen, not a blank frame", lit > 0.02, `${Math.round(lit * 100)}% of sampled pixels lit`);
    await overlay.screenshot("15-overlay-solution");
    await page.screenshot("16-session-solver");

    // Region: drag over the left half of the capture, solve just that.
    await page.click("Solve a region");
    await page.waitFor(`document.querySelector('.region-box img')?.complete`, 3000);
    await page.eval(`document.querySelector('.region-box').scrollIntoView({ block: "center" })`);
    await sleep(200);
    const box = await page.eval<{ x: number; y: number; w: number; h: number }>(`(() => { const r = document.querySelector('.region-box').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; })()`);
    const mouse = (type: string, x: number, y: number) => page.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
    await mouse("mousePressed", box.x + box.w * 0.05, box.y + box.h * 0.1);
    await mouse("mouseMoved", box.x + box.w * 0.3, box.y + box.h * 0.4);
    await mouse("mouseMoved", box.x + box.w * 0.5, box.y + box.h * 0.6);
    await mouse("mouseReleased", box.x + box.w * 0.5, box.y + box.h * 0.6);
    const picked = await page.eval<string>(`(document.querySelector('.region-rect')?.getAttribute('style') ?? 'no rect') + ' box=' + ${JSON.stringify(JSON.stringify(box))}`);
    await page.click("Solve selection");
    for (let i = 0; i < 50 && solveRequests().length < 2; i += 1) await sleep(100);
    await page.waitFor(`/def two_sum/.test(document.querySelector('[data-testid=solve-text]')?.innerText ?? '') && document.querySelector('[data-testid=solve-card]')?.classList.contains('done')`, 15_000);
    const regionShot = solveRequests()[1];
    const regionData = (regionShot?.body.messages as Array<{ content: Array<{ source?: { data: string } }> }> | undefined)?.[0]?.content[0]?.source?.data;
    const regionSize = regionData ? pngSize(regionData) : { width: 0, height: 0 };
    record("solver: a dragged region sends only that part", regionSize.width > 0 && regionSize.width < size.width * 0.6 && regionSize.height < size.height * 0.7, `${regionSize.width}x${regionSize.height} ${regionSize.width ? "" : picked}`);

    // Click-through, opacity: from the overlay, reflected in the dashboard.
    await overlay.eval(`document.querySelector('[data-testid=ov-click-through]').click()`);
    const through = await overlay.waitFor(`document.querySelector('[data-testid=ov-click-through-on]')`, 3000);
    record("overlay: click-through turns on (and says how to turn it off)", through);
    await overlay.eval(`window.swiftcue.sendOverlay({ type: "clickThrough", on: false })`);
    await overlay.eval(`window.swiftcue.sendOverlay({ type: "opacity", value: 0.6 })`);
    await page.eval(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "5", ctrlKey: true }))`);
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

    const errors = logs().split(/\r?\n/).filter((l) => /Uncaught|Content Security Policy|Refused/i.test(l));
    record("overlay: no renderer errors or CSP violations", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    overlay?.close();
    page.close();
    await quit(proc);
    server.close();
    await anthropic.close();
  }
}

// ---------- History, accounts, updates, crash reports ----------

const DEBRIEF = "## Summary\nYou walked through the billing release clearly.\n\n## What went well\n- You used the 2.0% to 1.3% number.\n\n## What to improve\n- Drop the opening “um”.";

/** Answers, solutions and debriefs from one mock: a debrief request's system prompt is the report rules. */
function mockReply(body: Record<string, unknown>): string {
  if (typeof body.system === "string" && body.system.includes("interview coach")) return DEBRIEF;
  const content = (body.messages as Array<{ content: unknown }>)[0]!.content;
  return typeof content === "string" ? groundedAnswer(systemText(body), questionOf(content)) : SOLUTION;
}

async function historyScenario() {
  const deepgram = await startMockDeepgram({
    apiKey: "e2e-key",
    script: ["Tell me about a time you disagreed with a product manager about a missed deadline. || Um, I held the release until we fixed the retry bug, and failed payments fell from 2.0% to 1.3%."],
    afterMs: 1500,
    wordMs: 60,
  });
  const anthropic = await startMockAnthropic({ wordMs: 5, answer: mockReply });
  const server = serve({
    fetch: createApp({
      ...configFromEnv({}),
      log: null,
      crashDir: null,
      deepgramApiKey: "e2e-key",
      deepgramApiUrl: deepgram.apiUrl,
      deepgramListenUrl: deepgram.listenUrl,
      anthropicApiKey: anthropic.apiKey,
      anthropicBaseUrl: anthropic.url,
    }).fetch,
    hostname: "127.0.0.1",
    port: 8794,
  });
  const { page, proc } = await launch({ settings: { mode: "cloud", serverUrl: "http://127.0.0.1:8794", interviewerSource: "microphone" }, documents: [RESUME_DOC] }, 9348);
  try {
    await page.click("Start listening");
    const answered = await page.waitFor(`/I held the release until we fixed the retry bug, and/.test(${transcriptText} ?? '')`, 20_000);
    record("history: the spoken question and your spoken answer are both transcribed", answered);
    const coach = await page.waitFor(`/1 answer/.test(document.querySelector('[data-testid=coach-line]')?.textContent ?? '')`, 5000);
    record(
      "coaching: live delivery line with pace from Deepgram's timestamps and the filler count",
      coach,
      await page.eval<string>(`document.querySelector('[data-testid=coach-line]')?.textContent ?? ''`),
    );
    await page.waitFor(`${answerDone}`, 15_000);
    await page.click("Stop listening");
    await page.waitFor(`document.querySelector('[data-testid=listen]')?.textContent.includes('Start')`, 5000);
    await askTyped(page, "Why do you want to work here?");
    await page.waitFor(`${answerDone} && /work here/.test(${answerText} ?? '')`, 10_000);
    await page.click("Clear");

    await goTo(page, "4");
    const listed = await page.waitFor(`document.querySelectorAll('[data-testid=history-list] li').length === 1`, 5000);
    record("history: Clear ends the session and it is listed", listed);
    const stats = await page.eval<string>(`document.querySelector('[data-testid=session-stats]')?.innerText ?? ''`);
    record("history: the report counts 2 questions and 1 spoken answer, with pace and fillers", /Questions\s*2/i.test(stats) && /Your answers\s*1/i.test(stats) && /\d+ wpm/.test(stats) && /Fillers\s*1/i.test(stats), stats.replace(/\s+/g, " "));
    const notes = await page.eval<string>(`document.querySelector('[data-testid=coaching-notes]')?.innerText ?? ''`);
    record("history: delivery notes name the filler", /Fillers: “um”/.test(notes), notes.split("\n")[0]);
    const questions = await page.eval<string>(`document.querySelector('[data-testid=history-questions]')?.innerText ?? ''`);
    record(
      "history: each question keeps the story the cue used",
      /disagreed with a product manager[\s\S]*Billing release/i.test(questions) && /work here[\s\S]*No story on file/i.test(questions),
      questions.replace(/\s+/g, " ").slice(0, 160),
    );

    await page.eval(`document.querySelector('[data-testid=write-debrief]').click()`);
    const debrief = await page.waitFor(`/What to improve/i.test(document.querySelector('[data-testid=debrief-text]')?.innerText ?? '') && document.querySelector('[data-testid=write-debrief]')`, 10_000);
    record("history: the AI debrief streams in", debrief);
    const sent = anthropic.requests.at(-1)!.body;
    const message = (sent.messages as Array<{ content: string }>)[0]!.content;
    record(
      "history: the debrief request carries the transcript, questions with stories, and measured delivery",
      /Candidate: Um, I held the release/.test(message) && /\(story: Billing release\)/.test(message) && /Fillers: um ×1/.test(message) && JSON.stringify(sent.output_config) === '{"effort":"medium"}',
    );
    await page.screenshot("17-history-dark");
    await page.screenshot("17-history-light", false);

    // Mark the old page, so the wait below can't match it before the reload replaces it.
    await page.eval(`window.__beforeReload = true; location.reload()`);
    await page.waitFor(`!window.__beforeReload && document.querySelector(".shell")`, 10_000);
    await goTo(page, "4");
    const kept = await page.waitFor(`/What to improve/i.test(document.querySelector('[data-testid=debrief-text]')?.innerText ?? '')`, 5000);
    record("history: sessions and the debrief are kept after a restart", kept);

    await page.click("Delete");
    await page.click("Delete for good");
    const gone = await page.waitFor(`document.querySelector('[data-testid=history-empty]')`, 3000);
    record("history: delete asks twice, then removes the session", gone);
  } finally {
    page.close();
    await quit(proc);
    server.close();
    await deepgram.close();
    await anthropic.close();
  }
}

async function accountScenario() {
  const dataDir = path.join(outDir, `server-data-${Date.now()}`);
  fs.rmSync(dataDir, { recursive: true, force: true });
  const anthropic = await startMockAnthropic({ wordMs: 5, answer: mockReply });
  const stripeApi = await startMockStripe();
  const webhookSecret = "whsec_e2e";
  const app = createApp({
    ...configFromEnv({}),
    log: null,
    accountsDb: path.join(dataDir, "accounts.db"),
    crashDir: path.join(dataDir, "crashes"),
    anthropicApiKey: anthropic.apiKey,
    anthropicBaseUrl: anthropic.url,
    billing: { secretKey: "sk_test_e2e", webhookSecret, pricePro: "price_pro", priceCredits: "price_credits", publicUrl: "http://127.0.0.1:8795", api: stripeApi.api },
  });
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 8795 });
  const seed = { settings: { mode: "cloud", serverUrl: "http://127.0.0.1:8795", interviewerSource: "system" }, documents: [RESUME_DOC] };
  let run = await launch(seed, 9349, { fakeMic: false });
  try {
    let { page } = run;
    await askTyped(page, "Why do you want to work here?");
    const refused = await page.waitFor(`/Sign in to your SwiftCue account/.test(document.querySelector('[data-testid=answer-error]')?.textContent ?? '')`, 8000);
    record("account: a server with accounts refuses cloud AI until you sign in, and says so", refused);

    await goTo(page, "5");
    await page.waitFor(`document.querySelector('[data-testid=account-form]')`, 5000);
    await page.click("Create account");
    await typeInto(page, 'input[aria-label="Email"]', "e2e@example.com");
    await typeInto(page, 'input[aria-label="Password"]', "a long password");
    await page.eval(`document.querySelector('[data-testid=account-submit]').click()`);
    const signedIn = await page.waitFor(`document.querySelector('[data-testid=account-email]')?.textContent === 'e2e@example.com'`, 8000);
    record("account: create an account in Settings", signedIn, await page.eval<string>(`document.querySelector('[data-testid=account-plan]')?.textContent ?? ''`));
    await page.screenshot("18-account-free");

    const stored = fs.readFileSync(path.join(run.userData, "account.json"), "utf8");
    record("account: the sign-in token is stored encrypted (Windows DPAPI), not in plain text", /"encrypted"/.test(stored) && !stored.includes("e2e@example.com"));

    await goTo(page, "1");
    await page.click("Regenerate");
    const answered = await page.waitFor(`${answerDone} && /work here/.test(${answerText} ?? '')`, 10_000);
    record("account: signed in, the AI answer works", answered);
    const freeModel = await page.eval<string>(`document.querySelector('[data-testid=answer-card] .tag')?.textContent ?? ''`);
    record("account: Free answers run on Haiku 5.5, and the answer card says so", freeModel === "Claude Haiku 5.5", freeModel);
    await goTo(page, "5");
    await page.click("Refresh");
    const used = await page.waitFor(`/AI answers\\s*1 \\/ 25/.test(document.querySelector('[data-testid=account-usage]')?.innerText ?? '')`, 5000);
    record("account: usage counts the answer against the Free plan", used);
    const freeNote = await page.eval<string>(`document.querySelector('[data-testid=model-note]')?.textContent ?? ''`);
    record("account: Settings says Free uses Haiku and the other models come with Pro", /Free uses Claude Haiku 5\.5/.test(freeNote), freeNote);

    // Stripe confirms a Pro subscription (signed webhook, as Stripe would send it).
    const signer = new Stripe("sk_test_e2e");
    const user = (app.services.accounts as unknown as { db: { prepare(s: string): { get(): { id: string } } } }).db.prepare("SELECT id FROM users").get();
    const payload = JSON.stringify({
      id: "evt_e2e_pro",
      object: "event",
      type: "checkout.session.completed",
      data: { object: { object: "checkout.session", mode: "subscription", client_reference_id: user.id, customer: "cus_e2e", subscription: "sub_e2e" } },
    });
    await fetch("http://127.0.0.1:8795/v1/billing/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Stripe-Signature": signer.webhooks.generateTestHeaderString({ payload, secret: webhookSecret }) },
      body: payload,
    });
    await page.click("Refresh");
    const pro = await page.waitFor(`document.querySelector('[data-testid=account-plan]')?.textContent === 'Pro' && /\\/ 500\\b/.test(document.querySelector('[data-testid=account-usage]')?.innerText ?? '')`, 5000);
    record("account: after Stripe's webhook the plan shows Pro, with Pro allowances", pro);
    await page.screenshot("19-account-pro");

    // Signed in survives a restart (the encrypted token is read back).
    await closeApp(page, run.proc);
    run = await launch(seed, 9349, { fakeMic: false, keepData: true });
    page = run.page;
    await goTo(page, "5");
    const remembered = await page.waitFor(`document.querySelector('[data-testid=account-email]')?.textContent === 'e2e@example.com'`, 8000);
    record(
      "account: still signed in after restarting SwiftCue",
      remembered,
      remembered ? "" : `${await page.eval<string>(`(document.querySelector('[aria-label=Account]')?.innerText ?? 'no account card').slice(0, 160)`)} | account.json: ${fs.existsSync(path.join(run.userData, "account.json"))}`,
    );

    // Out of answers: the app says why and what to do.
    app.services.accounts!.setSubscription(user.id, "cus_e2e", "canceled");
    app.services.accounts!.record(user.id, "answer", 1000);
    await goTo(page, "1");
    await askTyped(page, "What is your greatest strength?");
    const limit = await page.waitFor(`/used this month's AI answers. Upgrade to Pro or buy credits/.test(document.querySelector('[data-testid=answer-error]')?.textContent ?? '')`, 8000);
    record("account: at the plan limit, the answer card explains how to continue", limit);

    // Crash reports: off by default; once on, errors reach the server.
    const crashDir = path.join(dataDir, "crashes");
    await page.eval(`window.dispatchEvent(new ErrorEvent("error", { message: "e2e error before consent", error: new Error("e2e error before consent") }))`);
    await sleep(800);
    const before = fs.existsSync(crashDir) ? fs.readdirSync(crashDir).length : 0;
    await goTo(page, "5");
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
    server.close();
    app.services.accounts?.close();
    await stripeApi.close();
    await anthropic.close();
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
  const { page, proc } = await launch({ settings: { mode: "local" } }, 9350, { fakeMic: false, env: { SWIFTCUE_UPDATE_URL: feed.url } });
  try {
    const ready = await page.waitFor(`document.querySelector('[data-testid=update-ready]')`, 20_000);
    record("updates: a newer version is found, downloaded and checked (sha512)", ready, feed.hits.join(" "));
    await goTo(page, "5");
    const text = await page.eval<string>(`document.querySelector('[data-testid=update-status]')?.textContent ?? ''`);
    record(`updates: Settings offers to restart into ${NEXT_VERSION}`, text.includes(`Version ${NEXT_VERSION} is ready`), text);
    await page.eval(`document.querySelector('[aria-label=About]')?.scrollIntoView({ block: "center" })`);
    await page.screenshot("20-settings-about-update");
  } finally {
    page.close();
    await quit(proc);
    await feed.close();
  }
}

const SCENARIOS: Record<string, () => Promise<void>> = {
  history: historyScenario,
  account: accountScenario,
  updates: updatesScenario,
  overlay: overlayScenario,
  web: () => webScenario("preview-cloud"),
  webdev: () => webScenario("dev-local"),
  ui: uiScenario,
  cloud: async () => {
    await cloudScenario();
    await cloudDownScenario();
  },
  local: localScenario,
  documents: documentsScenario,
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
