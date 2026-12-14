import { buildSolveText, SOLVE_LIMITS, SOLVE_RULES, type SolveRequest } from "@swiftcue/shared";
import type { Context } from "hono";
import { streamText, type AiConfig, type Metering } from "./ai";

/**
 * Streams a solution to the coding problem the app read from a screenshot.
 * Correctness matters more than the first word here, so the model reasons at the deeper
 * effort before it writes; the app shows "Thinking" meanwhile.
 */
export function streamSolve(c: Context, ai: AiConfig, request: SolveRequest, cacheKey: string | null, log: ((line: string) => void) | null = null, metering: Metering | null = null) {
  return streamText(
    c,
    ai,
    { instructions: SOLVE_RULES, input: buildSolveText(request), maxOutputTokens: 16000, effort: ai.deepEffort, cacheKey },
    "solve",
    log,
    metering,
  );
}

/** Validates an untrusted request body. Returns the request, or an error message. */
export function parseSolveRequest(raw: unknown): SolveRequest | string {
  if (!raw || typeof raw !== "object") return "The request body must be JSON.";
  const body = raw as Record<string, unknown>;
  if (typeof body.text !== "string" || !body.text.trim()) return "No text was read from the screenshot.";
  if (body.text.length > SOLVE_LIMITS.textChars) return "The screenshot text is too long.";
  const note = typeof body.note === "string" ? body.note : "";
  if (note.length > SOLVE_LIMITS.noteChars) return "The note is too long.";
  const language = typeof body.language === "string" && body.language.trim() ? body.language.trim().slice(0, 40) : null;
  return { text: body.text, language, note };
}
