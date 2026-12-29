import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  generateCommitMessage,
  gitAddRemote,
  gitCommit,
  gitCommitFiles,
  gitCommitStats,
  gitCreateBranch,
  gitDeleteBranch,
  gitDiscard,
  gitFetch,
  gitLog,
  gitMerge,
  gitMergeContinue,
  gitMergeAbort,
  gitRebase,
  gitRebaseContinue,
  gitRebaseAbort,
  gitStashList,
  gitStashPush,
  gitStashApply,
  gitStashPop,
  gitStashDrop,
  gitBranches,
  gitPull,
  gitPush,
  gitPushUpstream,
  gitRemotes,
  gitRemoveRemote,
  gitRenameBranch,
  gitSetRemoteUrl,
  gitStage,
  gitStatus,
  gitUndoCommit,
  gitUnstage,
  type GitCommitFile,
  type GitCommitStat,
  type GitLogEntry,
  type GitRemote,
  type GitStatus,
  type GitStashEntry,
  type ProjectInfo,
} from "../api";
import { useT } from "../i18n";
import { changeLetter, changeTone } from "../git-status-badge";
import { Collapse } from "./Collapse";
import { withCredentialGuide, withIdentityGuide } from "../gitAuth";
import type { AskFn } from "./QuickInput";
import { Chevron } from "./Chevron";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const PlusIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M12 5v14M5 12h14" />
  </svg>
);
const MinusIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M5 12h14" />
  </svg>
);
const UndoIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M3 7v6h6" />
    <path d="M21 17a9 9 0 0 0-15-6.7L3 13" />
  </svg>
);
const RefreshIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </svg>
);
const MoreIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <circle cx="5" cy="12" r="1" fill="currentColor" />
    <circle cx="12" cy="12" r="1" fill="currentColor" />
    <circle cx="19" cy="12" r="1" fill="currentColor" />
  </svg>
);
const PencilIcon = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
  </svg>
);
const SparkleIcon = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M8 1.2 9.4 6.6 14.8 8 9.4 9.4 8 14.8 6.6 9.4 1.2 8 6.6 6.6Z" />
  </svg>
);
const ChevronDownIcon = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const CheckIcon = () => (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M3 8.5 6.5 12 13 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const CopyIcon = () => (
  <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <rect x="5" y="5" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
    <path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);
/** 转圈指示器：CSS 无限旋转，配合 .spin-icon */
const SpinIcon = ({ size = 13 }: { size?: number }) => (
  <svg className="spin-icon" width={size} height={size} viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M21 12a9 9 0 1 1-9-9" />
  </svg>
);

interface Props {
  project: ProjectInfo | null;
  /** 项目内发现的全部 git 仓库根（多仓库时显示切换器；project 已是当前仓库视角） */
  repos: { root: string; name: string }[];
  /** 当前操作仓库根 */
  activeRepo: string;
  onSwitchRepo: (root: string) => void;
  onToast: (msg: string) => void;
  onGitChanged: () => void;
  onStatusLoaded?: (path: string, status: GitStatus) => void;
  /** 点击变更文件：在主编辑区打开 diff tab（新增文件由 App 直接打开工作区） */
  onOpenDiff: (file: string, kind?: string) => void;
  /** 点击提交历史里的文件：打开该提交与父提交的只读 diff */
  onOpenCommitFile: (file: string, id: string) => void;
  /** 变更行右键菜单的动作（VS Code 同款常用项） */
  fileActions: ChangeFileActions;
  /** 自增即重读状态列表：文件树/右键菜单改了工作区（新建/重命名/删除/.gitignore） */
  refreshSignal?: number;
  worktreeSignal?: number;
  commitDrafts?: Map<string, string>;
  /** 顶部询问弹层（window.prompt/confirm 不可用，输入与确认都走这里） */
  ask: AskFn;
}

/** busy key → 进行中文案（与 run()/doXxx 设置的 key 一一对应） */
const BUSY_KEYS: { key: string; label: string }[] = [
  { key: "commit", label: "git.committing" },
  { key: "push", label: "git.busyPush" },
  { key: "pull", label: "git.busyPull" },
  { key: "sync", label: "git.busySync" },
  { key: "fetch", label: "git.busyFetch" },
  { key: "stage", label: "git.busyStage" },
  { key: "unstage", label: "git.busyStage" },
  { key: "discard", label: "git.busyDiscard" },
  { key: "branch", label: "git.busyBranch" },
  { key: "merge", label: "git.busyMerge" },
  { key: "undo", label: "git.busyUndo" },
  { key: "ai", label: "git.busyAi" },
  { key: "remote", label: "git.busyRemote" },
  { key: "operation", label: "git.busyOperation" },
  { key: "stash", label: "git.stashBusy" },
];

/**
 * 弹层 fixed 定位：右对齐锚点，优先向下；越界时翻转到锚点上方并贴边收进视口。
 * 菜单必须脱离普通文档流（绝对定位 + z-index 会被侧栏 overflow:hidden 祖先
 * 与父级 transform 的组合破坏命中测试——曾出现点击菜单项却命中下层文件行的情况），
 * 因此统一采用 fixed 定位，与 .ctx-menu 浮层同一套机制。
 * 尺寸用 offsetWidth/offsetHeight（布局值，不受入场动画 transform 缩放影响）。
 */
function popoverPos(
  anchor: DOMRect,
  popupWidth: number,
  popupHeight: number,
  gap = 6,
): { left: number; top: number } {
  const margin = 8;
  let left = anchor.right - popupWidth;
  left = Math.max(margin, Math.min(left, window.innerWidth - popupWidth - margin));
  let top = anchor.bottom + gap;
  if (top + popupHeight > window.innerHeight - margin) {
    top = Math.max(margin, anchor.top - popupHeight - gap);
  }
  return { left, top };
}

/** 变更行右键菜单的动作集合。全部收**仓库根相对路径**，绝对路径由 App 侧拼。
 *  收成一个对象传：菜单项属性太多，逐个透传会让 FileRow 的 memo 依赖爆炸 */
export interface ChangeFileActions {
  openFile: (file: string) => void;
  copyPath: (file: string, relative: boolean) => void;
  reveal: (file: string) => void;
  openTerminal: (file: string) => void;
  revealInTree: (file: string) => void;
  ignore: (file: string) => void;
  rename: (file: string) => void;
  remove: (file: string) => void;
}

interface FileRowProps {
  f: { path: string; staged: boolean; worktree: boolean; kind: string };
  busy: boolean;
  onOpenDiff: (file: string, kind?: string) => void;
  onStage: (file: string, stage: boolean) => void;
  onDiscard: (file: string) => void;
  /** 右键：交给面板统一渲染 fixed 定位菜单（见 .ctx-menu 的浮层约定） */
  onContext: (e: React.MouseEvent, f: { path: string; staged: boolean; worktree: boolean; kind: string }) => void;
}

/** 变更行：memo 化——提交信息输入/菜单开关等面板级 UI 状态变化不重渲染文件列表 */
const FileRow = memo(function FileRow({ f, busy, onOpenDiff, onStage, onDiscard, onContext }: FileRowProps) {
  const t = useT();
  const KIND_LABEL: Record<string, string> = {
    added: t("git.kindAdded"),
    modified: t("git.kindModified"),
    deleted: t("git.kindDeleted"),
    renamed: t("git.kindRenamed"),
    conflict: t("git.kindConflict"),
    typechange: t("git.kindTypechange"),
  };
  const idx = f.path.lastIndexOf("/");
  const dir = idx > 0 ? f.path.slice(0, idx + 1) : "";
  const base = idx > 0 ? f.path.slice(idx + 1) : f.path;
  // 文件名配色按暂存状态；字母与圆点按改动语义（见 git-status-badge.ts，别再按 staged/worktree 上色）
  const kind = f.staged ? "staged" : f.worktree ? "worktree" : "clean";
  const tone = changeTone(f);
  const letter = changeLetter(f);
  return (
    <div
      className="gv-file"
      title={`${f.path}（${KIND_LABEL[f.kind] ?? f.kind}）\n${t("git.diffTitle")}`}
      onContextMenu={(e) => onContext(e, f)}
    >
      <span
        className={`git-dot git-dot-${tone}`}
        aria-label={f.staged ? t("ov.staged") : t("ov.unstaged")}
        title={`${f.staged ? t("ov.staged") : t("ov.unstaged")} · ${KIND_LABEL[f.kind] ?? f.kind}`}
      />
      <span className={`git-letter git-letter-${tone}`}>{letter}</span>
      <span
        className={`gv-file-name git-status-${kind}`}
        role="button"
        tabIndex={0}
        onClick={() => onOpenDiff(f.path, f.kind)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onOpenDiff(f.path, f.kind);
          }
        }}
      >
        {/* 文件名为主，路径作为后面的弱化注释 */}
        {base}
        {dir && <span className="gv-file-dir">{dir}</span>}
      </span>
      <span className="git-file-actions">
        {!f.staged && f.worktree && (
          <button
            className="icon-btn"
            title={t("git.discard")}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              onDiscard(f.path);
            }}
          >
            <UndoIcon />
          </button>
        )}
        <button
          className="icon-btn"
          title={f.staged ? t("git.unstage") : t("git.stage")}
          disabled={busy}
          onClick={(e) => {
            e.stopPropagation();
            onStage(f.path, !f.staged);
          }}
        >
          {f.staged ? <MinusIcon /> : <PlusIcon />}
        </button>
      </span>
    </div>
  );
});

