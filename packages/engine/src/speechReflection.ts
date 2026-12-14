import type { SpeechFlag, SpeechReport } from "./types";
import { tokenize, wordCount } from "./text";

const FILLERS = ["um", "uh", "er", "ah", "basically"];
const FILLER_PHRASES = ["you know", "sort of", "kind of"];
const VAGUE = ["a lot", "some", "various", "significant", "several", "things", "stuff"];

/** Checks one stretch of the candidate's speech: fillers, vague words and pace. */
export function reflect(spoken: string, durationMs: number | null): SpeechReport {
  const text = spoken.trim();
  const flags: SpeechFlag[] = [];
  if (!text) return { flags, words: 0, wordsPerMinute: null };

  const lower = text.toLowerCase();
  const tokens = tokenize(lower);

  for (const phrase of FILLER_PHRASES) {
    if (lower.includes(phrase)) {
      flags.push({ kind: "filler", detail: `Filler: “${phrase}”`, evidence: phrase });
    }
  }
  for (const filler of FILLERS) {
    if (tokens.includes(filler)) {
      flags.push({ kind: "filler", detail: `Filler: “${filler}”`, evidence: filler });
    }
  }

  for (const phrase of VAGUE) {
    if (lower.includes(phrase)) {
      flags.push({
        kind: "vague",
        detail: `Vague wording: “${phrase}”`,
        evidence: phrase,
      });
    }
  }

  const words = wordCount(text);
  let wordsPerMinute: number | null = null;
  if (durationMs && durationMs >= 800 && words >= 4) {
    wordsPerMinute = Math.round((words / durationMs) * 60_000);
    if (wordsPerMinute > 175) {
      flags.push({
        kind: "pace",
        detail: `${wordsPerMinute} words per minute. Slow down.`,
        evidence: text,
      });
    } else if (wordsPerMinute < 90) {
      flags.push({
        kind: "pace",
        detail: `${wordsPerMinute} words per minute. The pause is long.`,
        evidence: text,
      });
    }
  }


  return { flags, words, wordsPerMinute };
}
