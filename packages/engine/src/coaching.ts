import type { SpeechReport } from "./types";

/** One answer the candidate gave, as measured while they spoke. */
export interface AnswerDelivery {
  words: number;
  /** How long it took to say, from the transcriber's timestamps; null when unknown. */
  speechMs: number | null;
  flags: SpeechReport["flags"];
}

export interface CoachingSummary {
  answers: number;
  words: number;
  /** Across answers with timing; null when none had it. */
  wordsPerMinute: number | null;
  /** Answers that were too fast (over 175 wpm) or very slow (under 90 wpm). */
  fastAnswers: number;
  slowAnswers: number;
  fillers: Array<{ word: string; count: number }>;
  vague: Array<{ word: string; count: number }>;
  /** Answers on a story with a number, where the number was not said. */
  missingNumbers: number;
  /** The longest answer, in seconds, when timed. */
  longestSeconds: number | null;
  /** Plain-language notes, most useful first. */
  notes: string[];
}

const FAST = 175;
const SLOW = 90;

/** Rolls up per-answer delivery checks into a session summary with a few concrete notes. */
export function summarizeCoaching(answers: AnswerDelivery[]): CoachingSummary {
  const spoken = answers.filter((a) => a.words > 0);
  const words = spoken.reduce((sum, a) => sum + a.words, 0);
  const timed = spoken.filter((a) => a.speechMs !== null && a.speechMs >= 800 && a.words >= 4);
  const timedWords = timed.reduce((sum, a) => sum + a.words, 0);
  const timedMs = timed.reduce((sum, a) => sum + (a.speechMs ?? 0), 0);
  const wordsPerMinute = timedMs > 0 ? Math.round((timedWords / timedMs) * 60_000) : null;
  const pace = timed.map((a) => (a.words / (a.speechMs as number)) * 60_000);
  const fastAnswers = pace.filter((wpm) => wpm > FAST).length;
  const slowAnswers = pace.filter((wpm) => wpm < SLOW).length;

  const count = (kind: "filler" | "vague") => {
    const tally = new Map<string, number>();
    for (const answer of spoken) for (const flag of answer.flags) if (flag.kind === kind) tally.set(flag.evidence, (tally.get(flag.evidence) ?? 0) + 1);
    return [...tally].map(([word, n]) => ({ word, count: n })).sort((a, b) => b.count - a.count || a.word.localeCompare(b.word));
  };
  const fillers = count("filler");
  const vague = count("vague");
  const missingNumbers = spoken.filter((a) => a.flags.some((f) => f.kind === "missing_number")).length;
  const longestSeconds = timed.length ? Math.round(Math.max(...timed.map((a) => a.speechMs as number)) / 1000) : null;

  const notes: string[] = [];
  if (!spoken.length) {
    notes.push("Your answers were not captured. Turn on “Hear my answers” in Settings to get delivery feedback.");
  } else {
    if (wordsPerMinute !== null) {
      if (wordsPerMinute > FAST) notes.push(`You spoke at about ${wordsPerMinute} words a minute. Aim for 130 to 160: pause after each result.`);
      else if (wordsPerMinute < SLOW) notes.push(`You spoke at about ${wordsPerMinute} words a minute, with long pauses. Lead with the sentence on your cue card.`);
      else notes.push(`Your pace was about ${wordsPerMinute} words a minute, a comfortable speed.`);
    }
    if (missingNumbers) notes.push(`${missingNumbers} ${missingNumbers === 1 ? "answer" : "answers"} left out the number from the story. Say the result as a number.`);
    if (fillers.length) {
      const top = fillers.slice(0, 3).map((f) => `“${f.word}” (${f.count})`).join(", ");
      notes.push(`Fillers: ${top}. A short pause works better.`);
    }
    if (vague.length) notes.push(`Vague words: ${vague.slice(0, 3).map((v) => `“${v.word}”`).join(", ")}. Replace them with specifics.`);
    if (longestSeconds !== null && longestSeconds > 150) notes.push(`Your longest answer ran ${Math.round(longestSeconds / 60)} minutes. Keep answers under two minutes and offer to go deeper.`);
  }

  return { answers: spoken.length, words, wordsPerMinute, fastAnswers, slowAnswers, fillers, vague, missingNumbers, longestSeconds, notes };
}
