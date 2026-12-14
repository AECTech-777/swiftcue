import type { AnswerEvent } from "@swiftcue/shared";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import OpenAI from "openai";
import type { ReasoningEffort } from "openai/resources/shared";
import type { FinishedRequest, Outcome } from "./spend";

/** How the server talks to OpenAI. One model for every request; it is set on the server, never by the app. */
export interface AiConfig {
  client: OpenAI;
  model: string;
  /** Reasoning effort for live answers. Null: send none (for models without reasoning). */
  effort: ReasoningEffort | null;
  /** Reasoning effort for screen solves and reports, where correctness beats speed. */
  deepEffort: ReasoningEffort | null;
  /** Called once when a request ends, however it ends: the usage ledger behind the status page. */
  onFinish?: (request: Omit<FinishedRequest, "kind" | "userId"> & { error?: string }) => void;
}

export const DEFAULT_OPENAI_MODEL = "gpt-5.4-mini";

const EFFORTS: ReasoningEffort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Reads OPENAI_REASONING_EFFORT-style values. "off" (or empty with a null fallback) sends no reasoning setting. */
export function readEffort(value: string | undefined, fallback: ReasoningEffort | null): ReasoningEffort | null {
  const v = (value ?? "").trim().toLowerCase();
  if (!v) return fallback;
  if (v === "off") return null;
  return EFFORTS.includes(v as ReasoningEffort) ? (v as ReasoningEffort) : fallback;
}

export function createAi(options: {
  apiKey: string | null;
  baseUrl: string | null;
  model: string;
  effort: ReasoningEffort | null;
  deepEffort: ReasoningEffort | null;
}): AiConfig | null {
  if (!options.apiKey) return null;
  const client = new OpenAI({
    apiKey: options.apiKey,
    ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
    // One quick retry: a live answer that arrives late is worth little.
    maxRetries: 1,
    timeout: 60_000,
  });
  return { client, model: options.model, effort: options.effort, deepEffort: options.deepEffort };
}

/**
 * How one AI request counts toward the user's plan.
 * - onText runs once, when the first text arrives: that is when a request counts, so an answer
 *   cancelled before it said anything costs the user nothing.
 * - onEnd runs once when the stream ends, however it ends, to free the request's reservation.
 */
export interface Metering {
  onText(): void;
  onEnd(): void;
}

export interface TextRequest {
  /** The rules (and, for answers, the candidate profile): a stable prefix, so the prompt cache hits. */
  instructions: string;
  /** The per-request text. */
  input: string;
  maxOutputTokens: number;
  effort: ReasoningEffort | null;
  /** Groups one user's requests for OpenAI's prompt cache. Null: let OpenAI decide. */
  cacheKey: string | null;
}

