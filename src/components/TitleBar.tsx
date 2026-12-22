import { memo, useEffect, useRef, useState } from "react";
import { grepFiles, searchFiles, type TreeNode } from "../api";
import { useT } from "../i18n";
import { isImeConfirm } from "../ime-confirm";
import { mergeQuickSearchResults, type QuickSearchResult } from "../quick-search";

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
  /** 内容命中：打开文件并定位到命中行 */
  onOpenFileAt: (path: string, line: number) => void;
  panelOpen: boolean;
  onTogglePanel: () => void;
  /** 右侧「远程文件」栏是否显示（它独立于左侧 view 与底部面板） */
  remoteOpen: boolean;
  onToggleRemote: () => void;
}

/** VS Code 式顶部标题栏：前进/后退 + 居中文件搜索框 + 右上角侧栏/面板开关 */
export const TitleBar = memo(function TitleBar(p: Props) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<QuickSearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(0);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef(0);
  const seqRef = useRef(0);

  // 防抖搜索当前项目文件
  useEffect(() => {
    window.clearTimeout(timerRef.current);
    if (!p.projectPath || !query.trim()) {
      seqRef.current += 1;
      setResults([]);
      setSelected(0);
      setSearching(false);
      return;
    }
    setSearching(true);
    const seq = ++seqRef.current;
    timerRef.current = window.setTimeout(() => {
      void (async () => {
        try {
          const trimmed = query.trim();
          const [files, matches] = await Promise.all([
            searchFiles(p.projectPath!, trimmed, 24, { scope: "quick-open", generation: seq }),
            grepFiles(p.projectPath!, trimmed, 80, {
              scope: "title-bar",
              generation: seq,
              // 顶部列表优先覆盖更多文件，避免一个高频文件占满所有结果。
              maxMatchesPerFile: 1,
              // 先搜完候选文件再排序/截断，不让并行遍历顺序决定哪些文件“搜不到”。
              complete: true,
            }),
          ]);
          if (seqRef.current === seq) {
            setResults(mergeQuickSearchResults(files, matches, 60));
            setSelected(0);
            setSearching(false);
          }
        } catch {
          if (seqRef.current === seq) {
            setResults([]);
            setSearching(false);
          }
        }
      })();
    }, 250);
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

  // 点搜索框以外的地方关闭结果弹层。以前只有 Escape 能关：输入内容后点别处，
  // 弹层会一直盖在编辑器上（它比 td 输入框宽），看起来像界面卡住了
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);

  const pick = (result: QuickSearchResult) => {
    if (result.kind === "content") p.onOpenFileAt(result.node.path, result.line);
    else p.onOpenFile(result.node);
    setQuery("");
    setResults([]);
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div className="title-bar" data-tauri-drag-region>
      <div className="tb-side left" data-tauri-drag-region>
      </div>
      <div className="tb-center" data-tauri-drag-region>
        <div className="tb-nav">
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
        <div className="tb-search-wrap" ref={wrapRef}>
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
              // 输入法确认候选的那下回车不当「打开选中项」用：中文打拼音按回车会
              // 直接打开结果列表里第一项（列表是打字时实时更新的），顺手开错文件
              if (isImeConfirm(e)) return;
              if (e.key === "Escape") {
                setOpen(false);
                setQuery("");
                inputRef.current?.blur();
              } else if (e.key === "Enter" && results.length > 0) {
                pick(results[selected] ?? results[0]);
              } else if (e.key === "ArrowDown" && results.length > 0) {
                e.preventDefault();
                setSelected((index) => (index + 1) % results.length);
              } else if (e.key === "ArrowUp" && results.length > 0) {
                e.preventDefault();
                setSelected((index) => (index - 1 + results.length) % results.length);
              }
            }}
          />
          {open && query.trim() && p.projectPath && (
            <div className="tb-search-popup">
              {searching ? (
                <div className="tb-search-empty">{t("tb.searching")}</div>
              ) : results.length === 0 ? (
                <div className="tb-search-empty">{t("tb.noResults")}</div>
              ) : (
                results.map((result, index) => (
                  <button
                    key={result.kind === "content" ? `${result.node.path}:${result.line}` : result.node.path}
                    className={`tb-search-item ${index === selected ? "selected" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(result);
                    }}
                    onMouseEnter={() => setSelected(index)}
                  >
                    <span className="tb-search-name">{result.node.name}</span>
                    <span className="tb-search-dir">
                      {result.kind === "content"
                        ? `${result.relativePath}:${result.line}`
                        : result.node.path.slice(0, result.node.path.length - result.node.name.length - 1)}
                    </span>
                    {result.kind === "content" && <span className="tb-search-preview">{result.text}</span>}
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
        <button
          className={`tb-btn ${p.remoteOpen ? "on" : ""}`}
          onClick={p.onToggleRemote}
          title={t("tb.toggleRemote")}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
            <path d="M10.5 2.75v10.5" stroke="currentColor" strokeWidth="1.1" />
            <rect x="11.2" y="10.1" width="1.9" height="2.3" rx="0.45" fill="currentColor" opacity={p.remoteOpen ? 0.55 : 0.15} />
          </svg>
        </button>
      </div>
    </div>
  );
});
