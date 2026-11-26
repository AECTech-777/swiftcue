import type { RankedStory, Story } from "./types";
import type { Detection } from "./types";
import { contentTokens, sameStem } from "./text";

const MIN_OVERLAP = 2;
const MIN_SCORE = 0.22;

export function retrieve(stories: Story[], detection: Detection): RankedStory[] {
  const questionTokens = unique(contentTokens(detection.text));
  if (questionTokens.length === 0) return [];

  const ranked: RankedStory[] = [];
  for (const story of stories) {
    if (!story.confirmed) continue;
    const haystack = unique(
      contentTokens(
        [
          story.title,
          story.claim,
          story.situation,
          story.action,
          story.result,
          story.metric,
          story.competencies.join(" "),
        ].join(" "),
      ),
    );
    const terms = questionTokens.filter((token) => haystack.some((item) => sameStem(token, item)));
    if (terms.length === 0) continue;

    let score = terms.length / questionTokens.length;
    const competencyHit = story.competencies.some((tag) => {
      const tagTokens = contentTokens(tag);
      return tagTokens.some((token) => questionTokens.some((question) => sameStem(question, token)));
    });
    if (competencyHit) score += 0.12;
    if (story.kinds.includes(detection.kind)) score += 0.05;
    if (terms.length < MIN_OVERLAP && !competencyHit) continue;
    if (score < MIN_SCORE && terms.length < 3) continue;

    ranked.push({ story, score, terms });
  }

  ranked.sort((a, b) => b.score - a.score || b.terms.length - a.terms.length);
  return ranked;
}

export function confidentLead(ranked: RankedStory[]): RankedStory | null {
  const top = ranked[0];
  if (!top) return null;
  const second = ranked[1];
  if (second && top.score - second.score < 0.12) return null;
  return top;
}

function unique(tokens: string[]): string[] {
  return [...new Set(tokens)];
}
