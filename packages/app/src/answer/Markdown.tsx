import { useState, type ReactNode } from "react";
import { CheckIcon, CopyIcon } from "../ui/icons";

/**
 * The small Markdown subset answers and solutions use: headings, paragraphs, bullet and
 * numbered lists, fenced code (with a copy button), inline code and bold. Built as React
 * elements, never as HTML, so model output can't inject markup.
 */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let list: { ordered: boolean; items: string[] } | null = null;
  let code: { lang: string; lines: string[] } | null = null;
  let paragraph: string[] = [];

  const flushParagraph = () => {
    if (paragraph.length) blocks.push(<p key={blocks.length}>{inline(paragraph.join(" "))}</p>);
    paragraph = [];
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((item, i) => <li key={i}>{inline(item)}</li>);
    blocks.push(list.ordered ? <ol key={blocks.length}>{items}</ol> : <ul key={blocks.length}>{items}</ul>);
    list = null;
  };

  for (const line of lines) {
    if (code) {
      if (/^\s*```/.test(line)) {
        blocks.push(<CodeBlock key={blocks.length} lang={code.lang} code={code.lines.join("\n")} />);
        code = null;
      } else {
        code.lines.push(line);
      }
      continue;
    }
    const fence = /^\s*```\s*([\w#+.-]*)/.exec(line);
    if (fence) {
      flushParagraph();
      flushList();
      code = { lang: fence[1] ?? "", lines: [] };
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      blocks.push(<h4 key={blocks.length}>{inline(heading[1]!.trim())}</h4>);
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushParagraph();
      const ordered = Boolean(numbered);
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1]!);
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      flushList();
      continue;
    }
    flushList();
    paragraph.push(line.trim());
  }
  flushParagraph();
  flushList();
  // A code fence still open while streaming: show what has arrived.
  if (code) {
    const open = code as { lang: string; lines: string[] };
    blocks.push(<CodeBlock key={blocks.length} lang={open.lang} code={open.lines.join("\n")} streaming />);
  }
  return <>{blocks}</>;
}

function CodeBlock({ lang, code, streaming = false }: { lang: string; code: string; streaming?: boolean }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked: the user can still select the text.
    }
  }
  return (
    <div className="code-block">
      <div className="code-bar">
        <span>{lang || "code"}</span>
        {!streaming ? (
          <button type="button" className="btn sm ghost" onClick={() => void copy()} title="Copy the code">
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? "Copied" : "Copy"}
          </button>
        ) : null}
      </div>
      <pre>{code}</pre>
    </div>
  );
}

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index! > last) out.push(text.slice(last, match.index));
    const token = match[0];
    out.push(token.startsWith("**") ? <strong key={out.length}>{token.slice(2, -2)}</strong> : <code key={out.length}>{token.slice(1, -1)}</code>);
    last = match.index! + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
