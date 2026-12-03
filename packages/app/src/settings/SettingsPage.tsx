import { CLOUD_MODELS, CODE_LANGUAGES, type HealthResponse, type ShortcutReport } from "@swiftcue/shared";
import { listOllamaModels } from "../answer/providers";
import { useEffect, useState } from "react";
import { usePlatform } from "../platform";
import { isHttpUrl, type AppSettings, type LocalModel } from "./model";
import { OverlaySettings } from "./OverlaySettings";
import { AboutSettings, AccountSettings } from "./AccountSettings";
import type { Account } from "../account/useAccount";
import type { UpdateStatus } from "../platform";
import type { TranscriberStatus } from "../transcribe/types";
import { preloadLocalModel } from "../transcribe/whisper";
import { AlertIcon, CheckIcon, ChipIcon, CloudIcon, DownloadIcon, MicIcon, ScanIcon, ShieldIcon, SparkIcon, SpeakerIcon } from "../ui/icons";
import { Segmented, Switch } from "../ui/Switch";

type Check = { state: "idle" | "checking" } | { state: "ok" | "warn" | "error"; text: string };

export function SettingsPage({
  settings,
  onChange,
  listening,
  shortcutReport = null,
  account = null,
  update = null,
}: {
  settings: AppSettings;
  onChange: (partial: Partial<AppSettings>) => void;
  listening: boolean;
  shortcutReport?: ShortcutReport | null;
  account?: Account | null;
  update?: UpdateStatus | null;
}) {
  const platform = usePlatform();
  const [serverDraft, setServerDraft] = useState(settings.serverUrl);
  const [check, setCheck] = useState<Check>({ state: "idle" });
  const [model, setModel] = useState<{ state: "idle" | "loading" | "ready" | "error"; progress: number | null; text: string }>({
    state: "idle",
    progress: null,
    text: "",
  });
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [ollamaDraft, setOllamaDraft] = useState(settings.ollamaUrl);
  const [ollama, setOllama] = useState<{ state: "idle" | "checking" | "ok" | "error"; models: string[]; text: string }>({
    state: "idle",
    models: [],
    text: "",
  });

  async function checkOllama() {
    const url = ollamaDraft.trim().replace(/\/+$/, "");
    if (!isHttpUrl(url)) {
      setOllama({ state: "error", models: [], text: "Enter an http:// address, usually http://127.0.0.1:11434." });
      return;
    }
    onChange({ ollamaUrl: url });
    setOllama((o) => ({ ...o, state: "checking" }));
    try {
      const models = await listOllamaModels(url);
      setOllama(
        models.length
          ? { state: "ok", models, text: `Ollama is running with ${models.length} ${models.length === 1 ? "model" : "models"}.` }
          : { state: "error", models, text: "Ollama is running but has no models. Run: ollama pull llama3.2" },
      );
    } catch {
      setOllama({ state: "error", models: [], text: `Ollama is not running at ${url}. Install it from ollama.com, then start it.` });
    }
  }

  useEffect(() => setServerDraft(settings.serverUrl), [settings.serverUrl]);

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

  async function testServer() {
    const url = serverDraft.trim().replace(/\/+$/, "");
    if (!isHttpUrl(url)) {
      setCheck({ state: "error", text: "Enter an http:// or https:// address." });
      return;
    }
    onChange({ serverUrl: url });
    setCheck({ state: "checking" });
    try {
      void account?.refresh();
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) });
      const body = (await res.json()) as HealthResponse;
      const missing = [body.stt ? "" : "DEEPGRAM_API_KEY (transcription)", body.ai ? "" : "ANTHROPIC_API_KEY (AI answers)"].filter(Boolean);
      setCheck(
        missing.length === 0
          ? { state: "ok", text: `Connected. Cloud transcription and AI answers are ready (server ${body.version}).` }
          : { state: "warn", text: `The server is up, but ${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} not set on it.` },
      );
    } catch {
      setCheck({ state: "error", text: `No SwiftCue server answered at ${url}.` });
    }
  }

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
              {settings.mode === "cloud" ? <CloudIcon /> : <ChipIcon />}
              Mode and transcription
            </header>
            <div className="setting-row">
              <div className="label">
                <strong>Mode</strong>
                <span>
                  {settings.mode === "cloud"
                    ? "Fastest and most accurate: Deepgram transcription and Claude answers, through your SwiftCue server."
                    : "Whisper transcription and Ollama answers on this device. Nothing leaves it."}
                </span>
              </div>
              <div className="control">
                <Segmented
                  label="Mode"
                  value={settings.mode}
                  onChange={(mode) => onChange({ mode })}
                  options={[
                    { value: "cloud", label: "Cloud", icon: <CloudIcon /> },
                    { value: "local", label: "Local", icon: <ChipIcon /> },
                  ]}
                />
              </div>
            </div>
            {settings.mode === "cloud" ? (
              <>
                <div className="setting-row">
                  <div className="label">
                    <strong>SwiftCue server</strong>
                    <span>Issues 30-second tokens. Your Deepgram key stays on the server.</span>
                  </div>
                  <div className="control">
                    <input
                      className="input"
                      aria-label="Server address"
                      value={serverDraft}
                      spellCheck={false}
                      onChange={(event) => setServerDraft(event.target.value)}
                      onBlur={() => {
                        const url = serverDraft.trim().replace(/\/+$/, "");
                        if (isHttpUrl(url)) onChange({ serverUrl: url });
                      }}
                    />
                    <button type="button" className="btn" onClick={() => void testServer()} disabled={check.state === "checking"}>
                      {check.state === "checking" ? "Checking…" : "Test"}
                    </button>
                  </div>
                </div>
                {check.state === "ok" || check.state === "warn" || check.state === "error" ? (
                  <div className="setting-note">
                    <p className={check.state === "ok" ? "notice" : `notice ${check.state}`} data-testid="server-check">
                      {check.state === "ok" ? <CheckIcon color="var(--live)" /> : <AlertIcon />}
                      {check.text}
                    </p>
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <div className="setting-row">
                  <div className="label">
                    <strong>Model</strong>
                    <span>
                      {settings.localModel === "tiny.en"
                        ? "tiny.en · about 41 MB · fastest, less accurate"
                        : "base.en · about 77 MB · more accurate, needs a faster CPU"}
                    </span>
                  </div>
                  <div className="control">
                    <Segmented
                      label="Local model"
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
              </>
            )}
          </section>

          {settings.mode === "cloud" && account ? <AccountSettings account={account} /> : null}

          <section className="card" aria-label="AI answers">
            <header className="card-head">
              <SparkIcon />
              AI answers
            </header>
            <div className="setting-row">
              <div className="label">
                <strong>Generate answers</strong>
                <span>Writes an answer to each interviewer question from your documents, confirmed stories and written answers. It never invents experience.</span>
              </div>
              <div className="control">
                <Switch label="Generate answers" checked={settings.aiEnabled} onChange={(aiEnabled) => onChange({ aiEnabled })} />
              </div>
            </div>
            {settings.mode === "cloud" ? (
              <div className="setting-row">
                <div className="label">
                  <strong>Claude model</strong>
                  <span>{CLOUD_MODELS.find((model) => model.id === settings.cloudModel)?.note ?? ""}. Uses your SwiftCue server's Anthropic key.</span>
                </div>
                <div className="control">
                  <Segmented
                    label="Claude model"
                    value={settings.cloudModel}
                    disabled={!settings.aiEnabled}
                    onChange={(cloudModel) => onChange({ cloudModel })}
                    options={CLOUD_MODELS.map((model) => ({ value: model.id, label: model.label.replace("Claude ", "") }))}
                  />
                </div>
              </div>
            ) : (
              <>
                <div className="setting-row">
                  <div className="label">
                    <strong>Ollama</strong>
                    <span>Runs a model on this PC. Install it from ollama.com and pull a model, such as llama3.2.</span>
                  </div>
                  <div className="control">
                    <input
                      className="input"
                      aria-label="Ollama address"
                      value={ollamaDraft}
                      spellCheck={false}
                      onChange={(event) => setOllamaDraft(event.target.value)}
                      onBlur={() => {
                        const url = ollamaDraft.trim().replace(/\/+$/, "");
                        if (isHttpUrl(url)) onChange({ ollamaUrl: url });
                      }}
                    />
                    <button type="button" className="btn" onClick={() => void checkOllama()} disabled={ollama.state === "checking"}>
                      {ollama.state === "checking" ? "Checking…" : "Check"}
                    </button>
                  </div>
                </div>
                {ollama.state === "ok" || ollama.state === "error" ? (
                  <div className="setting-note">
                    <p className={ollama.state === "ok" ? "notice" : "notice warn"} data-testid="ollama-check">
                      {ollama.state === "ok" ? <CheckIcon color="var(--live)" /> : <AlertIcon />}
                      {ollama.text}
                    </p>
                  </div>
                ) : null}
                <div className="setting-row">
                  <div className="label">
                    <strong>Model</strong>
                    <span>{settings.ollamaModel ? `Answers use ${settings.ollamaModel}.` : "Answers use the first installed model."}</span>
                  </div>
                  <div className="control">
                    <select
                      className="input"
                      aria-label="Ollama model"
                      value={settings.ollamaModel}
                      onChange={(event) => onChange({ ollamaModel: event.target.value })}
                    >
                      <option value="">First installed model</option>
                      {[...new Set([...ollama.models, settings.ollamaModel].filter(Boolean))].map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </>
            )}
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
                    ? "Matches the starter code or editor in the screenshot; Python when there is none."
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
            {settings.mode === "cloud" ? (
              <div className="setting-row">
                <div className="label">
                  <strong>Model</strong>
                  <span>
                    {CLOUD_MODELS.find((model) => model.id === settings.cloudModel)?.label ?? "Claude"}, the same as AI answers. It reasons before it
                    writes, so the first words take a few seconds.
                  </span>
                </div>
              </div>
            ) : (
              <div className="setting-row">
                <div className="label">
                  <strong>Vision model</strong>
                  <span>
                    Screenshots need an Ollama model that reads images, such as qwen2.5vl or llama3.2-vision.{" "}
                    {settings.ollamaVisionModel ? `Uses ${settings.ollamaVisionModel}.` : "Uses the answer model."}
                  </span>
                </div>
                <div className="control">
                  <select
                    className="input"
                    aria-label="Ollama vision model"
                    value={settings.ollamaVisionModel}
                    onChange={(event) => onChange({ ollamaVisionModel: event.target.value })}
                  >
                    <option value="">Same as answers</option>
                    {[...new Set([...ollama.models, settings.ollamaVisionModel].filter(Boolean))].map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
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
                  <span>Transcribes your microphone too, for delivery checks: fillers, vague words, a missing number.</span>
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

          <section className="card" aria-label="Privacy">
            <header className="card-head">
              <ShieldIcon />
              Privacy
            </header>
            <div className="setting-row">
              <div className="label">
                <strong>Stories and answers</strong>
                <span>
                  {platform.kind === "desktop"
                    ? "Kept on this PC in %APPDATA%\\SwiftCue. Cue matching always runs on this device."
                    : "Kept in this browser only. Cue matching always runs on this device."}
                </span>
              </div>
            </div>
            <div className="setting-row">
              <div className="label">
                <strong>Audio and answers</strong>
                <span>
                  {settings.mode === "cloud"
                    ? "Audio streams to Deepgram while you listen. Questions, your documents and stories go to Claude through your server to write answers. SwiftCue stores no recordings."
                    : "Audio and answers stay on this device (Whisper and Ollama). SwiftCue stores no recordings."}
                </span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
