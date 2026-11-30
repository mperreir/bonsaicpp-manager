import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { api, fmtBytes, EMPTY_ROUTER, type BackendSource, type BackendStatus, type GpuDevice, type InstalledBackend, type ReleaseInfo, type ServerStatus, type SimplePreset } from "../lib/api";

/// Where the source shortcuts are remembered. The defaults are only the
/// initial list: each can be removed, and a repo typed and checked is added,
/// so the row is the user's own list, not a fixed menu.
const SOURCES_KEY = "bonsai.sources";
const DEFAULT_SOURCES = ["ggml-org/llama.cpp", "PrismML-Eng/llama.cpp", "lemonade-sdk/llamacpp-rocm"];

function loadSources(): string[] {
  try {
    const raw = localStorage.getItem(SOURCES_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      return [...new Set(
        parsed.filter((s): s is string => typeof s === "string" && /^[\w-]+\/[\w.-]+$/.test(s)),
      )];
    }
  } catch {
    /* ignore */
  }
  return [...DEFAULT_SOURCES];
}

function srcKey(s: BackendSource) { return `${s.owner}/${s.repo}`; }

/// Best-effort GPU architecture hint for builds named per ROCm target
/// (`gfx120X`…). Windows only gives us the card name — no ROCm tooling — so
/// this decides the *default* entry of a list the user can still change.
function archHint(device: string): string | null {
  const d = device.toLowerCase();
  if (/rx\s*90[5-9]0/.test(d)) return "gfx120"; // RDNA4
  if (/\b(890m|880m)\b/.test(d)) return "gfx115"; // RDNA3.5 APUs
  if (/\b(780m|760m)\b/.test(d)) return "gfx1103"; // RDNA3 APUs
  if (/rx\s*(79|78|77|76)\d0/.test(d)) return "gfx110"; // RDNA3
  if (/\b(680m|660m)\b/.test(d)) return "gfx1035"; // RDNA2 APUs
  if (/rx\s*(69|68|67|66)\d0/.test(d)) return "gfx103"; // RDNA2
  if (/rx\s*(57|56)\d0/.test(d)) return "gfx101"; // RDNA1
  return null;
}

/// What the installed binary reports for `--list-devices`. An empty list on a
/// GPU flavor means the backend DLL never loaded (missing runtime, no driver):
/// the server still starts, on the CPU, without saying so.
function DeviceList({ devices, flavor }: { devices: GpuDevice[]; flavor: string | null }) {
  const { t } = useTranslation();
  if (devices.length === 0) {
    return <span className={flavor === "cpu" ? "muted" : "badge warn"}>{t(flavor === "cpu" ? "backend.cpuOnly" : "backend.noGpu")}</span>;
  }
  return (
    <>
      {devices.map((d) => (
        <span key={d.name} className="badge ok" title={d.description}>
          {d.name} · {fmtBytes(d.total_mib * 1024 * 1024)}
        </span>
      ))}
    </>
  );
}

