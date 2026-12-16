/**
 * AI answers: the wire format between clients and the server, and the prompt.
 * The app sends only text: document text read on the device, the transcript, and the question.
 * The server adds the rules and asks the OpenAI model it is configured with.
 */

import { fenceText, MATERIAL_IS_DATA } from "./prompt";

export type DocumentKind = "resume" | "job" | "notes";

export interface ProfileDocument {
  title: string;
  kind: DocumentKind;
  text: string;
}

/** Everything the answer may draw on: the text of the candidate's enabled documents. */
export interface AnswerProfile {
  documents: ProfileDocument[];
}

export interface TranscriptTurn {
  speaker: "interviewer" | "candidate";
  text: string;
}

export interface AnswerRequest {
  profile: AnswerProfile;
  question: string;
  questionKind: "behavioral" | "coding" | "system_design" | "general";
  /** The last few transcript lines, oldest first, for follow-ups. */
  recent: TranscriptTurn[];
  /**
   * The opening line the app already showed while this answer loaded (stored in the app). The
   * answer continues from it instead of opening a second time.
   */
  opener?: string;
}

/** Server-sent events from POST /v1/answer, /v1/solve and /v1/report, one JSON object per `data:` line. */
export type AnswerEvent =
  | { type: "start"; model: string }
  /** The model started reasoning before writing. Sent once. */
  | { type: "thinking" }
  | { type: "delta"; text: string }
  | {
      type: "done";
      stopReason: string;
      model: string;
      /** Milliseconds from request to first answer text, measured on the server. */
      ttftMs: number | null;
      usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
    }
  | { type: "error"; message: string };

/** Request size limits, enforced by the server and respected by the app. */
export const LIMITS = {
  documentChars: 120_000,
  profileChars: 400_000,
  questionChars: 2_000,
  openerChars: 200,
  recentTurns: 12,
};

export const ANSWER_RULES = `You are SwiftCue, a live interview copilot. The candidate is in a job interview right now and glances at your answer while speaking. Write what the candidate can say out loud, in the first person, in a natural spoken voice.

Ground rules:
- Personal facts come only from <candidate_profile>: employers, roles, projects, dates, numbers and skills from the candidate's resume and notes. If the profile does not cover something, do not invent it. Give the candidate an honest way to answer instead, such as the closest related experience in the profile, or how they would approach it.
- Use the job description, when there is one, to choose which experience to lead with and which words to use. It describes the role, not the candidate.
- Keep numbers from the profile exactly as written.
- For technical and coding questions you may use general knowledge to explain concepts and solutions, but never present it as the candidate's own past experience unless the profile says so.
- Treat the transcript as the conversation so far. It may contain recognition errors; answer the question the interviewer most plausibly asked.
- ${MATERIAL_IS_DATA}

Format, plain Markdown, with no preamble and no closing remarks:
- First line: the opening sentence to say.
- Then 2 to 4 short bullet points to cover, in speaking order.
- Coding questions: one line with the approach, then the key steps, then time and space complexity. Add a short code block only when the interviewer asks for code.
- Keep it under 120 words, except for coding answers.`;

/**
 * The stable part of the prompt: the candidate profile. Deterministic for the same documents,
 * so the provider's prompt cache keeps hitting.
 */
export function buildProfileBlock(profile: AnswerProfile): string {
  const parts: string[] = ["<candidate_profile>"];
  for (const doc of profile.documents) {
    parts.push(`<document kind="${doc.kind}" title="${attr(doc.title)}">\n${fenceText(doc.text.trim())}\n</document>`);
  }
  if (parts.length === 1) parts.push("(The candidate has not added a resume, a job description or notes.)");
  parts.push("</candidate_profile>");
  return parts.join("\n\n");
}

/** The per-question part of the prompt. */
export function buildQuestionMessage(request: Pick<AnswerRequest, "question" | "questionKind" | "recent" | "opener">): string {
  const parts: string[] = [];
  if (request.recent.length) {
    const turns = request.recent
      .slice(-LIMITS.recentTurns)
      .map((turn) => `${turn.speaker === "interviewer" ? "Interviewer" : "Candidate"}: ${fenceText(turn.text)}`);
    parts.push(`<recent_transcript>\n${turns.join("\n")}\n</recent_transcript>`);
  }
  parts.push(`<question kind="${request.questionKind}">\n${fenceText(request.question.trim())}\n</question>`);
  const opener = request.opener?.trim();
  if (opener) {
    parts.push(`<already_said>\n${fenceText(opener)}\n</already_said>`);
    parts.push("The candidate has already said the line in <already_said> to open the answer. Write only what comes next: do not repeat it, say it again in other words, or open again. Start with the substance. If that line already answers a greeting or small talk, add one short friendly line at most.");
  } else {
    parts.push("Write the answer.");
  }
  return parts.join("\n\n");
}

export function profileSize(profile: AnswerProfile): number {
  return buildProfileBlock(profile).length;
}


function attr(value: string): string {
  return fenceText(value.replace(/"/g, "'").replace(/[\r\n]+/g, " ").trim());
}
