import { memo, useEffect, useRef, useState } from "react";
import { searchFiles, type TreeNode } from "../api";
import { useT } from "../i18n";

interface Props {
  /** 当前项目路径（搜索范围）；无项目时搜索框禁用 */
  projectPath: string | null;
  /** 当前项目名：搜索框未输入时显示（需求） */
  projectName: string | null;
  /** 侧栏展开状态（右上角折叠按钮用） */
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  canBack: boolean;
  canFwd: boolean;
  onBack: () => void;
  onFwd: () => void;
  /** 选中搜索结果：在主编辑区打开文件 */
  onOpenFile: (node: TreeNode) => void;
  panelOpen: boolean;
  onTogglePanel: () => void;
}

/** VS Code 式顶部标题栏：前进/后退 + 居中文件搜索框 + 右上角侧栏/面板开关 */
export const TitleBar = memo(function TitleBar(p: Props) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<TreeNode[]>([]);
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef(0);
  const seqRef = useRef(0);

  // 防抖搜索当前项目文件
  useEffect(() => {
    window.clearTimeout(timerRef.current);
    if (!p.projectPath || !query.trim()) {
      setResults([]);
      return;
    }
    timerRef.current = window.setTimeout(() => {
      const seq = ++seqRef.current;
      void (async () => {
        try {
          const r = await searchFiles(p.projectPath!, query.trim(), 12);
          if (seqRef.current === seq) setResults(r.filter((n) => n.kind === "file"));
        } catch {
          /* 搜索失败静默 */
        }
      })();
    }, 150);
    return () => window.clearTimeout(timerRef.current);
  }, [query, p.projectPath]);

  // ⌘P 聚焦搜索
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "p") {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const pick = (node: TreeNode) => {
    p.onOpenFile(node);
    setQuery("");
    setResults([]);
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div className="title-bar" data-tauri-drag-region>
      <div className="tb-side left" data-tauri-drag-region>
        <div className="tb-nav" data-tauri-drag-region>
          <button className="tb-btn" disabled={!p.canBack} onClick={p.onBack} title={t("tb.back")}>
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M10 3.5 5.5 8 10 12.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <button className="tb-btn" disabled={!p.canFwd} onClick={p.onFwd} title={t("tb.forward")}>
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </div>
      <div className="tb-center" data-tauri-drag-region>
        <div className="tb-search-wrap">
          <input
            ref={inputRef}
            className="tb-search"
            // 未输入时默认显示当前项目名（需求）；无项目时提示
            placeholder={p.projectPath ? (p.projectName ?? t("tb.searchPlaceholder")) : t("tb.searchNoProject")}
            disabled={!p.projectPath}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setOpen(false);
                setQuery("");
                inputRef.current?.blur();
              } else if (e.key === "Enter" && results.length > 0) {
                pick(results[0]);
              }
            }}
          />
          {open && query.trim() && p.projectPath && (
            <div className="tb-search-popup">
              {results.length === 0 ? (
                <div className="tb-search-empty">{t("tb.noResults")}</div>
              ) : (
                results.map((n) => (
                  <button
                    key={n.path}
                    className="tb-search-item"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(n);
                    }}
                  >
                    <span className="tb-search-name">{n.name}</span>
                    <span className="tb-search-dir">{n.path.slice(0, n.path.length - n.name.length - 1)}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      </div>
      <div className="tb-side right" data-tauri-drag-region>
        <button
          className={`tb-btn ${p.sidebarOpen ? "on" : ""}`}
          onClick={p.onToggleSidebar}
          title={t("tb.toggleSidebar")}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
            <path d="M5.25 2.75v10.5" stroke="currentColor" strokeWidth="1.1" />
            <rect x="2.6" y="10.1" width="1.7" height="2.3" rx="0.45" fill="currentColor" opacity={p.sidebarOpen ? 0.55 : 0.15} />
          </svg>
        </button>
        <button
          className={`tb-btn ${p.panelOpen ? "on" : ""}`}
          onClick={p.onTogglePanel}
          title={t("tb.togglePanel")}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
            <path d="M1.75 9.25h12.5" stroke="currentColor" strokeWidth="1.1" />
            <rect x="2.6" y="10.1" width="10.8" height="2.3" rx="0.8" fill="currentColor" opacity={p.panelOpen ? 0.55 : 0.15} />
          </svg>
        </button>
      </div>
    </div>
  );
});
