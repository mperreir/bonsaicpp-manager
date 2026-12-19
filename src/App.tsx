import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { openUrl } from "@tauri-apps/plugin-opener";
import i18n from "./i18n";
import { api, EMPTY_ROUTER, fmtBytes, serverHost, type GpuMemory, type IniError, type RouterConfig, type ServerStatus, type SimplePreset } from "./lib/api";
import BackendPage from "./pages/BackendPage";
import ModelsPage from "./pages/ModelsPage";
import ServerPage from "./pages/ServerPage";
import RouterPage from "./pages/RouterPage";
import SettingsPage from "./pages/SettingsPage";
import AboutPage from "./pages/AboutPage";
import StatsPage from "./pages/StatsPage";
import LogsPage from "./pages/LogsPage";
import { useStats } from "./hooks/useStats";
import { Icon, type IconName } from "./lib/icons";
import "./styles.css";

type Tab = "backend" | "serveur" | "modeles" | "routeur" | "stats" | "logs" | "parametres" | "apropos";

const PRESET_KEY = "bonsai.preset";
const EXTRA_KEY = "bonsai.extraArgs";
const AUTO_START_SERVER_KEY = "bonsai.autostartServer";
const ROUTER_KEY = "bonsai.router";
const ROUTER_MODE_KEY = "bonsai.routerMode";

/// Router mode is on unless the user opted out on the Server tab (the
/// single-model fallback). Absent key = router mode, the default.
function loadRouterMode(): boolean {
  try {
    return localStorage.getItem(ROUTER_MODE_KEY) !== "0";
  } catch {
    return true;
  }
}

/// The router registry is owned by the backend (it writes the preset);
/// localStorage only mirrors it so the UI has something to show offline.
function loadRouter(): RouterConfig {
  try {
    const raw = localStorage.getItem(ROUTER_KEY);
    if (raw) return { ...EMPTY_ROUTER, ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return EMPTY_ROUTER;
}

function loadPreset(): SimplePreset {
  try {
    const raw = localStorage.getItem(PRESET_KEY);
    if (raw) return { ...defaultPreset(), ...JSON.parse(raw) };
  } catch {
    /* ignore */
  }
  return defaultPreset();
}

function defaultPreset(): SimplePreset {
  return {
    model_path: "",
    ctx: 0,
    ngl: -1,
    threads: 0,
    host: "127.0.0.1",
    port: 8080,
    reasoning_effort: "",
    enable_thinking: null,
    sleep_idle_seconds: -1,
    mmproj_path: null,
  };
}

function loadExtraArgs(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(EXTRA_KEY) ?? "{}");
  } catch {
    return {};
  }
}

