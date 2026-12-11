import Anthropic from "@anthropic-ai/sdk";
import {
  ANSWER_RULES,
  buildProfileBlock,
  buildQuestionMessage,
  CLOUD_MODELS,
  LIMITS,
  type AnswerEvent,
  type AnswerProfile,
  type AnswerRequest,
  type TranscriptTurn,
} from "@swiftcue/shared";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";

/** Models whose refusals can fall back server-side. Claude Haiku 5.5 has no server-side fallback. */
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);

/**
 * Streams one answer as server-sent events.
 * - effort "low": this is a live conversation, so time to first word matters most.
 * - The rules and the candidate profile form a stable, cached system prefix;
 *   only the question changes between requests.
 * - Refusals fall back server-side to Anthropic's recommended model where supported.
 */
export function streamAnswer(
  c: Context,
  client: Anthropic,
  request: AnswerRequest,
  log: ((line: string) => void) | null = null,
  metering: Metering | null = null,
) {
  return streamMessages(
    c,
    client,
    {
      model: request.model,
      max_tokens: 8000,
      ...fallbackFor(request.model),
      output_config: { effort: "low" },
      system: [
        { type: "text", text: ANSWER_RULES },
        { type: "text", text: buildProfileBlock(request.profile), cache_control: { type: "ephemeral" } },
      ],
      messages: [{ role: "user", content: buildQuestionMessage(request) }],
    },
    "answer",
    log,
    metering,
  );
}

type StreamParams = Parameters<Anthropic["beta"]["messages"]["stream"]>[0];

/** Refusals fall back server-side to Anthropic's recommended model, where the model supports it. */
export function fallbackFor(model: string) {
  return FALLBACK_MODELS.has(model) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {};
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

/** Runs one streaming Messages request and relays it to the app as AnswerEvents. */
export function streamMessages(
  c: Context,
  client: Anthropic,
  params: StreamParams,
  label: string,
  log: ((line: string) => void) | null,
  metering: Metering | null = null,
) {
  const started = performance.now();
  return streamSSE(c, async (sse) => {
    const send = (event: AnswerEvent) => sse.writeSSE({ data: JSON.stringify(event) });
    let ttftMs: number | null = null;
    let thinking = false;
    try {
      const stream = client.beta.messages.stream(params);
      // The app stops reading when the question changes: stop paying for that answer too.
      sse.onAbort(() => stream.abort());
      await send({ type: "start", model: params.model });
      for await (const event of stream) {
        if (event.type === "content_block_start" && event.content_block.type === "thinking" && !thinking) {
          thinking = true;
          await send({ type: "thinking" });
        } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          if (ttftMs === null) {
            ttftMs = Math.round(performance.now() - started);
            metering?.onText();
          }
          await send({ type: "delta", text: event.delta.text });
        }
      }
      const message = await stream.finalMessage();
      const usage = message.usage;
      log?.(
        `${label} model=${message.model} stop=${message.stop_reason} first-words=${ttftMs ?? "-"}ms ` +
          `input=${usage.input_tokens} cache read=${usage.cache_read_input_tokens ?? 0} cache write=${usage.cache_creation_input_tokens ?? 0} output=${usage.output_tokens}`,
      );
      await send({
        type: "done",
        stopReason: message.stop_reason ?? "end_turn",
        model: message.model,
        ttftMs,
        usage: {
          input: usage.input_tokens,
          output: usage.output_tokens,
          cacheRead: usage.cache_read_input_tokens ?? 0,
          cacheWrite: usage.cache_creation_input_tokens ?? 0,
        },
      });
    } catch (error) {
      if (error instanceof Anthropic.APIUserAbortError) return;
      log?.(`${label} failed: ${error instanceof Error ? error.message : String(error)}`);
      await send({ type: "error", message: describe(error) });
    } finally {
      // However the stream ended (finished, failed, or the app hung up), free its reservation.
      metering?.onEnd();
    }
  });
}

