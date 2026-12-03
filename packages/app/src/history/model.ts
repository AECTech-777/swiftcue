import { summarizeCoaching, type AnswerDelivery, type CoachingSummary, type QuestionKind, type Speaker } from "@swiftcue/engine";

/** One interview, saved on this device. */
export interface SessionRecord {
  id: string;
  startedAt: number;
  /** Last activity; the session's end once it is closed. */
  endedAt: number;
  mode: "cloud" | "local";
  lines: Array<{ speaker: Speaker; text: string; at: number }>;
  questions: Array<{
    at: number;
    question: string;
    kind: QuestionKind;
    /** The confirmed story the cue used; null when none matched. */
    story: string | null;
    claim: string | null;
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

export function newSession(mode: "cloud" | "local", now = Date.now()): SessionRecord {
  return { id: crypto.randomUUID(), startedAt: now, endedAt: now, mode, lines: [], questions: [], solves: [], deliveries: [], report: null };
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
    summary.missingNumbers ? `Answers that left out the story's number: ${summary.missingNumbers}.` : "",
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
    `${when.toLocaleDateString(undefined, { dateStyle: "long" })}, ${when.toLocaleTimeString(undefined, { timeStyle: "short" })} · ${durationText(session)} · ${session.mode === "cloud" ? "Cloud" : "Local"} mode`,
    "",
    "## Delivery",
    "",
    ...(coaching.notes.length ? coaching.notes.map((note) => `- ${note}`) : ["- Nothing to flag."]),
  ];
  if (session.report) out.push("", "## AI debrief", "", session.report.text.trim());
  if (session.questions.length) {
    out.push("", "## Questions", "");
    session.questions.forEach((q, i) => {
      out.push(`${i + 1}. **${q.question}** (${q.kind}; ${q.story ? `story: ${q.story}` : "no story on file"})`);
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
      mode: v.mode === "local" ? "local" : "cloud",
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
              story: typeof q.story === "string" ? q.story : null,
              claim: typeof q.claim === "string" ? q.claim : null,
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
