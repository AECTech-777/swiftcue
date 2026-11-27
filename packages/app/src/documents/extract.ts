/// <reference path="./mammoth.d.ts" />
import { LIMITS } from "@swiftcue/shared";
import { cleanText, type ContextDocument } from "./model";

export class ExtractError extends Error {}

/**
 * Reads a PDF, Word (.docx) or text file on this device. Nothing is uploaded.
 * The parsers load only when a file of that type is added.
 */
export async function extractFile(file: File): Promise<{ text: string; source: ContextDocument["source"] }> {
  const name = file.name.toLowerCase();
  if (file.size > 20 * 1024 * 1024) throw new ExtractError("This file is larger than 20 MB.");
  let text: string;
  let source: ContextDocument["source"];
  if (name.endsWith(".pdf") || file.type === "application/pdf") {
    text = await pdfText(await file.arrayBuffer());
    source = "pdf";
  } else if (name.endsWith(".docx")) {
    text = await docxText(await file.arrayBuffer());
    source = "docx";
  } else if (/\.(txt|md|markdown|text)$/.test(name) || file.type.startsWith("text/")) {
    text = await file.text();
    source = "text";
  } else {
    throw new ExtractError("Use a PDF, a Word .docx file, or a text file.");
  }
  const cleaned = cleanText(text);
  if (cleaned.length < 20) {
    throw new ExtractError(
      source === "pdf" ? "No text was found. The PDF may be a scanned image; paste the text instead." : "The file has no readable text.",
    );
  }
  if (cleaned.length > LIMITS.documentChars) {
    throw new ExtractError(`This document is too long (${cleaned.length.toLocaleString()} characters; the limit is ${LIMITS.documentChars.toLocaleString()}).`);
  }
  return { text: cleaned, source };
}

async function pdfText(data: ArrayBuffer): Promise<string> {
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data, useSystemFonts: true, enableXfa: false });
  const doc = await task.promise;
  const pages: string[] = [];
  try {
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let out = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        out += item.str + (item.hasEOL ? "\n" : " ");
      }
      pages.push(out);
    }
  } finally {
    await task.destroy();
  }
  return pages.join("\n\n");
}

async function docxText(arrayBuffer: ArrayBuffer): Promise<string> {
  const mammoth = (await import("mammoth/mammoth.browser.js")).default;
  const result = await mammoth.extractRawText({ arrayBuffer });
  return result.value;
}
