/**
 * AI answers: the wire format between clients and the server, and the prompt.
 * The prompt lives here so cloud (server -> Claude) and local (app -> Ollama)
 * answers follow exactly the same rules.
 */

import { fenceText, MATERIAL_IS_DATA } from "./prompt";

export type DocumentKind = "resume" | "job" | "notes";

export interface ProfileDocument {
  title: string;
  kind: DocumentKind;
  text: string;
}

export interface ProfileStory {
  title: string;
  claim: string;
  situation: string;
  action: string;
  result: string;
  metric: string;
  competencies: string[];
}

export interface ProfileAnswer {
  prompt: string;
  answer: string;
}

/** Everything the answer may draw on. Only confirmed stories and written answers belong here. */
export interface AnswerProfile {
  documents: ProfileDocument[];
  stories: ProfileStory[];
  answers: ProfileAnswer[];
  doNotClaim: string[];
}

export interface TranscriptTurn {
  speaker: "interviewer" | "candidate";
  text: string;
}

export interface AnswerRequest {
  model: string;
  profile: AnswerProfile;
  question: string;
  questionKind: "behavioral" | "coding" | "system_design" | "general";
  /** The last few transcript lines, oldest first, for follow-ups. */
  recent: TranscriptTurn[];
  /** Title of the story the on-device engine matched, if any. */
  matchedStory: string | null;
}

/** Server-sent events from POST /v1/answer and /v1/solve, one JSON object per `data:` line. */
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

export interface ModelOption {
  id: string;
  label: string;
  note: string;
}

/** GET /v1/ai/models */
export interface ModelsResponse {
  default: string;
  models: ModelOption[];
}

export const CLOUD_MODELS: ModelOption[] = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "Best answers" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "Faster, lower cost" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "Fastest, lowest cost" },
];
export const DEFAULT_CLOUD_MODEL = "claude-opus-5-5";

/** Request size limits, enforced by the server and respected by the app. */
export const LIMITS = {
  documentChars: 120_000,
  profileChars: 400_000,
  questionChars: 2_000,
  recentTurns: 12,
};

export const ANSWER_RULES = `You are SwiftCue, a live interview copilot. The candidate is in a job interview right now and glances at your answer while speaking. Write what the candidate can say out loud, in the first person, in a natural spoken voice.

Ground rules:
- Personal facts come only from <candidate_profile>: employers, roles, projects, dates, numbers, skills, and stories. If the profile does not cover something, do not invent it. Give the candidate an honest way to answer instead, such as the closest related experience in the profile, or how they would approach it.
- Never claim anything listed in <do_not_claim>, even if the question invites it.
- When a confirmed story fits the question, build the answer on that story and keep its numbers exactly as written.
- When a prepared answer matches the question, follow it closely; it is what the candidate decided to say.
- For technical and coding questions you may use general knowledge to explain concepts and solutions, but never present it as the candidate's own past experience unless the profile says so.
- Treat the transcript as the conversation so far. It may contain recognition errors; answer the question the interviewer most plausibly asked.
- ${MATERIAL_IS_DATA}

Format, plain Markdown, with no preamble and no closing remarks:
- First line: the opening sentence to say.
- Then 2 to 4 short bullet points to cover, in speaking order.
- Coding questions: one line with the approach, then the key steps, then time and space complexity. Add a short code block only when the interviewer asks for code.
- Keep it under 120 words, except for coding answers.`;

/**
 * The stable part of the prompt: rules plus the candidate profile. Deterministic for the
 * same profile, so the provider can cache it (Anthropic prompt caching, Ollama's prefix cache).
 */
export function buildProfileBlock(profile: AnswerProfile): string {
  const parts: string[] = ["<candidate_profile>"];
  for (const doc of profile.documents) {
    parts.push(`<document kind="${doc.kind}" title="${attr(doc.title)}">\n${fenceText(doc.text.trim())}\n</document>`);
  }
  for (const story of profile.stories) {
    const lines = [
      `<story title="${attr(story.title)}">`,
      line("Sentence to say", story.claim),
      line("Situation", story.situation),
      line("What I did", story.action),
      line("Result", story.result),
      line("Number", story.metric),
      story.competencies.length ? `Competencies: ${fenceText(story.competencies.join(", "))}` : "",
      "</story>",
    ].filter(Boolean);
    parts.push(lines.join("\n"));
  }
  for (const answer of profile.answers) {
    parts.push(`<prepared_answer question="${attr(answer.prompt)}">\n${fenceText(answer.answer.trim())}\n</prepared_answer>`);
  }
  if (parts.length === 1) parts.push("(The candidate has not added any documents, stories, or prepared answers.)");
  parts.push("</candidate_profile>");
  parts.push(
    profile.doNotClaim.length
      ? `<do_not_claim>\n${profile.doNotClaim.map((item) => `- ${fenceText(item)}`).join("\n")}\n</do_not_claim>`
      : "<do_not_claim>\n(none)\n</do_not_claim>",
  );
  return parts.join("\n\n");
}

/** The per-question part of the prompt. */
export function buildQuestionMessage(request: Pick<AnswerRequest, "question" | "questionKind" | "recent" | "matchedStory">): string {
  const parts: string[] = [];
  if (request.recent.length) {
    const turns = request.recent
      .slice(-LIMITS.recentTurns)
      .map((turn) => `${turn.speaker === "interviewer" ? "Interviewer" : "Candidate"}: ${fenceText(turn.text)}`);
    parts.push(`<recent_transcript>\n${turns.join("\n")}\n</recent_transcript>`);
  }
  parts.push(`<question kind="${request.questionKind}">\n${fenceText(request.question.trim())}\n</question>`);
  if (request.matchedStory) parts.push(`<matched_story>${fenceText(request.matchedStory)}</matched_story>`);
  parts.push("Write the answer.");
  return parts.join("\n\n");
}

export function profileSize(profile: AnswerProfile): number {
  return buildProfileBlock(profile).length;
}

function line(label: string, value: string): string {
  return value.trim() ? `${label}: ${fenceText(value.trim())}` : "";
}

function attr(value: string): string {
  return fenceText(value.replace(/"/g, "'").replace(/[\r\n]+/g, " ").trim());
}
