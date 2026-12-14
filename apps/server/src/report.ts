import { buildReportMessage, REPORT_LIMITS, REPORT_RULES, type ReportRequest, type TranscriptTurn } from "@swiftcue/shared";
import type { Context } from "hono";
import { streamText, type AiConfig, type Metering } from "./ai";

/** Streams the after-interview debrief. Not time-critical, so the deeper effort. */
export function streamReport(c: Context, ai: AiConfig, request: ReportRequest, cacheKey: string | null, log: ((line: string) => void) | null = null, metering: Metering | null = null) {
  return streamText(
    c,
    ai,
    { instructions: REPORT_RULES, input: buildReportMessage(request), maxOutputTokens: 8000, effort: ai.deepEffort, cacheKey },
    "report",
    log,
    metering,
  );
}

/** Validates an untrusted request body. Returns the request, or an error message. */
export function parseReportRequest(raw: unknown): ReportRequest | string {
  if (!raw || typeof raw !== "object") return "The request body must be JSON.";
  const body = raw as Record<string, unknown>;
  if (!Array.isArray(body.transcript) || !Array.isArray(body.questions)) return "The session is malformed.";
  const transcript = body.transcript
    .filter((t): t is TranscriptTurn => {
      const v = t as Record<string, unknown>;
      return !!v && (v.speaker === "interviewer" || v.speaker === "candidate") && typeof v.text === "string";
    })
    .slice(-REPORT_LIMITS.transcriptTurns)
    .map((t) => ({ speaker: t.speaker, text: t.text.slice(0, REPORT_LIMITS.turnChars) }));
  const questions = body.questions
    .filter((q): q is { question: string } => !!q && typeof (q as { question?: unknown }).question === "string")
    .slice(0, REPORT_LIMITS.questions)
    .map((q) => ({ question: q.question.slice(0, 2000) }));
  if (!transcript.length && !questions.length) return "The session is empty.";
  const coaching = typeof body.coaching === "string" ? body.coaching.slice(0, 4000) : "";
  return { transcript, questions, coaching };
}
