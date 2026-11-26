/** Where speech-to-text runs. */
export type Mode = "cloud" | "local";
/** Where the interviewer is heard: the call's audio, or the same microphone (in person). */
export type InterviewerSource = "system" | "microphone";
export type LocalModel = "tiny.en" | "base.en";

export interface AppSettings {
  alwaysOnTop: boolean;
  mode: Mode;
  /** SwiftCue server that issues cloud speech-to-text tokens. */
  serverUrl: string;
  localModel: LocalModel;
  interviewerSource: InterviewerSource;
  /** Also transcribe the user's microphone, for speech coaching. */
  captureMic: boolean;
  /** Empty string means the OS default microphone. */
  micDeviceId: string;
}

export const DEFAULT_SETTINGS: AppSettings = {
  alwaysOnTop: false,
  mode: "cloud",
  serverUrl: "http://localhost:8787",
  localModel: "base.en",
  interviewerSource: "system",
  captureMic: true,
  micDeviceId: "",
};

export function readSettings(raw: unknown): AppSettings {
  const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const d = DEFAULT_SETTINGS;
  return {
    alwaysOnTop: typeof v.alwaysOnTop === "boolean" ? v.alwaysOnTop : d.alwaysOnTop,
    mode: v.mode === "cloud" || v.mode === "local" ? v.mode : d.mode,
    serverUrl: typeof v.serverUrl === "string" && isHttpUrl(v.serverUrl) ? v.serverUrl : d.serverUrl,
    localModel: v.localModel === "tiny.en" || v.localModel === "base.en" ? v.localModel : d.localModel,
    interviewerSource:
      v.interviewerSource === "system" || v.interviewerSource === "microphone" ? v.interviewerSource : d.interviewerSource,
    captureMic: typeof v.captureMic === "boolean" ? v.captureMic : d.captureMic,
    micDeviceId: typeof v.micDeviceId === "string" ? v.micDeviceId : d.micDeviceId,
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
