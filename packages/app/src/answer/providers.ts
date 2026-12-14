import {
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

/** Where answers come from: the SwiftCue server (and tests' fakes). */
export interface AnswerProvider {
  /** Answers an interview question from the candidate's profile. */
  stream(request: AnswerRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void>;
  /** Solves the coding problem in the text read from a screenshot. */
  solve(request: SolveRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void>;
  /** Writes the after-interview debrief. */
  report(request: ReportRequest, handlers: AnswerHandlers, signal: AbortSignal): Promise<void>;
}

/**
 * The SwiftCue server, which writes answers with OpenAI. The app sends only text, and the
 * OpenAI key and model choice stay on the server.
 */
export class ServerAnswers implements AnswerProvider {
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
