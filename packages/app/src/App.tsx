import { missingRoutine, type RoutineAnswer, type Story } from "@swiftcue/engine";
import { CLOUD_MODELS, modelForPlan, PLANS, type ShortcutReport } from "@swiftcue/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "./account/useAccount";
import { installErrorReporter } from "./diagnostics";
import { DocumentsPage } from "./documents/DocumentsPage";
import { readDocuments, type ContextDocument } from "./documents/model";
import { HistoryPage } from "./history/HistoryPage";
import { readSessions, upsertSession, type SessionRecord } from "./history/model";
import { usePlatform, type UpdateStatus } from "./platform";
import { LiveSession } from "./session/LiveSession";
import { SettingsPage } from "./settings/SettingsPage";
import { readSettings, type AppSettings } from "./settings/model";
import { describeServer, NoticeToast, ServerIndicator, useServerNotices } from "./account/ServerStatus";
import { useServerStatus } from "./account/useServerStatus";
import { loadRoutine, loadStories, saveRoutine, saveStories } from "./storage";
import { StoryBank } from "./stories/StoryBank";
import { BookIcon, ChipIcon, ClockIcon, CloudIcon, DocIcon, DownloadIcon, GearIcon, LiveIcon, LogoMark, PinIcon } from "./ui/icons";
import { Switch } from "./ui/Switch";

export type PageId = "session" | "stories" | "documents" | "history" | "settings";

const PAGES: Array<{ id: PageId; label: string; icon: typeof LiveIcon; key: string }> = [
  { id: "session", label: "Live session", icon: LiveIcon, key: "1" },
  { id: "stories", label: "Stories", icon: BookIcon, key: "2" },
  { id: "documents", label: "Documents", icon: DocIcon, key: "3" },
  { id: "history", label: "History", icon: ClockIcon, key: "4" },
  { id: "settings", label: "Settings", icon: GearIcon, key: "5" },
];

const openUrl = (url: string) => void window.open(url, "_blank", "noopener");

