import { useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import { isImeConfirm } from "../ime-confirm";

export interface CommandItem {
  id: string;
  /** 显示标题（含快捷键提示时用 Unicode 图标/文字） */
  title: string;
  /** 当前是否可用（如未选项目时禁用某命令） */
  enabled?: boolean;
  run: () => void;
}

interface Props {
  open: boolean;
  commands: CommandItem[];
  onClose: () => void;
}

/** 简单分词匹配：所有空格分隔的词都命中（子串，不区分大小写）才保留 */
function fuzzyMatch(query: string, title: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return q.split(/\s+/).every((w) => title.toLowerCase().includes(w));
}

/** VS Code 式命令面板：顶部居中列表，模糊过滤 + ↑↓ 导航 + Enter 执行 */
export function CommandPalette({ open, commands, onClose }: Props) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(
    () => commands.filter((c) => c.enabled !== false && fuzzyMatch(query, c.title)),
    [commands, query],
  );

  // 打开时清空查询、聚焦输入、重置选中
  useEffect(() => {
    if (open) {
      setQuery("");
      setSelected(0);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  // 选中项滚入视野（列表高度有限，item 不等高）
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(".cp-item.selected");
    el?.scrollIntoView({ block: "nearest" });
  }, [selected, filtered.length]);

  if (!open) return null;

  // 键盘回车执行高亮项，鼠标点击必须执行被点的那一项——以前两者共用
  // runSelected（读 filtered[selected]），点击时虽然 onMouseEnter 已经把高亮挪过去，
  // 但只要指针从未进入该行（键盘滚动后直接点、或触摸板点击），执行的就是别的命令
  const run = (cmd: CommandItem | undefined) => {
    if (!cmd) return;
    onClose();
    cmd.run();
  };

  return (
    <div
      className="cp-layer"
      role="dialog"
      aria-modal="true"
      aria-label={t("cmd.palette")}
      onKeyDown={(e) => {
        // 输入法确认候选的那下回车不当「执行选中命令」用（同 ⌘⇧F 搜索面板的处理）
        if (isImeConfirm(e)) return;
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          setSelected((s) => Math.min(s + 1, filtered.length - 1));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setSelected((s) => Math.max(s - 1, 0));
        } else if (e.key === "Enter") {
          e.preventDefault();
          run(filtered[selected]);
        }
      }}
    >
      <div className="cp-mask" onClick={onClose} />
      <div className="cp-box">
        <div className="cp-input-row">
          <span className="cp-prompt">&gt;</span>
          <input
            ref={inputRef}
            className="cp-input"
            value={query}
            placeholder={t("cmd.placeholder")}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelected(0);
            }}
          />
        </div>
        <div className="cp-list" ref={listRef}>
          {filtered.length === 0 ? (
            <div className="cp-empty">{t("cmd.noMatches")}</div>
          ) : (
            filtered.map((cmd, i) => (
              <button
                key={cmd.id}
                type="button"
                className={`cp-item ${i === selected ? "selected" : ""}`}
                onMouseEnter={() => setSelected(i)}
                onClick={() => run(cmd)}
              >
                <span className="cp-item-icon">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />
                  </svg>
                </span>
                <span className="cp-item-title">{cmd.title}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}