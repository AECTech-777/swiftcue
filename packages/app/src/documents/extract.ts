/// <reference path="./mammoth.d.ts" />
import { LIMITS } from "@swiftcue/shared";
import { recognizeText, type OcrProgress } from "../ocr/ocr";
import { cleanText, type ContextDocument } from "./model";

export class ExtractError extends Error {}

/** Images the text reader accepts. */
export const IMAGE_TYPES = /\.(png|jpe?g|webp|bmp)$/;
/** A scanned PDF is read page by page; past this many pages it is too slow to be worth it. */
const MAX_OCR_PAGES = 12;

/**
 * Reads a PDF, Word (.docx), text file or image on this device. Nothing is uploaded: only the
 * text is kept, and only the text is ever sent to the server. Images and scanned PDFs are read
 * with on-device OCR. The parsers load only when a file of that type is added.
 */
export async function extractFile(
  file: File,
  onProgress?: (progress: OcrProgress) => void,
): Promise<{ text: string; source: ContextDocument["source"] }> {
  const name = file.name.toLowerCase();
  if (file.size > 20 * 1024 * 1024) throw new ExtractError("This file is larger than 20 MB.");
  let text: string;
  let source: ContextDocument["source"];
  if (name.endsWith(".pdf") || file.type === "application/pdf") {
    const data = await file.arrayBuffer();
    // pdf.js takes ownership of the buffer it is given, so the scan fallback gets its own copy.
    text = await pdfText(data.slice(0));
    // No text layer: a scanned PDF. Read the page images instead.
    if (cleanText(text).length < 20) text = await scannedPdfText(data, onProgress);
    source = "pdf";
  } else if (IMAGE_TYPES.test(name) || /^image\/(png|jpeg|webp|bmp)$/.test(file.type)) {
    text = await recognizeText(file, "page", onProgress);
    source = "image";
  } else if (name.endsWith(".docx")) {
    text = await docxText(await file.arrayBuffer());
    source = "docx";
  } else if (/\.(txt|md|markdown|text)$/.test(name) || file.type.startsWith("text/")) {
    text = await file.text();
    source = "text";
  } else {
    throw new ExtractError("Use a PDF, a Word .docx file, a text file, or an image (PNG, JPEG, WebP).");
  }
  const cleaned = cleanText(text);
  if (cleaned.length < 20) {
    throw new ExtractError(
      source === "pdf" || source === "image"
        ? "No text could be read. Try a sharper image or a larger scan, or paste the text instead."
        : "The file has no readable text.",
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

/** Renders each page of a scanned PDF and reads it with OCR. */
async function scannedPdfText(data: ArrayBuffer, onProgress?: (progress: OcrProgress) => void): Promise<string> {
  const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdfjs.getDocument({ data, useSystemFonts: true, enableXfa: false });
  const doc = await task.promise;
  const pages: string[] = [];
  try {
    const count = Math.min(doc.numPages, MAX_OCR_PAGES);
    for (let n = 1; n <= count; n += 1) {
      const page = await doc.getPage(n);
      // About 200 dpi: sharp enough for OCR, small enough to stay quick.
      const viewport = page.getViewport({ scale: 200 / 72 });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport }).promise;
      const detail = `Reading page ${n} of ${count}`;
      pages.push(await recognizeText(canvas, "page", (p) => onProgress?.({ progress: p.progress === null ? null : (n - 1 + p.progress) / count, detail })));
      canvas.width = 0;
      canvas.height = 0;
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
