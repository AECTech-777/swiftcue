import type Anthropic from "@anthropic-ai/sdk";
import { buildReportMessage, CLOUD_MODELS, REPORT_LIMITS, REPORT_RULES, type ReportRequest, type TranscriptTurn } from "@swiftcue/shared";
import type { Context } from "hono";
import { fallbackFor, streamMessages, type Metering } from "./answer";

/** Streams the after-interview debrief. Not time-critical, so "medium" effort. */
export function streamReport(
  c: Context,
  client: Anthropic,
  request: ReportRequest,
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
      output_config: { effort: "medium" },
      system: REPORT_RULES,
      messages: [{ role: "user", content: buildReportMessage(request) }],
    },
    "report",
    log,
    metering,
  );
}

/** Validates an untrusted request body. Returns the request, or an error message. */
export function parseReportRequest(raw: unknown): ReportRequest | string {
  if (!raw || typeof raw !== "object") return "The request body must be JSON.";
  const body = raw as Record<string, unknown>;
  if (typeof body.model !== "string" || !CLOUD_MODELS.some((model) => model.id === body.model)) return "Unknown model.";
  if (!Array.isArray(body.transcript) || !Array.isArray(body.questions)) return "The session is malformed.";
  const transcript = body.transcript
    .filter((t): t is TranscriptTurn => {
      const v = t as Record<string, unknown>;
      return !!v && (v.speaker === "interviewer" || v.speaker === "candidate") && typeof v.text === "string";
    })
    .slice(-REPORT_LIMITS.transcriptTurns)
    .map((t) => ({ speaker: t.speaker, text: t.text.slice(0, REPORT_LIMITS.turnChars) }));
  const questions = body.questions
    .filter((q): q is { question: string; story: unknown } => !!q && typeof (q as { question?: unknown }).question === "string")
    .slice(0, REPORT_LIMITS.questions)
    .map((q) => ({ question: q.question.slice(0, 2000), story: typeof q.story === "string" ? q.story.slice(0, 200) : null }));
  if (!transcript.length && !questions.length) return "The session is empty.";
  const coaching = typeof body.coaching === "string" ? body.coaching.slice(0, 4000) : "";
  return { model: body.model, transcript, questions, coaching };
}
