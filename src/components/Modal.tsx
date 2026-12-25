import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { useT } from "../i18n";
import { isImeConfirm } from "../ime-confirm";

interface Props {
  title: string;
  className: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
}

const focusable = 'button:enabled:not([tabindex="-1"]), input:enabled, select:enabled, textarea:enabled, [tabindex="0"]:not(:disabled)';

export function Modal({ title, className, children, onClose, busy }: Props) {
  const t = useT();
  const titleId = useId();
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const previous = document.activeElement;
    const dialog = ref.current!;
    const first = dialog.querySelector<HTMLElement>("[data-initial-focus]") ?? dialog.querySelector<HTMLElement>(focusable);
    (first ?? dialog).focus();
    return () => {
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  return (
    <div className="modal-mask" onClick={(e) => {
      if (!busy && e.target === e.currentTarget) onClose();
    }}>
      <div
        ref={ref}
        className={`modal ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={busy}
        tabIndex={-1}
        onClickCapture={(e) => {
          // WebKit 鼠标点按钮后焦点可能退回 body，下一次 Esc / Tab 就收不到了。
          if (document.activeElement === document.body && e.target instanceof Element) {
            const button = e.target.closest<HTMLElement>('button:enabled:not([tabindex="-1"])');
            (button ?? e.currentTarget).focus({ preventScroll: true });
          }
        }}
        onKeyDown={(e) => {
          // 下拉框和输入法先处理 Escape，避免关掉整张表单。
          e.stopPropagation();
          if (e.defaultPrevented || isImeConfirm(e)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            if (!busy) onClose();
          }
          if (e.key !== "Tab") return;
          const items = e.currentTarget.querySelectorAll<HTMLElement>(focusable);
          const first = items[0];
          const last = items[items.length - 1];
          if (!first || document.activeElement === e.currentTarget || document.activeElement === (e.shiftKey ? first : last)) {
            e.preventDefault();
            ((e.shiftKey ? last : first) ?? e.currentTarget).focus();
          }
        }}
      >
        <div className="modal-header">
          <span id={titleId} className="modal-title">{title}</span>
          <button type="button" className="icon-btn" disabled={busy} title={t("common.close")} aria-label={t("common.close")} onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