export function App() {
  const platform = usePlatform();
  const { store } = platform;
  const [page, setPage] = useState<PageId>("session");
  const [stories, setStories] = useState<Story[]>([]);
  const [routine, setRoutine] = useState<RoutineAnswer[]>([]);
  const [documents, setDocuments] = useState<ContextDocument[]>([]);
  const [sessions, setSessions] = useState<SessionRecord[]>([]);
  const [settings, setSettings] = useState<AppSettings>(() => readSettings(null, platform.serverUrl));
  const [loaded, setLoaded] = useState(false);
  const [listening, setListening] = useState(false);

  useEffect(() => {
    let cancel = false;
    void Promise.all([loadStories(store), loadRoutine(store), store.load("settings"), store.load("documents"), store.load("sessions")]).then(
      ([items, answers, rawSettings, rawDocuments, rawSessions]) => {
        if (cancel) return;
        setStories(items);
        setRoutine(answers);
        setDocuments(readDocuments(rawDocuments));
        setSessions(readSessions(rawSessions));
        setSettings(readSettings(rawSettings, platform.serverUrl));
        setLoaded(true);
      },
    );
    return () => {
      cancel = true;
    };
  }, [store, platform.serverUrl]);

  useEffect(() => {
    if (loaded) void saveStories(store, stories);
  }, [store, stories, loaded]);

  useEffect(() => {
    if (loaded) void saveRoutine(store, routine);
  }, [store, routine, loaded]);

  useEffect(() => {
    if (loaded) void store.save("documents", documents);
  }, [store, documents, loaded]);

  // Sessions change often while recording: write at most twice a second.
  useEffect(() => {
    if (!loaded) return;
    const timer = setTimeout(() => void store.save("sessions", sessions), 400);
    return () => clearTimeout(timer);
  }, [store, sessions, loaded]);

  const saveSession = useCallback((session: SessionRecord) => setSessions((list) => upsertSession(list, session)), []);
  const deleteSession = useCallback((id: string) => setSessions((list) => list.filter((s) => s.id !== id)), []);

  const updateSettings = useCallback(
    (partial: Partial<AppSettings>) => {
      setSettings((current) => {
        const next = { ...current, ...partial };
        void store.save("settings", next);
        return next;
      });
      if (partial.alwaysOnTop !== undefined) void platform.window?.setAlwaysOnTop(partial.alwaysOnTop);
    },
    [platform.window, store],
  );

  // Waits for the saved settings, so it never checks the default server address first.
  const account = useAccount(settings.serverUrl, loaded && settings.mode === "cloud", openUrl);

  // Is the SwiftCue server reachable? Shown in the sidebar, with a notice when it drops or comes back.
  const server = useServerStatus(settings.serverUrl, loaded && settings.mode === "cloud");
  const [notice, dismissNotice] = useServerNotices(server.status);
  const refreshAccount = useRef(account.refresh);
  refreshAccount.current = account.refresh;
  const serverState = server.status.state;
  useEffect(() => {
    // Back online: the account check that failed while offline runs again.
    if (serverState === "online") void refreshAccount.current();
  }, [serverState]);

  // Desktop: global shortcuts, capture protection, overlay opacity and crash reports follow the settings.
  const [shortcutReport, setShortcutReport] = useState<ShortcutReport | null>(null);
  const { shortcuts, hideFromCapture, overlayOpacity, crashReports, serverUrl } = settings;
  useEffect(() => {
    if (!loaded || !platform.overlay) return;
    let cancel = false;
    void platform.overlay.configure({ shortcuts, hideFromCapture, overlayOpacity, crashReports, serverUrl }).then((report) => {
      if (!cancel) setShortcutReport(report);
    });
    return () => {
      cancel = true;
    };
  }, [loaded, platform.overlay, shortcuts, hideFromCapture, overlayOpacity, crashReports, serverUrl]);

  // The overlay has its own opacity slider: keep the setting in step with it.
  const opacityRef = useRef(overlayOpacity);
  opacityRef.current = overlayOpacity;
  useEffect(
    () =>
      platform.overlay?.onStatus((status) => {
        if (Math.abs(status.opacity - opacityRef.current) > 0.001) updateSettings({ overlayOpacity: status.opacity });
      }),
    [platform.overlay, updateSettings],
  );

  // JavaScript errors go to the SwiftCue server only when crash reports are on.
  const reporterConfig = useRef({ enabled: false, serverUrl: "", source: (platform.kind === "desktop" ? "renderer" : "web") as "renderer" | "web", version: platform.version });
  reporterConfig.current = { ...reporterConfig.current, enabled: loaded && crashReports, serverUrl };
  useEffect(() => installErrorReporter(() => reporterConfig.current), []);

  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  useEffect(() => platform.updates?.onStatus(setUpdate), [platform.updates]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.shiftKey) return;
      const target = PAGES.find((item) => item.key === event.key);
      if (target) {
        event.preventDefault();
        setPage(target.id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The plan decides which Claude model runs (Free has its own). The session, history and sidebar
  // use the model that will actually run; Settings keeps the user's choice for when the plan includes it.
  const planId = settings.mode === "cloud" && account.signedIn && account.info ? account.info.plan : null;
  const sessionSettings = useMemo(
    () => (planId ? { ...settings, cloudModel: modelForPlan(planId, settings.cloudModel) } : settings),
    [settings, planId],
  );

  if (!loaded) return <p className="boot">Opening your stories…</p>;

  const blank = missingRoutine(routine).length;
  const confirmed = stories.filter((story) => story.confirmed).length;
  const plan = account.signedIn && account.info ? PLANS[account.info.plan].label : null;
  const serverSummary = describeServer(server.status, {
    aiEnabled: settings.aiEnabled,
    signInNeeded: account.server?.accounts === true && !account.signedIn,
  });

  return (
    <div className="shell">
      <aside className="sidebar" aria-label="SwiftCue">
        <div className="brand">
          <span className="brand-mark">
            <LogoMark />
          </span>
          <div>
            <span className="brand-name">SwiftCue</span>
            <span className="brand-sub">Interview copilot</span>
          </div>
        </div>
        <nav aria-label="Pages">
          {PAGES.map(({ id, label, icon: Icon, key }) => (
            <button
              key={id}
              type="button"
              className={page === id ? "nav-item active" : "nav-item"}
              aria-current={page === id ? "page" : undefined}
              onClick={() => setPage(id)}
            >
              <Icon />
              <span className="grow">{label}</span>
              {id === "session" && listening ? <span className="nav-dot" title="Listening" /> : null}
              {id === "documents" && documents.length > 0 ? (
                <span className="nav-count">{documents.filter((doc) => doc.enabled).length}</span>
              ) : null}
              {id === "history" && sessions.length > 0 ? <span className="nav-count">{sessions.length}</span> : null}
              {id === "stories" ? (
                <span className={blank > 0 ? "nav-count warn" : "nav-count"} title={blank > 0 ? `${blank} required answers blank` : undefined}>
                  {blank > 0 ? `${blank} blank` : confirmed}
                </span>
              ) : null}
              <kbd>Ctrl {key}</kbd>
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          {update?.state === "ready" ? (
            <button type="button" className="update-card" onClick={() => platform.updates?.install()} data-testid="update-ready">
              <DownloadIcon />
              <span>
                <strong>Update ready</strong>
                <span>Restart to install {update.version}</span>
              </span>
            </button>
          ) : null}
          {platform.window ? (
            <div className="switch-row">
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <PinIcon width={15} height={15} /> Keep on top
              </span>
              <Switch label="Keep on top" checked={settings.alwaysOnTop} onChange={(on) => updateSettings({ alwaysOnTop: on })} />
            </div>
          ) : null}
          <ServerIndicator summary={serverSummary} onRetry={() => void server.recheck()} />
          <button type="button" className="mode-card" onClick={() => setPage("settings")}>
            {settings.mode === "cloud" ? <CloudIcon /> : <ChipIcon />}
            <span>
              <strong>
                {settings.mode === "cloud" ? "Cloud mode" : "Local mode"}
                {settings.mode === "cloud" && plan ? <span className="plan-badge">{plan}</span> : null}
              </strong>
              <span>
                {settings.mode === "cloud"
                  ? account.server?.accounts && !account.signedIn
                    ? "Sign in to use cloud features"
                    : `Deepgram · ${settings.aiEnabled ? (CLOUD_MODELS.find((m) => m.id === sessionSettings.cloudModel)?.label ?? "Claude") : "AI off"}`
                  : `Whisper · ${settings.aiEnabled ? `Ollama ${settings.ollamaModel}`.trim() : "AI off"}`}
              </span>
            </span>
          </button>
        </div>
      </aside>

      <LiveSession
        hidden={page !== "session"}
        stories={stories}
        routine={routine}
        documents={documents}
        settings={sessionSettings}
        onListening={setListening}
        onOpenSettings={() => setPage("settings")}
        onSettings={updateSettings}
        onSessionSave={saveSession}
      />
      <section className="page" hidden={page !== "stories"} aria-label="Stories">
        <StoryBank stories={stories} routine={routine} onChange={setStories} onRoutine={setRoutine} />
      </section>
      <section className="page" hidden={page !== "documents"} aria-label="Documents">
        <DocumentsPage documents={documents} stories={stories} routine={routine} onChange={setDocuments} />
      </section>
      <section className="page" hidden={page !== "history"} aria-label="History">
        <HistoryPage sessions={sessions} settings={sessionSettings} onChange={saveSession} onDelete={deleteSession} onOpenSettings={() => setPage("settings")} />
      </section>
      <section className="page" hidden={page !== "settings"} aria-label="Settings">
        <SettingsPage
          settings={settings}
          onChange={updateSettings}
          listening={listening}
          shortcutReport={shortcutReport}
          account={account}
          update={update}
          serverSummary={serverSummary}
          onServerCheck={() => void server.recheck()}
        />
      </section>
      <NoticeToast notice={notice} onClose={dismissNotice} />
    </div>
  );
}
