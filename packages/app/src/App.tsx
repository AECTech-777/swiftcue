import { missingRoutine, type RoutineAnswer, type Story } from "@swiftcue/engine";
import { CLOUD_MODELS, type ShortcutReport } from "@swiftcue/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { DocumentsPage } from "./documents/DocumentsPage";
import { readDocuments, type ContextDocument } from "./documents/model";
import { usePlatform } from "./platform";
import { LiveSession } from "./session/LiveSession";
import { SettingsPage } from "./settings/SettingsPage";
import { readSettings, type AppSettings } from "./settings/model";
import { loadRoutine, loadStories, saveRoutine, saveStories } from "./storage";
import { StoryBank } from "./stories/StoryBank";
import { BookIcon, ChipIcon, CloudIcon, DocIcon, GearIcon, LiveIcon, LogoMark, PinIcon } from "./ui/icons";
import { Switch } from "./ui/Switch";

export type PageId = "session" | "stories" | "documents" | "settings";

const PAGES: Array<{ id: PageId; label: string; icon: typeof LiveIcon; key: string }> = [
  { id: "session", label: "Live session", icon: LiveIcon, key: "1" },
  { id: "stories", label: "Stories", icon: BookIcon, key: "2" },
  { id: "documents", label: "Documents", icon: DocIcon, key: "3" },
  { id: "settings", label: "Settings", icon: GearIcon, key: "4" },
];

export function App() {
  const platform = usePlatform();
  const { store } = platform;
  const [page, setPage] = useState<PageId>("session");
  const [stories, setStories] = useState<Story[]>([]);
  const [routine, setRoutine] = useState<RoutineAnswer[]>([]);
  const [documents, setDocuments] = useState<ContextDocument[]>([]);
  const [settings, setSettings] = useState<AppSettings>(readSettings(null));
  const [loaded, setLoaded] = useState(false);
  const [listening, setListening] = useState(false);

  useEffect(() => {
    let cancel = false;
    void Promise.all([loadStories(store), loadRoutine(store), store.load("settings"), store.load("documents")]).then(
      ([items, answers, rawSettings, rawDocuments]) => {
        if (cancel) return;
        setStories(items);
        setRoutine(answers);
        setDocuments(readDocuments(rawDocuments));
        setSettings(readSettings(rawSettings));
        setLoaded(true);
      },
    );
    return () => {
      cancel = true;
    };
  }, [store]);

  useEffect(() => {
    if (loaded) void saveStories(store, stories);
  }, [store, stories, loaded]);

  useEffect(() => {
    if (loaded) void saveRoutine(store, routine);
  }, [store, routine, loaded]);

  useEffect(() => {
    if (loaded) void store.save("documents", documents);
  }, [store, documents, loaded]);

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

  // Desktop: global shortcuts, capture protection and overlay opacity follow the settings.
  const [shortcutReport, setShortcutReport] = useState<ShortcutReport | null>(null);
  const { shortcuts, hideFromCapture, overlayOpacity } = settings;
  useEffect(() => {
    if (!loaded || !platform.overlay) return;
    let cancel = false;
    void platform.overlay.configure({ shortcuts, hideFromCapture, overlayOpacity }).then((report) => {
      if (!cancel) setShortcutReport(report);
    });
    return () => {
      cancel = true;
    };
  }, [loaded, platform.overlay, shortcuts, hideFromCapture, overlayOpacity]);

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

  if (!loaded) return <p className="boot">Opening your stories…</p>;

  const blank = missingRoutine(routine).length;
  const confirmed = stories.filter((story) => story.confirmed).length;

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
          {platform.window ? (
            <div className="switch-row">
              <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <PinIcon width={15} height={15} /> Keep on top
              </span>
              <Switch label="Keep on top" checked={settings.alwaysOnTop} onChange={(on) => updateSettings({ alwaysOnTop: on })} />
            </div>
          ) : null}
          <button type="button" className="mode-card" onClick={() => setPage("settings")}>
            {settings.mode === "cloud" ? <CloudIcon /> : <ChipIcon />}
            <span>
              <strong>{settings.mode === "cloud" ? "Cloud mode" : "Local mode"}</strong>
              <span>
                {settings.mode === "cloud"
                  ? `Deepgram · ${settings.aiEnabled ? (CLOUD_MODELS.find((m) => m.id === settings.cloudModel)?.label ?? "Claude") : "AI off"}`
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
        settings={settings}
        onListening={setListening}
        onOpenSettings={() => setPage("settings")}
        onSettings={updateSettings}
      />
      <section className="page" hidden={page !== "stories"} aria-label="Stories">
        <StoryBank stories={stories} routine={routine} onChange={setStories} onRoutine={setRoutine} />
      </section>
      <section className="page" hidden={page !== "documents"} aria-label="Documents">
        <DocumentsPage documents={documents} stories={stories} routine={routine} onChange={setDocuments} />
      </section>
      <section className="page" hidden={page !== "settings"} aria-label="Settings">
        <SettingsPage settings={settings} onChange={updateSettings} listening={listening} shortcutReport={shortcutReport} />
      </section>
    </div>
  );
}
