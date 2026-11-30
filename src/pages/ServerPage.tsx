import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { api, EMPTY_ROUTER, numLocale, type HelpOption, type HelpSchema, type ModelMeta, type RouterConfig, type SimplePreset } from "../lib/api";
import { boolOn, isNegKey, kindOf, negAlias, optionOfKey } from "../lib/paramHelp";
import DefinedParams, { AddParamButton } from "./DefinedParams";
import ParamModal from "./ParamModal";
import ReasoningControl from "./ReasoningControl";
import SchemaBrowser from "./SchemaBrowser";

interface Props {
  preset: SimplePreset;
  setPreset: (p: SimplePreset) => void;
  extraArgs: Record<string, string>;
  setExtraArgs: (e: Record<string, string>) => void;
  router: RouterConfig;
  routerMode: boolean;
  setRouterMode: (v: boolean) => void;
  /** Change a router-owned CLI flag. It restarts a running server, so it
   *  reports back: `restarting` while it happens, `cliError` if the server
   *  refused. */
  setCli: (patch: Partial<RouterConfig>) => void;
  restarting: boolean;
  cliError: string;
}

/** Same choices as the Router tab, so the value means the same thing. */
const SLEEP_IDLE = [-1, 60, 300, 900, 1800];
const MODELS_MAX = [1, 2, 3, 4, 6, 8, 0];

