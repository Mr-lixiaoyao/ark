import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
  const [maxHeight, setMaxHeight] = useState(POPUP_MAX_HEIGHT);
  // 键盘高亮项：打开时对准当前值，↑/↓ 移动，回车选中。鼠标走 hover 不变
  const [activeIndex, setActiveIndex] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  // 展开时按可用空间定方向；容器滚动/窗口缩放后重算，避免弹层一直被裁着不动
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const el = ref.current;
      if (!el) return;
      const trigger = el.getBoundingClientRect();
      const clip = clipBounds(el);
      const side = placement === "auto" ? pickDirection(trigger, clip, options.length) : placement;
      setDirection(side);
      // 两侧都容不下整份列表时，让列表内部滚动，避免首尾选项被裁掉。
      const space = side === "up" ? trigger.top - clip.top : clip.bottom - trigger.bottom;
      setMaxHeight(Math.max(0, Math.min(POPUP_MAX_HEIGHT, Math.floor(space) - POPUP_GAP)));
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, placement, options.length]);

  useLayoutEffect(() => {
    if (!open) return;
    const item = ref.current?.querySelector<HTMLElement>(".keyboard-active");
    const list = item?.parentElement;
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
    }
  }, [open, activeIndex, maxHeight]);

  const current = options.find((o) => o.value === value);
  const currentLabel = typeof current?.label === "string" ? current.label : undefined;

  const openWith = (index: number) => {
    setActiveIndex(Math.max(0, Math.min(options.length - 1, index)));
    setOpen(true);
  };
  const commit = (index: number) => {
    const option = options[index];
    setOpen(false);
    if (option) onChange(option.value);
  };
  // 键盘操作挂在外层（失焦前事件都会冒泡到这里）：按钮本身是唯一可聚焦元素，
  // 弹层里的选项是 div，焦点不转移，所以 ↑↓/回车必须在按钮上处理
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;
    const currentIndex = Math.max(0, options.findIndex((o) => o.value === value));
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openWith(currentIndex);
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => Math.min(options.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => Math.max(0, i - 1));
    } else if (e.key === "Home") {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === "End") {
      e.preventDefault();
      setActiveIndex(options.length - 1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      commit(activeIndex);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className={`select ${className ?? ""}`} ref={ref} onKeyDown={onKeyDown}>
      <button
        type="button"
        className="select-btn"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => (open ? setOpen(false) : openWith(Math.max(0, options.findIndex((o) => o.value === value))))}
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
        <div
          className={`select-popup ${direction === "up" ? "up" : ""}`}
          style={{ maxHeight }}
          id={listId}
          role="listbox"
          aria-label={currentLabel}
        >
          {options.length === 0 ? (
            <div className="select-empty">{t("select.empty")}</div>
          ) : (
            options.map((o, i) => (
              <div
                key={o.value}
                role="option"
                aria-selected={o.value === value}
                className={`select-option ${o.value === value ? "active" : ""} ${i === activeIndex ? "keyboard-active" : ""}`}
                title={typeof o.label === "string" ? o.label : undefined}
                onMouseEnter={() => setActiveIndex(i)}
                onClick={() => commit(i)}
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
