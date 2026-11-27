// Builds the document fixtures for the e2e suite:
//   resume.pdf  - a real text PDF, printed by Chromium (via Electron)
//   job.docx    - a minimal valid Word document
// Run: npx tsx tests/e2e/fixtures/make-fixtures.ts
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "../..");

export const RESUME_LINES = [
  "Jordan Lee - Backend Engineer",
  "Acme Billing, Senior Engineer, 2021 to 2025",
  "Cut failed payments from 2.0% to 1.3% by fixing payment retries.",
  "Built the invoice service in Go and PostgreSQL.",
];

export const JOB_LINES = [
  "Staff Engineer, Payments Platform at Globex",
  "You will own payment reliability and lead incident reviews.",
  "Requirements: distributed systems, Go, on-call leadership.",
];

export async function makeDocx(file: string) {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  const paragraphs = JOB_LINES.map((line) => `<w:p><w:r><w:t xml:space="preserve">${line}</w:t></w:r></w:p>`).join("");
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}</w:body></w:document>`,
  );
  fs.writeFileSync(file, await zip.generateAsync({ type: "nodebuffer" }));
}

/** Prints an HTML resume to PDF with Electron's Chromium, so the PDF has a real text layer. */
export async function makePdf(file: string) {
  const electron = createRequire(path.join(root, "apps/desktop/package.json"))("electron") as string;
  const script = path.join(path.dirname(file), "print-pdf.cjs");
  const html = `<html><body style="font-family:Arial;font-size:14px">${RESUME_LINES.map((line) => `<p>${line}</p>`).join("")}</body></html>`;
  fs.writeFileSync(
    script,
    `const { app, BrowserWindow } = require("electron");
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false });
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(${JSON.stringify(html)}));
  require("fs").writeFileSync(${JSON.stringify(file)}, await win.webContents.printToPDF({}));
  app.quit();
});`,
  );
  await new Promise<void>((resolve, reject) => {
    const child = spawn(electron, [script], { stdio: "ignore" });
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`print-pdf exited ${code}`))));
  });
  fs.rmSync(script);
}

export async function ensureFixtures() {
  const pdf = path.join(here, "resume.pdf");
  const docx = path.join(here, "job.docx");
  if (!fs.existsSync(pdf)) await makePdf(pdf);
  if (!fs.existsSync(docx)) await makeDocx(docx);
  return { pdf, docx };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(await ensureFixtures());
}
