import { memo, useEffect, useRef, useState } from "react";
import { grepFiles, type GrepMatch } from "../api";
import { useT } from "../i18n";

interface Props {
  projectPath: string | null;
  /** 默认聚焦输入（切到搜索 tab 或 ⌘⇧F 触发时） */
  focusSignal: number;
  onOpenFile: (absPath: string, line: number) => void;
  onToast: (msg: string) => void;
}

/** 结果按文件分组 */
interface FileGroup {
  path: string;
  absPath: string;
  matches: GrepMatch[];
}

function groupMatches(matches: GrepMatch[]): FileGroup[] {
  const groups: FileGroup[] = [];
  let last: FileGroup | null = null;
  for (const m of matches) {
    if (!last || last.path !== m.path) {
      last = { path: m.path, absPath: m.abs_path, matches: [] };
      groups.push(last);
    }
    last.matches.push(m);
  }
  return groups;
}

/** 全局内容搜索面板（底部面板 search tab）：⌘⇧F 唤起，点击命中跳转打开文件 */
/// memo：这个面板挂在底部面板里常驻（切到终端只是 CSS 隐藏），
/// 不加 memo 会让每次 App 顶层 setState 都重跑一遍命中分组与列表渲染
export const SearchPane = memo(function SearchPane({ projectPath, focusSignal, onOpenFile, onToast }: Props) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [groups, setGroups] = useState<FileGroup[] | null>(null);
  const [searching, setSearching] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  // ⌘⇧F / 切换到搜索 tab 时聚焦输入框
  useEffect(() => {
    if (focusSignal > 0) inputRef.current?.focus();
  }, [focusSignal]);

  const runSearch = async (q: string) => {
    if (!projectPath) return;
    const trimmed = q.trim();
    if (!trimmed) {
      setGroups(null);
      return;
    }
    setSearching(true);
    const s = ++seq.current;
    try {
      const res = await grepFiles(projectPath, trimmed, 500, {
        scope: "search-pane",
        generation: s,
      });
      if (s !== seq.current) return;
      setGroups(groupMatches(res));
      if (res.length === 0) setGroups([]);
    } catch (e) {
      if (s !== seq.current) return;
      onToast(String(e));
      setGroups(null);
    } finally {
      if (s === seq.current) setSearching(false);
    }
  };

  // 切项目时清空结果
  useEffect(() => {
    setGroups(null);
    setQuery("");
  }, [projectPath]);

  return (
    <div className="search-pane">
      <div className="search-input-row">
        <svg className="search-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          ref={inputRef}
          className="search-input"
          value={query}
          placeholder={projectPath ? t("search.placeholder") : t("search.noProject")}
          disabled={!projectPath}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void runSearch(query);
          }}
        />
        <button
          type="button"
          className="btn small"
          disabled={!projectPath || searching}
          onClick={() => void runSearch(query)}
        >
          {searching ? t("search.searching") : t("search.search")}
        </button>
      </div>
      <div className="search-results">
        {!projectPath ? (
          <div className="search-empty">{t("search.noProject")}</div>
        ) : groups === null ? (
          <div className="search-empty">{t("search.hint")}</div>
        ) : groups.length === 0 ? (
          <div className="search-empty">{t("search.noResults")}</div>
        ) : (
          groups.map((g) => (
            <div key={g.path} className="search-group">
              <div className="search-group-head" title={g.absPath}>
                <span className="search-file">{g.path}</span>
                <span className="search-count">{g.matches.length}</span>
              </div>
              {g.matches.map((m) => (
                <button
                  key={`${g.path}:${m.line}`}
                  type="button"
                  className="search-hit"
                  onClick={() => onOpenFile(m.abs_path, m.line)}
                >
                  <span className="search-line-no">{m.line}</span>
                  <span className="search-line-text">{m.text}</span>
                </button>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
});
