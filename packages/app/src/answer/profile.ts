import type { AnswerProfile } from "@swiftcue/shared";
import type { ContextDocument } from "../documents/model";

/**
 * What the AI may draw on: the text of the enabled documents (resume, job description, notes).
 * Order is stable so the server's prompt cache keeps hitting.
 */
export function buildProfile(documents: ContextDocument[]): AnswerProfile {
  const kindOrder = { resume: 0, job: 1, notes: 2 } as const;
  return {
    documents: documents
      .filter((doc) => doc.enabled && doc.text.trim())
      .sort((a, b) => kindOrder[a.kind] - kindOrder[b.kind] || a.addedAt - b.addedAt || a.id.localeCompare(b.id))
      .map((doc) => ({ title: doc.title, kind: doc.kind, text: doc.text })),
  };
}