export default function App() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>("backend");
  const [status, setStatus] = useState<ServerStatus>({ running: false, port: null, model: null, pid: null, uptime_secs: null, cmdline: null });
  const [gpu, setGpu] = useState<GpuMemory | null>(null);
  const [preset, setPresetState] = useState<SimplePreset>(loadPreset);
  const [extraArgs, setExtraArgsState] = useState<Record<string, string>>(loadExtraArgs);
  const [router, setRouterState] = useState<RouterConfig>(loadRouter);
  const [routerMode, setRouterModeState] = useState<boolean>(loadRouterMode);
  const [autoStartServer, setAutoStartServerState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(AUTO_START_SERVER_KEY) === "1";
    } catch {
      return false;
    }
  });
  const autoStarted = useRef(false);

  const setPreset = (p: SimplePreset) => {
    setPresetState(p);
    localStorage.setItem(PRESET_KEY, JSON.stringify(p));
  };
  const setExtraArgs = (e: Record<string, string>) => {
    setExtraArgsState(e);
    localStorage.setItem(EXTRA_KEY, JSON.stringify(e));
  };
  const setRouterMode = (v: boolean) => {
    setRouterModeState(v);
    try {
      localStorage.setItem(ROUTER_MODE_KEY, v ? "1" : "0");
    } catch {
      /* ignore */
    }
  };
  const setAutoStartServer = (v: boolean) => {
    setAutoStartServerState(v);
    try {
      localStorage.setItem(AUTO_START_SERVER_KEY, v ? "1" : "0");
    } catch {
      /* ignore */
    }
  };
  /// Validate against the live `--help`, then persist (backend writes the
  /// INI). Returns the rejected keys; nothing is saved when non-empty.
  const saveRouter = async (cfg: RouterConfig): Promise<IniError[]> => {
    const errs = await api.setRouterConfig(cfg);
    if (errs.length === 0) {
      setRouterState(cfg);
      try {
        localStorage.setItem(ROUTER_KEY, JSON.stringify(cfg));
      } catch {
        /* ignore */
      }
    }
    return errs;
  };
  const setRouter = (cfg: RouterConfig) => {
    setRouterState(cfg);
    try {
      localStorage.setItem(ROUTER_KEY, JSON.stringify(cfg));
    } catch {
      /* ignore */
    }
  };
  const refreshRouter = async () => {
    try {
      const cfg = await api.routerConfig();
      setRouterState({ ...EMPTY_ROUTER, ...cfg });
      localStorage.setItem(ROUTER_KEY, JSON.stringify(cfg));
    } catch {
      /* ignore */
    }
  };

  const stats = useStats(status);
  const [autostart, setAutostartState] = useState<boolean | null>(null);

  // The Router tab is hidden outside router mode: leaving the user on a tab
  // that is no longer in the nav would strand them there.
  useEffect(() => {
    if (tab === "routeur" && !routerMode) setTab("serveur");
  }, [tab, routerMode]);

  useEffect(() => {
    // Converge the backend (tray menu) on the resolved UI language.
    api.setAppLanguage(i18n.language).catch(() => {});
    // The backend owns the registry (it regenerates the preset from it).
    api.routerConfig().then((cfg) => {
      setRouterState({ ...EMPTY_ROUTER, ...cfg });
      try {
        localStorage.setItem(ROUTER_KEY, JSON.stringify(cfg));
      } catch {
        /* ignore */
      }
    }).catch(() => {});
    api.serverStatus().then((st) => {
      setStatus(st);
      // Launch-time server autostart (once, incl. StrictMode double-mount):
      // skip if a server is already there (adopted orphan).
      if (!autoStarted.current) {
        autoStarted.current = true;
        let flag = false;
        try {
          flag = localStorage.getItem(AUTO_START_SERVER_KEY) === "1";
        } catch {
          /* ignore */
        }
        if (flag && !st.running) {
          const p = loadPreset();
          const r = loadRouter();
          // Router mode needs no model at launch; single-model mode does.
          const active = loadRouterMode() && r.models.some((m) => m.routed);
          if (active || p.model_path) {
            api.startServer(p, loadExtraArgs(), active ? r : EMPTY_ROUTER).then(setStatus).catch(() => {});
          }
        }
      }
    }).catch(() => {});
    api.gpuMemory().then(setGpu).catch(() => setGpu(null));
    api.getAutostart().then(setAutostartState).catch(() => setAutostartState(false));
    const id = setInterval(() => {
      api.serverStatus().then(setStatus).catch(() => {});
      api.gpuMemory().then(setGpu).catch(() => setGpu(null));
    }, 5000);
    return () => clearInterval(id);
  }, []);

  const toggleAutostart = async () => {
    if (autostart == null) return;
    try {
      setAutostartState(await api.setAutostart(!autostart));
    } catch (e) {
      console.error(e);
    }
  };

  /// Router mode is on as soon as one model is exposed.
  const hasRouter = router.models.some((m) => m.routed);
  /// ...unless the user unticked it on the Server tab: that is the opt-in
  /// for the single-model fallback, so the registry is then left aside.
  const routerActive = routerMode && hasRouter;

  /// A router-owned CLI flag is being applied: the server is restarted
  /// under the user's hands, so the UI has to say so and show any refusal.
  const [restarting, setRestarting] = useState(false);
  const [cliError, setCliError] = useState("");

  /// What the router has actually loaded, keyed by local path: the registry
  /// joins `alias` to the file, the polled activity carries the status. In
  /// router mode "which model is active" is a runtime fact, not a setting,
  /// so the Models tab cannot read it from the preset. The alias is what
  /// `/models/load` and `/models/unload` take.
  const loadedByPath: Record<string, { alias: string; status: string; active: boolean }> = {};
  if (routerActive) {
    for (const m of stats.activity?.models ?? []) {
      const entry = router.models.find((r) => r.alias === m.alias);
      if (entry) loadedByPath[entry.model_path] = { alias: entry.alias, status: m.status, active: m.active };
    }
  }

  /// Change a router-owned CLI flag. Those are read when the server
  /// starts, so a running server is restarted right away rather than
  /// leaving the user a note to act on. The restart uses `next`, not the
  /// `router` this closure captured — that one is the value *before* the
  /// change, and the server would come back with the old flag.
  const setRouterCli = async (patch: Partial<RouterConfig>) => {
    const next = { ...router, ...patch };
    setRouterState(next);
    try {
      localStorage.setItem(ROUTER_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
    if (!status.running) return;
    setRestarting(true);
    try {
      await api.stopServer();
      setStatus(await api.startServer(preset, extraArgs, routerMode ? next : EMPTY_ROUTER));
    } catch (e) {
      setCliError(String(e));
    } finally {
      setRestarting(false);
    }
  };

  const toggleServer = async () => {
    if (status.running) {
      setStatus(await api.stopServer());
    } else if (routerActive) {
      // Router mode: nothing to load, models come with the API calls.
      setStatus(await api.startServer(preset, extraArgs, router));
    } else if (preset.model_path) {
      setStatus(await api.startServer(preset, extraArgs, EMPTY_ROUTER));
    } else {
      setTab("modeles");
    }
  };

  /// Single-model "load": the model *is* the server, so loading it means
  /// starting the server on it. Selecting first keeps the preset and the
  /// running command line in agreement. The caller shows the error.
  const loadLocally = async (path: string) => {
    const p = { ...preset, model_path: path };
    setPreset(p);
    setStatus(await api.startServer(p, extraArgs, EMPTY_ROUTER));
  };

  const openHost = preset.host === "0.0.0.0" ? "localhost" : preset.host;  const serverUrl =
    status.running && status.port ? `http://${openHost}:${status.port}` : null;
  const openServer = async () => {
    if (!serverUrl) return;
    try {
      await openUrl(serverUrl);
    } catch (e) {
      console.error(e);
      alert(t("errors.openBrowser", { url: serverUrl }));
    }
  };

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand"><span className="brand-ic"><Icon name="leaf" size={18} /></span>Bonsai.cpp Manager</div>
        <nav>
          {/* Reading order: the backend provides the binary, the server runs
              it, then the models it can serve, then how they are routed.
              The Router tab only exists in router mode — the single-model
              fallback ignores the registry entirely, so there is nothing
              to configure there. */}
          {([["backend", t("nav.backend"), "box"], ["serveur", t("nav.server"), "server"], ["modeles", t("nav.models"), "chip"], ["routeur", t("nav.router"), "router"], ["stats", t("nav.stats"), "chart"], ["logs", t("nav.logs"), "list"], ["parametres", t("nav.settings"), "gear"], ["apropos", t("nav.about"), "info"]] as [Tab, string, IconName][])
            .filter(([id]) => id !== "routeur" || routerMode)
            .map(([id, label, icon]) => (
              <button key={id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}><Icon name={icon} size={16} /><span>{label}</span></button>
            ))}
        </nav>
      </aside>
      <div className="main">
        <header className="topbar">
          <span className={`dot ${status.running ? "on" : "off"}`} title={status.running ? t("topbar.runningTitle") : t("topbar.stoppedTitle")} />
          <span className="muted">{status.running ? `${serverHost(preset, extraArgs)}:${status.port}` : t("topbar.stopped")}</span>
          {status.running && routerActive && (stats.activity?.models ?? []).map((m) => (
            <span
              key={m.alias}
              className={`chip m-${m.status} ${m.active ? "busy" : ""}`}
              title={t(`router.status.${m.status}`, { alias: m.alias })}
            >
              {m.alias}
            </span>
          ))}
          {gpu && gpu.total_bytes > 0 && (
            <span className="gpu" title={`${gpu.adapter} — budget ${fmtBytes(gpu.budget_bytes)}`}>
              <Icon name="chip" size={14} />
              <span>GPU {fmtBytes(gpu.used_bytes)} / {fmtBytes(gpu.total_bytes)}</span>
              <span className="bar gpu-bar" aria-hidden="true">
                <i style={{ width: `${Math.min(100, (gpu.used_bytes / gpu.total_bytes) * 100)}%` }} />
              </span>
            </span>
          )}
          <span className="spacer" />
          {serverUrl && (
            <button className="btnic" onClick={openServer} title={serverUrl}>
              <Icon name="external" size={14} />
              {t("topbar.open", { host: serverUrl.replace("http://", "") })}
            </button>
          )}
          <button onClick={toggleServer} className="primary btnic" disabled={!status.running && !preset.model_path && !routerActive} title={!status.running && !preset.model_path && !routerActive ? t("topbar.chooseModelFirst") : ""}>
            <Icon name={status.running ? "stop" : "play"} size={13} />
            {status.running ? t("topbar.stop") : t("topbar.start")}
          </button>
        </header>
        <main className="content">
          {tab === "backend" && <BackendPage preset={preset} extraArgs={extraArgs} status={status} setServer={setStatus} />}
          {tab === "modeles" && (
            <ModelsPage
              selected={preset.model_path}
              hasRouter={routerActive}
              loadedByPath={loadedByPath}
              running={status.running}
              port={status.port}
              onSelect={(p) => { setPreset({ ...preset, model_path: p }); setTab("serveur"); }}
              onStart={loadLocally}
              onStop={() => { api.stopServer().then(setStatus).catch(() => {}); }}
              onRefreshRouter={refreshRouter}
            />
          )}
          {tab === "routeur" && (
            <RouterPage
              router={router}
              setRouter={setRouter}
              saveRouter={saveRouter}
              status={status}
            />
          )}
          {tab === "serveur" && (
            <ServerPage
              preset={preset}
              setPreset={setPreset}
              extraArgs={extraArgs}
              setExtraArgs={setExtraArgs}
              router={router}
              routerMode={routerMode}
              setRouterMode={setRouterMode}
              setCli={setRouterCli}
              restarting={restarting}
              cliError={cliError}
            />
          )}
          {tab === "stats" && <StatsPage status={status} stats={stats} />}
          {tab === "logs" && <LogsPage status={status} />}
          {tab === "parametres" && (
            <SettingsPage
              autostart={autostart}
              onToggleAutostart={toggleAutostart}
              autoStartServer={autoStartServer}
              setAutoStartServer={setAutoStartServer}
              pollMs={stats.pollMs}
              setPollMs={stats.setPollMs}
              tooltipOn={stats.tooltipOn}
              setTooltipOn={stats.setTooltipOn}
            />
          )}
          {tab === "apropos" && <AboutPage />}
        </main>
      </div>
    </div>
  );
}
