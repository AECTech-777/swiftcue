import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type { ErrorReport } from "@swiftcue/shared";

const MAX_DUMP_BYTES = 8 * 1024 * 1024;

/**
 * Crash reports, kept on this server only (never sent on to a third party).
 * - Native crashes: Electron's crash reporter posts a minidump (multipart/form-data, often gzipped).
 * - JavaScript errors: the app posts JSON.
 * Each report is one JSON file, plus the .dmp file for native crashes.
 */
export class CrashStore {
  constructor(private readonly dir: string) {}

  /** Saves an Electron crash-reporter upload. Returns the report id. */
  async saveMinidump(request: Request): Promise<string> {
    let body = Buffer.from(await request.arrayBuffer());
    if (body.length > MAX_DUMP_BYTES * 2) throw new Error("too large");
    if (request.headers.get("content-encoding") === "gzip") body = gunzipSync(body, { maxOutputLength: MAX_DUMP_BYTES * 2 });
    const form = await new Request("http://local/", {
      method: "POST",
      headers: { "content-type": request.headers.get("content-type") ?? "" },
      body,
    }).formData();
    const dump = form.get("upload_file_minidump");
    if (!(dump instanceof Blob) || dump.size === 0 || dump.size > MAX_DUMP_BYTES) throw new Error("no minidump");
    const fields: Record<string, string> = {};
    for (const [key, value] of form.entries()) {
      if (typeof value === "string" && key.length <= 64) fields[key] = value.slice(0, 500);
    }
    const id = this.id();
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(path.join(this.dir, `${id}.dmp`), Buffer.from(await dump.arrayBuffer()));
    this.writeMeta(id, { kind: "native", process: fields.process_type ?? "", version: fields._version ?? fields.ver ?? "", fields });
    return id;
  }

  saveError(report: ErrorReport): string {
    const id = this.id();
    fs.mkdirSync(this.dir, { recursive: true });
    this.writeMeta(id, { kind: "javascript", ...report });
    return id;
  }

  list(): Array<Record<string, unknown>> {
    if (!fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir)
      .filter((file) => file.endsWith(".json"))
      .sort()
      .map((file) => JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8")) as Record<string, unknown>);
  }

  private id() {
    return `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
  }

  private writeMeta(id: string, data: Record<string, unknown>) {
    fs.writeFileSync(path.join(this.dir, `${id}.json`), JSON.stringify({ id, receivedAt: new Date().toISOString(), ...data }, null, 2));
  }
}

/** Validates an untrusted error report. */
export function parseErrorReport(raw: unknown): ErrorReport | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : "");
  const source = v.source === "renderer" || v.source === "main" || v.source === "web" ? v.source : null;
  if (!source || !text(v.message, 1)) return null;
  return { message: text(v.message, 1000), stack: text(v.stack, 8000), source, version: text(v.version, 40), platform: text(v.platform, 60) };
}
