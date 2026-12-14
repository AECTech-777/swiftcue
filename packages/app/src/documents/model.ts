import { LIMITS, type DocumentKind } from "@swiftcue/shared";

/** A resume, job description, or notes the AI answer may draw on. */
export interface ContextDocument {
  id: string;
  title: string;
  kind: DocumentKind;
  text: string;
  /** Included in AI answers. */
  enabled: boolean;
  /** Where the text came from. "image": read from a picture on this device (OCR). */
  source: "pdf" | "docx" | "text" | "image" | "paste";
  addedAt: number;
}

export const KIND_LABELS: Record<DocumentKind, string> = {
  resume: "Resume",
  job: "Job description",
  notes: "Notes",
};

export function readDocuments(raw: unknown): ContextDocument[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): ContextDocument[] => {
    const v = item as Record<string, unknown>;
    if (!v || typeof v.id !== "string" || typeof v.text !== "string" || typeof v.title !== "string") return [];
    const kind = v.kind === "resume" || v.kind === "job" || v.kind === "notes" ? v.kind : "notes";
    const source = v.source === "pdf" || v.source === "docx" || v.source === "text" || v.source === "image" ? v.source : "paste";
    return [
      {
        id: v.id,
        title: v.title,
        kind,
        text: v.text.slice(0, LIMITS.documentChars),
        enabled: v.enabled !== false,
        source,
        addedAt: typeof v.addedAt === "number" ? v.addedAt : 0,
      },
    ];
  });
}

/** Tidies extracted text: normal line endings, no runs of blank lines or trailing spaces. */
export function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/** Guesses the kind from a file name. */
export function guessKind(name: string): DocumentKind {
  const lower = name.toLowerCase();
  if (/(resume|résumé|cv\b|curriculum)/.test(lower)) return "resume";
  if (/(job|jd\b|description|posting|role)/.test(lower)) return "job";
  return "notes";
}

export function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
