import {
  ANSWER_RULES,
  buildProfileBlock,
  buildQuestionMessage,
  LIMITS,
  type AnswerProfile,
  type AnswerRequest,
  type TranscriptTurn,
} from "@swiftcue/shared";
import type { Context } from "hono";
import { streamText, type AiConfig, type Metering } from "./ai";

/**
 * Streams one answer as server-sent events.
 * - This is a live conversation, so time to first word matters most: the configured (low) effort.
 * - The rules and the candidate profile form a stable prefix; only the question changes between
 *   requests, so OpenAI's prompt cache keeps hitting. The cache key keeps one candidate's
 *   requests together.
 */
export function streamAnswer(c: Context, ai: AiConfig, request: AnswerRequest, cacheKey: string | null, log: ((line: string) => void) | null = null, metering: Metering | null = null) {
  return streamText(
    c,
    ai,
    {
      instructions: `${ANSWER_RULES}\n\n${buildProfileBlock(request.profile)}`,
      input: buildQuestionMessage(request),
      maxOutputTokens: 8000,
      effort: ai.effort,
      cacheKey,
    },
    "answer",
    log,
    metering,
  );
}

/** Validates an untrusted request body. Returns the request, or an error message. */
export function parseAnswerRequest(raw: unknown): AnswerRequest | string {
  if (!raw || typeof raw !== "object") return "The request body must be JSON.";
  const body = raw as Record<string, unknown>;
  if (typeof body.question !== "string" || !body.question.trim()) return "The question is empty.";
  if (body.question.length > LIMITS.questionChars) return "The question is too long.";
  const kind = body.questionKind;
  if (kind !== "behavioral" && kind !== "coding" && kind !== "system_design" && kind !== "general") {
    return "Unknown question kind.";
  }
  const profile = parseProfile(body.profile);
  if (typeof profile === "string") return profile;
  const recent = Array.isArray(body.recent) ? body.recent.filter(isTurn).slice(-LIMITS.recentTurns) : [];
  if (body.opener !== undefined && (typeof body.opener !== "string" || body.opener.length > LIMITS.openerChars)) return "The opening line is not valid.";
  const opener = typeof body.opener === "string" && body.opener.trim() ? body.opener.trim() : undefined;
  return { question: body.question, questionKind: kind, profile, recent, ...(opener ? { opener } : {}) };
}

function parseProfile(raw: unknown): AnswerProfile | string {
  if (!raw || typeof raw !== "object") return "The profile is missing.";
  const p = raw as Record<string, unknown>;
  if (!Array.isArray(p.documents)) return "The profile is malformed.";
  const profile: AnswerProfile = { documents: (p.documents as unknown[]).filter(isDocument) };
  if (profile.documents.some((doc) => doc.text.length > LIMITS.documentChars)) return "A document is too long.";
  if (buildProfileBlock(profile).length > LIMITS.profileChars) return "The profile is too large.";
  return profile;
}

const str = (value: unknown): value is string => typeof value === "string";

function isDocument(value: unknown): value is AnswerProfile["documents"][number] {
  const v = value as Record<string, unknown>;
  return !!v && str(v.title) && str(v.text) && (v.kind === "resume" || v.kind === "job" || v.kind === "notes");
}

function isTurn(value: unknown): value is TranscriptTurn {
  const v = value as Record<string, unknown>;
  return !!v && (v.speaker === "interviewer" || v.speaker === "candidate") && str(v.text) && v.text.length <= 4000;
}