/** Runs one streaming Responses request and relays it to the app as AnswerEvents. */
export function streamText(
  c: Context,
  ai: AiConfig,
  request: TextRequest,
  label: string,
  log: ((line: string) => void) | null,
  metering: Metering | null = null,
) {
  const started = performance.now();
  return streamSSE(c, async (sse) => {
    const send = (event: AnswerEvent) => sse.writeSSE({ data: JSON.stringify(event) });
    const abort = new AbortController();
    // The app stops reading when the question changes: stop paying for that answer too.
    sse.onAbort(() => abort.abort());
    let ttftMs: number | null = null;
    let thinking = false;
    let model = ai.model;
    let finished: { outcome: Outcome; input: number; cached: number; output: number; error?: string } | null = null;
    try {
      const stream = await ai.client.responses.create(
        {
          model: ai.model,
          instructions: request.instructions,
          input: request.input,
          max_output_tokens: request.maxOutputTokens,
          ...(request.effort ? { reasoning: { effort: request.effort } } : {}),
          ...(request.cacheKey ? { prompt_cache_key: request.cacheKey } : {}),
          // The candidate's documents and the interview are not kept by OpenAI for later retrieval.
          store: false,
          stream: true,
        },
        { signal: abort.signal },
      );
      await send({ type: "start", model: ai.model });
      for await (const event of stream) {
        if (event.type === "response.created") {
          model = event.response.model || model;
        } else if (event.type === "response.output_item.added" && event.item.type === "reasoning" && !thinking) {
          thinking = true;
          await send({ type: "thinking" });
        } else if (event.type === "response.output_text.delta" || event.type === "response.refusal.delta") {
          if (ttftMs === null) {
            ttftMs = Math.round(performance.now() - started);
            metering?.onText();
          }
          await send({ type: "delta", text: event.delta });
        } else if (event.type === "response.completed" || event.type === "response.incomplete") {
          const response = event.response;
          const usage = response.usage;
          const stopReason =
            event.type === "response.completed"
              ? "end_turn"
              : response.incomplete_details?.reason === "max_output_tokens"
                ? "max_tokens"
                : response.incomplete_details?.reason === "content_filter"
                  ? "refusal"
                  : (response.incomplete_details?.reason ?? "incomplete");
          finished = {
            outcome: stopReason === "end_turn" ? "ok" : stopReason === "refusal" ? "refused" : "truncated",
            input: usage?.input_tokens ?? 0,
            cached: usage?.input_tokens_details?.cached_tokens ?? 0,
            output: usage?.output_tokens ?? 0,
          };
          model = response.model || model;
          log?.(
            `${label} model=${response.model} stop=${stopReason} first-words=${ttftMs ?? "-"}ms ` +
              `input=${usage?.input_tokens ?? 0} cached=${usage?.input_tokens_details?.cached_tokens ?? 0} output=${usage?.output_tokens ?? 0}`,
          );
          await send({
            type: "done",
            stopReason,
            model: response.model || model,
            ttftMs,
            usage: usage
              ? {
                  input: usage.input_tokens,
                  output: usage.output_tokens,
                  cacheRead: usage.input_tokens_details?.cached_tokens ?? 0,
                  cacheWrite: 0,
                }
              : null,
          });
        } else if (event.type === "response.failed") {
          throw new Error(event.response.error?.message ?? "The model failed to answer.");
        } else if (event.type === "error") {
          throw new Error(event.message || "The model returned an error.");
        }
      }
    } catch (error) {
      if (abort.signal.aborted || error instanceof OpenAI.APIUserAbortError) return;
      finished = { outcome: "error", input: 0, cached: 0, output: 0, error: describe(error) };
      log?.(`${label} failed: ${error instanceof Error ? error.message : String(error)}`);
      await send({ type: "error", message: describe(error) });
    } finally {
      // However the stream ended (finished, failed, or the app hung up), free its reservation.
      metering?.onEnd();
      try {
        ai.onFinish?.({
          model,
          ...(finished ?? { outcome: "cancelled" as const, input: 0, cached: 0, output: 0 }),
          ttftMs,
          durationMs: performance.now() - started,
        });
      } catch (error) {
        log?.(`usage ledger failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  });
}

function describe(error: unknown): string {
  if (error instanceof OpenAI.AuthenticationError) return "The server's OpenAI API key was rejected.";
  if (error instanceof OpenAI.PermissionDeniedError) return "The server's OpenAI key cannot use this model.";
  if (error instanceof OpenAI.NotFoundError) return "The model set on the server (OPENAI_MODEL) is not available to its OpenAI account.";
  if (error instanceof OpenAI.RateLimitError) return "OpenAI is rate limited right now, or the account is out of credit. Try again in a moment.";
  if (error instanceof OpenAI.BadRequestError) return `OpenAI rejected the request: ${error.message}`;
  if (error instanceof OpenAI.APIConnectionError) return "The server could not reach OpenAI.";
  if (error instanceof OpenAI.APIError) return `OpenAI returned an error (${error.status ?? "unknown"}).`;
  if (error instanceof Error && error.message) return error.message;
  return "The answer could not be generated.";
}
