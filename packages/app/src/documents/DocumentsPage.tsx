import { buildProfileBlock, LIMITS, type DocumentKind } from "@swiftcue/shared";
import { useRef, useState, type DragEvent } from "react";
import { buildProfile } from "../answer/profile";
import { AlertIcon, BookIcon, DownloadIcon, PlusIcon, SparkIcon } from "../ui/icons";
import { Switch } from "../ui/Switch";
import { extractFile } from "./extract";
import { approxTokens, cleanText, guessKind, KIND_LABELS, type ContextDocument } from "./model";

const KINDS: DocumentKind[] = ["resume", "job", "notes"];

export function DocumentsPage({
  documents,
  onChange,
}: {
  documents: ContextDocument[];
  onChange: (documents: ContextDocument[]) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [paste, setPaste] = useState<{ title: string; kind: DocumentKind; text: string } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const profile = buildProfile(documents);
  const tokens = approxTokens(buildProfileBlock(profile));
  const enabled = documents.filter((doc) => doc.enabled).length;

  async function addFiles(files: FileList | File[]) {
    setError("");
    const added: ContextDocument[] = [];
    for (const file of Array.from(files)) {
      setBusy(`Reading ${file.name}…`);
      try {
        const { text, source } = await extractFile(file, (p) =>
          setBusy(`${file.name}: ${p.detail}${p.progress !== null ? ` ${Math.round(p.progress * 100)}%` : "…"}`),
        );
        added.push({
          id: crypto.randomUUID(),
          title: file.name.replace(/\.[^.]+$/, ""),
          kind: guessKind(file.name),
          text,
          enabled: true,
          source,
          addedAt: Date.now(),
        });
      } catch (reason) {
        setError(`${file.name}: ${reason instanceof Error ? reason.message : "could not be read."}`);
      }
    }
    setBusy("");
    if (added.length) onChange([...documents, ...added]);
  }

  function patch(id: string, partial: Partial<ContextDocument>) {
    onChange(documents.map((doc) => (doc.id === id ? { ...doc, ...partial } : doc)));
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    if (event.dataTransfer.files.length) void addFiles(event.dataTransfer.files);
  }

  return (
    <>
      <header className="page-head">
        <div className="page-title">
          <h1>Documents</h1>
          <p>Your resume, the job description and notes. Files and images are read on this device; only their text is sent with each question.</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn ghost" onClick={() => setPaste({ title: "", kind: "notes", text: "" })}>
            <PlusIcon />
            Paste text
          </button>
          <button type="button" className="btn primary" onClick={() => fileInput.current?.click()} disabled={Boolean(busy)}>
            <DownloadIcon style={{ transform: "rotate(180deg)" }} />
            Add file
          </button>
          <input
            ref={fileInput}
            type="file"
            hidden
            multiple
            accept=".pdf,.docx,.txt,.md,.png,.jpg,.jpeg,.webp,.bmp,application/pdf,text/plain,image/png,image/jpeg,image/webp,image/bmp"
            data-testid="document-file"
            onChange={(event) => {
              if (event.target.files?.length) void addFiles(event.target.files);
              event.target.value = "";
            }}
          />
        </div>
      </header>

      <div
        className={dragging ? "page-body dropzone active" : "page-body dropzone"}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <div className="documents">
          <div className="notice" data-testid="profile-summary">
            <SparkIcon />
            <span className="grow">
              AI answers draw on {enabled} {enabled === 1 ? "document" : "documents"}: about {tokens.toLocaleString()} tokens of
              text sent with each question.
            </span>
          </div>
          {busy ? <p className="notice">{busy}</p> : null}
          {error ? (
            <p className="notice error" role="alert" data-testid="document-error">
              <AlertIcon />
              {error}
            </p>
          ) : null}

          {paste ? (
            <section className="card" aria-label="Paste text">
              <div className="card-body doc-editor">
                <div className="field-grid two">
                  <label className="field">
                    <span>Title</span>
                    <input value={paste.title} placeholder="e.g. Senior Backend Engineer at Acme" onChange={(e) => setPaste({ ...paste, title: e.target.value })} />
                  </label>
                  <label className="field">
                    <span>Kind</span>
                    <select value={paste.kind} onChange={(e) => setPaste({ ...paste, kind: e.target.value as DocumentKind })}>
                      {KINDS.map((kind) => (
                        <option key={kind} value={kind}>
                          {KIND_LABELS[kind]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="field">
                  <span>Text</span>
                  <textarea rows={10} value={paste.text} aria-label="Document text" onChange={(e) => setPaste({ ...paste, text: e.target.value })} />
                  {paste.text.length > LIMITS.documentChars ? <span className="hint warn">Too long: the limit is {LIMITS.documentChars.toLocaleString()} characters.</span> : null}
                </label>
                <div className="row-actions">
                  <button type="button" className="btn ghost" onClick={() => setPaste(null)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={cleanText(paste.text).length < 20 || paste.text.length > LIMITS.documentChars}
                    onClick={() => {
                      onChange([
                        ...documents,
                        {
                          id: crypto.randomUUID(),
                          title: paste.title.trim() || KIND_LABELS[paste.kind],
                          kind: paste.kind,
                          text: cleanText(paste.text),
                          enabled: true,
                          source: "paste",
                          addedAt: Date.now(),
                        },
                      ]);
                      setPaste(null);
                    }}
                  >
                    Save document
                  </button>
                </div>
              </div>
            </section>
          ) : null}

          {documents.length === 0 && !paste ? (
            <div className="empty-drop">
              <BookIcon />
              <strong>Add your resume and the job description</strong>
              <span>
                Drop PDF, Word, text or image files here (a photo or screenshot of a job post works), or use Add file. Answers then use
                your real experience and the role's requirements.
              </span>
            </div>
          ) : null}

          {documents.map((doc) => (
            <article key={doc.id} className={doc.enabled ? "card doc" : "card doc off"} data-testid="document">
              <header className="card-head">
                <input className="doc-title" aria-label="Document title" value={doc.title} onChange={(e) => patch(doc.id, { title: e.target.value })} />
                <select className="input doc-kind" aria-label="Kind" value={doc.kind} onChange={(e) => patch(doc.id, { kind: e.target.value as DocumentKind })}>
                  {KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {KIND_LABELS[kind]}
                    </option>
                  ))}
                </select>
                <span className="spacer" />
                <span className="faint doc-meta">
                  {doc.source.toUpperCase()} · {doc.text.length.toLocaleString()} chars · ~{approxTokens(doc.text).toLocaleString()} tokens
                </span>
                <label className="switch-label">
                  Use in answers
                  <Switch label={`Use ${doc.title} in answers`} checked={doc.enabled} onChange={(on) => patch(doc.id, { enabled: on })} />
                </label>
              </header>
              <div className="card-body">
                <p className={expanded === doc.id ? "doc-text open" : "doc-text"} data-testid="document-text">
                  {expanded === doc.id ? doc.text : doc.text.slice(0, 420) + (doc.text.length > 420 ? "…" : "")}
                </p>
                <div className="row-actions">
                  {doc.text.length > 420 ? (
                    <button type="button" className="btn sm ghost" onClick={() => setExpanded(expanded === doc.id ? null : doc.id)}>
                      {expanded === doc.id ? "Show less" : "Show all"}
                    </button>
                  ) : null}
                  <span className="spacer" />
                  <button
                    type="button"
                    className={armed === doc.id ? "btn sm danger armed" : "btn sm danger"}
                    onClick={() => {
                      if (armed !== doc.id) {
                        setArmed(doc.id);
                        window.setTimeout(() => setArmed((current) => (current === doc.id ? null : current)), 2500);
                        return;
                      }
                      onChange(documents.filter((item) => item.id !== doc.id));
                      setArmed(null);
                    }}
                  >
                    {armed === doc.id ? "Remove this document" : "Remove"}
                  </button>
                </div>
              </div>
            </article>
          ))}
        </div>
      </div>
    </>
  );
}
