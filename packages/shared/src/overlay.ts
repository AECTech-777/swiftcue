/**
 * The desktop overlay: what the dashboard window publishes to it, what it sends back,
 * and the global shortcuts. Shared by the Electron main process and the app.
 */

export type ShortcutAction = "toggleOverlay" | "capture" | "listen" | "clear" | "clickThrough";

export const SHORTCUT_ACTIONS: Array<{ action: ShortcutAction; label: string; hint: string }> = [
  { action: "toggleOverlay", label: "Show or hide the overlay", hint: "Works from any app." },
  { action: "capture", label: "Capture the screen and solve", hint: "Reads the text of the screen under the mouse and solves it." },
  { action: "listen", label: "Start or stop listening", hint: "Pauses transcription and answers." },
  { action: "clear", label: "Clear", hint: "Clears the answer, solution and transcript." },
  { action: "clickThrough", label: "Click-through on or off", hint: "Clicks pass through the overlay to the app below." },
];

export const DEFAULT_SHORTCUTS: Record<ShortcutAction, string> = {
  toggleOverlay: "Ctrl+Shift+Space",
  capture: "Ctrl+Shift+Enter",
  listen: "Ctrl+Shift+L",
  clear: "Ctrl+Shift+Backspace",
  clickThrough: "Ctrl+Shift+M",
};

/** Registration result per shortcut. "off": no shortcut set. "taken": another app holds it. */
export type ShortcutResult = "ok" | "off" | "invalid" | "taken" | "duplicate";
export type ShortcutReport = Record<ShortcutAction, ShortcutResult>;

/** Settings the desktop main process applies. */
export interface DesktopConfig {
  shortcuts: Record<ShortcutAction, string>;
  /** Exclude SwiftCue's windows from screen capture and sharing (Windows: WDA_EXCLUDEFROMCAPTURE). */
  hideFromCapture: boolean;
  overlayOpacity: number;
  /** Upload crash reports to the SwiftCue server (the user opted in). */
  crashReports: boolean;
  /** The SwiftCue server, where crash reports go. */
  serverUrl: string;
}

/** Things the session can be asked to do, by a shortcut or the overlay. */
export type AppCommand = "listen" | "capture" | "clear" | "stop" | "regenerate";
export const APP_COMMANDS: readonly AppCommand[] = ["listen", "capture", "clear", "stop", "regenerate"];

/** Messages from the overlay window to the main process. */
export type OverlayMessage =
  | { type: "command"; command: AppCommand }
  | { type: "hide" }
  | { type: "dashboard" }
  | { type: "clickThrough"; on: boolean }
  | { type: "opacity"; value: number };

export interface OverlayStatus {
  visible: boolean;
  clickThrough: boolean;
  opacity: number;
  /** Excluded from screen capture right now. */
  protected: boolean;
}

/** What the overlay shows. Published by the dashboard window, which runs the session. */
export interface OverlayState {
  listening: boolean;
  status: { text: string; tone: "" | "live" | "accent" | "warn" | "danger" };
  /** The question being answered, or "". */
  question: string;
  /** `bridge`: the opening line shown while the answer loads ("" when off). */
  answer: { status: string; text: string; bridge: string; early: boolean; error: string; model: string };
  solve: { status: string; text: string; error: string; run: number };
  /** Which result is newest, so the overlay can show it first. */
  focus: "answer" | "solve";
  aiEnabled: boolean;
  shortcuts: Record<ShortcutAction, string>;
}

/** A screen or window the desktop app can capture. */
export interface CaptureSource {
  id: string;
  name: string;
  kind: "screen" | "window";
}

/** A captured frame, as a data URL. */
export interface CapturedImage {
  dataUrl: string;
  width: number;
  height: number;
}

export const MIN_OPACITY = 0.35;

export function clampOpacity(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : 0.95;
  return Math.min(1, Math.max(MIN_OPACITY, Math.round(n * 100) / 100));
}

// ---------- Accelerators (Electron's shortcut syntax, e.g. "Ctrl+Shift+Space") ----------

const MODIFIERS = ["Ctrl", "Alt", "Shift", "Super"] as const;

const NAMED_KEYS = new Set([
  "Space", "Enter", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown",
  "Up", "Down", "Left", "Right", "Tab",
  ",", ".", "/", ";", "'", "[", "]", "\\", "-", "=", "`",
]);

function isKey(key: string): boolean {
  return /^[A-Z0-9]$/.test(key) || /^F([1-9]|1[0-9]|2[0-4])$/.test(key) || NAMED_KEYS.has(key);
}

/** "Ctrl+Shift+Space" -> ["Ctrl", "Shift", "Space"]. "Ctrl++"-style keys are not used, so a plain split works. */
export function acceleratorParts(accelerator: string): string[] {
  return accelerator.split("+").filter(Boolean);
}

/**
 * A usable global shortcut: modifiers in any order without repeats, then one key.
 * It needs Ctrl, Alt or Super, so it can't swallow ordinary typing; F-keys may stand alone.
 */
export function isValidAccelerator(accelerator: string): boolean {
  const parts = acceleratorParts(accelerator);
  const key = parts.at(-1);
  if (!key || !isKey(key)) return false;
  const mods = parts.slice(0, -1);
  if (new Set(mods).size !== mods.length) return false;
  if (!mods.every((mod) => (MODIFIERS as readonly string[]).includes(mod))) return false;
  return mods.some((mod) => mod !== "Shift") || /^F\d+$/.test(key);
}

const CODE_KEYS: Record<string, string> = {
  Space: "Space", Enter: "Enter", NumpadEnter: "Enter", Backspace: "Backspace", Delete: "Delete", Insert: "Insert",
  Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Tab: "Tab",
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
  Comma: ",", Period: ".", Slash: "/", Semicolon: ";", Quote: "'", BracketLeft: "[", BracketRight: "]",
  Backslash: "\\", Minus: "-", Equal: "=", Backquote: "`",
};

/**
 * Turns a key press into an accelerator, from the physical key (event.code), so the
 * keyboard layout and Shift don't change the result. Null while only modifiers are held.
 */
export function acceleratorFromKey(event: { code: string; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }): string | null {
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.code)) key = event.code;
  else key = CODE_KEYS[event.code];
  if (!key) return null;
  const mods = [event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift", event.metaKey && "Super"].filter(Boolean);
  return [...mods, key].join("+");
}

/** Normalises stored shortcuts: unknown actions dropped, invalid values reset to the default, "" kept as off. */
export function readShortcuts(raw: unknown): Record<ShortcutAction, string> {
  const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_SHORTCUTS };
  for (const { action } of SHORTCUT_ACTIONS) {
    const value = v[action];
    if (value === "" || (typeof value === "string" && isValidAccelerator(value))) out[action] = value;
  }
  return out;
}
