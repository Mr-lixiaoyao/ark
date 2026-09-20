import { useEffect, useRef, useState, type ReactNode } from "react";
import { useT } from "../i18n";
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
  /** 弹出方向：auto（默认，按可用空间自动上翻）/ down / up */
  placement?: "auto" | "down" | "up";
}

/** 单个选项的估算高度：12px 字号 + 上下各 6px 内边距（对齐 .select-option） */
const OPTION_HEIGHT = 28;
/** 弹层自身的上下内边距与边框（对齐 .select-popup 的 padding/border） */
const POPUP_CHROME = 10;
/** 弹层最大高度（对齐 .select-popup 的 max-height） */
const POPUP_MAX_HEIGHT = 224;
/** 弹层与触发按钮的间距（对齐 .select-popup 的 top/bottom: calc(100% + 4px)） */
const POPUP_GAP = 4;

/**
 * 决定弹层朝上还是朝下展开（纯函数，便于单测）。
 * 优先朝下；下方装不下而上方装得下就上翻；两边都装不下时选空间更大的一侧。
 */
export function pickDirection(
  trigger: { top: number; bottom: number },
  clip: { top: number; bottom: number },
  optionCount: number,
): "down" | "up" {
  const need = Math.min(POPUP_MAX_HEIGHT, optionCount * OPTION_HEIGHT) + POPUP_CHROME;
  const below = clip.bottom - trigger.bottom - POPUP_GAP;
  const above = trigger.top - clip.top - POPUP_GAP;
  if (below >= need) return "down";
  if (above >= need) return "up";
  return below >= above ? "down" : "up";
}

/**
 * 取最近的「裁剪祖先」可视范围（视口坐标）。
 * 弹层绝对定位在触发按钮旁，会被 overflow 非 visible 的祖先裁掉——设置弹窗的
 * modal-body 就是这种情况。只按视口算空间，会认为「下面还很长」，于是贴底的下拉
 * 展开后下半截被容器裁掉、列表看着残缺。找不到裁剪祖先时退回视口。
 */
function clipBounds(from: Element): { top: number; bottom: number } {
  for (let node = from.parentElement; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (/(auto|scroll|hidden|clip)/.test(`${style.overflowY} ${style.overflowX}`)) {
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    }
    if (style.position === "fixed") break;
  }
  return { top: 0, bottom: window.innerHeight };
}

function ChevronDown() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/** 自定义下拉：替代原生 <select>，弹层完全跟随设计系统 */
export function Select({ value, options, onChange, disabled, placeholder, className, placement = "auto" }: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [direction, setDirection] = useState<"down" | "up">("down");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  // 展开时按可用空间定方向；容器滚动/窗口缩放后重算，避免弹层一直被裁着不动
  useEffect(() => {
    if (!open) return;
    const update = () => {
      if (placement !== "auto") {
        setDirection(placement);
        return;
      }
      const el = ref.current;
      if (!el) return;
      setDirection(pickDirection(el.getBoundingClientRect(), clipBounds(el), options.length));
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, placement, options.length]);

  const current = options.find((o) => o.value === value);
  const currentLabel = typeof current?.label === "string" ? current.label : undefined;

  return (
    <div className={`select ${className ?? ""}`} ref={ref}>
      <button
        type="button"
        className="select-btn"
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      >
        {/* 长值（模型 ID、分支名）会被 ellipsis 截断，挂 title 便于看全 */}
        <span className="select-value" title={currentLabel}>
          {current ? current.label : (placeholder ?? t("select.placeholder"))}
        </span>
        <span className={`select-chevron ${open ? "open" : ""}`}>
          <ChevronDown />
        </span>
      </button>
      {open && (
        <div className={`select-popup ${direction === "up" ? "up" : ""}`}>
          {options.length === 0 ? (
            <div className="select-empty">{t("select.empty")}</div>
          ) : (
            options.map((o) => (
              <div
                key={o.value}
                className={`select-option ${o.value === value ? "active" : ""}`}
                title={typeof o.label === "string" ? o.label : undefined}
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
