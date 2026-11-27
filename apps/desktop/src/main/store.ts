import { app } from "electron";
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
};

function fileFor(key: DesktopStoreKey): string {
  return path.join(app.getPath("userData"), FILES[key]);
}

export function loadValue(key: DesktopStoreKey): unknown {
  try {
    return JSON.parse(fs.readFileSync(fileFor(key), "utf8")) as unknown;
  } catch {
    return null;
  }
}

export function saveValue(key: DesktopStoreKey, value: unknown): void {
  const file = fileFor(key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Write to a temp file and rename, so a crash mid-write never leaves half a file.
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2));
  fs.renameSync(temp, file);
}