export default function ServerPage({ preset, setPreset, extraArgs, setExtraArgs, router, routerMode, setRouterMode, setCli, restarting, cliError }: Props) {
  const hasRouter = router.models.some((m) => m.routed);
  /// The server actually routes only when the mode is on AND a model is
  /// exposed; otherwise the single-model line runs.
  const routerActive = routerMode && hasRouter;
  const [schema, setSchema] = useState<HelpSchema | null>(null);
  const [catalogue, setCatalogue] = useState(false);
  const [cmdline, setCmdline] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  /// Cached per-model metadata, keyed by GGUF path: the effort values a
  /// model accepts are stated by its own chat template, so the list is
  /// read, never hardcoded.
  const [metaMap, setMetaMap] = useState<Record<string, ModelMeta>>({});
  const { t } = useTranslation();

  useEffect(() => {
    api.modelMetaMap().then(setMetaMap).catch(() => setMetaMap({}));
  }, []);

  /// The schema feeds the defined-rows' descriptions and the catalogue, so
  /// it is needed before the first edit, not on demand.
  useEffect(() => {
    api.parseHelp().then(setSchema).catch(() => setSchema(null));
  }, []);

  const loadSchema = async () => {
    setBusy("help");
    setError("");
    try {
      setSchema(await api.parseHelp());
    } catch (e) {
      setError(t("server.errHelp", { error: String(e) }));
    } finally {
      setBusy("");
    }
  };

  /// The catalogue entry a stored extra names, if the `--help` knows it.
  const optionFor = (key: string): HelpOption | null =>
    optionOfKey(schema?.options ?? [], key);

  /// Is this spelling written, dashes or not?
  const stored = (k: string | null): boolean =>
    !!k && (k in extraArgs || k.replace(/^-+/, "") in extraArgs);

  /// A stored extra, in the editor's vocabulary. A switch is not a value:
  /// `--jinja` (bare) is on, `--no-jinja` is off, and neither means "leave
  /// the `--help` default alone". Anything else keeps its string.
  const getExtra = (flag: string): string | undefined => {
    const opt = optionFor(flag);
    if (opt && kindOf(opt) === "bool") {
      if (stored(negAlias(opt))) return "false";
      return stored(opt.flag) ? "true" : undefined;
    }
    return extraArgs[flag] ?? extraArgs[flag.replace(/^-+/, "")];
  };

  /// Write a switch the way llama-server reads it: **the flag itself** when
  /// it is on, its negative long form (`--no-jinja`) when it is off, nothing
  /// at all when it is unset. A bool option consumes no value, so `--jinja
  /// true` makes the parser read `true` as an argument of its own (`error:
  /// invalid argument: true`) — which is the bug this replaces.
  ///
  /// Every spelling the option has (`--jinja`, its aliases, the ini forms)
  /// is dropped before the new one is written: a leftover `--no-mmproj-auto`
  /// beside a fresh `--mmproj-auto` would be two answers to one question,
  /// and the backend picks whichever the HashMap yields last.
  const setExtraBool = (opt: HelpOption, value: string | undefined) => {
    const next = { ...extraArgs };
    for (const a of [opt.flag, ...opt.aliases]) {
      delete next[a];
      delete next[a.replace(/^-+/, "")];
    }
    if (value === "true") next[opt.flag] = "";
    // `""` is a bare argument, which the backend already emits; a switch
    // that is off only exists through its negative form.
    else if (value === "false") {
      const neg = negAlias(opt);
      if (neg) next[neg] = "";
    }
    setExtraArgs(next);
  };

  /// Extra args, keyed by **flag, dashes included** — the backend pushes
  /// these keys verbatim onto the command line, so `--ctx-size` is the key
  /// and `ctx-size` would be a broken argument. (The Router tab keys its
  /// pairs the other way, ini-style; that is the preset's own format.)
  /// An empty value is *absent*, never a bare flag.
  ///
  /// Removal drops both spellings of the key, so a parameter added while
  /// the two forms disagreed cannot survive as an orphan that never leaves
  /// the list and emits a flag-less argument.
  const setExtra = (flag: string, value: string | undefined) => {
    const opt = optionFor(flag);
    if (opt && kindOf(opt) === "bool") {
      setExtraBool(opt, value);
      return;
    }
    const ini = flag.replace(/^-+/, "");
    const next = { ...extraArgs };
    if (value === undefined) {
      delete next[flag];
      delete next[ini];
    } else next[flag] = value;
    setExtraArgs(next);
  };

  /// Presets written before this fix stored a switch as a value
  /// (`--jinja: "true"`), which llama-server rejects. Rewrite them into the
  /// switch spelling as soon as the schema can tell switches from values.
  ///
  /// One switch is **one entry**: the two spellings are folded into the
  /// state (the negative wins, so a stale pair cannot emit `--jinja
  /// --no-jinja` in a HashMap's arbitrary order). Safe to re-run: a healed
  /// map compares equal and is not written again.
  useEffect(() => {
    const opts = schema?.options ?? [];
    if (opts.length === 0) return;
    const next: Record<string, string> = {};
    const switches = new Map<HelpOption, boolean>();
    for (const [key, raw] of Object.entries(extraArgs)) {
      const opt = optionOfKey(opts, key);
      if (!opt || kindOf(opt) !== "bool") {
        next[key] = raw;
        continue;
      }
      const on = isNegKey(opt, key) ? false : boolOn(raw);
      const prev = switches.get(opt);
      switches.set(opt, prev === undefined ? on : prev && on);
    }
    for (const [opt, on] of switches) {
      const wanted = on ? opt.flag : negAlias(opt);
      // Off, and this binary declares no negative form: nothing to pass.
      if (wanted) next[wanted] = "";
    }
    const same =
      Object.keys(next).length === Object.keys(extraArgs).length &&
      Object.entries(next).every(([k, v]) => extraArgs[k] === v);
    if (!same) setExtraArgs(next);
  }, [schema, extraArgs, setExtraArgs]);

  const refreshCmd = async () => {
    try {
      setCmdline(await api.buildCmdline(preset, extraArgs, routerActive ? router : EMPTY_ROUTER));
    } catch {
      /* ignore */
    }
  };

  useEffect(() => {
    refreshCmd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, extraArgs, router, routerMode]);

  const set = (k: keyof SimplePreset, v: string | number | boolean | null) =>
    setPreset({ ...preset, [k]: v });

  /// Idle unload is a *server* flag, valid in both modes: the preset
  /// carries it for a single-model server, the router's CLI value for the
  /// router (which wins — llama.cpp precedence).
  const sleepValue = routerMode ? router.sleep_idle_seconds : preset.sleep_idle_seconds;

  const setSleep = (v: number) => {
    if (routerMode) setCli({ sleep_idle_seconds: v });
    else set("sleep_idle_seconds", v);
  };

  /// Extra args, ini key -> value, in the order they were added.
  const definedEntries = useMemo(
    () => Object.entries(extraArgs) as [string, string][],
    [extraArgs],
  );

  return (
    <div className="page">
      <h2>{t("server.title")}</h2>
      {error && <div className="alert error">{error}</div>}

      {/* No status row and no start/stop button here: the top bar already
          carries the state and the toggle, on every tab. */}

      {routerMode && (
        <div className="alert info">{hasRouter ? t("server.routerNote") : t("server.routerEmpty")}</div>
      )}
      {!routerMode && (
        <div className="alert info">{t("server.singleModelNote")}</div>
      )}

      <section className="card">
        <h3>{t("server.simpleTitle")}</h3>
        <label className="row">
            <input type="checkbox" checked={routerMode} onChange={(e) => setRouterMode(e.target.checked)} />
            <span>{t("server.routerMode")}</span>
          </label>
          {/* Host and port come first: they apply to the server process in
              both modes. Everything else is model-scoped, and in router
              mode it belongs to the preset INI (`[*]` or `[alias]`, see the
              Router tab) — `router_to_args` reads nothing else from the
              Simple preset — so it is not rendered at all there. */}
          <div className="grid2">
            <label>{t("server.host")}<input value={preset.host} onChange={(e) => set("host", e.target.value)} /></label>
            <label>{t("server.port")}<input type="number" value={preset.port} onChange={(e) => set("port", Number(e.target.value))} /></label>
            {!routerMode && (
              <>
                <label>{t("server.model")}<input value={preset.model_path} onChange={(e) => set("model_path", e.target.value)} className="mono" placeholder={t("server.modelPh")} /></label>
                <label>{t("server.vision")}<input value={preset.mmproj_path ?? ""} onChange={(e) => set("mmproj_path", e.target.value)} className="mono" placeholder="…-mmproj.gguf" /></label>
                <label>{t("server.ctx")}<input type="number" value={preset.ctx} onChange={(e) => set("ctx", Number(e.target.value))} /></label>
                <label>{t("server.layers")}<input type="number" value={preset.ngl} onChange={(e) => set("ngl", Number(e.target.value))} /></label>
                <label>{t("server.threads")}<input type="number" value={preset.threads} onChange={(e) => set("threads", Number(e.target.value))} /></label>
                <label>{t("server.reasoning")}
                  <ReasoningControl
                    meta={metaMap[preset.model_path] ?? null}
                    level={preset.reasoning_effort}
                    thinking={preset.enable_thinking}
                    onLevel={(v) => set("reasoning_effort", v)}
                    onThinking={(v) => set("enable_thinking", v)}
                  />
                </label>
              </>
            )}
            {/* Unloading on idle is a server flag: it applies to a
                single-model server too, hence its own preset field there
                and the router's CLI value in router mode. */}
            <label>{t("router.sleepIdle")}
              <select value={sleepValue} title={t("router.sleepIdleHelp")} onChange={(e) => setSleep(Number(e.target.value))}>
                {SLEEP_IDLE.map((v) => (
                  <option key={v} value={v}>
                    {v < 0 ? t("router.never") : `${(v / 60).toLocaleString(numLocale())} min`}
                  </option>
                ))}
              </select>
            </label>
            {/* How many models the router may hold at once. Meaningless for
                a single-model server, so it exists in router mode only. */}
            {routerMode && (
              <label>{t("router.modelsMax")}
                <select value={router.models_max} title={t("router.modelsMaxHelp")} onChange={(e) => setCli({ models_max: Number(e.target.value) })}>
                  {MODELS_MAX.map((v) => (
                    <option key={v} value={v}>{v === 0 ? t("router.unlimited") : `${v}`}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {/* Those two are read when the server starts, so changing one
              restarts it right away. Say so while it happens — a restart
              drops whatever was loaded. */}
          {cliError && <div className="alert error">{cliError}</div>}
          {restarting && <p className="muted small">{t("router.restarting")}</p>}
      </section>

      <section className="card">
        <div className="row">
          <h3>{t("server.paramsTitle")}</h3>
          <span className="muted small">{t("server.paramsCount", { n: definedEntries.length })}</span>
          <span className="spacer" />
          <AddParamButton onClick={() => setCatalogue(true)} disabled={!schema} />
        </div>
        <p className="muted small">{t("server.paramsHelp")}</p>
        <DefinedParams
          entries={definedEntries}
          options={schema?.options ?? []}
          onSet={setExtra}
          canTurnOff={(o) => !!negAlias(o)}
        />
      </section>

      <ParamModal open={catalogue} title={t("server.paramsTitle")} onClose={() => setCatalogue(false)}>
        {schema ? (
          <SchemaBrowser
            options={schema.options}
            schema={schema}
            parsing={busy === "help"}
            onReparse={loadSchema}
            getValue={getExtra}
            onSet={setExtra}
            canTurnOff={(o) => !!negAlias(o)}
          />
        ) : (
          <p className="muted small">{t("server.noSchema")}</p>
        )}
      </ParamModal>

      <section className="card">
        <h3>{t("server.cmdline")}</h3>
        <pre className="cmd">llama-server {cmdline.map((a) => (a.includes(" ") ? `"${a}"` : a)).join(" ")}</pre>
      </section>
    </div>
  );
}
