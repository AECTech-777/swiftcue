import {
  clampOpacity,
  CLOUD_MODELS,
  CODE_LANGUAGES,
  DEFAULT_CLOUD_MODEL,
  DEFAULT_SHORTCUTS,
  LEGACY_SERVER_URL,
  readShortcuts,
  resolveServerUrl,
  type ShortcutAction,
} from "@swiftcue/shared";

/** Where speech-to-text runs. */
export type Mode = "cloud" | "local";
/** Where the interviewer is heard: the call's audio, or the same microphone (in person). */
export type InterviewerSource = "system" | "microphone";
export type LocalModel = "tiny.en" | "base.en";

export interface AppSettings {
  alwaysOnTop: boolean;
  mode: Mode;
  /** The SwiftCue server in use: the build's built-in server, or the user's own (Settings → Advanced). */
  serverUrl: string;
  /** True when the user chose the server address; false follows the built-in server. */
  serverUrlCustom: boolean;
  localModel: LocalModel;
  interviewerSource: InterviewerSource;
  /** Also transcribe the user's microphone, for speech coaching. */
  captureMic: boolean;
  /** Empty string means the OS default microphone. */
  micDeviceId: string;
  /** Generate AI answers to interviewer questions. */
  aiEnabled: boolean;
  /** Claude model for cloud answers. */
  cloudModel: string;
  /** Ollama server for local answers. */
  ollamaUrl: string;
  /** Ollama model name; empty means the first installed model. */
  ollamaModel: string;
  /** Ollama model for screenshots; empty means the answer model. */
  ollamaVisionModel: string;
  /** Language for screen-solver code; "auto" matches the screenshot. */
  codeLanguage: string;
  /** Desktop: keep SwiftCue's windows out of screen capture and screen sharing. */
  hideFromCapture: boolean;
  /** Desktop: overlay window opacity, 0.35 to 1. */
  overlayOpacity: number;
  /** Desktop: global shortcuts. "" turns one off. */
  shortcuts: Record<ShortcutAction, string>;
  /** Send crash reports and errors to the SwiftCue server. Off until the user turns it on. */
  crashReports: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  alwaysOnTop: false,
  mode: "cloud",
  serverUrl: LEGACY_SERVER_URL,
  serverUrlCustom: false,
  localModel: "base.en",
  interviewerSource: "system",
  captureMic: true,
  micDeviceId: "",
  aiEnabled: true,
  cloudModel: DEFAULT_CLOUD_MODEL,
  ollamaUrl: "http://127.0.0.1:11434",
  ollamaModel: "",
  ollamaVisionModel: "",
  codeLanguage: "auto",
  hideFromCapture: true,
  overlayOpacity: 0.95,
  shortcuts: DEFAULT_SHORTCUTS,
  crashReports: false,
};

/** Validates saved settings. builtInServer is the address this build ships with. */
export function readSettings(raw: unknown, builtInServer: string = LEGACY_SERVER_URL): AppSettings {
  const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_SETTINGS;
  const server = resolveServerUrl(v, builtInServer);
  return {
    alwaysOnTop: typeof v.alwaysOnTop === "boolean" ? v.alwaysOnTop : d.alwaysOnTop,
    mode: v.mode === "cloud" || v.mode === "local" ? v.mode : d.mode,
    serverUrl: server.serverUrl,
    serverUrlCustom: server.custom,
    localModel: v.localModel === "tiny.en" || v.localModel === "base.en" ? v.localModel : d.localModel,
    interviewerSource:
      v.interviewerSource === "system" || v.interviewerSource === "microphone" ? v.interviewerSource : d.interviewerSource,
    captureMic: typeof v.captureMic === "boolean" ? v.captureMic : d.captureMic,
    micDeviceId: typeof v.micDeviceId === "string" ? v.micDeviceId : d.micDeviceId,
    aiEnabled: typeof v.aiEnabled === "boolean" ? v.aiEnabled : d.aiEnabled,
    cloudModel: typeof v.cloudModel === "string" && CLOUD_MODELS.some((m) => m.id === v.cloudModel) ? v.cloudModel : d.cloudModel,
    ollamaUrl: typeof v.ollamaUrl === "string" && isHttpUrl(v.ollamaUrl) ? v.ollamaUrl : d.ollamaUrl,
    ollamaModel: typeof v.ollamaModel === "string" ? v.ollamaModel : d.ollamaModel,
    ollamaVisionModel: typeof v.ollamaVisionModel === "string" ? v.ollamaVisionModel : d.ollamaVisionModel,
    codeLanguage:
      v.codeLanguage === "auto" || (CODE_LANGUAGES as readonly unknown[]).includes(v.codeLanguage) ? (v.codeLanguage as string) : d.codeLanguage,
    hideFromCapture: typeof v.hideFromCapture === "boolean" ? v.hideFromCapture : d.hideFromCapture,
    overlayOpacity: v.overlayOpacity === undefined ? d.overlayOpacity : clampOpacity(v.overlayOpacity),
    shortcuts: readShortcuts(v.shortcuts),
    crashReports: typeof v.crashReports === "boolean" ? v.crashReports : d.crashReports,
  };
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
