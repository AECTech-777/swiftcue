import type { Cue, SpeechFlag, SpeechReport } from "./types";
import { tokenize, wordCount } from "./text";

const FILLERS = ["um", "uh", "er", "ah", "basically"];
const FILLER_PHRASES = ["you know", "sort of", "kind of"];
const VAGUE = ["a lot", "some", "various", "significant", "several", "things", "stuff"];

export function reflect(spoken: string, cue: Cue | null, durationMs: number | null): SpeechReport {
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
        detail: `${wordsPerMinute} words per minute. Slow the result.`,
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

  if (cue?.status === "ready" && cue.number) {
    const metricToken = cue.number.toLowerCase();
    const saidNumber = /\d/.test(text) || lower.includes(metricToken);
    if (!saidNumber) {
      flags.push({
        kind: "missing_number",
        detail: `You have not said the number from this story (${cue.number}).`,
        evidence: text,
      });
    }
  }

  return { flags, words, wordsPerMinute };
}
