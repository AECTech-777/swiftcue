import type { RoutineAnswer, Story } from "@swiftcue/engine";
import type { AnswerProfile } from "@swiftcue/shared";
import type { ContextDocument } from "../documents/model";

/**
 * What the AI may draw on: confirmed stories, written answers, and enabled documents.
 * "Do not claim" phrases come from every story, drafts included: they are the user's limits.
 * Order is stable so the provider's prompt cache keeps hitting.
 */
export function buildProfile(stories: Story[], routine: RoutineAnswer[], documents: ContextDocument[]): AnswerProfile {
  const kindOrder = { resume: 0, job: 1, notes: 2 } as const;
  return {
    documents: documents
      .filter((doc) => doc.enabled && doc.text.trim())
      .sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.addedAt - b.addedAt || a.id.localeCompare(b.id))
      .map((doc) => ({ title: doc.title, kind: doc.kind, text: doc.text })),
    stories: stories
      .filter((story) => story.confirmed)
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((story) => ({
        title: story.title,
        claim: story.claim,
        situation: story.situation,
        action: story.action,
        result: story.result,
        metric: story.metric,
        competencies: story.competencies,
      })),
    answers: routine.filter((item) => item.answer.trim()).map((item) => ({ prompt: item.prompt, answer: item.answer })),
    doNotClaim: [...new Set(stories.flatMap((story) => story.willNotClaim.map((item) => item.trim()).filter(Boolean)))].sort(),
  };
}
