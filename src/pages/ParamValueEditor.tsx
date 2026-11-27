import { useTranslation } from "react-i18next";
import type { HelpOption } from "../lib/api";
import { enumValues, kindOf } from "../lib/paramHelp";
import DeferredInput from "./DeferredInput";

interface Props {
  /// `null` when the flag is not in the schema (it predates the current
  /// `--help`, or the backend changed): fall back to free text rather than
  /// refusing to edit a value the user already has.
  option: HelpOption | null;
  /// `undefined` = not set. This is the only representation of "absent",
  /// which is why an empty text/number field means *removed*, not *bare*.
  value: string | undefined;
  onChange: (v: string | undefined) => void;
}

/// The control for one `--help` option, whatever its type.
///
/// **Empty means unset, never bare.** A flag whose `--help` expects a value
/// cannot be passed without one, so an empty field removes the parameter —
/// that is how the user cancels an addition. The bare-flag case (`jinja`,
/// `--metrics`) has its own representation: a boolean is a checkbox, always
/// either present or absent, never empty.
export default function ParamValueEditor({ option, value, onChange }: Props) {
  const { t } = useTranslation();
  const kind = kindOf(option);

  if (kind === "bool") {
    return (
      <label className="row" style={{ margin: 0 }}>
        <input
          type="checkbox"
          checked={value !== undefined}
          onChange={(e) => onChange(e.target.checked ? "true" : undefined)}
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