function describe(error: unknown): string {
  if (error instanceof Anthropic.AuthenticationError) return "The server's Anthropic API key was rejected.";
  if (error instanceof Anthropic.PermissionDeniedError) return "The server's Anthropic key cannot use this model.";
  if (error instanceof Anthropic.NotFoundError) return "This model is not available on the server's Anthropic account.";
  if (error instanceof Anthropic.RateLimitError) return "Claude is rate limited right now. Try again in a moment.";
  if (error instanceof Anthropic.BadRequestError) return `Claude rejected the request: ${error.message}`;
  if (error instanceof Anthropic.APIConnectionError) return "The server could not reach Claude.";
  if (error instanceof Anthropic.APIError) return `Claude returned an error (${error.status ?? "unknown"}).`;
  return "The answer could not be generated.";
}

/** Validates an untrusted request body. Returns the request, or an error message. */
export function parseAnswerRequest(raw: unknown): AnswerRequest | string {
  if (!raw || typeof raw !== "object") return "The request body must be JSON.";
  const body = raw as Record<string, unknown>;
  if (typeof body.model !== "string" || !CLOUD_MODELS.some((model) => model.id === body.model)) {
    return "Unknown model.";
  }
  if (typeof body.question !== "string" || !body.question.trim()) return "The question is empty.";
  if (body.question.length > LIMITS.questionChars) return "The question is too long.";
  const kind = body.questionKind;
  if (kind !== "behavioral" && kind !== "coding" && kind !== "system_design" && kind !== "general") {
    return "Unknown question kind.";
  }
  const profile = parseProfile(body.profile);
  if (typeof profile === "string") return profile;
  const recent = Array.isArray(body.recent) ? body.recent.filter(isTurn).slice(-LIMITS.recentTurns) : [];
  return {
    model: body.model,
    question: body.question,
    questionKind: kind,
    profile,
    recent,
    matchedStory: typeof body.matchedStory === "string" && body.matchedStory ? body.matchedStory.slice(0, 200) : null,
  };
}

function parseProfile(raw: unknown): AnswerProfile | string {
  if (!raw || typeof raw !== "object") return "The profile is missing.";
  const p = raw as Record<string, unknown>;
  const arrays = [p.documents, p.stories, p.answers, p.doNotClaim];
  if (!arrays.every(Array.isArray)) return "The profile is malformed.";
  const profile: AnswerProfile = {
    documents: (p.documents as unknown[]).filter(isDocument),
    stories: (p.stories as unknown[]).filter(isStory),
    answers: (p.answers as unknown[]).filter(isAnswer),
    doNotClaim: (p.doNotClaim as unknown[]).filter((item): item is string => typeof item === "string"),
  };
  if (profile.documents.some((doc) => doc.text.length > LIMITS.documentChars)) return "A document is too long.";
  if (buildProfileBlock(profile).length > LIMITS.profileChars) return "The profile is too large.";
  return profile;
}

const str = (value: unknown): value is string => typeof value === "string";

function isDocument(value: unknown): value is AnswerProfile["documents"][number] {
  const v = value as Record<string, unknown>;
  return !!v && str(v.title) && str(v.text) && (v.kind === "resume" || v.kind === "job" || v.kind === "notes");
}

function isStory(value: unknown): value is AnswerProfile["stories"][number] {
  const v = value as Record<string, unknown>;
  return (
    !!v &&
    [v.title, v.claim, v.situation, v.action, v.result, v.metric].every(str) &&
    Array.isArray(v.competencies) &&
    v.competencies.every(str)
  );
}

function isAnswer(value: unknown): value is AnswerProfile["answers"][number] {
  const v = value as Record<string, unknown>;
  return !!v && str(v.prompt) && str(v.answer);
}

function isTurn(value: unknown): value is TranscriptTurn {
  const v = value as Record<string, unknown>;
  return !!v && (v.speaker === "interviewer" || v.speaker === "candidate") && str(v.text) && v.text.length <= 4000;
}
