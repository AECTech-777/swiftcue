import {
  ANSWER_RULES,
  buildProfileBlock,
  buildQuestionMessage,
  type AnswerEvent,
  type AnswerRequest,
  type ApiError,
} from "@swiftcue/shared";

export interface AnswerHandlers {
  onDelta(text: string): void;
  onDone(info: { stopReason: string; model: string }): void;
}

/** Cloud (Claude through the SwiftCue server) and local (Ollama) implement this. */
export interface AnswerProvider {
  readonly kind: "cloud" | "local";
  stream(request: AnswerRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void>;
}

/** Claude, through POST /v1/answer on the SwiftCue server. The API key stays on the server. */
export class CloudAnswers implements AnswerProvider {
  readonly kind = "cloud";
  constructor(
    private readonly serverUrl: string,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  async stream(request: AnswerRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    const base = this.serverUrl.replace(/\/+$/, "");
    let res: Response;
    try {
      res = await this.fetchImpl(`${base}/v1/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        signal,
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw new Error(`The SwiftCue server at ${base} could not be reached.`);
    }
    if (!res.ok || !res.body) {
      const body = (await res.json().catch(() => null)) as ApiError | null;
      throw new Error(body?.error ?? `The SwiftCue server answered ${res.status}.`);
    }
    for await (const data of sseData(res.body)) {
      const event = JSON.parse(data) as AnswerEvent;
      if (event.type === "delta") handlers.onDelta(event.text);
      else if (event.type === "done") handlers.onDone({ stopReason: event.stopReason, model: event.model });
      else if (event.type === "error") throw new Error(event.message);
    }
  }
}

/** Local answers from Ollama's chat API. Same prompt as the cloud, nothing leaves the device. */
export class OllamaAnswers implements AnswerProvider {
  readonly kind = "local";
  constructor(
    private readonly baseUrl: string,
    private readonly model: string,
    private readonly fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
  ) {}

  async stream(request: AnswerRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void> {
    const base = this.baseUrl.replace(/\/+$/, "");
    const model = this.model || (await firstOllamaModel(base, this.fetchImpl));
    let res: Response;
    try {
      res = await this.fetchImpl(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          model,
          stream: true,
          // The same system text every time, so Ollama reuses its cached prefix.
          messages: [
            { role: "system", content: `${ANSWER_RULES}\n\n${buildProfileBlock(request.profile)}` },
            { role: "user", content: buildQuestionMessage(request) },
          ],
          // Ollama's default context is too small for a resume plus stories.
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