type GraphLane = { id: string; color: number };
type GraphSegment = { from: number; to: number; color: number; commit?: boolean };
type GraphRow = {
  lane: number;
  color: number;
  incoming: GraphSegment[];
  outgoing: GraphSegment[];
  laneCount: number;
  merge: boolean;
};

const GRAPH_COLOR_COUNT = 6;

/**
 * 根据父提交关系构造与 VS Code Git Graph 相同语义的轨道：
 * 第一父提交延续当前颜色，额外父提交生成新轨道；已存在的轨道则绘制汇合曲线。
 */
function buildCommitGraph(entries: GitLogEntry[]): { rows: GraphRow[]; laneCount: number } {
  let lanes: GraphLane[] = [];
  let nextColor = 0;
  let maxLanes = 1;
  const takeColor = () => {
    const used = new Set(lanes.map((lane) => lane.color));
    for (let offset = 0; offset < GRAPH_COLOR_COUNT; offset += 1) {
      const candidate = (nextColor + offset) % GRAPH_COLOR_COUNT;
      if (!used.has(candidate)) {
        nextColor = (candidate + 1) % GRAPH_COLOR_COUNT;
        return candidate;
      }
    }
    const candidate = nextColor;
    nextColor = (nextColor + 1) % GRAPH_COLOR_COUNT;
    return candidate;
  };

  const rows = entries.map((entry) => {
    let commitLane = lanes.findIndex((lane) => lane.id === entry.id);
    if (commitLane < 0) {
      lanes.unshift({ id: entry.id, color: takeColor() });
      commitLane = 0;
    }
    const before = lanes.map((lane) => ({ ...lane }));
    const current = before[commitLane];
    const after = before.filter((_, index) => index !== commitLane);

    entry.parents.forEach((parent, parentIndex) => {
      if (after.some((lane) => lane.id === parent)) return;
      const target = Math.min(commitLane + parentIndex, after.length);
      after.splice(target, 0, {
        id: parent,
        color: parentIndex === 0 ? current.color : takeColor(),
      });
    });

    const incoming: GraphSegment[] = before
      .map((lane, from) => {
        if (from === commitLane) return null;
        const to = after.findIndex((next) => next.id === lane.id);
        return to < 0 ? null : { from, to, color: lane.color };
      })
      .filter((segment): segment is GraphSegment => segment !== null);
    const outgoing: GraphSegment[] = entry.parents.flatMap((parent) => {
      const to = after.findIndex((lane) => lane.id === parent);
      if (to < 0) return [];
      return [{ from: commitLane, to, color: after[to].color, commit: true }];
    });

    lanes = after;
    maxLanes = Math.max(maxLanes, before.length, after.length);
    return {
      lane: commitLane,
      color: current.color,
      incoming,
      outgoing,
      laneCount: Math.max(before.length, after.length, 1),
      merge: entry.parents.length > 1,
    };
  });
  return { rows, laneCount: maxLanes };
}

const graphX = (lane: number) => 8 + lane * 11;

function GitGraphCell({ row, width }: { row: GraphRow; width: number }) {
  const nodeX = graphX(row.lane);
  return (
    <svg className="git-graph-cell" width={width} height="24" viewBox={`0 0 ${width} 24`} aria-hidden="true">
      {row.incoming.map((segment, index) => (
        <path
          key={`in-${index}`}
          className={`git-graph-line c${segment.color}`}
          d={`M ${graphX(segment.from)} 0 C ${graphX(segment.from)} 7, ${graphX(segment.to)} 17, ${graphX(segment.to)} 24`}
        />
      ))}
      <path className={`git-graph-line c${row.color}`} d={`M ${nodeX} 0 L ${nodeX} 12`} />
      {row.outgoing.map((segment, index) => (
        <path
          key={`out-${index}`}
          className={`git-graph-line c${segment.color}`}
          d={`M ${nodeX} 12 C ${nodeX} 16, ${graphX(segment.to)} 18, ${graphX(segment.to)} 24`}
        />
      ))}
      <circle className={`git-graph-node-ring c${row.color}`} cx={nodeX} cy="12" r={row.merge ? 4.5 : 4} />
      <circle className={`git-graph-node c${row.color}`} cx={nodeX} cy="12" r={row.merge ? 2 : 2.4} />
    </svg>
  );
}

/** 最近提交区高度范围（顶边拖拽调高，localStorage 持久化；与文件树"外部文件"分组同一套做法） */
const GIT_LOG_MIN_H = 120;
const GIT_LOG_MAX_H = 640;
const GIT_LOG_DEFAULT_H = 240;
/** 变更列表至少保留的高度（与 .gv-list 的 min-height 一致） */
const GIT_FILE_MIN_H = 120;

export const GitPanel = memo(function GitPanel(props: Props) {
  // 切走期间仓库也可能变化，尤其是 watcher 的节流定时器尚未触发时。
  const path = props.project?.path;
  const lastPath = useRef(path);
  const switched = lastPath.current !== path;
  useLayoutEffect(() => { lastPath.current = path; }, [path]);
  // 连菜单及其动作一起按仓库隔离，迟到的异步结果只能更新已卸载的旧面板。
  return <RepoPanel key={path} {...props} switched={switched} />;
});

