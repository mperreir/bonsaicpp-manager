import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, fmtBytes, numLocale, DEFAULT_REPO, type LocalModel, type ModelMeta, type RemoteFile } from "../lib/api";
import { Icon } from "../lib/icons";

export default function ModelsPage({ selected, hasRouter, loadedByPath, running, port, onSelect, onStart, onStop, onRefreshRouter }: {
  selected: string;
  hasRouter: boolean;
  /// Runtime state of the router, keyed by local path (joined from the
  /// registry in `App`). Empty when the router is off or stopped.
  loadedByPath: Record<string, { alias: string; status: string; active: boolean }>;
  running: boolean;
  port: number | null;
  onSelect: (path: string) => void;
  onStart: (path: string) => Promise<void>;
  onStop: () => void;
  onRefreshRouter: () => Promise<void>;
}) {
  const [local, setLocal] = useState<LocalModel[]>([]);
  const [repo, setRepo] = useState(DEFAULT_REPO);
  const [token, setToken] = useState("");
  const [remote, setRemote] = useState<RemoteFile[]>([]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  /// Which info panel is open (one at a time: they are tall).
  const [open, setOpen] = useState<string | null>(null);
  /// Repo being attached by hand, per file.
  const [attach, setAttach] = useState<Record<string, string>>({});
  const { t } = useTranslation();

  const refreshLocal = async () => {
    try {
      setLocal(await api.listModelGroups());
    } catch (e) {
      setError(String(e));
    }
  };

  useEffect(() => {
    refreshLocal();
    const un = listen<{ file: string; downloaded: number; total: number | null; stage: string }>(
      "model-download-progress",
      (ev) => {
        const p = ev.payload;
        setProgress(
          p.stage === "download"
            ? `${p.file} : ${fmtBytes(p.downloaded)}${p.total ? " / " + fmtBytes(p.total) : ""}`
            : t("models.progressDone", { file: p.file }),
        );
        if (p.stage === "done") refreshLocal();
      },
    );
    return () => {
      un.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const listRemote = async () => {
    setBusy("list");
    setError("");
    try {
      const files = await api.listRemoteFiles(repo, token || undefined);
      setRemote(files);
      const pre = files.filter((f) => f.recommended).map((f) => f.name);
      setChecked(new Set(pre.length > 0 ? pre.slice(0, 1) : []));
      if (files.length === 0) setError(t("models.errNoneFound"));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };

  const downloadChecked = async () => {
    setBusy("dl");
    setError("");
    try {
      for (const name of checked) {
        await api.downloadModel(repo, name, token || undefined);
      }
      await refreshLocal();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };

  const remove = async (path: string) => {
    if (!confirm(t("models.confirmDelete", { path }))) return;
    try {
      await api.deleteModel(path);
      await refreshLocal();
      await onRefreshRouter();
    } catch (e) {
      setError(String(e));
    }
  };

  const toggle = (name: string) => {
    const next = new Set(checked);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setChecked(next);
  };

  /// Ask HF about a repo we did not download ourselves, then cache it.
  const attachRepo = async (path: string) => {
    const value = (attach[path] ?? "").trim().replace(/^https?:\/\/huggingface\.co\//, "");
    if (!value) return;
    setBusy(path);
    setError("");
    try {
      await api.fetchModelMeta(path, value, token || undefined);
      await refreshLocal();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };

  /// Load / unload one model.
  ///
  /// Router mode: `POST /models/{load,unload}`, per model, by alias — the
  /// router keeps serving everything else. Single-model mode: there is no
  /// router, the model *is* the server, so loading means starting the
  /// server on it and unloading means stopping it.
  const act = async (m: LocalModel, action: "load" | "unload") => {
    setBusy(m.file);
    setError("");
    try {
      const alias = loadedByPath[m.file]?.alias;
      if (hasRouter && port != null && alias) {
        await (action === "load" ? api.loadModel(port, alias) : api.unloadModel(port, alias));
      } else if (action === "load") {
        await onStart(m.file);
      } else {
        onStop();
      }
      await refreshLocal();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };

  /// Can this row be loaded / unloaded right now?
  const canLoad = (m: LocalModel): boolean => {
    if (busy === m.file) return false;
    if (hasRouter) {
      const l = loadedByPath[m.file];
      // Only a routed model has an alias the router knows; and the router
      // has to be up to answer at all.
      return !!l && running && port != null && l.status !== "loaded" && l.status !== "loading";
    }
    // Single-model: every row offers "load" except the running one, which
    // offers "unload" instead — never both on the same row.
    return !(running && m.file === selected);
  };

  const canUnload = (m: LocalModel): boolean => {
    if (busy === m.file) return false;
    if (hasRouter) {
      const l = loadedByPath[m.file];
      return !!l && running && port != null && l.status === "loaded";
    }
    return running && m.file === selected;
  };

  /// Open a repo page in the system browser (an <a href> would navigate
  /// the webview itself, which is not what we want from a desktop app).
  const openHf = (repo: string) => {
    openUrl(`https://huggingface.co/${repo}`).catch(() => {});
  };

  const panel = (m: LocalModel) => {
    const meta: ModelMeta | null = m.meta;
    return (
      <div className="infopanel">
        {meta ? (
          <>
            <dl className="kv">
              <dt>{t("models.mRepo")}</dt>
              <dd>
                <a
                  href={`https://huggingface.co/${meta.repo}`}
                  onClick={(e) => {
                    e.preventDefault();
                    openHf(meta.repo);
                  }}
                >
                  {meta.repo}
                </a>
              </dd>
              {meta.architecture && (<><dt>{t("models.mArch")}</dt><dd className="mono">{meta.architecture}</dd></>)}
              {meta.contextLength != null && (<><dt>{t("models.mContext")}</dt><dd>{meta.contextLength.toLocaleString(numLocale())}</dd></>)}
              {meta.license && (<><dt>{t("models.mLicense")}</dt><dd>{meta.license}</dd></>)}
              {meta.baseModel.length > 0 && (<><dt>{t("models.mBase")}</dt><dd>{meta.baseModel.join(", ")}</dd></>)}
              {meta.pipelineTag && (<><dt>{t("models.mTask")}</dt><dd>{meta.pipelineTag}</dd></>)}
            </dl>
            <div className="pills">
              {meta.tools && <span className="pill on">{t("models.capTools")}</span>}
              {meta.efforts.length > 0 ? (
                <span className="pill on" title={t("models.capEffortTitle")}>
                  {t("models.capEffort", { list: meta.efforts.join(" / ") })}
                </span>
              ) : meta.reasoning ? (
                // Reasoning without levels: the template only has the
                // `enable_thinking` switch.
                <span className="pill on" title={t("models.capReasoningToggleTitle")}>
                  {t("models.capReasoningToggle")}
                </span>
              ) : (
                <span className="pill">{t("models.capNoReasoning")}</span>
              )}
              {meta.vision && <span className="pill" title={t("models.capVisionTitle")}>{t("models.capVision")}</span>}
              {!meta.vision && <span className="pill">{t("models.capNoVision")}</span>}
              {/* HF tags: the family and the traits the publisher put on
                  the repo (ternary, 2-bit, hybrid-attention…). The
                  `license:`/`base_model:`/`region:` prefixes are structured
                  and already have their own row; the rest is capped, HF
                  returns 25 of them for a GGUF repo. */}
              {meta.tags
                .filter((tag) => !tag.startsWith("license:") && !tag.startsWith("base_model:") && !tag.startsWith("region:"))
                .slice(0, 8)
                .map((tag) => (
                  <span key={tag} className="pill">{tag}</span>
                ))}
            </div>
          </>
        ) : (
          <>
            <p className="muted small">{t("models.mNoMeta")}</p>
            <div className="row">
              <input
                className="mono grow"
                value={attach[m.file] ?? ""}
                onChange={(e) => setAttach({ ...attach, [m.file]: e.target.value })}
                placeholder="owner/repo"
                onKeyDown={(e) => { if (e.key === "Enter") attachRepo(m.file); }}
              />
              <button onClick={() => attachRepo(m.file)} disabled={busy === m.file || !(attach[m.file] ?? "").trim()}>
                {busy === m.file ? t("models.mFetching") : t("models.mAttach")}
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="page">
      <h2>{t("models.title")}</h2>
      {error && <div className="alert error">{error}</div>}

      <section className="card">
        <h3>{t("models.local")}</h3>
        {local.length === 0 ? (
          <p className="muted">{t("models.noneDownloaded")}</p>
        ) : (
          <table className="tbl">
            <thead><tr><th>{t("models.colFile")}</th><th>{t("models.colQuant")}</th><th>{t("models.colSize")}</th><th></th></tr></thead>
            <tbody>
              {local.map((m) => {
                const loaded = loadedByPath[m.file];
                // The highlight means "this is what the server serves":
                // in single-model mode the preset says so, in router mode
                // only the router's own view does.
                const current = hasRouter ? loaded?.status === "loaded" : m.file === selected;
                return (
                <Fragment key={m.file}>
                  <tr className={current ? "current" : ""}>
                    <td className="mono">
                      {m.file.split(/[/\\]/).pop()}
                      {!hasRouter && m.file === selected && <span className="badge ok">{t("models.badgeUsed")}</span>}
                      {hasRouter && loaded && (
                        <span
                          className={`badge${loaded.status === "loaded" ? " ok" : loaded.status === "loading" ? " warn" : ""}`}
                          title={t("models.loadedTitle")}
                        >
                          {t(`router.statusShort.${loaded.status}`)}
                        </span>
                      )}
                      <button
                        className={`ibtn${open === m.file ? " on" : ""}`}
                        title={t("models.infoTitle")}
                        aria-label={t("models.infoTitle")}
                        aria-expanded={open === m.file}
                        onClick={() => setOpen(open === m.file ? null : m.file)}
                      >
                        <Icon name="info" size={14} />
                      </button>
                    </td>
                    <td><code>{m.quant}</code></td>
                    <td>{fmtBytes(m.size_bytes)}</td>
                    <td className="cell-actions">
                      <div className="row">
                        {/* In router mode the client picks the model per
                            request: there is nothing to "use" from here,
                            exposure is managed in the Server tab. */}
                        {!hasRouter && <button onClick={() => onSelect(m.file)}>{t("models.use")}</button>}
                        {/* Load and unload never show together (one is the
                            other's opposite), yet both appear across rows,
                            so they must share a width. The longest label
                            sits in the flow as a hidden sizer: each button
                            is then exactly as wide as "Décharger", whatever
                            the language. */}
                        {canLoad(m) && (
                          <button className="wload" onClick={() => act(m, "load")} title={hasRouter ? t("models.loadTitle") : t("models.loadStartTitle")}>
                            <span className="wsizer" aria-hidden="true">{t("models.unload")}</span>
                            <span className="wlabel">{busy === m.file ? t("models.working") : t("models.load")}</span>
                          </button>
                        )}
                        {canUnload(m) && (
                          <button className="wload" onClick={() => act(m, "unload")} title={hasRouter ? t("models.unloadTitle") : t("models.unloadStopTitle")}>
                            <span className="wsizer" aria-hidden="true">{t("models.unload")}</span>
                            <span className="wlabel">{t("models.unload")}</span>
                          </button>
                        )}
                        <button className="btnic" onClick={() => remove(m.file)}><Icon name="trash" size={14} />{t("common.delete")}</button>
                      </div>
                    </td>
                  </tr>
                  {open === m.file && (
                    <tr className="inforow">
                      <td colSpan={4}>{panel(m)}</td>
                    </tr>
                  )}
                </Fragment>
                );
              })}
            </tbody>
          </table>
        )}
        <div className="row"><button className="btnic" onClick={refreshLocal}><Icon name="refresh" size={14} />{t("common.refresh")}</button></div>
      </section>

      <section className="card">
        <h3>{t("models.downloadTitle")}</h3>
        <div className="row">
          <label className="grow">{t("models.repo")}
            <input value={repo} onChange={(e) => setRepo(e.target.value)} onFocus={(e) => e.target.select()} placeholder="owner/repo" />
          </label>
          <label>{t("models.token")}
            <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="hf_…" />
          </label>
          <button className="btnic" onClick={listRemote} disabled={busy === "list"}>
            <Icon name="search" size={14} />
            {busy === "list" ? t("models.listing") : t("models.list")}
          </button>
        </div>
        {remote.length > 0 && (
          <>
            <ul className="checklist">
              {remote.map((f) => (
                <li key={f.name}>
                  <label>
                    <input type="checkbox" checked={checked.has(f.name)} onChange={() => toggle(f.name)} />
                    <span className="mono">{f.name}</span>
                    {/* Size is best-effort (tree endpoint): shown only when
                        known, so a failed lookup doesn't show `—`. */}
                    {f.size != null && <span className="mono muted">{fmtBytes(f.size)}</span>}
                    {f.recommended && <span className="badge ok">{t("models.badgeRecommended")}</span>}
                    {f.universal && <span className="badge">{t("models.badgeUniversal")}</span>}
                    {/q2_0\.gguf$/i.test(f.name) && !/g64/i.test(f.name) && (
                      <span className="badge warn">{t("models.badgeLegacy")}</span>
                    )}
                  </label>
                </li>
              ))}
            </ul>
            <div className="row">
              <button onClick={downloadChecked} disabled={busy === "dl" || checked.size === 0} className="primary btnic">
                <Icon name="download" size={14} />
                {busy === "dl" ? t("models.downloading") : t("models.downloadBtn", { n: checked.size })}
              </button>
            </div>
          </>
        )}
        {progress && <p className="muted">{progress}</p>}
      </section>
    </div>
  );
}
