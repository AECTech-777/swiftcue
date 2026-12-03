import {
  ANSWER_RULES,
  buildProfileBlock,
  buildQuestionMessage,
  buildReportMessage,
  buildSolveText,
  REPORT_RULES,
  SOLVE_RULES,
  type AnswerEvent,
  type AnswerRequest,
  type ApiError,
  type ReportRequest,
  type SolveRequest,
} from "@swiftcue/shared";
import { authHeaders } from "../account/auth";

export interface AnswerHandlers {
  onDelta(text: string): void;
  onDone(info: { stopReason: string; model: string }): void;
  /** The model is reasoning before it writes. */
  onThinking?(): void;
}

/** Cloud (Claude through the SwiftCue server) and local (Ollama) implement this. */
export interface AnswerProvider {
  readonly kind: "cloud" | "local";
  /** Answers an interview question from the candidate's profile. */
  stream(request: AnswerRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void>;
  /** Solves the coding problem in a screenshot. */
  solve(request: SolveRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void>;
  /** Writes the after-interview debrief. */
  report(request: ReportRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void>;
}

/** Claude, through the SwiftCue server. The API key stays on the server. */
export class CloudAnswers implements AnswerProvider {
  readonly kind = "cloud";
  constructor(
    private readonly serverUrl: string,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  stream(request: AnswerRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    return this.post("/v1/answer", request, handlers, signal);
  }

  solve(request: SolveRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    return this.post("/v1/solve", request, handlers, signal);
  }

  report(request: ReportRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    return this.post("/v1/report", request, handlers, signal);
  }

  private async post(path: string, body: unknown, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    const base = this.serverUrl.replace(/\/+$/, "");
    let res: Response;
    try {
      res = await this.fetchImpl(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error(`The SwiftCue server at ${base} could not be reached.`);
    }
    if (!res.ok || !res.body) {
      const failure = (await res.json().catch(() => null)) as ApiError | null;
      throw new Error(failure?.error ?? `The SwiftCue server answered ${res.status}.`);
    }
    for await (const data of sseData(res.body)) {
      const event = JSON.parse(data) as AnswerEvent;
      if (event.type === "delta") handlers.onDelta(event.text);
      else if (event.type === "thinking") handlers.onThinking?.();
      else if (event.type === "done") handlers.onDone({ stopReason: event.stopReason, model: event.model });
      else if (event.type === "error") throw new Error(event.message);
    }
  }
}

type OllamaMessage = { role: "system" | "user"; content: string; images?: string[] };

/** Local answers from Ollama's chat API. Same prompts as the cloud, nothing leaves the device. */
export class OllamaAnswers implements AnswerProvider {
  readonly kind = "local";
  constructor(
    private readonly baseUrl: string,
    private readonly model: string,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
    /** Model for screenshots. Empty: the answer model. */
    private readonly visionModel = "",
  ) {}

  private get base() {
    return this.baseUrl.replace(/\/+$/, "");
  }

  async stream(request: AnswerRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    const model = this.model || (await firstOllamaModel(this.base, this.fetchImpl));
    await this.chat(
      model,
      [
        // The same system text every time, so Ollama reuses its cached prefix.
        { role: "system", content: `${ANSWER_RULES}\n\n${buildProfileBlock(request.profile)}` },
        { role: "user", content: buildQuestionMessage(request) },
      ],
      handlers,
      signal,
    );
  }

  async solve(request: SolveRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    const model = this.visionModel || this.model || (await firstOllamaModel(this.base, this.fetchImpl));
    const capabilities = await ollamaCapabilities(this.base, model, this.fetchImpl);
    // Older Ollama versions do not report capabilities; then just try.
    if (capabilities && !capabilities.includes("vision")) {
      throw new Error(`${model} can't read images. Pull a vision model, such as qwen2.5vl, and choose it under Settings → Screen solver.`);
    }
    await this.chat(
      model,
      [
        { role: "system", content: SOLVE_RULES },
        { role: "user", content: buildSolveText(request), images: [request.image.data] },
      ],
      handlers,
      signal,
    );
  }

  async report(request: ReportRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    const model = this.model || (await firstOllamaModel(this.base, this.fetchImpl));
    await this.chat(
      model,
      [
        { role: "system", content: REPORT_RULES },
        { role: "user", content: buildReportMessage(request) },
      ],
      handlers,
      signal,
    );
  }

  private async chat(model: string, messages: OllamaMessage[], handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    const base = this.base;
    let res: Response;
    try {
      res = await this.fetchImpl(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          model,
          stream: true,
          messages,
          // Ollama's default context is too small for a resume plus stories, or a screenshot.
          options: { num_ctx: 16384 },
          keep_alive: "30m",
        }),
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error(`Ollama is not running at ${base}. Start it, or switch to Cloud mode.`);
    }
    if (!res.ok || !res.body) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ? `Ollama: ${body.error}` : `Ollama answered ${res.status}.`);
    }
    for await (const line of lines(res.body)) {
      const chunk = JSON.parse(line) as { message?: { content?: string }; done?: boolean; done_reason?: string; error?: string; model?: string };
      if (chunk.error) throw new Error(`Ollama: ${chunk.error}`);
      if (chunk.message?.content) handlers.onDelta(chunk.message.content);
      if (chunk.done) handlers.onDone({ stopReason: chunk.done_reason ?? "stop", model: chunk.model ?? model });
    }
  }
}

export async function listOllamaModels(baseUrl: string, fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis)): Promise<string[]> {
  const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/api/tags`, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`Ollama answered ${res.status}.`);
  const body = (await res.json()) as { models?: Array<{ name?: string }> };
  return (body.models ?? []).map((model) => model.name ?? "").filter(Boolean);
}

/** What a model can do ("completion", "vision", ...). Null when this Ollama does not say. */
export async function ollamaCapabilities(
  baseUrl: string,
  model: string,
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
): Promise<string[] | null> {
  try {
    const res = await fetchImpl(`${baseUrl.replace(/\/+$/, "")}/api/show`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { capabilities?: unknown };
    return Array.isArray(body.capabilities) ? body.capabilities.filter((c): c is string => typeof c === "string") : null;
  } catch {
    return null;
  }
}

async function firstOllamaModel(base: string, fetchImpl: typeof fetch): Promise<string> {
  let names: string[];
  try {
    names = await listOllamaModels(base, fetchImpl);
  } catch {
    throw new Error(`Ollama is not running at ${base}. Start it, or switch to Cloud mode.`);
  }
  if (!names[0]) throw new Error("Ollama has no models. Run `ollama pull llama3.2` (or another model) first.");
  return names[0];
}

/** Yields the data payload of each server-sent event. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let buffer = "";
  for await (const chunk of decode(body)) {
    buffer += chunk;
    let end = buffer.indexOf("\n\n");
    while (end >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) yield data;
      end = buffer.indexOf("\n\n");
    }
  }
}

/** Yields each non-empty line of a newline-delimited stream. */
export async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let buffer = "";
  for await (const chunk of decode(body)) {
    buffer += chunk;
    let end = buffer.indexOf("\n");
    while (end >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (line) yield line;
      end = buffer.indexOf("\n");
    }
  }
  if (buffer.trim()) yield buffer.trim();
}

async function* decode(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        const rest = decoder.decode();
        if (rest) yield rest;
        return;
      }
      yield decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
    }
  } finally {
    reader.releaseLock();
  }
}