function RepoPanel({
  switched,
  project,
  repos,
  activeRepo,
  onSwitchRepo,
  onToast,
  onGitChanged,
  onStatusLoaded,
  onOpenDiff,
  onOpenCommitFile,
  fileActions,
  refreshSignal = 0,
  worktreeSignal = 0,
  commitDrafts,
  ask,
}: Props & { switched: boolean }) {
  const t = useT();
  // 别在渲染体里现算：提交框每敲一个字都会重渲染整个面板，
  // 每渲染一次就重跑一遍 Object.fromEntries + 十几次 t()
  const BUSY_LABEL: Record<string, string> = useMemo(
    () => Object.fromEntries(BUSY_KEYS.map(({ key, label }) => [key, t(label)])),
    [t],
  );
  const [status, setStatus] = useState<GitStatus | null>(null);
  const [loading, setLoading] = useState(false);
  // 手动刷新的独立忙碌标记：`loading` 只在「首次加载、还没有旧数据」时为真（驱动骨架屏），
  // 有数据后的刷新不能复用它——否则按钮 spinner 永远不转，用户点下去看不到任何反馈，
  // 会以为按钮坏了（历史现象：「这个按钮好像没用，我从来没用过」）。
  const [refreshing, setRefreshing] = useState(false);
  const projectPath = project?.path ?? null;
  const [commitMsg, setMessage] = useState(() => (projectPath && commitDrafts?.get(projectPath)) || "");
  const setCommitMsg = (text: string) => {
    setMessage(text);
    if (!projectPath || !commitDrafts) return;
    if (text) commitDrafts.set(projectPath, text);
    else commitDrafts.delete(projectPath);
  };
  // 提交消息自动扩充：默认一行，输入多行时按内容增高（上限由 CSS max-height 封顶）
  const msgRef = useRef<HTMLTextAreaElement>(null);
  const autoGrowMessage = useCallback(() => {
    const el = msgRef.current;
    if (!el) return;
    // 空内容（只显示 placeholder）始终保持一行；真正输入内容后才按内容增高。
    el.style.height = "30px";
    if (!el.value) {
      el.style.overflowY = "hidden";
      return;
    }
    const nextHeight = Math.min(el.scrollHeight, 160);
    el.style.height = `${nextHeight}px`;
    el.style.overflowY = el.scrollHeight > 160 ? "auto" : "hidden";
  }, []);
  useEffect(() => {
    autoGrowMessage();
  }, [commitMsg, autoGrowMessage]);
  const [busy, setBusy] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [commitMenuOpen, setCommitMenuOpen] = useState(false);
  const [logs, setLogs] = useState<GitLogEntry[] | null>(null);
  const [stashes, setStashes] = useState<GitStashEntry[] | null>(null);
  const [remotes, setRemotes] = useState<GitRemote[] | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const commitMenuRef = useRef<HTMLDivElement>(null);
  // 弹层 fixed 坐标：挂载后测量锚点与弹层尺寸计算，越界自动翻转（见 popoverPos）
  const moreMenuElRef = useRef<HTMLDivElement>(null);
  const commitMenuElRef = useRef<HTMLDivElement>(null);
  const [moreMenuPos, setMoreMenuPos] = useState<{ left: number; top: number } | null>(null);
  const [commitMenuPos, setCommitMenuPos] = useState<{ left: number; top: number } | null>(null);
  const busyRef = useRef<string | null>(null);
  const setBusyBoth = (v: string | null) => {
    busyRef.current = v;
    setBusy(v);
  };
  // 最近提交不是高频操作：默认收起；暂存、更改和远程仓库仍默认展开。
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ log: true });
  const groupOpen = (key: string) => !collapsed[key];
  const toggleGroup = (key: string) => setCollapsed((c) => ({ ...c, [key]: !c[key] }));

  // 最近提交区高度：拖顶边手柄调整（原先它和变更列表挤在同一个滚动区里，长历史只能靠整个侧栏滚）
  const [logHeight, setLogHeight] = useState(() => {
    const n = Number(localStorage.getItem("ark.gitLog.height"));
    return Number.isFinite(n) && n >= GIT_LOG_MIN_H && n <= GIT_LOG_MAX_H ? n : GIT_LOG_DEFAULT_H;
  });
  const [logResizing, setLogResizing] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const logBodyRef = useRef<HTMLDivElement>(null);
  const logDrag = useRef<{ startY: number; startH: number; cap: number } | null>(null);
  // 拖拽期间只写 DOM，松手才提交一次 state（同 App.tsx 底部面板的纪律）：
  // 这段拖拽以前每帧 setLogHeight + localStorage.setItem，等于每帧一次整面板
  // 重渲染加一次同步写盘，长历史下拖起来发黏
  const logFrame = useRef<number | null>(null);
  const liveLogH = useRef(0);
  const startLogResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      // 上限在起点算一次：拖拽中日志区变高、变更列表就会变矮，若实时重算会自我压缩。
      // 起点高度用"当前渲染值"，窗口变小或持久化值偏大时不会先空走一段
      const avail = (listRef.current?.clientHeight ?? GIT_LOG_MAX_H) + logHeight;
      const cap = Math.max(GIT_LOG_MIN_H, Math.min(GIT_LOG_MAX_H, avail - GIT_FILE_MIN_H));
      const startH = Math.min(logHeight, cap);
      liveLogH.current = startH;
      logDrag.current = { startY: e.clientY, startH, cap };
      setLogResizing(true);
    },
    [logHeight],
  );
  // 拖拽期间全局监听（与底部面板同款）：向上拖变高。
  // 逐帧只写 DOM（rAF 合帧），松手才 setLogHeight + 落 localStorage 一次
  useEffect(() => {
    if (!logResizing) return;
    const move = (e: MouseEvent) => {
      const d = logDrag.current;
      if (!d) return;
      liveLogH.current = Math.min(d.cap, Math.max(GIT_LOG_MIN_H, d.startH + (d.startY - e.clientY)));
      if (logFrame.current !== null) return;
      logFrame.current = requestAnimationFrame(() => {
        logFrame.current = null;
        const el = logBodyRef.current;
        if (el) el.style.height = `${liveLogH.current}px`;
      });
    };
    const end = () => {
      if (logFrame.current !== null) {
        cancelAnimationFrame(logFrame.current);
        logFrame.current = null;
      }
      const moved = logDrag.current !== null;
      logDrag.current = null;
      setLogResizing(false);
      if (!moved) return;
      // 收尾一次提交：state 与持久化都只写这一次（内容高度以最终指针位置为准）
      const h = Math.round(liveLogH.current);
      if (logBodyRef.current) logBodyRef.current.style.height = `${h}px`;
      setLogHeight(h);
      localStorage.setItem("ark.gitLog.height", String(h));
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", end);
    window.addEventListener("blur", end);
    document.body.style.userSelect = "none";
    document.body.dataset.resize = "y";
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", end);
      window.removeEventListener("blur", end);
      document.body.style.userSelect = "";
      delete document.body.dataset.resize;
    };
  }, [logResizing]);

  // 点击别处关闭 ⋯ 菜单
  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menuOpen]);

  // 点击别处关闭提交模式下拉
  useEffect(() => {
    if (!commitMenuOpen) return;
    const close = (e: MouseEvent) => {
      if (commitMenuRef.current && !commitMenuRef.current.contains(e.target as Node)) {
        setCommitMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [commitMenuOpen]);

  // ⋯ 菜单定位：fixed 弹层需要显式坐标（锚点 = 按钮容器）。测量在绘制前完成，
  // 首帧直接出现在最终位置，不会闪烁。
  useLayoutEffect(() => {
    if (!menuOpen) return;
    const popupEl = moreMenuElRef.current;
    if (!menuRef.current || !popupEl) return;
    const a = menuRef.current.getBoundingClientRect();
    if (a.width === 0 && a.height === 0) return; // jsdom 等无布局环境：保留隐藏态
    setMoreMenuPos(popoverPos(a, popupEl.offsetWidth, popupEl.offsetHeight, 4));
  }, [menuOpen]);

  useLayoutEffect(() => {
    if (!commitMenuOpen) return;
    const popupEl = commitMenuElRef.current;
    if (!commitMenuRef.current || !popupEl) return;
    const a = commitMenuRef.current.getBoundingClientRect();
    if (a.width === 0 && a.height === 0) return; // jsdom 等无布局环境：保留隐藏态
    setCommitMenuPos(popoverPos(a, popupEl.offsetWidth, popupEl.offsetHeight, 6));
  }, [commitMenuOpen]);

  // 只用原始值做依赖：project 对象身份会随徽标刷新变化，若依赖整个对象会导致
  // 每次刷新都重置面板（清空正在输入的提交信息）并重复加载
  const isGit = project?.is_git ?? false;

  // 列表 loading 只在首次加载（无旧数据）时展示；操作后的刷新保留旧列表原地
  // 更新，避免每次操作整块闪"加载中"
  const statusRef = useRef<GitStatus | null>(null);
  const statusSeq = useRef(0);
  // 仓库切换会卸载旧面板。迟到的旧状态不能再发给仍挂载的 App。
  const listeners = useRef<Pick<Props, "onStatusLoaded" | "onGitChanged"> | null>(null);
  useLayoutEffect(() => {
    if (isGit) listeners.current = { onStatusLoaded, onGitChanged };
    return () => { listeners.current = null; };
  }, [isGit, onStatusLoaded, onGitChanged]);
  const loadStatus = useCallback(async (force: boolean) => {
    if (!projectPath || !isGit) return;
    const seq = ++statusSeq.current;
    try {
      if (statusRef.current === null) setLoading(true);
      const st = await gitStatus(projectPath, force);
      if (seq !== statusSeq.current) return;
      statusRef.current = st;
      setStatus(st);
      listeners.current?.onStatusLoaded?.(projectPath, st);
    } catch (e) {
      if (seq === statusSeq.current) return String(e);
    } finally {
      if (seq === statusSeq.current) setLoading(false);
    }
  }, [projectPath, isGit]);

  const refreshStatus = useCallback(async (force: boolean) => {
    const error = await loadStatus(force);
    if (error) onToast(error);
  }, [loadStatus, onToast]);

  // 最近提交：常驻展示，随操作自动刷新（失败静默——非 git 目录等场景）
  const logsSeq = useRef(0);
  const loadLogs = useCallback(async () => {
    if (!projectPath || !isGit) return;
    const seq = ++logsSeq.current;
    try {
      const next = await gitLog(projectPath, 60);
      if (seq === logsSeq.current) setLogs(next);
    } catch (e) {
      if (seq === logsSeq.current) return String(e);
    }
  }, [projectPath, isGit]);
  // Stash 列表：失败静默（辅助信息，不打扰当前操作）
  const stashesSeq = useRef(0);
  const loadStashes = useCallback(async () => {
    if (!projectPath || !isGit) return;
    const seq = ++stashesSeq.current;
    try {
      const next = await gitStashList(projectPath);
      if (seq === stashesSeq.current) setStashes(next);
    } catch (e) {
      if (seq === stashesSeq.current) return String(e);
    }
  }, [projectPath, isGit]);
  const commitGraph = useMemo(() => buildCommitGraph(logs ?? []), [logs]);
  // Intl.DateTimeFormat 不便宜，而提交列表每行要两处时间串（title + 正文）。
  // 60 条提交就是 120 次格式化，且会在「提交信息每敲一个字」时全部重跑一遍——
  // 只随 logs 变化算一次即可。
  const logTimes = useMemo(() => {
    const fmt = new Map<string, string>();
    for (const l of logs ?? []) {
      fmt.set(l.id, new Date(l.time * 1000).toLocaleString());
    }
    return fmt;
  }, [logs]);

  // ===== 提交历史展开：点击某条提交 → 懒加载它修改的文件列表 =====
  // 展开的提交（完整 id）；文件列表按提交缓存（"loading"/"error"/数据）
  const [openCommit, setOpenCommit] = useState<string | null>(null);
  const [commitFiles, setCommitFiles] = useState<Record<string, GitCommitFile[] | "loading" | "error">>({});
  // 提交的 +N/−N 统计也是懒加载：列表接口只给元信息（给每条现算 tree-diff
  // 在 1734 文件的仓库上实测 1.11s，面板一打开就卡）
  const [commitStats, setCommitStats] = useState<Record<string, GitCommitStat | "loading" | "error">>({});
  const toggleCommit = useCallback((id: string) => {
    setOpenCommit((cur) => (cur === id ? null : id));
  }, []);
  // 展开时按需加载（同仓库内缓存复用；短哈希在 30 条内冲突概率可忽略）
  useEffect(() => {
    if (!openCommit) return;
    if (!projectPath || !isGit) return;
    if (commitFiles[openCommit] === undefined) {
      setCommitFiles((prev) => ({ ...prev, [openCommit]: "loading" }));
      gitCommitFiles(projectPath, openCommit)
        .then((files) => setCommitFiles((prev) => ({ ...prev, [openCommit]: files })))
        .catch(() => setCommitFiles((prev) => ({ ...prev, [openCommit]: "error" })));
    }
    if (commitStats[openCommit] === undefined) {
      setCommitStats((prev) => ({ ...prev, [openCommit]: "loading" }));
      gitCommitStats(projectPath, openCommit)
        .then((stat) => setCommitStats((prev) => ({ ...prev, [openCommit]: stat })))
        .catch(() => setCommitStats((prev) => ({ ...prev, [openCommit]: "error" })));
    }
  }, [openCommit, commitFiles, commitStats, projectPath, isGit]);

  // 挂载时复用项目徽标和树已有的快照；有明确变更才跳过 TTL。
  // 同一次渲染收到多个信号时合并刷新，且不回调 onGitChanged 形成刷新循环。
  const signals = useRef<{ refreshSignal: number; worktreeSignal: number } | null>(null);
  useEffect(() => {
    const previous = signals.current;
    if (!isGit) {
      signals.current = null;
      return;
    }
    signals.current = { refreshSignal, worktreeSignal };
    if (!previous || previous.refreshSignal !== refreshSignal) {
      void refreshStatus(switched || previous !== null);
      void loadLogs();
      void loadStashes();
    } else if (previous.worktreeSignal !== worktreeSignal) {
      void refreshStatus(true);
    }
  }, [switched, refreshSignal, worktreeSignal, isGit, refreshStatus, loadLogs, loadStashes]);

  const refreshAll = useCallback(async () => {
    const [statusError, logError, stashError] = await Promise.all([loadStatus(true), loadLogs(), loadStashes()]);
    if (statusError) onToast(statusError);
    listeners.current?.onGitChanged();
    return { statusError, auxiliaryError: logError || stashError };
  }, [loadStatus, loadLogs, loadStashes, onToast]);
  // 手动刷新按钮：与 refreshAll 的区别只在「要有反馈」——置 refreshing 让 spinner 真的转，
  // 并在结束时用 toast 报告结果。自动化刷新（操作后 / 外部信号）不走这里，避免每次
  // 提交/暂存都弹提示。
  const doRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const { statusError, auxiliaryError } = await refreshAll();
      if (!statusError) onToast(auxiliaryError || t("git.refreshed"));
    } catch (e) {
      onToast(String(e));
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, refreshAll, onToast, t]);

  /// 认证 / 提交身份引导上下文（网络操作失败时弹引导框录入并自动重试）
  const authCtx = useMemo(
    () => ({ projectPath: projectPath ?? "", ask, onToast, t }),
    [projectPath, ask, onToast, t],
  );

  const run = async (key: string, fn: () => Promise<string>, okPrefix: string) => {
    if (!project) return;
    setMenuOpen(false);
    try {
      setBusyBoth(key);
      // 认证失败（钥匙串无凭据）时引导录入用户名 + PAT 并自动重试一次
      const out = await withCredentialGuide(fn, authCtx);
      onToast(out ? `${okPrefix}：${out}` : okPrefix);
    } catch (e) {
      onToast(String(e));
    } finally {
      // 成败都刷新：部分完成的流程（如提交成功而推送失败）不能停留在旧状态
      await refreshAll();
      setBusyBoth(null);
    }
  };

  const doStage = useCallback(async (file: string, stage: boolean) => {
    if (!project) return;
    try {
      setBusyBoth(stage ? "stage" : "unstage");
      if (stage) {
        await gitStage(project.path, [file]);
      } else {
        await gitUnstage(project.path, [file]);
      }
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  }, [project, refreshAll, onToast]);

  const doStageAll = async (stage: boolean) => {
    if (!project || !status) return;
    const files = (stage ? unstaged : staged).map((f) => f.path);
    if (files.length === 0) return;
    try {
      setBusyBoth("stage");
      if (stage) {
        await gitStage(project.path, files);
      } else {
        await gitUnstage(project.path, files);
      }
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  const doDiscard = useCallback(async (files: string[], label: string) => {
    if (!project || files.length === 0) return;
    if ((await ask({ title: t("git.discardConfirm", { label }) })) === null) return;
    try {
      setBusyBoth("discard");
      const out = await gitDiscard(project.path, files);
      onToast(`${t("git.discarded")}${out ? `：${out}` : `：${label}`}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  }, [project, ask, t, refreshAll, onToast]);

  /** FileRow 单文件放弃包装：稳定身份（直接内联会让 FileRow memo 失效） */
  const discardOne = useCallback((p: string) => void doDiscard([p], `「${p}」`), [doDiscard]);

  // ===== 变更行右键菜单（VS Code 工作区文件同款常用项）=====
  // 定位与关闭约定同 .ctx-menu：fixed 浮层 + 阻断 mousedown 冒泡
  // （window 上的关闭器会在 click 之前卸载菜单，不阻断就点不中菜单项）
  const [fileMenu, setFileMenu] = useState<{ x: number; y: number; f: GitStatus["files"][number] } | null>(null);
  const fileMenuRef = useRef<HTMLDivElement | null>(null);
  const openFileMenu = useCallback(
    (e: React.MouseEvent, f: GitStatus["files"][number]) => {
      e.preventDefault();
      e.stopPropagation();
      setFileMenu({ x: e.clientX, y: e.clientY, f });
    },
    [],
  );
  useLayoutEffect(() => {
    if (!fileMenu || !fileMenuRef.current) return;
    const margin = 8;
    const rect = fileMenuRef.current.getBoundingClientRect();
    const x = Math.max(margin, Math.min(fileMenu.x, window.innerWidth - rect.width - margin));
    const y = Math.max(margin, Math.min(fileMenu.y, window.innerHeight - rect.height - margin));
    if (x !== fileMenu.x || y !== fileMenu.y) setFileMenu((prev) => (prev ? { ...prev, x, y } : prev));
  }, [fileMenu]);
  useEffect(() => {
    const close = () => setFileMenu(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("resize", close);
    // 菜单里的 git 操作会刷新状态列表，滚动也跟着来；但滚动列表不该关掉菜单本身
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("resize", close);
    };
  }, []);
  const closeFileMenu = () => setFileMenu(null);
  const fileMenuItems: { label: string; onClick: () => void; danger?: boolean; sep?: boolean }[] = [];
  if (fileMenu) {
    const { f } = fileMenu;
    const act = fileActions;
    // 注意别叫 run：外层已有 busy 包装的 run()
    const fire = (fn: () => void) => () => {
      closeFileMenu();
      fn();
    };
    fileMenuItems.push({ label: t("git.ctxOpenChanges"), onClick: fire(() => onOpenDiff(f.path, f.kind)) });
    fileMenuItems.push({ label: t("git.ctxOpenFile"), onClick: fire(() => act.openFile(f.path)) });
    fileMenuItems.push({ label: t("git.ctxCopyPath"), onClick: fire(() => act.copyPath(f.path, false)), sep: true });
    fileMenuItems.push({ label: t("git.ctxCopyRelPath"), onClick: fire(() => act.copyPath(f.path, true)) });
    fileMenuItems.push({ label: t("tree.reveal"), onClick: fire(() => act.reveal(f.path)), sep: true });
    fileMenuItems.push({ label: t("tree.openTerminal"), onClick: fire(() => act.openTerminal(f.path)) });
    fileMenuItems.push({ label: t("git.ctxRevealInTree"), onClick: fire(() => act.revealInTree(f.path)) });
    fileMenuItems.push({
      label: f.staged ? t("git.unstage") : t("git.stage"),
      onClick: fire(() => void doStage(f.path, !f.staged)),
      sep: true,
    });
    if (!f.staged && f.worktree) {
      fileMenuItems.push({ label: t("git.discard"), onClick: fire(() => discardOne(f.path)), danger: true });
    }
    // 只有未跟踪的新文件才给 .gitignore：已跟踪文件加规则不生效（git 的既定行为），
    // 给了会误导用户以为"忽略成功了"
    if (!f.staged && f.kind === "added") {
      fileMenuItems.push({ label: t("git.ctxIgnore"), onClick: fire(() => act.ignore(f.path)) });
    }
    fileMenuItems.push({ label: t("tree.rename"), onClick: fire(() => act.rename(f.path)), sep: true });
    fileMenuItems.push({ label: t("tree.delete"), onClick: fire(() => act.remove(f.path)), danger: true });
  }

  /** 提交：mode = commit（仅提交）/ push（提交并推送）/ sync（提交并同步 = 拉取 + 推送） */
  const doCommit = async (mode: "commit" | "push" | "sync" = "commit") => {
    if (!project) return;
    // 按钮不再因空消息置灰：点击时若没写消息给明确提示（VS Code 行为）
    if (!commitMsg.trim()) {
      onToast(t("git.msgRequired"));
      return;
    }
    setCommitMenuOpen(false);
    // VSCode 式行为：无暂存变更时不静默禁用，而是询问是否自动暂存全部后提交
    if (staged.length === 0) {
      if (!status || status.files.length === 0) {
        onToast(t("git.noChanges"));
        return;
      }
      const ok = await ask({ title: t("git.autoStagePrompt"), okText: t("git.autoStageOk") });
      if (ok === null) return;
      try {
        setBusyBoth("stage");
        await gitStage(project.path, status.files.map((f) => f.path));
      } catch (e) {
        onToast(String(e));
        return;
      } finally {
        setBusyBoth(null);
      }
    }
    try {
      setBusyBoth("commit");
      // 身份缺失时引导补配 user.name/email（仓库级）并自动重试提交
      const out = await withIdentityGuide(() => gitCommit(project.path, commitMsg.trim()), authCtx);
      setCommitMsg("");
      let suffix = "";
      if (mode !== "commit") {
        const branch = status?.branch;
        const configured = !!status?.upstream_configured;
        if (mode === "sync" && configured) {
          setBusyBoth("pull"); // 阶段切换：提交已完成，指示跟随实际动作
          const pull = await withCredentialGuide(() => gitPull(project.path), authCtx);
          suffix += `${t("git.pullDone")}${pull ? `：${pull}` : ""}`;
          if (suffix) suffix += " · ";
        }
        if (branch && !configured) {
          // 分支尚未发布：确认后推送并设置上游
          const ok = await ask({ title: t("git.publishPrompt", { branch }), okText: t("git.publish") });
          if (ok === null) {
            onToast(`${t("git.committed")}${out ? `：${out}` : ""}`);
            return;
          }
          setBusyBoth("push");
          const push = await withCredentialGuide(() => gitPushUpstream(project.path), authCtx);
          suffix += `${t("git.pushUpstreamDone")}${push ? `：${push}` : ""}`;
        } else {
          setBusyBoth("push");
          const push = await withCredentialGuide(() => gitPush(project.path), authCtx);
          suffix += `${t("git.pushDone")}${push ? `：${push}` : ""}`;
        }
      }
      onToast(`${t("git.committed")}${out ? `：${out}` : ""}${suffix ? ` — ${suffix}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      // 成败都刷新：提交成功而推送失败时，旧列表会误显示"仍处于暂存"
      await refreshAll();
      setBusyBoth(null);
    }
  };

  const doGenerate = async () => {
    if (!project || busy) return;
    if (staged.length === 0) {
      onToast(t("git.needStage"));
      return;
    }
    try {
      setBusyBoth("ai");
      setCommitMsg(await generateCommitMessage(project.path));
    } catch (e) {
      onToast(String(e));
    } finally {
      setBusyBoth(null);
    }
  };

  /** 发布未跟踪分支：VSCode 式引导确认，不静默设置默认上游。返回 true 表示已处理（完成或用户取消） */
  const publishBranch = async (kind: string): Promise<boolean> => {
    if (!project) return true;
    const branch = status?.branch;
    if (!branch || status?.upstream_configured) return false;
    const ok = await ask({
      title: t("git.publishPrompt", { branch }),
      okText: t("git.publish"),
    });
    if (ok === null) return true; // 用户取消，终止操作
    try {
      setBusyBoth(kind);
      const push = await withCredentialGuide(() => gitPushUpstream(project.path), authCtx);
      onToast(`${t("git.pushUpstreamDone")}${push ? ` — ${push}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
    return true;
  };

  const doSync = async () => {
    if (!project) return;
    setMenuOpen(false);
    // 分支尚未发布：确认后仅推送并设置上游（跳过拉取）
    if (await publishBranch("sync")) return;
    try {
      setBusyBoth("sync");
      const pull = await withCredentialGuide(() => gitPull(project.path), authCtx);
      const push = await withCredentialGuide(() => gitPush(project.path), authCtx);
      onToast(`${t("status.syncDone")}${pull ? ` — ${t("status.pullPart", { msg: pull })}` : ""}${push ? ` — ${t("status.pushPart", { msg: push })}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  const doPush = async () => {
    if (!project) return;
    setMenuOpen(false);
    // 分支尚未发布：VSCode 式确认后推送并设置上游
    if (await publishBranch("push")) return;
    await run("push", () => gitPush(project.path), t("git.pushDone"));
  };

  const doCreateBranch = async () => {
    if (!project) return;
    setMenuOpen(false);
    const vals = await ask({ title: t("git.newBranchPrompt"), fields: [{ placeholder: "feature/x" }] });
    const name = vals?.[0]?.trim();
    if (!name) return;
    try {
      setBusyBoth("branch");
      const out = await gitCreateBranch(project.path, name.trim());
      onToast(`${t("git.branchCreated", { name: name.trim() })}${out ? `：${out}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  const doDeleteBranch = async () => {
    if (!project) return;
    setMenuOpen(false);
    const vals = await ask({ title: t("git.deleteBranchPrompt"), fields: [{ placeholder: "old-feature" }] });
    const name = vals?.[0]?.trim();
    if (!name) return;
    if ((await ask({ title: t("git.deleteBranchConfirm", { name }) })) === null) return;
    try {
      setBusyBoth("branch");
      const out = await gitDeleteBranch(project.path, name.trim());
      onToast(`${t("git.branchDeleted", { name: name.trim() })}${out ? `：${out}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  const doUndoCommit = async () => {
    if (!project) return;
    setMenuOpen(false);
    if ((await ask({ title: t("git.undoConfirm") })) === null) return;
    try {
      setBusyBoth("undo");
      const out = await gitUndoCommit(project.path);
      onToast(`${t("git.undoDone")}${out ? `：${out}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  // ===== 远程仓库管理 =====

  const reloadRemotes = async () => {
    if (!project) return;
    try {
      setRemotes(await gitRemotes(project.path));
    } catch (e) {
      onToast(String(e));
    }
  };

  const toggleRemotes = async () => {
    setMenuOpen(false);
    if (remotes) {
      setRemotes(null);
      return;
    }
    if (!project) return;
    await reloadRemotes();
  };

  const doAddRemote = async () => {
    if (!project) return;
    const vals = await ask({
      title: t("git.addRemote"),
      fields: [
        { label: t("git.remoteNameLabel"), initial: "origin", placeholder: "origin" },
        { label: t("git.remoteUrlLabel"), placeholder: "https://github.com/user/repo.git" },
      ],
    });
    const name = vals?.[0]?.trim();
    const url = vals?.[1]?.trim();
    if (!name || !url) return;
    try {
      setBusyBoth("remote");
      const out = await gitAddRemote(project.path, name, url);
      onToast(`${t("git.remoteAdded", { name })}${out ? `：${out}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await Promise.all([reloadRemotes(), refreshAll()]);
      setBusyBoth(null);
    }
  };

  const doRemoveRemote = async (name: string) => {
    if (!project) return;
    if ((await ask({ title: t("git.removeRemoteConfirm", { name }) })) === null) return;
    try {
      setBusyBoth("remote");
      const out = await gitRemoveRemote(project.path, name);
      onToast(`${t("git.remoteRemoved", { name })}${out ? `：${out}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await reloadRemotes();
      setBusyBoth(null);
    }
  };

  const doSetRemoteUrl = async (name: string, current: string) => {
    if (!project) return;
    const vals = await ask({
      title: t("git.setUrlPrompt", { name }),
      fields: [{ label: t("git.remoteUrlLabel"), initial: current }],
    });
    const url = vals?.[0]?.trim();
    if (!url) return;
    try {
      setBusyBoth("remote");
      const out = await gitSetRemoteUrl(project.path, name, url.trim());
      onToast(`${t("git.remoteUrlSet", { name })}${out ? `：${out}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await reloadRemotes();
      setBusyBoth(null);
    }
  };

  const doRenameBranch = async () => {
    if (!project) return;
    setMenuOpen(false);
    const vals = await ask({
      title: t("git.renameBranch"),
      fields: [
        { label: t("git.renameBranchPrompt"), initial: status?.branch ?? "" },
        { label: t("git.renameBranchNewLabel"), placeholder: "new-name" },
      ],
    });
    const old = vals?.[0]?.trim();
    const next = vals?.[1]?.trim();
    if (!old || !next) return;
    try {
      setBusyBoth("branch");
      const out = await gitRenameBranch(project.path, old, next);
      onToast(`${t("git.branchRenamed", { name: next })}${out ? `：${out}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  /// 集成分支：选择 Merge 或 Rebase，再选择另一条本地分支。
  /// 冲突时后端保留 Git 操作状态，刷新后由变更列表引导继续处理。
  const doMergeBranch = async () => {
    if (!project) return;
    setMenuOpen(false);
    let branches: { name: string; current: boolean; remote: boolean }[] = [];
    try {
      branches = await gitBranches(project.path);
    } catch (e) {
      onToast(String(e));
      return;
    }
    const candidates = branches.filter((b) => !b.remote && !b.current).map((b) => b.name);
    if (candidates.length === 0) {
      onToast(t("git.mergeNoCandidates"));
      return;
    }
    const mergeLabel = t("git.strategyMerge");
    const rebaseLabel = t("git.strategyRebase");
    const vals = await ask({
      title: t("git.integratePrompt", { branch: status?.branch ?? "" }),
      fields: [
        { label: t("git.strategyLabel"), options: [mergeLabel, rebaseLabel] },
        { label: t("git.mergeBranchLabel"), options: candidates },
      ],
    });
    const strategy = vals?.[0] === rebaseLabel ? "rebase" : "merge";
    const branch = vals?.[1]?.trim();
    if (!branch) return;
    try {
      setBusyBoth("merge");
      const out = strategy === "rebase"
        ? await gitRebase(project.path, branch)
        : await gitMerge(project.path, branch);
      onToast(`${t(strategy === "rebase" ? "git.rebaseDone" : "git.mergeDone", { branch })}${out ? `：${out}` : ""}`);
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  /// 把当前改动存进 stash（可勾选带上未跟踪文件）
  const doStashPush = async () => {
    if (!project) return;
    const vals = await ask({
      title: t("git.stashPushTitle"),
      fields: [
        { placeholder: t("git.stashMessagePlaceholder") },
        { label: t("git.stashIncludeUntracked"), checkbox: { initial: true } },
      ],
    });
    if (vals === null) return;
    setBusyBoth("stash");
    try {
      const out = await gitStashPush(project.path, vals[0]?.trim() ?? "", vals[1] === "1");
      onToast(out ? `${t("git.stashPushed")}：${out}` : t("git.stashPushed"));
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  const doStashAction = async (index: number, action: "apply" | "pop" | "drop") => {
    if (!project) return;
    if (action === "drop" && (await ask({ title: t("git.stashDropConfirm") })) === null) return;
    setBusyBoth("stash");
    try {
      const out = action === "apply"
        ? await gitStashApply(project.path, index)
        : action === "pop"
          ? await gitStashPop(project.path, index)
          : await gitStashDrop(project.path, index);
      const base = action === "apply" ? t("git.stashApplied") : action === "pop" ? t("git.stashPopped") : t("git.stashDropped");
      onToast(out ? `${base}：${out}` : base);
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  /// merge / rebase 冲突后的收尾：解决冲突并暂存 → 继续；或中止本次操作
  const doOperation = async (kind: "continue" | "abort") => {
    if (!project || !status?.operation) return;
    const op = status.operation === "rebase" ? "rebase" : "merge";
    const label = t(op === "rebase" ? "git.opRebaseShort" : "git.opMergeShort");
    if (kind === "abort") {
      if ((await ask({ title: t("git.opAbortConfirm", { kind: label }) })) === null) return;
    }
    setBusyBoth("operation");
    try {
      const out = kind === "continue"
        ? op === "rebase" ? await gitRebaseContinue(project.path) : await gitMergeContinue(project.path)
        : op === "rebase" ? await gitRebaseAbort(project.path) : await gitMergeAbort(project.path);
      onToast(out || t(kind === "continue" ? "git.opContinued" : "git.opAborted", { kind: label }));
    } catch (e) {
      onToast(String(e));
    } finally {
      await refreshAll();
      setBusyBoth(null);
    }
  };

  const staged = status?.files.filter((f) => f.staged) ?? [];
  // 已暂存后再编辑会同时有两侧变更。工作区行按未暂存处理，但不能把已跟踪的新文件当成 U。
  const unstaged = useMemo(() => status?.files
    .filter((f) => !f.staged || f.worktree)
    .map((f) => f.staged ? { ...f, staged: false, kind: f.worktree_kind ?? f.kind } : f) ?? [],
    [status]);
  // 有任意变更即可点击提交（无暂存时走自动暂存确认），完全无变更才禁用
  const canCommit = staged.length > 0 || unstaged.length > 0;

  /// 提交历史文件行的状态字母 → 文案（tooltip 用，与变更列表同款翻译）
  const CF_LABEL: Record<string, string> = {
    A: t("git.kindAdded"),
    D: t("git.kindDeleted"),
    M: t("git.kindModified"),
    R: t("git.kindRenamed"),
  };

  if (!project) {
    return <div className="sidebar-hint gv-empty">{t("git.selectProject")}</div>;
  }
  if (!project.is_git) {
    return <div className="sidebar-hint gv-empty">{t("proj.notGit")}</div>;
  }

  return (
    <div className="git-view">
      {/* 多仓库工作区：仓库切换（单仓库时隐藏）。列表形式一眼可见全部仓库，
          单击即切换，不用先点开下拉 */}
      {repos.length > 1 && (
        <div className="gv-repo-list" role="listbox" aria-label={t("git.chooseRepo")}>
          {repos.map((r) => (
            <button
              key={r.root}
              role="option"
              aria-selected={r.root === activeRepo}
              className={`gv-repo-item ${r.root === activeRepo ? "active" : ""}`}
              title={r.root}
              onClick={() => onSwitchRepo(r.root)}
            >
              <span className="gv-repo-dot" aria-hidden="true" />
              <span className="gv-repo-name">{r.name}</span>
              {r.root === activeRepo && <span className="gv-repo-check">✓</span>}
            </button>
          ))}
        </div>
      )}
      <div className="gv-header">
        <span className="gv-title">{status && status.files.length > 0 ? t("git.count", { n: status.files.length }) : t("git.title")}</span>
        <span className="gv-actions">
          <button
            className={`icon-btn ${refreshing ? "spinning" : ""}`}
            title={t("git.refresh")}
            onClick={() => void doRefresh()}
            disabled={busy !== null || refreshing}
          >
            <RefreshIcon />
          </button>
          <div className="gv-menu-wrap" ref={menuRef}>
            <button
              className={`icon-btn ${menuOpen ? "active" : ""}`}
              title={t("git.more")}
              onClick={() => setMenuOpen((o) => !o)}
            >
              <MoreIcon />
            </button>
            {menuOpen && (
              <div
                className="gv-menu"
                ref={moreMenuElRef}
                style={
                  moreMenuPos
                    ? { left: moreMenuPos.left, top: moreMenuPos.top }
                    : { left: 0, top: 0, visibility: "hidden" }
                }
              >
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doSync()}>
                  {t("git.sync")}
                </button>
                <button
                  className="gv-menu-item"
                  disabled={busy !== null}
                  onClick={() => void run("pull", () => gitPull(project.path), t("git.pullDone"))}
                >
                  {t("git.pull")}
                </button>
                <button
                  className="gv-menu-item"
                  disabled={busy !== null}
                  onClick={() => void doPush()}
                >
                  {t("git.push")}
                </button>
                <button
                  className="gv-menu-item"
                  disabled={busy !== null}
                  onClick={() => void run("push", () => gitPushUpstream(project.path), t("git.pushUpstreamDone"))}
                >
                  {t("git.pushUpstream")}
                </button>
                <button
                  className="gv-menu-item"
                  disabled={busy !== null}
                  onClick={() => void run("fetch", () => gitFetch(project.path), t("git.fetchDone"))}
                >
                  {t("git.fetch")}
                </button>
                <div className="gv-menu-sep" />
                <button className="gv-menu-item" onClick={() => void toggleRemotes()}>
                  {remotes ? t("git.hideRemotes") : t("git.remotes")}
                </button>
                <div className="gv-menu-sep" />
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doCreateBranch()}>
                  {t("git.newBranch")}
                </button>
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doMergeBranch()}>
                  {t("git.mergeBranch")}
                </button>
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doRenameBranch()}>
                  {t("git.renameBranch")}
                </button>
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doDeleteBranch()}>
                  {t("git.deleteBranch")}
                </button>
                <div className="gv-menu-sep" />
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doStashPush()}>
                  {t("git.stashPush")}
                </button>
                <button className="gv-menu-item" disabled={busy !== null} onClick={() => void doUndoCommit()}>
                  {t("git.undoCommit")}
                </button>
              </div>
            )}
          </div>
        </span>
      </div>

      <div className="gv-meta">
        {busy && (
          <span className="gv-busy">
            <SpinIcon size={12} />
            {BUSY_LABEL[busy] ?? t("git.busyDefault")}
          </span>
        )}
        {status && (
          <>
            {status.upstream && (
              <span className="gv-meta-item">
                ↑{status.ahead} ↓{status.behind}
              </span>
            )}
            {status.conflicts > 0 && <span className="gv-meta-item warn">{t("ov.conflicts", { n: status.conflicts })}</span>}
          </>
        )}
      </div>

      {status?.operation && (
        <div className="gv-operation" role="status">
          <span className="gv-operation-title">
            {t(status.operation === "rebase" ? "git.opRebase" : "git.opMerge")}
          </span>
          {status.conflicts > 0 && (
            <span className="gv-operation-hint">{t("git.opResolveHint", { n: status.conflicts })}</span>
          )}
          <div className="gv-operation-actions">
            <button
              type="button"
              className="gv-op-btn"
              disabled={busy !== null || status.conflicts > 0}
              title={status.conflicts > 0 ? t("git.opResolveHint", { n: status.conflicts }) : undefined}
              onClick={() => void doOperation("continue")}
            >
              {t("git.opContinue")}
            </button>
            <button
              type="button"
              className="gv-op-btn danger"
              disabled={busy !== null}
              onClick={() => void doOperation("abort")}
            >
              {t("git.opAbort")}
            </button>
          </div>
        </div>
      )}

      <div className="gv-commit">
        <div className="gv-commit-box">
          <div className="gv-commit-msg-row">
            {!commitMsg && (
              <span className="git-commit-placeholder" aria-hidden="true">
                {t("git.commitPlaceholder", { branch: status?.branch ?? "main" })}
              </span>
            )}
            <textarea
              ref={msgRef}
              rows={1}
              className={`git-commit-msg ${commitMsg ? "has-value" : "is-empty"}`}
              placeholder={t("git.commitPlaceholder", { branch: status?.branch ?? "main" })}
              value={commitMsg}
              onChange={(e) => {
                // 增高交给下面依赖 commitMsg 的 useEffect：这里再量一次 scrollHeight
                // 等于每键多做一次强制同步布局，纯属白花时间
                setCommitMsg(e.target.value);
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void doCommit();
              }}
            />
            {/* AI 生成提交信息：置于输入框内右上角 */}
            <button
              className="icon-btn ai-btn gv-commit-ai"
              title={t("git.aiGen")}
              onClick={() => void doGenerate()}
              disabled={busy !== null}
            >
              {busy === "ai" ? <SpinIcon size={14} /> : <SparkleIcon />}
            </button>
          </div>
          <div className="gv-commit-bar">
            <div
              className={`gv-commit-split-btn ${busy !== null || !canCommit ? "disabled" : ""}`}
              ref={commitMenuRef}
            >
              <button
                className="gv-commit-main"
                onClick={() => void doCommit("commit")}
                disabled={busy !== null || !canCommit}
              >
                {busy === "commit" ? <SpinIcon /> : <CheckIcon />}
                <span>
                  {busy === "commit" ? t("git.committing") : staged.length > 0 ? t("git.commitCount", { n: staged.length }) : t("git.commit")}
                </span>
              </button>
              <span className="gv-commit-divider" />
              <button
                className={`gv-commit-caret ${commitMenuOpen ? "open" : ""}`}
                title={t("git.commitMore")}
                disabled={busy !== null || !canCommit}
                onClick={() => setCommitMenuOpen((o) => !o)}
              >
                <ChevronDownIcon />
              </button>
              {commitMenuOpen && (
                <div
                  className="gv-commit-menu"
                  ref={commitMenuElRef}
                  style={
                    commitMenuPos
                      ? { left: commitMenuPos.left, top: commitMenuPos.top }
                      : { left: 0, top: 0, visibility: "hidden" }
                  }
                >
                  <button className="gv-menu-item" onClick={() => void doCommit("commit")}>
                    {t("git.commit")}
                  </button>
                  <button className="gv-menu-item" onClick={() => void doCommit("sync")}>
                    {t("git.commitSync")}
                  </button>
                  <button className="gv-menu-item" onClick={() => void doCommit("push")}>
                    {t("git.commitPush")}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="gv-list" ref={listRef}>
        {loading ? (
          <div className="sidebar-hint">{t("tree.loading")}</div>
        ) : !status ? (
          <div className="sidebar-hint">{t("git.readFail")}</div>
        ) : status.files.length === 0 && !logs && !remotes ? (
          <div className="sidebar-hint">{t("git.clean")}</div>
        ) : (
          <>
            {staged.length > 0 && (
              <>
                <div className="gv-group-head" onClick={() => toggleGroup("staged")}>
                  <Chevron open={groupOpen("staged")} size={15} />
                  <span className="gv-group">{t("git.stagedGroup", { n: staged.length })}</span>
                  <span className="gv-group-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="icon-btn"
                      title={t("git.unstageAll")}
                      disabled={busy !== null}
                      onClick={() => void doStageAll(false)}
                    >
                      <MinusIcon />
                    </button>
                  </span>
                </div>
                <Collapse open={groupOpen("staged")}>
                {staged.map((f) => (
                  <FileRow
                    key={`s-${f.path}`}
                    f={f}
                    busy={busy !== null}
                    onOpenDiff={onOpenDiff}
                    onStage={doStage}
                    onDiscard={discardOne}
                    onContext={openFileMenu}
                  />
                ))}
                </Collapse>
              </>
            )}
            {unstaged.length > 0 && (
              <>
                <div className="gv-group-head" onClick={() => toggleGroup("changes")}>
                  <Chevron open={groupOpen("changes")} size={15} />
                  <span className="gv-group">{t("git.changesGroup", { n: unstaged.length })}</span>
                  <span className="gv-group-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="icon-btn"
                      title={t("git.stageAll")}
                      disabled={busy !== null}
                      onClick={() => void doStageAll(true)}
                    >
                      <PlusIcon />
                    </button>
                    <button
                      className="icon-btn"
                      title={t("git.discardAll")}
                      disabled={busy !== null}
                      onClick={() =>
                        void doDiscard(
                          unstaged.filter((f) => f.worktree).map((f) => f.path),
                          t("git.discardAll"),
                        )
                      }
                    >
                      <UndoIcon />
                    </button>
                  </span>
                </div>
                <Collapse open={groupOpen("changes")}>
                {unstaged.map((f) => (
                  <FileRow
                    key={`u-${f.path}`}
                    f={f}
                    busy={busy !== null}
                    onOpenDiff={onOpenDiff}
                    onStage={doStage}
                    onDiscard={discardOne}
                    onContext={openFileMenu}
                  />
                ))}
                </Collapse>
              </>
            )}
            {remotes && (
              <div className="gv-remotes">
                <div className="gv-group-head" onClick={() => toggleGroup("remotes")}>
                  <Chevron open={groupOpen("remotes")} size={15} />
                  <span className="gv-group">{t("git.remotesTitle", { n: remotes.length })}</span>
                  <span className="gv-group-actions" onClick={(e) => e.stopPropagation()}>
                    <button
                      className="icon-btn"
                      title={t("git.addRemote")}
                      disabled={busy !== null}
                      onClick={() => void doAddRemote()}
                    >
                      <PlusIcon />
                    </button>
                  </span>
                </div>
                <Collapse open={groupOpen("remotes")}>
                {remotes.length === 0 ? (
                  <div className="sidebar-hint">{t("git.remotesEmpty")}</div>
                ) : (
                  remotes.map((r) => (
                    <div
                      key={r.name}
                      className="git-remote-item"
                      title={r.push_url !== r.url ? `${r.name}\n${r.url}\n（push：${r.push_url}）` : `${r.name}\n${r.url}`}
                    >
                      <span className="git-remote-name">{r.name}</span>
                      <span className="git-remote-url">{r.url}</span>
                      <span className="git-remote-actions">
                        <button
                          className="icon-btn"
                          title={t("git.editRemoteUrl")}
                          disabled={busy !== null}
                          onClick={() => void doSetRemoteUrl(r.name, r.url)}
                        >
                          <PencilIcon />
                        </button>
                        <button
                          className="icon-btn"
                          title={t("git.removeRemote")}
                          disabled={busy !== null}
                          onClick={() => void doRemoveRemote(r.name)}
                        >
                          <MinusIcon />
                        </button>
                      </span>
                    </div>
                  ))
                )}
                </Collapse>
              </div>
            )}
            {stashes && stashes.length > 0 && (
              <div className="gv-stashes">
                <div className="gv-group-head" onClick={() => toggleGroup("stash")}>
                  <Chevron open={groupOpen("stash")} size={15} />
                  <span className="gv-group">{t("git.stashTitle", { n: stashes.length })}</span>
                </div>
                <Collapse open={groupOpen("stash")}>
                  {stashes.map((s) => (
                    <div key={s.oid} className="gv-stash-item">
                      <span className="gv-stash-msg" title={s.message}>{s.message}</span>
                      <span className="gv-stash-actions">
                        <button className="gv-op-btn" disabled={busy !== null} onClick={() => void doStashAction(s.index, "apply")}>
                          {t("git.stashApplyShort")}
                        </button>
                        <button className="gv-op-btn" disabled={busy !== null} onClick={() => void doStashAction(s.index, "pop")}>
                          {t("git.stashPopShort")}
                        </button>
                        <button className="gv-op-btn danger" disabled={busy !== null} onClick={() => void doStashAction(s.index, "drop")}>
                          {t("git.stashDropShort")}
                        </button>
                      </span>
                    </div>
                  ))}
                </Collapse>
              </div>
            )}
          </>
        )}
      </div>

      {/* 最近提交：独立成块（高度由顶边手柄拖拽），不再和变更列表挤同一个滚动区 */}
      {logs && (
        <div className={`gv-log ${logResizing ? "dragging" : ""}`}>
          {/* 手柄只在展开时存在：收起状态这块只剩标题行，贴在侧栏底部，没有可调的高度 */}
          {groupOpen("log") && (
            <span
              className="gv-log-resizer"
              data-resize="y"
              title={t("git.logResize")}
              onMouseDown={startLogResize}
              onDoubleClick={() => {
                // 双击复原默认高度（手柄 title 里承诺了）
                setLogHeight(GIT_LOG_DEFAULT_H);
                localStorage.setItem("ark.gitLog.height", String(GIT_LOG_DEFAULT_H));
              }}
              data-dragging={logResizing || undefined}
            />
          )}
          <div className="gv-group-head" onClick={() => toggleGroup("log")}>
            <Chevron open={groupOpen("log")} size={15} />
            <span className="gv-group">{t("git.recent")}</span>
          </div>
          <Collapse open={groupOpen("log")}>
          <div className="gv-log-body" ref={logBodyRef} style={{ height: logHeight }}>
          {logs.length === 0 ? (
            <div className="sidebar-hint">{t("git.noCommits")}</div>
          ) : (
            logs.map((l, index) => {
              const files = commitFiles[l.id];
              const graphRow = commitGraph.rows[index];
              // 只为当前行实际存在的轨道预留宽度。此前使用整段历史的
              // 最大轨道数，导致普通单线提交与标题之间也留下大块空白。
              const graphWidth = Math.min(76, 10 + (graphRow?.laneCount ?? 1) * 11);
              const [subject = l.short_id, ...bodyLines] = l.message.split("\n");
              const body = bodyLines.join("\n").trim();
              return (
                <div key={l.id} className={`git-log-wrap ${openCommit === l.id ? "open" : ""}`}>
                  <div
                    className="git-log-item"
                    role="button"
                    tabIndex={0}
                    title={`${l.message}\n${l.author} · ${logTimes.get(l.id) ?? ""}\n${t("git.commitExpand")}`}
                    onClick={() => toggleCommit(l.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        toggleCommit(l.id);
                      }
                    }}
                  >
                    {graphRow && <GitGraphCell row={graphRow} width={graphWidth} />}
                    <span className="git-log-content">
                      <span className="git-log-subject-row">
                        <span className="git-log-msg">{subject}</span>
                        {l.refs.map((ref) => (
                          <span key={`${ref.kind}-${ref.name}`} className={`git-ref-label ${ref.kind}`} title={ref.name}>
                            {ref.kind === "head" && <span className="git-ref-head-dot" />}
                            {ref.name}
                          </span>
                        ))}
                        <span className="git-log-author">{l.author || t("git.unknownAuthor")}</span>
                        {l.parents.length > 1 && <span className="git-merge-mark">{t("git.mergeCommit")}</span>}
                      </span>
                    </span>
                    <Chevron open={openCommit === l.id} size={11} />
                  </div>
                  <Collapse open={openCommit === l.id} innerStyle={{ marginLeft: graphWidth + 8 }}>
                    <div className="git-commit-detail">
                      <div className="git-commit-identity">
                        {l.author || t("git.unknownAuthor")} · {logTimes.get(l.id) ?? ""}
                      </div>
                      {body && <div className="git-commit-body">{body}</div>}
                      <div className="git-commit-summary">
                        {(() => {
                          const stat = commitStats[l.id];
                          if (!stat || stat === "loading") return <span className="git-commit-stat-loading">…</span>;
                          if (stat === "error") return <span>{t("git.commitStatFailed")}</span>;
                          return (
                            <>
                              <span>{t("git.commitChanged", { n: stat.changed_files })}</span>
                              <span className="git-stat-add">+{stat.additions}</span>
                              <span className="git-stat-del">−{stat.deletions}</span>
                            </>
                          );
                        })()}
                        <button
                          className="git-hash-copy"
                          title={t("git.copyHash")}
                          onClick={(e) => {
                            e.stopPropagation();
                            void navigator.clipboard.writeText(l.id)
                              .then(() => onToast(t("git.hashCopied")))
                              .catch(() => onToast(t("tab.copyFailed")));
                          }}
                        >
                          <span>{l.short_id}</span>
                          <CopyIcon />
                        </button>
                      </div>
                      <div className="git-commit-files">
                      {files === undefined || files === "loading" ? (
                        <div className="sidebar-hint">{t("git.commitLoading")}</div>
                      ) : files === "error" ? (
                        <div className="sidebar-hint">{t("git.commitLoadFail")}</div>
                      ) : files.length === 0 ? (
                        <div className="sidebar-hint">{t("git.commitNoFiles")}</div>
                      ) : (
                        files.map((f) => (
                          <div
                            key={f.path}
                            className="git-commit-file"
                            role="button"
                            tabIndex={0}
                            title={`${f.path}（${CF_LABEL[f.status] ?? f.status}）\n${t("git.diffTitle")}`}
                            onClick={() => onOpenCommitFile(f.path, l.short_id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                onOpenCommitFile(f.path, l.short_id);
                              }
                            }}
                          >
                            <span className={`git-letter git-letter-cf-${f.status.toLowerCase()}`}>
                              {f.status}
                            </span>
                            <span className="git-commit-file-path">{f.path}</span>
                          </div>
                        ))
                      )}
                      </div>
                    </div>
                  </Collapse>
                </div>
              );
            })
          )}
          </div>
          </Collapse>
        </div>
      )}
      {fileMenu && (
        <div
          ref={fileMenuRef}
          className="ctx-menu"
          role="menu"
          style={{ left: fileMenu.x, top: fileMenu.y }}
          // 阻断 mousedown 冒泡：window 关闭器会在 click 之前卸载菜单，不阻断则点击落空
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {fileMenuItems.map((item) => (
            <div key={item.label} role="presentation" style={{ display: "contents" }}>
              {item.sep && <div className="ctx-sep" />}
              <button
                type="button"
                role="menuitem"
                className={`ctx-item ${item.danger ? "danger" : ""}`}
                disabled={busy !== null}
                onClick={(e) => {
                  e.stopPropagation();
                  item.onClick();
                }}
              >
                {item.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
