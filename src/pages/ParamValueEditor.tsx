import { useTranslation } from "react-i18next";
import type { HelpOption } from "../lib/api";
import { boolDefault, boolOn, enumValues, kindOf } from "../lib/paramHelp";
import DeferredInput from "./DeferredInput";

interface Props {
  /// `null` when the flag is not in the schema (it predates the current
  /// `--help`, or the backend changed): fall back to free text rather than
  /// refusing to edit a value the user already has.
  option: HelpOption | null;
  /// `undefined` = not set. This is the only representation of "absent",
  /// which is why an empty text/number field means *removed*, not *bare*.
  /// A boolean is the exception: `"true"` / `"false"` name its two states,
  /// and `undefined` leaves it at whatever `--help` says the default is.
  value: string | undefined;
  onChange: (v: string | undefined) => void;
  /// Can this surface write the **off** state of a switch that is on by
  /// default? The command line only through the negative long form
  /// (`--no-jinja`), the preset always (`jinja = false`). Defaults to true.
  canTurnOff?: boolean;
}

/// The control for one `--help` option, whatever its type.
///
/// **Empty means unset, never bare.** A flag whose `--help` expects a value
/// cannot be passed without one, so an empty field removes the parameter —
/// that is how the user cancels an addition.
///
/// **A boolean is a switch, so its box shows the effective state**, default
/// included: `--jinja` is ticked before anyone writes anything. Moving it
/// away from the default is what writes an entry (`--no-jinja`, or
/// `jinja = false`), and putting it back removes the entry — the same
/// "empty means unset" rule, one level up. When `--help` states no default
/// the three states are spelled out instead of guessed: a two-state box
/// would claim a state the flag may not have (`--escape`).
export default function ParamValueEditor({ option, value, onChange, canTurnOff }: Props) {
  const { t } = useTranslation();
  const kind = kindOf(option);

  if (kind === "bool") {
    const def = boolDefault(option);

    if (def === null) {
      return (
        <select
          value={value === undefined ? "" : boolOn(value) ? "true" : "false"}
          onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
        >
          <option value="">{t("router.boolDefault")}</option>
          <option value="true">{t("router.boolOn")}</option>
          {/* No negative form here: "off" would be a lie the command line
              cannot write. It stays reachable as "default". */}
          {canTurnOff !== false && <option value="false">{t("router.boolOff")}</option>}
        </select>
      );
    }

    const on = value === undefined ? def : boolOn(value);
    // On by default and no `--no-…` form: `--ui` is the one such flag, and
    // unticking it would leave nothing to write on the command line.
    const locked = def && canTurnOff === false;
    return (
      <label className="row" style={{ margin: 0 }}>
        <input
          type="checkbox"
          checked={on}
          disabled={locked}
          title={locked ? t("router.boolLocked") : undefined}
          onChange={(e) =>
            onChange(e.target.checked === def ? undefined : e.target.checked ? "true" : "false")
          }
        />
        <span className="muted small">{t("router.drapeau")}</span>
      </label>
    );
  }

  if (kind === "enum" && option) {
    const vals = enumValues(option);
    return (
      <select
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value === "" ? undefined : e.target.value)}
      >
        {/* Not "the model's default": picking this *removes* the
            parameter, so the server applies whatever it does by default. */}
        <option value="">{t("router.unset")}</option>
        {vals.map((v) => (
          <option key={v} value={v}>{v}</option>
        ))}
      </select>
    );
  }

  const numeric = kind === "int" || kind === "float";
  return (
    <DeferredInput
      type={numeric ? "number" : "text"}
      step={kind === "float" ? "0.01" : undefined}
      placeholder={option?.default ?? t("server.defaultValue")}
      value={value ?? ""}
      onCommit={(v) => onChange(v.trim() === "" ? undefined : v)}
    />
  );
}
