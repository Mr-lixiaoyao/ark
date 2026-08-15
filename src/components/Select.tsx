import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon } from "./Chevron";

export interface SelectOption {
  value: string;
  label: ReactNode;
}

interface Props {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  /** 弹出方向：down（默认）/ up（面板贴底时用） */
  placement?: "down" | "up";
}

function ChevronDown() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/** 自定义下拉：替代原生 <select>，弹层完全跟随设计系统 */
export function Select({ value, options, onChange, disabled, placeholder, className, placement = "down" }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  const current = options.find((o) => o.value === value);

  return (
    <div className={`select ${className ?? ""}`} ref={ref}>
      <button
        type="button"
        className="select-btn"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="select-value">{current ? current.label : (placeholder ?? "请选择")}</span>
        <span className={`select-chevron ${open ? "open" : ""}`}>
          <ChevronDown />
        </span>
      </button>
      {open && (
        <div className={`select-popup ${placement === "up" ? "up" : ""}`}>
          {options.length === 0 ? (
            <div className="select-empty">暂无选项</div>
          ) : (
            options.map((o) => (
              <div
                key={o.value}
                className={`select-option ${o.value === value ? "active" : ""}`}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
              >
                <span className="select-check">{o.value === value ? <CheckIcon /> : null}</span>
                <span className="select-option-label">{o.label}</span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
