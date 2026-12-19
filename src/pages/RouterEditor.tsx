import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  api, sanitizeAlias, suggestAlias,
  type HelpOption, type HelpSchema, type IniError, type LocalModel,
  type RouterConfig, type RouterModel,
} from "../lib/api";
import DeferredInput from "./DeferredInput";
import DefinedParams, { AddParamButton } from "./DefinedParams";
import ParamModal from "./ParamModal";
import ReasoningControl from "./ReasoningControl";
import SchemaBrowser from "./SchemaBrowser";
import { Icon } from "../lib/icons";
import { readReasoning, writeKwarg } from "../lib/chatKwargs";

interface Props {
  router: RouterConfig;
  setRouter: (c: RouterConfig) => void;
  /// Persist through the backend (validates against `--help`, writes the
  /// INI). Returns the list of rejected keys.
  saveRouter: (c: RouterConfig) => Promise<IniError[]>;
  /// Port of the running server, or null when it is stopped. Everything in
  /// the preset is applied live through `GET /models?reload=1`, so a running
  /// router does not need a restart.
  serverPort: number | null;
}

/// Keys the router owns: in the preset they are overwritten by the server
/// anyway, so they are not offered here.
const ROUTER_KEYS = [
  "host", "port", "api-key", "api-key-file", "alias", "hf-repo", "hf-file",
  "models-dir", "models-preset", "models-max", "models-autoload",
  "no-models-autoload", "sleep-idle-seconds",
];
const PRESET_ONLY_KEYS = ["load-on-startup", "stop-timeout", "dedup-cache-models"];

function iniKey(flag: string): string {
  return flag.replace(/^-+/, "");
}

