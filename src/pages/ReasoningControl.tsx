import { useTranslation } from "react-i18next";
import type { ModelMeta } from "../lib/api";
import DeferredInput from "./DeferredInput";

interface Props {
  /// What the model's own template says it can do. `null` = we know
  /// nothing about it, which is not the same as "nothing to set".
  meta: ModelMeta | null;
  level: string;
  thinking: boolean | null;
  onLevel: (v: string) => void;
  onThinking: (v: boolean | null) => void;
  disabled?: boolean;
  /// The value lives in a JSON blob the app refuses to rewrite.
  locked?: boolean;
}

/// Reasoning settings for one model, in the shape that model understands.
///
/// Both knobs are template features, not llama-server ones, and a template
/// carries one or both: Bonsai 2 27B takes a `reasoning_effort` level
/// (`xhigh` / `medium` / `low`) **and** the `enable_thinking` switch, 9B
/// takes only the switch. So we show what the model declares, and offer
/// free text only when we know nothing — never a list we cannot vouch for,
/// since the template raises on a value it does not know.
///
/// One line, prefixed, the level pushed right. The caller supplies the
/// field label (`server.reasoning`), so this never renders a `<label>`:
/// both call sites already are one.
export default function ReasoningControl({ meta, level, thinking, onLevel, onThinking, disabled, locked }: Props) {
  const { t } = useTranslation();
  const efforts = meta?.efforts ?? [];
  const canSwitch = meta?.reasoning ?? false;

  if (locked) {
    return <span className="muted small">{t("router.effortRawJson")}</span>;
  }

  const levelControl = efforts.length > 0 ? (
    <span className="rc-item level">
      <span className="sub">{t("server.effortTag")}</span>
      <select disabled={disabled} value={level} title={t("models.capEffortTitle")} onChange={(e) => onLevel(e.target.value)}>
        <option value="">{t("server.effortModelDefault")}</option>
        {efforts.map((e) => (
          <option key={e} value={e}>{e}</option>
        ))}
        {/* A value the template would reject: shown, not hidden. */}
        {!efforts.includes(level) && level !== "" && <option value={level}>{level}</option>}
      </select>
    </span>
  ) : meta ? (
    <span className="rc-item level">
      <span className="sub">{t("server.effortTag")}</span>
      <DeferredInput disabled={disabled} value={level} placeholder={t("router.effortFree")} onCommit={onLevel} />
    </span>
  ) : null;

  const switchControl = canSwitch ? (
    <span className="rc-item">
      <span className="sub">{t("server.reasoningTag")}</span>
      <select
        disabled={disabled}
        value={thinking == null ? "" : String(thinking)}
        title={t("models.capReasoningToggleTitle")}
        onChange={(e) => onThinking(e.target.value === "" ? null : e.target.value === "true")}
      >
        <option value="">{t("server.effortModelDefault")}</option>
        <option value="true">{t("server.reasoningOn")}</option>
        <option value="false">{t("server.reasoningOff")}</option>
      </select>
    </span>
  ) : null;

  return (
    <span className="rc">
      {switchControl}
      {levelControl}
      {!meta && <span className="muted small">{t("router.effortNoMeta")}</span>}
      {meta && efforts.length === 0 && !canSwitch && (
        <span className="muted small">{t("router.effortNoLevels")}</span>
      )}
    </span>
  );
}
