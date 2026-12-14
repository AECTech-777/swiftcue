import { summarizeCoaching, type AnswerDelivery, type CoachingSummary, type QuestionKind, type Speaker } from "@swiftcue/engine";

/** One interview, saved on this device. */
export interface SessionRecord {
  id: string;
  startedAt: number;
  /** Last activity; the session's end once it is closed. */
  endedAt: number;
  lines: Array<{ speaker: Speaker; text: string; at: number }>;
  questions: Array<{
    at: number;
    question: string;
    kind: QuestionKind;
    answer: string;
    answerModel: string;
  }>;
  solves: Array<{ at: number; text: string }>;
  /** Your answers, as measured while you spoke. */
  deliveries: AnswerDelivery[];
  /** The AI debrief, once written. */
  report: { text: string; model: string; at: number } | null;
}

export const MAX_SESSIONS = 100;
const MAX_LINES = 1000;

export function newSession(now = Date.now()): SessionRecord {
  return { id: crypto.randomUUID(), startedAt: now, endedAt: now, lines: [], questions: [], solves: [], deliveries: [], report: null };
}

/** A question settling again within this long may be a revision of the last one. */
export const REVISION_MS = 20_000;

/**
 * Whether a newly settled question revises the last one instead of being a new question.
 * Speech-to-text can settle the start of a long question ("...the product manager of a...")
 * and then the whole of it a moment later; both open with the same words.
 */
export function revisesQuestion(last: { question: string; at: number }, question: string, now: number): boolean {
  if (last.question === question) return true;
  if (now - last.at > REVISION_MS) return false;
  const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);
  const before = words(last.question);
  const after = words(question);
  const shared = Math.min(5, before.length, after.length);
  return shared >= 4 && before.slice(0, shared).join(" ") === after.slice(0, shared).join(" ");
}

export function isEmpty(session: SessionRecord): boolean {
  return !session.lines.length && !session.questions.length && !session.solves.length;
}

export function sessionTitle(session: SessionRecord): string {
  const first = session.questions[0]?.question ?? session.lines.find((l) => l.speaker === "interviewer")?.text;
  if (first) return first.length > 80 ? `${first.slice(0, 77)}…` : first;
  return session.solves.length ? "Coding session" : "Session";
}

export function durationText(session: SessionRecord): string {
  const minutes = Math.max(0, Math.round((session.endedAt - session.startedAt) / 60_000));
  if (minutes < 1) return "<1 min";
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function coachingOf(session: SessionRecord): CoachingSummary {
  return summarizeCoaching(session.deliveries);
}

/** The measured delivery, as plain text for the AI debrief. */
export function coachingText(summary: CoachingSummary): string {
  if (!summary.answers) return "The candidate's answers were not captured.";
  return [
    `Answers measured: ${summary.answers}, ${summary.words} words.`,
    summary.wordsPerMinute !== null ? `Average pace: ${summary.wordsPerMinute} words per minute (${summary.fastAnswers} too fast, ${summary.slowAnswers} very slow).` : "",
    summary.fillers.length ? `Fillers: ${summary.fillers.map((f) => `${f.word} ×${f.count}`).join(", ")}.` : "No fillers detected.",
    summary.vague.length ? `Vague words: ${summary.vague.map((v) => v.word).join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/** The whole session as Markdown, for copying or saving. */
export function sessionMarkdown(session: SessionRecord): string {
  const coaching = coachingOf(session);
  const when = new Date(session.startedAt);
  const out: string[] = [
    `# ${sessionTitle(session)}`,
    "",
    `${when.toLocaleDateString(undefined, { dateStyle: "long" })}, ${when.toLocaleTimeString(undefined, { timeStyle: "short" })} · ${durationText(session)}`,
    "",
    "## Delivery",
    "",
    ...(coaching.notes.length ? coaching.notes.map((note) => `- ${note}`) : ["- Nothing to flag."]),
  ];
  if (session.report) out.push("", "## AI debrief", "", session.report.text.trim());
  if (session.questions.length) {
    out.push("", "## Questions", "");
    session.questions.forEach((q, i) => {
      out.push(`${i + 1}. **${q.question}** (${q.kind})`);
      if (q.answer) out.push("", indent(q.answer.trim()), "");
    });
  }
  if (session.solves.length) {
    out.push("", "## Screen solutions", "");
    for (const solve of session.solves) out.push(solve.text.trim(), "");
  }
  if (session.lines.length) {
    out.push("", "## Transcript", "");
    for (const line of session.lines) {
      out.push(`- **${line.speaker === "interviewer" ? "Interviewer" : "You"}** (${new Date(line.at).toLocaleTimeString(undefined, { timeStyle: "medium" })}): ${line.text}`);
    }
  }
  return `${out.join("\n").trim()}\n`;
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => (line ? `   ${line}` : ""))
    .join("\n");
}

/** Validates stored sessions: drops anything malformed, keeps the newest MAX_SESSIONS. */
export function readSessions(raw: unknown): SessionRecord[] {
  if (!Array.isArray(raw)) return [];
  const sessions: SessionRecord[] = [];
  for (const item of raw) {
    const v = item as Partial<SessionRecord> | null;
    if (!v || typeof v.id !== "string" || typeof v.startedAt !== "number" || typeof v.endedAt !== "number") continue;
    sessions.push({
      id: v.id,
      startedAt: v.startedAt,
      endedAt: v.endedAt,
      lines: Array.isArray(v.lines)
        ? v.lines.filter((l) => l && (l.speaker === "interviewer" || l.speaker === "candidate") && typeof l.text === "string" && typeof l.at === "number").slice(-MAX_LINES)
        : [],
      questions: Array.isArray(v.questions)
        ? v.questions
            .filter((q) => q && typeof q.question === "string")
            .map((q) => ({
              at: typeof q.at === "number" ? q.at : v.startedAt!,
              question: q.question,
              kind: (["behavioral", "coding", "system_design", "general"] as const).includes(q.kind) ? q.kind : "general",
              answer: typeof q.answer === "string" ? q.answer : "",
              answerModel: typeof q.answerModel === "string" ? q.answerModel : "",
            }))
        : [],
      solves: Array.isArray(v.solves) ? v.solves.filter((s) => s && typeof s.text === "string" && typeof s.at === "number") : [],
      deliveries: Array.isArray(v.deliveries)
        ? v.deliveries
            .filter((d) => d && typeof d.words === "number" && Array.isArray(d.flags))
            .map((d) => ({ words: d.words, speechMs: typeof d.speechMs === "number" ? d.speechMs : null, flags: d.flags }))
        : [],
      report:
        v.report && typeof v.report.text === "string" ? { text: v.report.text, model: String(v.report.model ?? ""), at: Number(v.report.at) || v.endedAt } : null,
    });
  }
  return sessions.sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_SESSIONS);
}

/** Adds or replaces a session, newest first, keeping at most MAX_SESSIONS. */
export function upsertSession(sessions: SessionRecord[], session: SessionRecord): SessionRecord[] {
  return [session, ...sessions.filter((s) => s.id !== session.id)].sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_SESSIONS);
}