export default function RouterEditor({ router, setRouter, saveRouter, serverPort }: Props) {
  const { t } = useTranslation();
  const [schema, setSchema] = useState<HelpSchema | null>(null);
  const [local, setLocal] = useState<LocalModel[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [errs, setErrs] = useState<IniError[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.parseHelp().then(setSchema).catch(() => setSchema(null));
    // One row per model (repo folder representative): a split model is
    // offered once, under its first part — never its mmproj or its renamed
    // ngram table, which are not models to expose.
    api.listRouterModels().then(setLocal).catch(() => setLocal([]));
  }, []);

  /// Options usable as overrides: known to the `--help` schema and not
  /// router-owned. The schema's sections give the natural buckets.
  const options = useMemo<HelpOption[]>(() => {
    if (!schema) return [];
    return schema.options.filter((o) => {
      const k = iniKey(o.flag);
      return (
        !ROUTER_KEYS.includes(k) &&
        !PRESET_ONLY_KEYS.includes(k) &&
        k !== "model" && // written from model_path
        k !== "help"
      );
    });
  }, [schema]);

  const apply = async (next: RouterConfig) => {
    setRouter(next);
    setBusy(true);
    try {
      const rejected = await saveRouter(next);
      setErrs(rejected);
      // The preset is what we just wrote: hand it to the running router
      // instead of making the user restart the server for an alias edit.
      if (rejected.length === 0 && serverPort != null) {
        await api.reloadRouter(serverPort).catch(() => {});
      }
    } catch (e) {
      console.error(e);
      setErrs([]);
    } finally {
      setBusy(false);
    }
  };

  const routedCount = router.models.filter((m) => m.routed).length;

  /// Reasoning is a per-model setting: what a model accepts is stated by
  /// its own chat template (cached HF metadata), so this offers a level
  /// list, a switch, or free text — whichever the model declares. Same
  /// component and same field label as the Server tab, on purpose.
  const effortRow = (file: LocalModel, entry: RouterModel) => {
    const { level, thinking, editable } = readReasoning(entry.overrides);
    return (
      <div style={{ marginBottom: 10 }}>
        <label>{t("server.reasoning")}
          <ReasoningControl
            meta={file.meta}
            level={level}
            thinking={thinking}
            locked={!editable}
            onLevel={(v) => patchModel(entry.alias, { overrides: writeKwarg(entry.overrides, "reasoning_effort", v.trim()) })}
            onThinking={(v) => patchModel(entry.alias, { overrides: writeKwarg(entry.overrides, "enable_thinking", v) })}
          />
        </label>
      </div>
    );
  };

  const patchModel = (alias: string, patch: Partial<RouterModel>) =>
    apply({ ...router, models: router.models.map((m) => (m.alias === alias ? { ...m, ...patch } : m)) });

  /// Ticking a model publishes it under its alias; unticking keeps the
  /// alias and the overrides so re-exposing restores them.
  const setRouted = (modelPath: string, routed: boolean) => {
    const known = router.models.find((m) => m.model_path === modelPath);
    if (known) {
      apply({ ...router, models: router.models.map((m) => (m.model_path === modelPath ? { ...m, routed } : m)) });
      return;
    }
    // Not seen yet (model downloaded before this config): create the entry.
    let alias = suggestAlias(modelPath);
    let n = 2;
    while (router.models.some((m) => m.alias === alias)) alias = `${suggestAlias(modelPath)}-${n++}`;
    const created: RouterModel = { alias, model_path: modelPath, routed, overrides: [], load_on_startup: false };
    apply({ ...router, models: [...router.models, created] });
  };

  /// Set or clear one override. `undefined` removes it — an empty value
  /// means *unset*, never a bare flag (a bool is a checkbox, so it is
  /// always either there or not).
  ///
  /// Removal matches the stored key **and** its ini form. Re-deriving the
  /// key to delete is how a removal silently does nothing: a pair lives
  /// under its own spelling, and when the two disagree the filter drops
  /// nothing and the row stays as if untouched.
  const setPair = (pairs: [string, string][], key: string, value: string | undefined): [string, string][] => {
    const k = iniKey(key);
    const rest = pairs.filter(([pk]) => pk !== key && pk !== k);
    return value === undefined || value === "" ? rest : [...rest, [k, value]];
  };

  /// Which list the catalogue modal is editing: the `[*]` defaults, or one
  /// alias. One modal at a time, same behaviour for both.
  type Scope = "*" | string;
  const [scope, setScope] = useState<Scope | null>(null);

  const scopedPairs: [string, string][] | null =
    scope === null
      ? null
      : scope === "*"
        ? router.global
        : router.models.find((m) => m.alias === scope)?.overrides ?? [];

  /// Set or clear one entry of a scoped list, then persist it. `undefined`
  /// removes it — an empty value means *unset*, never a bare flag (a bool
  /// is a checkbox, so it is always either there or not).
  const writeScoped = (at: Scope, pairs: [string, string][], key: string, value: string | undefined) => {
    const next = setPair(pairs, key, value);
    if (at === "*") apply({ ...router, global: next });
    else patchModel(at, { overrides: next });
  };

  return (
    <section className="card">
      <div className="row">
        <h3>{t("router.title")}</h3>
        <span className="spacer" />
        {routedCount > 0 && <span className="muted small">{t("router.mode", { n: routedCount })}</span>}
      </div>

      {errs.length > 0 && (
        <div className="alert error">
          <ul>
            {errs.slice(0, 8).map((e, i) => (
              <li key={i}>
                {e.scope === "*" ? t("router.scopeGlobal") : t("router.scopeModel", { alias: e.scope })}
                {" — "}
                <span className="mono">{e.key}</span>
                {" "}
                {t(`router.err.${e.reason}`)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* --- global [*] section -------------------------------------- */}
      <details open={!routedCount}>
        <summary>{t("router.globals")}</summary>
        <p className="muted small">{t("router.globalsHelp")}</p>
        <div className="row">
          <span className="muted small">{t("server.paramsCount", { n: router.global.length })}</span>
          <span className="spacer" />
          <AddParamButton onClick={() => setScope("*")} disabled={!schema} />
        </div>
        <DefinedParams
          entries={router.global}
          options={options}
          onSet={(k, v) => writeScoped("*", router.global, k, v)}
        />
      </details>

      {/* --- exposure: every downloaded model, ticked to publish ------- */}
      <div className="row">
        <h3>{t("router.models", { n: routedCount })}</h3>
        <span className="spacer" />
        {busy && <span className="muted small">{t("router.saving")}</span>}
      </div>
      <p className="muted small">{t("router.modelsHelp")}</p>

      {local.length === 0 && <p className="muted small">{t("router.noLocal")}</p>}

      {local.map((file) => {
        const entry = router.models.find((m) => m.model_path === file.file);
        const on = entry?.routed ?? false;
        const base = file.file.split(/[\\/]/).pop();
        return (
          <div key={file.file} className={`router-model${on ? " on" : ""}`}>
            <div className="row">
              {/* The checkbox is standalone: the model name must NOT be inside
                  a <label> wrapping it, or clicking the name toggles the
                  exposure (and clicking the alias field to edit it would too).
                  Only the box itself toggles; it carries an aria-label since
                  it no longer has a textual label. */}
              <input
                type="checkbox"
                checked={on}
                disabled={busy}
                aria-label={t("router.exposeAria", { name: entry?.alias ?? base })}
                onChange={(e) => setRouted(file.file, e.target.checked)}
              />
              {on && entry ? (
                <>
                  <DeferredInput
                    className="mono alias"
                    value={entry.alias}
                    title={t("router.aliasTitle")}
                    onCommit={(v) => {
                      const clean = sanitizeAlias(v) || entry.alias;
                      if (clean !== entry.alias) patchModel(entry.alias, { alias: clean });
                    }}
                  />
                  <span className="muted small mono ellipsis" title={file.file}>
                    {base}
                  </span>
                </>
              ) : (
                <span className="mono">{base}</span>
              )}
              <span className="spacer" />
              {on && entry && (
                <>
                  <label className="row small">
                    <input
                      type="checkbox"
                      checked={entry.load_on_startup}
                      onChange={(e) => patchModel(entry.alias, { load_on_startup: e.target.checked })}
                    />
                    {t("router.loadOnStartup")}
                  </label>
                  {editing === entry.alias ? (
                    <button className="btnic" onClick={() => setEditing(null)}><Icon name="check" size={14} />{t("router.done")}</button>
                  ) : (
                    <button className="btnic" onClick={() => setEditing(entry.alias)}>
                      <Icon name="sliders" size={14} />
                      {t("router.params", { n: entry.overrides.length })}
                    </button>
                  )}
                </>
              )}
            </div>
            {on && entry && editing === entry.alias && (
              <>
                {effortRow(file, entry)}
                <div className="row">
                  <span className="muted small">{t("server.paramsCount", { n: entry.overrides.length })}</span>
                  <span className="spacer" />
                  <AddParamButton onClick={() => setScope(entry.alias)} disabled={!schema} />
                </div>
                <DefinedParams
                  entries={entry.overrides}
                  options={options}
                  onSet={(k, v) => writeScoped(entry.alias, entry.overrides, k, v)}
                />
              </>
            )}
          </div>
        );
      })}

      <ParamModal
        open={scope !== null}
        title={scope === "*" ? t("router.globals") : t("router.paramsOf", { alias: scope ?? "" })}
        onClose={() => setScope(null)}
      >
        {schema && scopedPairs ? (
          <SchemaBrowser
            options={options}
            schema={schema}
            getValue={(flag) => scopedPairs.find(([k]) => k === iniKey(flag))?.[1]}
            onSet={(flag, v) => scope && writeScoped(scope, scopedPairs, flag, v)}
          />
        ) : (
          <p className="muted small">{t("server.noSchema")}</p>
        )}
      </ParamModal>
    </section>
  );
}
