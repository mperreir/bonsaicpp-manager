import { useTranslation } from "react-i18next";
import type { HelpOption } from "../lib/api";
import { aliasHint, paramName } from "../lib/paramHelp";
import ParamValueEditor from "./ParamValueEditor";

/// The two lists key their entries differently: the Server tab stores
/// command-line **flags** (`--ctx-size`, dashes included, because the
/// backend pushes them verbatim), the Router tab stores **ini keys**
/// (`ctx-size`, the preset's own format). Accept both.
function findOption(options: HelpOption[], key: string): HelpOption | null {
  return options.find((o) => o.flag === key || o.flag.replace(/^-+/, "") === key) ?? null;
}

interface Props {
  /// `[ini key, value]` — the parameters explicitly set, in the order they
  /// were added (the generated preset sorts them itself, the display does
  /// not need to second-guess that).
  entries: [string, string][];
  options: HelpOption[];
  onSet: (key: string, value: string | undefined) => void;
}

/// The parameters that are actually set, with what `--help` says about
/// each and a button to remove it. Shared by the Server tab and the Router
/// tab so both look and behave the same; the full catalogue lives in the
/// modal, not here.
export default function DefinedParams({ entries, options, onSet }: Props) {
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
          const opt = findOption(options, key);
          return (
            <tr key={key}>
              <td className="mono">
                {paramName(opt) || key}
                {aliasHint(opt)}
              </td>
              <td>
                <ParamValueEditor option={opt} value={value} onChange={(v) => onSet(key, v)} />
              </td>
              <td className="muted small">
                {opt?.description || (opt === null && t("router.unknownParam", { key }))}
              </td>
              <td>
                <button onClick={() => onSet(key, undefined)}>{t("router.remove")}</button>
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
    <button onClick={onClick} disabled={disabled} title={t("router.addParamTitle")}>
      {t("router.addParam")}
    </button>
  );
}
