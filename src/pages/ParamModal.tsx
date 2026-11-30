import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}

/// Minimal modal shell. There is no dialog primitive in this app yet, so:
/// focus moves in on open, Escape closes, a click outside closes.
///
/// **Escape from a field does not close it.** `DeferredInput` already uses
/// Escape to abandon the edit in progress; letting the same key also close
/// the modal would turn "cancel this value" into "cancel this value and
/// throw away everything else". So the key is only honoured outside the
/// form controls.
export default function ParamModal({ open, title, onClose, children, footer }: Props) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);

  // Focus ONLY when the modal opens. Sharing this effect with the key
  // listener (and its `onClose` dep) stole the focus on every parent render:
  // both callers pass an inline lambda, so any re-render — the App-level
  // `useStats` poll included — re-ran the effect and refocused the first
  // control (the search field) while the user was typing a value.
  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>("input, select")?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("input, select, textarea")) return;
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={ref}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h3>{title}</h3>
          <button onClick={onClose} title={t("router.modalClose")}>×</button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
