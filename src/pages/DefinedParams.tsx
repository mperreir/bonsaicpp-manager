import { useTranslation } from "react-i18next";
import type { HelpOption } from "../lib/api";
import { aliasHint, bareKey, isNegKey, kindOf, optionOfKey, paramName } from "../lib/paramHelp";
import ParamValueEditor from "./ParamValueEditor";
import { Icon } from "../lib/icons";

interface Props {
  /// `[ini key, value]` — the parameters explicitly set, in the order they
  /// were added (the generated preset sorts them itself, the display does
  /// not need to second-guess that).
  entries: [string, string][];
  options: HelpOption[];
  onSet: (key: string, value: string | undefined) => void;
  /// Forwarded to the editors: can this surface write a switch off?
  canTurnOff?: (o: HelpOption) => boolean;
}

/// The parameters that are actually set, with what `--help` says about
/// each and a button to remove it. Shared by the Server tab and the Router
/// tab so both look and behave the same; the full catalogue lives in the
/// modal, not here.
///
/// The two lists key their entries differently: the Server tab stores
/// command-line **flags** (`--ctx-size`, dashes included, because the
/// backend pushes them verbatim), the Router tab stores **ini keys**
/// (`ctx-size`, the preset's own format) — `optionOfKey` accepts both, and
/// any alias, because a switch that is off is stored under its *negative*
/// spelling (`--no-jinja`).
export default function DefinedParams({ entries, options, onSet, canTurnOff }: Props) {
  const { t } = useTranslation();

  if (entries.length === 0) {
    return <p className="muted small" style={{ margin: "6px 0 0" }}>{t("router.noParams")}</p>;
  }

  return (
    <table className="tbl">
      <thead>
        <tr>
          <th>{t("router.colParam")}</th>
          <th>{t("router.colValue")}</th>
          <th>{t("router.colDesc")}</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {entries.map(([key, value]) => {
          const opt = optionOfKey(options, key);
          // A switch that is off lives in the *key* (`--no-jinja`, always
          // bare), so the box must not read the empty value as "on".
          const negated = kindOf(opt) === "bool" && isNegKey(opt, key);
          const canonical = !opt || bareKey(key) === bareKey(opt.flag);
          return (
            <tr key={key}>
              <td className="mono">
                {canonical ? paramName(opt) || key : key}
                {aliasHint(opt)}
              </td>
              <td>
                <ParamValueEditor
                  option={opt}
                  value={negated ? "false" : value}
                  onChange={(v) => onSet(key, v)}
                  canTurnOff={opt ? canTurnOff?.(opt) : undefined}
                />
              </td>
              <td className="muted small">
                {opt?.description || (opt === null && t("router.unknownParam", { key }))}
              </td>
              <td>
                <button className="btnic" onClick={() => onSet(key, undefined)}><Icon name="x" size={13} />{t("router.remove")}</button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/// A button that opens the catalogue modal. Same label everywhere.
export function AddParamButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <button className="btnic" onClick={onClick} disabled={disabled} title={t("router.addParamTitle")}>
      <Icon name="plus" size={14} />
      {t("router.addParam")}
    </button>
  );
}
