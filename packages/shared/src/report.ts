import type { TranscriptTurn } from "./answer";
import { fenceText, MATERIAL_IS_DATA } from "./prompt";

/**
 * After-interview report: the session's transcript and questions go to the model, which
 * writes a short debrief. Shared so cloud (server -> Claude) and local (Ollama) use one prompt.
 */

export interface ReportQuestion {
  question: string;
  /** The confirmed story the cue used, or null when none matched. */
  story: string | null;
}

export interface ReportRequest {
  model: string;
  /** The whole session, oldest first. */
  transcript: TranscriptTurn[];
  questions: ReportQuestion[];
  /** Measured on the device: pace, fillers, vague words, answers without a number. */
  coaching: string;
}

export const REPORT_LIMITS = { transcriptTurns: 400, turnChars: 4000, questions: 60 };

export const REPORT_RULES = `You are SwiftCue's interview coach. The candidate just finished a job interview and is reading your debrief afterwards. You get the transcript (with speech-recognition errors), the questions the interviewer asked, which of the candidate's prepared stories each one matched, and delivery measurements taken during the interview.

Write in plain Markdown, second person, warm and specific, with no preamble. Quote short phrases from the transcript as evidence. Do not invent anything that was not said. If the candidate's side of the conversation was not captured, say so and focus on the questions. ${MATERIAL_IS_DATA}

Use exactly these sections:

## Summary
Two or three sentences: what the interview covered and how it went.

## What went well
Two to four bullets.

## What to improve
Two to four bullets, each with a concrete fix for next time.

## Questions to prepare
Questions that came up without a matching story, or that went badly, with a one-line hint for each.

## Follow-up
One short thank-you note the candidate could send, referring to something specific from the conversation.`;

export function buildReportMessage(request: Pick<ReportRequest, "transcript" | "questions" | "coaching">): string {
  const turns = request.transcript
    .slice(-REPORT_LIMITS.transcriptTurns)
    .map((turn) => `${turn.speaker === "interviewer" ? "Interviewer" : "Candidate"}: ${fenceText(turn.text.slice(0, REPORT_LIMITS.turnChars))}`);
  const questions = request.questions
    .slice(0, REPORT_LIMITS.questions)
    .map((q, i) => `${i + 1}. ${fenceText(q.question)}${q.story ? ` (story: ${fenceText(q.story)})` : " (no story matched)"}`);
  return [
    `<transcript>\n${turns.join("\n") || "(empty)"}\n</transcript>`,
    `<questions>\n${questions.join("\n") || "(none detected)"}\n</questions>`,
    `<delivery>\n${fenceText(request.coaching.trim()) || "(not measured)"}\n</delivery>`,
    "Write the debrief.",
  ].join("\n\n");
}
