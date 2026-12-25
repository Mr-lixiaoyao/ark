import { memo, useEffect, useRef, useState } from "react";
import { grepFiles, type GrepMatch } from "../api";
import { useT } from "../i18n";
import { isImeConfirm } from "../ime-confirm";
import { splitMatchLine } from "../search-line";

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

/** 单次请求的结果上限，与 runSearch 里传给后端的 limit 保持一致（用于判断是否被截断） */
const RESULT_LIMIT = 1000;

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

/** 路径拆成「目录前缀 + 文件名」：目录可被省略号裁掉，文件名永远完整可见 */
function splitPath(p: string): { dir: string; base: string } {
  const i = p.lastIndexOf("/");
  return i < 0 ? { dir: "", base: p } : { dir: p.slice(0, i + 1), base: p.slice(i + 1) };
}

/** 全局内容搜索面板（底部面板 search tab）：⌘⇧F 唤起，点击命中跳转打开文件 */
/// memo：这个面板挂在底部面板里常驻（切到终端只是 CSS 隐藏），
/// 不加 memo 会让每次 App 顶层 setState 都重跑一遍命中分组与列表渲染
export const SearchPane = memo(function SearchPane({ projectPath, focusSignal, onOpenFile, onToast }: Props) {
  const t = useT();
  const [query, setQuery] = useState("");
  const [groups, setGroups] = useState<FileGroup[] | null>(null);
  const [searching, setSearching] = useState(false);
  /** 上一次真正发起搜索的词。高亮必须按它算，不能用实时输入框的值——
   *  否则用户搜完再改输入框，列表里的高亮会跟着改、和实际命中对不上 */
  const [searched, setSearched] = useState("");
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
      seq.current++;
      setSearching(false);
      setGroups(null);
      setSearched("");
      return;
    }
    setSearching(true);
    const s = ++seq.current;
    try {
      // complete: true 必须开：complete=false 时后端并行遍历攒够 limit 就 Quit，
      // 命中集合是「遍历顺序决定的前缀」，末尾那次按 path 排序只排了这个残缺前缀——
      // 实测 1084（8.6G / 145197 文件）搜 adapter：complete=true 有 325 个文件命中，
      // complete=false 只返回 129 个，193 个真实命中的文件直接搜不到（用户报的「搜不到」）。
      // maxMatchesPerFile=2 是实测折中：1 条/文件能覆盖全部命中文件（325/325），
      // 但每个文件只给一行；给到 3 以上时「命中文件数」反而从 325 掉到 261/193/88——
      // 单个大日志/文档吃满 1000 条 limit，把其它文件整个挤出去。2 条保住 325 个文件。
      // 它同时是 complete=true 的内存保险：截断发生在收集完之后，不给每文件上限的话，
      // 一个 "e" 这样的查询会把 36k 个文件的每一处命中都堆进内存再排序。
      // 耗时不受影响——瓶颈是读完 36k 个候选文件（约 1GB），扫全量与提前退出都在 0.5-0.6s。
      const res = await grepFiles(projectPath, trimmed, RESULT_LIMIT, {
        scope: "search-pane",
        generation: s,
        maxMatchesPerFile: 2,
        complete: true,
      });
      if (s !== seq.current) return;
      setGroups(groupMatches(res));
      setSearched(trimmed);
    } catch (e) {
      if (s !== seq.current) return;
      onToast(String(e));
      setGroups(null);
      setSearched("");
    } finally {
      if (s === seq.current) setSearching(false);
    }
  };

  // 清空列表时也要作废上个项目还在途的请求。
  useEffect(() => {
    seq.current++;
    setSearching(false);
    setGroups(null);
    setQuery("");
    setSearched("");
  }, [projectPath]);

  const totalHits = groups ? groups.reduce((n, g) => n + g.matches.length, 0) : 0;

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
            // 中文输入法按回车是「让候选词上屏」，这一下不能当搜索回车——
            // 否则搜的是还没上屏的拼音（实测：打「标注」按回车去搜 "biaozhu"，
            // 返回「没有匹配结果」，上屏后也不会自动重搜，用户体感就是「用不了」）
            if (isImeConfirm(e)) return;
            if (e.key === "Enter") void runSearch(query);
          }}
        />
        <button
          type="button"
          className="search-btn"
          disabled={!projectPath || searching}
          onClick={() => void runSearch(query)}
        >
          {searching ? t("search.searching") : t("search.search")}
        </button>
      </div>
      {groups && groups.length > 0 && (
        <div className="search-summary">
          {t("search.summary", { files: groups.length, hits: totalHits })}
          {totalHits >= RESULT_LIMIT ? ` · ${t("search.capped", { n: RESULT_LIMIT })}` : ""}
        </div>
      )}
      <div className="search-results">
        {!projectPath ? (
          <div className="search-empty">{t("search.noProject")}</div>
        ) : groups === null ? (
          <div className="search-empty">{t("search.hint")}</div>
        ) : groups.length === 0 ? (
          <div className="search-empty">{t("search.noResults")}</div>
        ) : (
          groups.map((g) => {
            const { dir, base } = splitPath(g.path);
            return (
              <div key={g.path} className="search-group">
                <div className="search-group-head" title={g.absPath}>
                  <span className="search-file">
                    {dir && <span className="search-dir">{dir}</span>}
                    <span className="search-base">{base}</span>
                  </span>
                  <span className="search-count">{t("search.hitsInFile", { n: g.matches.length })}</span>
                </div>
                {g.matches.map((m) => (
                  <button
                    key={`${g.path}:${m.line}`}
                    type="button"
                    className="search-hit"
                    title={m.text}
                    onClick={() => onOpenFile(m.abs_path, m.line)}
                  >
                    <span className="search-line-no">{m.line}</span>
                    <span className="search-line-text">
                      {splitMatchLine(m.text, searched).segments.map((seg, i) =>
                        seg.match ? <mark key={i}>{seg.text}</mark> : <span key={i}>{seg.text}</span>,
                      )}
                    </span>
                  </button>
                ))}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
});
