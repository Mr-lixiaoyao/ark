import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useT } from "../i18n";

export type ToastKind = "info" | "success" | "warning" | "error";

export interface ToastMessage {
  id: number;
  message: string;
  kind: ToastKind;
  duration: number;
}

const ToastIcon = ({ kind }: { kind: ToastKind }) => {
  if (kind === "success") return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m4.5 10.3 3.3 3.2 7.7-7.4" /></svg>;
  if (kind === "warning") return <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.1 17 16H3L10 3.1Z" /><path d="M10 7.3v4.3M10 14.1h.01" /></svg>;
  if (kind === "error") return <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" /><path d="m7.5 7.5 5 5m0-5-5 5" /></svg>;
  return <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" /><path d="M10 9v4M10 6.5h.01" /></svg>;
};

export function Toast({ toast, onClose }: { toast: ToastMessage | null; onClose: () => void }) {
  const t = useT();
  const [paused, setPaused] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(false);
  const messageRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    setExpanded(false);
    const frame = window.requestAnimationFrame(() => {
      const el = messageRef.current;
      const hasMoreThanTwoExplicitLines = (toast?.message.split("\n").length ?? 0) > 2;
      const isClearlyLong = (toast?.message.length ?? 0) > 110;
      setOverflowing((!!el && el.scrollHeight > el.clientHeight + 1) || hasMoreThanTwoExplicitLines || isClearlyLong);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [toast?.id]);

  useEffect(() => {
    if (!toast || paused) return;
    const timer = window.setTimeout(onClose, toast.duration);
    return () => window.clearTimeout(timer);
  }, [toast, paused, onClose]);

  if (!toast) return null;
  return (
    <div
      className={`toast toast-${toast.kind}`}
      role={toast.kind === "error" ? "alert" : "status"}
      aria-live={toast.kind === "error" ? "assertive" : "polite"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <span className="toast-icon"><ToastIcon kind={toast.kind} /></span>
      <span className="toast-content">
        <span ref={messageRef} className={`toast-message ${expanded ? "expanded" : ""}`}>{toast.message}</span>
        {overflowing && (
          <button type="button" className="toast-expand" onClick={() => setExpanded((value) => !value)}>
            {t(expanded ? "toast.collapse" : "toast.expand")}
          </button>
        )}
      </span>
      <button type="button" className="toast-close" aria-label={t("toast.close")} title={t("toast.close")} onClick={onClose}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m6 6 8 8m0-8-8 8" /></svg>
      </button>
      {!paused && <span className="toast-progress" style={{ animationDuration: `${toast.duration}ms` }} />}
    </div>
  );
}
