import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { HelpOption, HelpSchema } from "../lib/api";
import { aliasHint, paramName } from "../lib/paramHelp";
import ParamValueEditor from "./ParamValueEditor";

interface Props {
  options: HelpOption[];
  /// `undefined` = the parameter is not set.
  getValue: (flag: string) => string | undefined;
  onSet: (flag: string, value: string | undefined) => void;
  /// Can this surface write a switch off? Forwarded to the value editor;
  /// the command line needs a negative long form to do it.
  canTurnOff?: (o: HelpOption) => boolean;
  /// `--help` re-read, for when the installed backend changed.
  onReparse?: () => void;
  parsing?: boolean;
  schema: HelpSchema | null;
}

/// Every parameter the installed backend accepts, with what it does and a
/// value editor. The search spans **all** sections on purpose: the point of
/// this panel is finding a flag whose name you do not know, and a search
/// confined to the section you happen to have open cannot do that. Sections
/// are extra filters on top, all on by default.
export default function SchemaBrowser({ options, getValue, onSet, canTurnOff, onReparse, parsing, schema }: Props) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [sections, setSections] = useState<string[] | null>(null);

  const all = useMemo(() => Array.from(new Set(options.map((o) => o.section))), [options]);
  const active = sections ?? all;

  const toggleSection = (s: string) => {
    const base = sections ?? all;
    setSections(base.includes(s) ? base.filter((x) => x !== s) : [...base, s]);
  };

  /// "All" is a toggle, not a reset: clicking it while every section is
  /// active clears them all, so the list narrows to nothing and the
  /// sections become a starting point rather than a mandatory filter.
  const toggleAll = () => setSections(active.length === all.length ? [] : null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return options.filter((o) => {
      if (!active.includes(o.section)) return false;
      if (!q) return true;
      // The value list is no longer displayed next to the flag, so the
      // search is where finding it still works (`draft-simple`).
      return (
        o.flag.toLowerCase().includes(q) ||
        (o.value_name ?? "").toLowerCase().includes(q) ||
        o.description.toLowerCase().includes(q) ||
        o.aliases.some((a) => a.toLowerCase().includes(q))
      );
    });
  }, [options, active, search]);

  return (
    <>
      <div className="row">
        <input
          className="grow"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("router.searchParam")}
        />
        <span className="muted small">{t("router.paramCount", { n: filtered.length })}</span>
      </div>
      {all.length > 1 && (
        <div className="tabs small wrap" style={{ marginTop: 6 }}>
          <button className={active.length === all.length ? "active" : ""} onClick={toggleAll}>
            {t("router.allSections")}
          </button>
          {all.map((s) => (
            <button key={s} className={active.includes(s) ? "active" : ""} onClick={() => toggleSection(s)}>
              {s}
            </button>
          ))}
        </div>
      )}
      <div className="modal-list">
        <table className="tbl">
          <thead>
            <tr>
              <th>{t("router.colParam")}</th>
              <th>{t("router.colValue")}</th>
              <th>{t("router.colDesc")}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={3} className="muted small">{t("router.noParamMatch")}</td>
              </tr>
            )}
            {filtered.map((o) => {
              const value = getValue(o.flag);
              const isSet = value !== undefined;
              const aliases = aliasHint(o);
              return (
                <tr key={o.flag} className={isSet ? "modified" : ""}>
                  <td className="mono">
                    {paramName(o)}
                    {aliases && <span className="muted">{aliases}</span>}
                    {isSet && <span className="badge ok">{t("router.alreadySet")}</span>}
                  </td>
                  <td>
                    <ParamValueEditor
                      option={o}
                      value={value}
                      onChange={(v) => onSet(o.flag, v)}
                      canTurnOff={canTurnOff?.(o)}
                    />
                  </td>
                  <td className="muted small">{o.description}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filtered.length > 300 && <p className="muted small">{t("server.limited")}</p>}
      </div>
      {(onReparse || schema) && (
        <div className="row" style={{ marginTop: 8 }}>
          {onReparse && (
            <button onClick={onReparse} disabled={parsing}>
              {parsing ? t("server.parsing") : t("server.reparse")}
            </button>
          )}
          {schema && (
            <details className="grow">
              <summary className="muted small">{t("server.rawHelp", { n: schema.raw.split("\n").length })}</summary>
              <pre className="log">{schema.raw.slice(0, 20000)}</pre>
            </details>
          )}
        </div>
      )}
    </>
  );
}
