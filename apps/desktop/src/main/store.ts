import { app, safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { DesktopStoreKey } from "../shared/ipc";

/**
 * JSON files in the app's data folder, one per key. The file names match
 * the 0.1 desktop app, so existing stories carry over.
 */
const FILES: Record<DesktopStoreKey, string> = {
  stories: "stories.json",
  routine: "routine.json",
  settings: "settings.json",
  documents: "documents.json",
  sessions: "sessions.json",
  account: "account.json",
};

/** Keys whose contents are encrypted at rest with Windows DPAPI (Electron safeStorage). */
const SECRET: ReadonlySet<DesktopStoreKey> = new Set(["account"]);

function fileFor(key: DesktopStoreKey): string {
  return path.join(app.getPath("userData"), FILES[key]);
}

export function loadValue(key: DesktopStoreKey): unknown {
  try {
    const parsed = JSON.parse(fs.readFileSync(fileFor(key), "utf8")) as unknown;
    if (SECRET.has(key)) return decrypt(parsed);
    return parsed;
  } catch {
    return null;
  }
}

export function saveValue(key: DesktopStoreKey, value: unknown): void {
  const file = fileFor(key);
  if (value === null) {
    fs.rmSync(file, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const content = SECRET.has(key) ? encrypt(value) : value;
  // Write to a temp file and rename, so a crash mid-write never leaves half a file.
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(content, null, 2));
  fs.renameSync(temp, file);
}

/** Without OS encryption (rare on Windows), secrets are not written to disk at all. */
function encrypt(value: unknown): unknown {
  if (!safeStorage.isEncryptionAvailable()) return null;
  return { encrypted: safeStorage.encryptString(JSON.stringify(value)).toString("base64") };
}

function decrypt(stored: unknown): unknown {
  const data = (stored as { encrypted?: unknown } | null)?.encrypted;
  if (typeof data !== "string" || !safeStorage.isEncryptionAvailable()) return null;
  return JSON.parse(safeStorage.decryptString(Buffer.from(data, "base64"))) as unknown;
}
