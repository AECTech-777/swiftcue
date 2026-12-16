import { CODE_LANGUAGES, type ShortcutReport } from "@swiftcue/shared";
import { useEffect, useState } from "react";
import { usePlatform } from "../platform";
import type { AppSettings, LocalModel } from "./model";
import { OverlaySettings } from "./OverlaySettings";
import { AdvancedSettings } from "./AdvancedSettings";
import type { ServerSummary } from "../account/ServerStatus";
import { AboutSettings, AccountSettings } from "./AccountSettings";
import type { Account } from "../account/useAccount";
import type { UpdateStatus } from "../platform";
import type { TranscriberStatus } from "../transcribe/types";
import { preloadLocalModel } from "../transcribe/whisper";
import { CheckIcon, ChipIcon, DownloadIcon, MicIcon, ScanIcon, ShieldIcon, SparkIcon, SpeakerIcon } from "../ui/icons";
import { Segmented, Switch } from "../ui/Switch";

export function SettingsPage({
  settings,
  onChange,
  listening,
  shortcutReport = null,
  account = null,
  update = null,
  serverSummary = null,
  onServerCheck,
  aiModel = null,
}: {
  settings: AppSettings;
  onChange: (partial: Partial<AppSettings>) => void;
  listening: boolean;
  shortcutReport?: ShortcutReport | null;
  account?: Account | null;
  update?: UpdateStatus | null;
  serverSummary?: ServerSummary | null;
  onServerCheck?: () => void;
  /** The OpenAI model the server answers with, from its health check. */
  aiModel?: string | null;
}) {
  const platform = usePlatform();
  const [model, setModel] = useState<{ state: "idle" | "loading" | "ready" | "error"; progress: number | null; text: string }>({
    state: "idle",
    progress: null,
    text: "",
  });
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  useEffect(() => {
    const refresh = () =>
      void navigator.mediaDevices
        ?.enumerateDevices()
        .then((devices) => setMics(devices.filter((device) => device.kind === "audioinput" && device.deviceId !== "default")))
        .catch(() => setMics([]));
    refresh();
    navigator.mediaDevices?.addEventListener("devicechange", refresh);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", refresh);
  }, []);

  async function download(next: LocalModel) {
    setModel({ state: "loading", progress: null, text: "Opening the model" });
    try {
      await preloadLocalModel(next, (status: TranscriberStatus) => {
        if (status.kind === "loading") setModel({ state: "loading", progress: status.progress, text: status.detail });
      });
      setModel({ state: "ready", progress: 1, text: `Whisper ${next} is ready on this device.` });
    } catch (error) {
      setModel({ state: "error", progress: null, text: error instanceof Error ? error.message : "The model could not load." });
    }
  }

  return (
    <>
      <header className="page-head">
        <div className="page-title">
          <h1>Settings</h1>
          <p>{listening ? "Changes apply the next time you start listening." : "Saved as you change them."}</p>
        </div>
      </header>
      <div className="page-body">
        <div className="settings">
          <section className="card" aria-label="Transcription">
            <header className="card-head">
              <ChipIcon />
              Speech to text
            </header>
            <div className="setting-row">
              <div className="label">
                <strong>Whisper on this device</strong>
                <span>Speech is turned into text on this PC. Audio never leaves it; only the text of each question goes to the server.</span>
              </div>
            </div>
                <div className="setting-row">
                  <div className="label">
                    <strong>Whisper model</strong>
                    <span>
                      {settings.localModel === "tiny.en"
                        ? "tiny.en · about 41 MB · fastest, less accurate"
                        : "base.en · about 77 MB · more accurate, needs a faster CPU"}
                    </span>
                  </div>
                  <div className="control">
                    <Segmented
                      label="Whisper model"
                      value={settings.localModel}
                      onChange={(localModel) => {
                        onChange({ localModel });
                        setModel({ state: "idle", progress: null, text: "" });
                      }}
                      options={[
                        { value: "tiny.en", label: "tiny.en" },
                        { value: "base.en", label: "base.en" },
                      ]}
                    />
                  </div>
                </div>
                <div className="setting-row">
                  <div className="label">
                    <strong>Download</strong>
                    <span>
                      {model.state === "idle"
                        ? "Downloads once, then works offline. Otherwise it downloads when you first listen."
                        : model.text}
                    </span>
                  </div>
                  <div className="control">
                    {model.state === "loading" && model.progress !== null ? (
                      <span className="progress">
                        <i style={{ width: `${Math.round(model.progress * 100)}%` }} />
                      </span>
                    ) : null}
                    <button
                      type="button"
                      className="btn"
                      disabled={model.state === "loading" || model.state === "ready"}
                      onClick={() => void download(settings.localModel)}
                      data-testid="download-model"
                    >
                      {model.state === "ready" ? <CheckIcon /> : <DownloadIcon />}
                      {model.state === "ready" ? "Ready" : model.state === "loading" ? "Downloading…" : "Download now"}
                    </button>
                  </div>
                </div>
          </section>

          {account ? <AccountSettings account={account} /> : null}

          <section className="card" aria-label="AI answers">
            <header className="card-head">
              <SparkIcon />
              AI answers
            </header>
            <div className="setting-row">
              <div className="label">
                <strong>Generate answers</strong>
                <span>Sends the text of each interviewer question, with the text of your documents, to your SwiftCue server, which writes an answer with OpenAI. It never invents experience.</span>
              </div>
              <div className="control">
                <Switch label="Generate answers" checked={settings.aiEnabled} onChange={(aiEnabled) => onChange({ aiEnabled })} />
              </div>
            </div>
            <div className="setting-row">
              <div className="label">
                <strong>Opening lines</strong>
                <span>The moment a question lands, shows a short line to start with, such as "Sure, a good example comes to mind." It is stored in SwiftCue, so it appears with no wait, and the answer continues from it.</span>
              </div>
              <div className="control">
                <Switch label="Show opening lines" checked={settings.openingLines} onChange={(openingLines) => onChange({ openingLines })} />
              </div>
            </div>
            <div className="setting-row">
              <div className="label">
                <strong>Model</strong>
                <span data-testid="model-note">
                  {aiModel ? `OpenAI ${aiModel}, chosen on the server (OPENAI_MODEL).` : "The OpenAI model is chosen on the server (OPENAI_MODEL)."}
                </span>
              </div>
            </div>
          </section>

          <section className="card" aria-label="Screen solver">
            <header className="card-head">
              <ScanIcon />
              Screen solver
            </header>
            <div className="setting-row">
              <div className="label">
                <strong>Code language</strong>
                <span>
                  {settings.codeLanguage === "auto"
                    ? "Matches the starter code in the screenshot; Python when there is none."
                    : `Solutions are written in ${settings.codeLanguage}.`}
                </span>
              </div>
              <div className="control">
                <select
                  className="input"
                  aria-label="Code language for solutions"
                  value={settings.codeLanguage}
                  onChange={(event) => onChange({ codeLanguage: event.target.value })}
                >
                  <option value="auto">Match the problem</option>
                  {CODE_LANGUAGES.map((language) => (
                    <option key={language} value={language}>
                      {language}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div className="setting-row">
              <div className="label">
                <strong>How it works</strong>
                <span>
                  The screenshot's text is read on this PC (OCR), and only that text goes to the server. The model reasons
                  before it writes, so the first words take a few seconds.
                </span>
              </div>
            </div>
          </section>

          <OverlaySettings settings={settings} onChange={onChange} report={shortcutReport} />

          <section className="card" aria-label="Audio">
            <header className="card-head">
              <SpeakerIcon />
              Audio
            </header>
            <div className="setting-row">
              <div className="label">
                <strong>Interviewer is heard from</strong>
                <span>
                  {settings.interviewerSource === "system"
                    ? platform.systemAudio === "loopback"
                      ? "Call audio: everything this PC plays, such as Zoom, Teams or Meet."
                      : "Call audio: you pick the meeting tab and turn on “Share tab audio”."
                    : "The same microphone: in person, or a call on speakerphone."}
                </span>
              </div>
              <div className="control">
                <Segmented
                  label="Interviewer is heard from"
                  value={settings.interviewerSource}
                  onChange={(interviewerSource) => onChange({ interviewerSource })}
                  options={[
                    { value: "system", label: "Call audio", icon: <SpeakerIcon /> },
                    { value: "microphone", label: "Microphone", icon: <MicIcon /> },
                  ]}
                />
              </div>
            </div>
            {settings.interviewerSource === "system" ? (
              <div className="setting-row">
                <div className="label">
                  <strong>Hear my answers</strong>
                  <span>Transcribes your microphone too, on this device, for delivery checks: pace, fillers and vague words.</span>
                </div>
                <div className="control">
                  <Switch label="Hear my answers" checked={settings.captureMic} onChange={(captureMic) => onChange({ captureMic })} />
                </div>
              </div>
            ) : null}
            <div className="setting-row">
              <div className="label">
                <strong>Microphone</strong>
                <span>{mics.length === 0 ? "No microphone found yet. Names appear after you allow access once." : "Used for your voice, or the whole room."}</span>
              </div>
              <div className="control">
                <select
                  className="input"
                  aria-label="Microphone"
                  value={settings.micDeviceId}
                  onChange={(event) => onChange({ micDeviceId: event.target.value })}
                >
                  <option value="">System default</option>
                  {mics.map((mic, index) => (
                    <option key={mic.deviceId} value={mic.deviceId}>
                      {mic.label || `Microphone ${index + 1}`}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </section>

          <AboutSettings settings={settings} onChange={onChange} update={update} />

          <AdvancedSettings settings={settings} onChange={onChange} serverSummary={serverSummary} onServerCheck={onServerCheck} />

          <section className="card" aria-label="Privacy">
            <header className="card-head">
              <ShieldIcon />
              Privacy
            </header>
            <div className="setting-row">
              <div className="label">
                <strong>Documents and history</strong>
                <span>
                  {platform.kind === "desktop"
                    ? "Kept on this PC in %APPDATA%\\SwiftCue. Text is read from files and screenshots on this device."
                    : "Kept in this browser only. Text is read from files and screenshots on this device."}
                </span>
              </div>
            </div>
            <div className="setting-row">
              <div className="label">
                <strong>Audio and answers</strong>
                <span>
                  Audio and images never leave this device. Only text goes to your SwiftCue server: each question with the
                  recent transcript, the text of your enabled documents, and the text read from a screenshot. The server
                  sends it to OpenAI to write the answer. SwiftCue stores no recordings.
                </span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