export default function BackendPage({ preset, extraArgs, status: server, setServer }: {
  preset: SimplePreset;
  extraArgs: Record<string, string>;
  status: ServerStatus;
  setServer: (s: ServerStatus) => void;
}) {
  const [status, setStatus] = useState<BackendStatus | null>(null);
  const [installed, setInstalled] = useState<InstalledBackend[]>([]);
  const [serverRunning, setServerRunning] = useState(false);
  const [releases, setReleases] = useState<ReleaseInfo[]>([]);
  const [flavor, setFlavor] = useState("cpu");
  const [tag, setTag] = useState("");
  /// Archive chosen among several of the same flavor (gfx120X, cuda 12.4…).
  const [assetChoice, setAssetChoice] = useState<string | null>(null);
  const [sourceInput, setSourceInput] = useState("ggml-org/llama.cpp");
  const [sources, setSources] = useState<string[]>(loadSources);
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState<string>("");
  const [error, setError] = useState("");
  const { t } = useTranslation();

  const refresh = async () => {
    try {
      const [s, list, srv] = await Promise.all([
        api.backendStatus(),
        api.listInstalledBackends(),
        api.serverStatus().catch(() => null),
      ]);
      setStatus(s);
      setInstalled(list);
      setServerRunning(srv?.running ?? false);
      if (srv) setServer(srv);
      setFlavor((f) => (s.suggested_flavor && !tag ? s.suggested_flavor : f));
      if (s.source) setSourceInput(srcKey(s.source));
    } catch (e) {
      setError(String(e));
    }
  };

  // The App topbar can stop/start the server while this tab is open: the
  // prop is fresher than the last manual refresh, so guards use both.
  const running = server.running || serverRunning;
  const defaultBackend = installed.find((b) => b.is_default) ?? null;
  const noGpu = !!defaultBackend && defaultBackend.flavor !== "cpu" && defaultBackend.devices.length === 0;

  // A release can ship several builds of one flavor (one ROCm zip per GPU
  // arch). List the flavors it really has, and for the chosen one let the
  // user pick the archive — defaulting to the card's arch when we can tell.
  const release = releases.find((r) => r.tag === tag) ?? null;
  const flavors = release ? [...new Set(release.assets.map((a) => a.flavor))] : [];
  const flavorAssets = release ? release.assets.filter((a) => a.flavor === flavor) : [];
  const hint = status?.devices.length ? archHint(status.devices[0].description) : null;
  const hintedAsset = hint
    ? flavorAssets.find((a) => (a.variant ?? "").toLowerCase().startsWith(hint))
    : undefined;
  const asset = flavorAssets.find((a) => a.name === assetChoice) ?? hintedAsset ?? flavorAssets[0] ?? null;
  const syncServerState = async () => {
    try {
      const st = await api.serverStatus();
      setServer(st);
      setServerRunning(st.running);
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    refresh();
    const un = listen<{ stage: string; downloaded: number; total: number | null }>(
      "backend-install-progress",
      (ev) => {
        const p = ev.payload;
        const total = p.total ? " / " + fmtBytes(p.total) : "";
        setProgress(
          p.stage === "download"
            ? t("backend.progressDownload", { done: fmtBytes(p.downloaded), total })
            : p.stage === "extract"
              ? t("backend.progressExtract")
              : t("backend.progressDone"),
        );
      },
    );
    return () => {
      un.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveSource = async (value: string) => {
    setError("");
    try {
      const src = await api.setBackendSource(value);
      setSourceInput(srcKey(src));
      setReleases([]);
      setTag("");
    } catch (e) {
      setError(String(e));
    }
  };

  const persistSources = (list: string[]) => {
    setSources(list);
    try {
      localStorage.setItem(SOURCES_KEY, JSON.stringify(list));
    } catch {
      /* ignore */
    }
  };

  /// A repo that was typed and checked is a source the user cares about:
  /// keep it as a shortcut instead of making them retype it next time.
  const rememberSource = (key: string) => {
    if (!sources.includes(key)) persistSources([...sources, key]);
  };

  /// Removing a shortcut is not selecting anything: the source in use stays
  /// in use unless it is the one removed, which falls back to the first
  /// shortcut left (or the built-in default) — never to a source the row no
  /// longer shows.
  const removeSource = (key: string) => {
    let next = sources.filter((s) => s !== key);
    if (next.length === 0) next = [DEFAULT_SOURCES[0]];
    persistSources(next);
    if (sourceInput === key) void saveSource(next[0]);
  };

  const loadReleases = async () => {
    setBusy("releases");
    setError("");
    try {
      const src = await api.setBackendSource(sourceInput);
      setSourceInput(srcKey(src));
      rememberSource(srcKey(src));
      const r = await api.listReleases(srcKey(src), 8);
      setReleases(r);
      setAssetChoice(null);
      if (r.length === 0) setError(t("backend.noReleases", { source: srcKey(src) }));
      setTag((cur) => (r.some((x) => x.tag === cur) ? cur : r[0]?.tag ?? ""));
      const available = [...new Set((r[0]?.assets ?? []).map((a) => a.flavor))];
      const want = status?.suggested_flavor ?? "";
      setFlavor((cur) => (available.includes(cur) ? cur : available.includes(want) ? want : available[0] ?? "cpu"));
    } catch (e) {
      setError(String(e));
      setReleases([]);
    } finally {
      setBusy("");
    }
  };

  const install = async () => {
    if (!asset) {
      setError(t("backend.errNoAsset", { flavor, tag }));
      return;
    }
    if (running && !window.confirm(t("backend.confirmStopInstall"))) {
      return;
    }
    setBusy("install");
    setError("");
    try {
      const src = await api.backendSource();
      const s = await api.installBackend(src, tag, asset.flavor, asset.variant, asset.download_url);
      setStatus(s);
      setInstalled(await api.listInstalledBackends());
      await syncServerState();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };

  const setDefault = async (b: InstalledBackend) => {
    setError("");
    setBusy("switch");
    try {
      setInstalled(await api.setDefaultBackend(b.source, b.tag, b.flavor));
      setStatus(await api.backendStatus());
      // A running server still uses the old binary: restart it on the new
      // default with the current preset.
      if (running) {
        await api.stopServer();
        // Router mode: a new binary can be swapped with nothing loaded.
        const router = await api.routerConfig().catch(() => EMPTY_ROUTER);
        if (router.models.length > 0 || preset.model_path) {
          const st = await api.startServer(preset, extraArgs, router);
          setServer(st);
          setServerRunning(st.running);
        } else {
          const st = await api.serverStatus();
          setServer(st);
          setServerRunning(st.running);
          setError(t("backend.stoppedNoModel"));
        }
      }
    } catch (e) {
      setError(String(e));
      try {
        setServer(await api.serverStatus());
      } catch {
        /* ignore */
      }
    } finally {
      setBusy("");
    }
  };

  const remove = async (b: InstalledBackend) => {
    if (running) {
      setError(t("backend.errRunningDelete"));
      return;
    }
    if (!window.confirm(t("backend.confirmDelete", { tag: b.tag, flavor: b.flavor }))) {
      return;
    }
    setError("");
    try {
      setInstalled(await api.deleteBackend(b.source, b.tag, b.flavor));
      setStatus(await api.backendStatus());
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="page">
      <h2>{t("backend.title")}</h2>
      {error && <div className="alert error">{error}</div>}
      {installed.length > 0 && (
        <section className="card">
          <h3>{t("backend.installed")}</h3>
          {running && <p className="muted">{t("backend.runningNote")}</p>}
          <table className="tbl">
            <thead>
              <tr><th>{t("backend.colSource")}</th><th>{t("backend.colVersion")}</th><th>{t("backend.colFlavor")}</th><th>{t("backend.colGpu")}</th><th>{t("backend.colSize")}</th><th></th></tr>
            </thead>
            <tbody>
              {installed.map((b) => (
                <tr key={`${srcKey(b.source)}/${b.tag}/${b.flavor}`} className={b.is_default ? "current" : ""}>
                  <td className="mono">{srcKey(b.source)}</td>
                  <td className="mono">{b.tag}{b.is_default && <span className="badge ok">{t("backend.badgeDefault")}</span>}</td>
                  <td><code>{b.flavor}</code></td>
                  <td><DeviceList devices={b.devices} flavor={b.flavor} /></td>
                  <td>{fmtBytes(b.size_bytes)}</td>
                  <td className="cell-actions">
                    <div className="row">
                      {!b.is_default && <button onClick={() => setDefault(b)} disabled={busy === "switch"}>{t("backend.setDefault")}</button>}
                      <button onClick={() => remove(b)} disabled={running}>{t("common.delete")}</button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {noGpu && (
            <div className="alert warn">{t("backend.warnNoGpu", { tag: defaultBackend?.tag, flavor: defaultBackend?.flavor })}</div>
          )}
        </section>
      )}

      <section className="card">
        <h3>{t("backend.stateTitle")}</h3>
        {!status ? (
          <p>{t("common.loading")}</p>
        ) : status.installed ? (
          <table className="kv">
            <tbody>
              <tr><td>{t("backend.colSource")}</td><td><code>{srcKey(status.source)}</code></td></tr>
              <tr><td>{t("backend.colVersion")}</td><td><code>{status.tag}</code></td></tr>
              <tr><td>{t("backend.colFlavor")}</td><td><code>{status.flavor}</code> <span className="muted">{t("backend.detected", { flavor: status.suggested_flavor })}</span></td></tr>
              <tr><td>{t("backend.colGpu")}</td><td><DeviceList devices={status.devices} flavor={status.flavor} /></td></tr>
              <tr><td>{t("backend.binary")}</td><td className="mono">{status.server_exe}</td></tr>
              <tr><td>{t("backend.colSize")}</td><td>{fmtBytes(status.size_bytes)}</td></tr>
            </tbody>
          </table>
        ) : (
          <p>{t("backend.none")} <span className="muted">{t("backend.suggested", { flavor: status.suggested_flavor })}</span></p>
        )}
        <div className="row">
          <button onClick={refresh}>{t("common.refresh")}</button>
        </div>
      </section>

      <section className="card">
        <h3>{t("backend.sourceTitle")}</h3>
        <p className="muted small">{t("backend.sourceHelp")}</p>
        <div className="row">
          {sources.map((s) => (
            <span className="src-chip" key={s}>
              <button onClick={() => { setSourceInput(s); void saveSource(s); }}>
                {s}
              </button>
              <button
                className="src-x"
                title={t("backend.removeSource", { source: s })}
                aria-label={t("backend.removeSource", { source: s })}
                onClick={() => removeSource(s)}
              >
                ×
              </button>
            </span>
          ))}
        </div>
        <div className="row">
          <label>{t("backend.source")}
            <input value={sourceInput} onChange={(e) => setSourceInput(e.target.value)} placeholder="ggml-org/llama.cpp" />
          </label>
          <button onClick={loadReleases} disabled={busy === "releases"} className="primary">
            {busy === "releases" ? t("backend.checking") : t("backend.checkUpdates")}
          </button>
        </div>
      </section>

      {releases.length > 0 && (
        <section className="card">
          <h3>{t("backend.installTitle")}</h3>
          <div className="row">
            <label>{t("backend.release")}
              <select value={tag} onChange={(e) => { setTag(e.target.value); setAssetChoice(null); }}>
                {releases.map((r) => (
                  <option key={r.tag} value={r.tag}>{r.tag}</option>
                ))}
              </select>
            </label>
            <label>{t("backend.flavor")}
              <select value={flavor} onChange={(e) => { setFlavor(e.target.value); setAssetChoice(null); }}>
                {flavors.map((f) => (
                  <option key={f} value={f}>{f}{f === status?.suggested_flavor ? ` ${t("backend.detectedOpt")}` : ""}</option>
                ))}
              </select>
            </label>
            {flavorAssets.length > 1 && (
              <label>{t("backend.asset")}
                <select value={asset?.name ?? ""} onChange={(e) => setAssetChoice(e.target.value)}>
                  {flavorAssets.map((a) => (
                    <option key={a.name} value={a.name}>
                      {a.variant ?? a.name} — {fmtBytes(a.size)}{a === hintedAsset ? ` ${t("backend.detectedOpt")}` : ""}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button onClick={install} disabled={busy === "install"} className="primary">
              {busy === "install" ? t("backend.installing") : t("backend.install")}
            </button>
          </div>
          {flavorAssets.length > 1 && <p className="muted small">{t("backend.assetHelp")}</p>}
          {progress && <p className="muted">{progress}</p>}
          {asset && <p className="muted small mono">{asset.name} — {fmtBytes(asset.size)}</p>}
        </section>
      )}
    </div>
  );
}
