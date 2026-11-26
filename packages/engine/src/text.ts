const STOP = new Set([
  "a", "an", "the", "to", "of", "and", "or", "you", "your", "me", "my", "about",
  "time", "tell", "how", "what", "why", "when", "where", "who", "which", "do",
  "did", "does", "have", "has", "had", "with", "for", "on", "in", "that", "this",
  "it", "was", "were", "be", "been", "i", "we", "our", "can", "could", "would",
  "should", "just", "really", "like", "so", "if", "at", "from", "into", "over",
  "after", "before", "is", "are", "am", "as", "by", "not", "but", "they", "them",
  "their", "there", "then", "than", "too", "very", "out", "up", "down", "any",
  "some", "please", "walk", "through", "give", "describe", "example",
]);

export function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+(?:\.[0-9]+)?%?/g) ?? [];
}

export function contentTokens(text: string): string[] {
  return tokenize(text).filter((token) => !STOP.has(token) && token.length > 1);
}

export function wordCount(text: string): number {
  return tokenize(text).length;
}

const SUFFIXES = [/ment$/, /tion$/, /ings$/, /ing$/, /ers$/, /er$/, /ed$/, /es$/, /ly$/, /s$/];

export function sameStem(a: string, b: string): boolean {
  if (a === b) return true;
  const left = stem(a);
  const right = stem(b);
  return left === right || left + "e" === right || right + "e" === left;
}

function stem(token: string): string {
  for (const suffix of SUFFIXES) {
    if (!suffix.test(token)) continue;
    const next = token.replace(suffix, "");
    if (next.length >= 4) return next;
  }
  return token;
}

export function normalize(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** First sentence, or the whole string, always a substring of the source. */
export function firstSentence(text: string): string {
  const trimmed = normalize(text);
  if (!trimmed) return "";
  const match = trimmed.match(/^[\s\S]*?[.!](?=\s|$)/);
  const sentence = match ? match[0] : trimmed;
  if (!trimmed.includes(sentence)) return trimmed;
  return sentence;
}
