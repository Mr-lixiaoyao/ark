import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  listDir,
  listDirs,
  clipboardFilePaths,
  clipboardGetFiles,
  clipboardSetFiles,
  copyInto,
  moveInto,
  pathType,
  type InternalClipboard,
  type TreeNode,
} from "../api";
import { useT } from "../i18n";
import { isPathInProject, revealAncestorDirectories } from "../tree-reveal";
import { affectedDirs, applyDirListings, mergeDirListing } from "../tree-refresh";
import { logAdd } from "../api";
import { Chevron, CollapseAllIcon } from "./Chevron";
import { FileBadge } from "./FileBadge";

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

/** 外部文件分组高度范围（顶边拖拽调高，localStorage 持久化） */
const EXTERNAL_DEFAULT_H = 180;
const EXTERNAL_MIN_H = 60;
/** 拖拽上限按侧栏可用高度动态计算，这里只留头部/工具栏/主区的保底空间 */
const EXTERNAL_RESERVE_H = 170;

const NewFileIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z" />
    <path d="M14 3v6h6" />
    <path d="M12 12v6M9 15h6" />
  </svg>
);
const NewFolderIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M20 20a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 4.9A2 2 0 0 0 7.93 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2Z" />
    <path d="M12 11v6M9 14h6" />
  </svg>
);
const RevealIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M7 17 17 7" />
    <path d="M8 7h9v9" />
  </svg>
);
const RefreshIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
    <path d="M21 3v6h-6" />
  </svg>
);
const CloseIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <path d="M18 6 6 18M6 6l12 12" />
  </svg>
);

type FolderKind = "source" | "dependency" | "config" | "build" | "test" | "docs" | "assets" | "default";

/** 常见工程目录分类：用于图标颜色 + 形状标记，不改变排序或文件操作。 */
function folderKind(name: string): FolderKind {
  const n = name.toLowerCase();
  if (["src", "source", "sources", "app", "apps", "lib", "libs", "packages", "crates"].includes(n) || /-(adapter|service|api|server|client|web)$/.test(n)) return "source";
  if (["node_modules", "vendor", "vendors", ".venv", "venv", "deps", "third_party"].includes(n) || n.endsWith("repo") || n.endsWith("-store")) return "dependency";
  if (["config", "configs", "settings", ".config", ".devcontainer", ".github", ".idea", ".vscode"].includes(n)) return "config";
  if (["dist", "build", "target", "out", "output", "coverage", ".next", ".turbo", "scripts", "tools", "bin"].includes(n)) return "build";
  if (["test", "tests", "__tests__", "spec", "specs", "fixtures"].includes(n)) return "test";
  if (["docs", "doc", "documentation", "examples", "example"].includes(n)) return "docs";
  if (["public", "assets", "static", "images", "media", "resources"].includes(n)) return "assets";
  return "default";
}

/** 目录角色不能只靠颜色区分：叠加一枚小型线框语义标记。 */
function FolderKindMark({ kind }: { kind: FolderKind }) {
  if (kind === "default") return null;
  const paths: Record<Exclude<FolderKind, "default">, React.ReactNode> = {
    source: <path d="M3 2 1.2 4 3 6M5 2l1.8 2L5 6" />,
    dependency: <><rect x="1.2" y="1.2" width="2.2" height="2.2" rx=".3" /><rect x="4.6" y="4.6" width="2.2" height="2.2" rx=".3" /><path d="M3.4 2.3h1.1a1 1 0 0 1 1 1v1.3" /></>,
    config: <><path d="M1.2 2h5.6M1.2 4h5.6M1.2 6h5.6" /><circle cx="3" cy="2" r=".6" /><circle cx="5.2" cy="4" r=".6" /><circle cx="2.4" cy="6" r=".6" /></>,
    build: <path d="m1.4 6.5 2.2-2.2m.3-.3 1.8-1.8M4.8 1.3l1.9 1.9M1 5.9l1.1 1.1" />,
    test: <path d="M2.5 1.2h3M3.2 1.2v2L1.5 6a.7.7 0 0 0 .6 1h3.8a.7.7 0 0 0 .6-1L4.8 3.2v-2" />,
    docs: <path d="M1.5 1.5h5v5h-5zM2.5 2.7h3M2.5 4h3M2.5 5.3h2" />,
    assets: <><rect x="1.2" y="1.5" width="5.6" height="5" rx=".7" /><circle cx="2.8" cy="3" r=".5" /><path d="m1.8 5.8 1.5-1.5 1 1 1-1 1 1.1" /></>,
  };
  return <svg className="folder-kind-mark" viewBox="0 0 8 8" fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind]}</svg>;
}

function FolderIcon({ open, kind }: { open: boolean; kind: FolderKind }) {
  return (
    <svg className={`folder-icon folder-${kind}`} width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      {open ? (
        <path d="M1.2 5.2h13.6l-1.35 7.3H2.1L1.2 5.2Z" />
      ) : (
        <path d="M1.5 3.5h4l1.5 2h7.5v7h-13z" opacity="0.92" />
      )}
    </svg>
  );
}

interface MenuState {
  x: number;
  y: number;
  node: TreeNode | null; // null = 项目根
}

/** 路径末段（文件名/目录名） */
function baseNameOf(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? p : p.slice(i + 1);
}

/**
 * Compact Folders（VS Code 同款）：从 start 目录起，若其已加载且恰好只有一个
 * 子目录，则把路径链压缩显示为 A/B/C。返回链上除 start 外的后续目录路径；
 * 遇到"未加载 / 子项数≠1 / 子项不是目录"即停。
 */
function compactTail(map: Map<string, TreeNode[]>, start: string): string[] {
  const tail: string[] = [];
  let cur = start;
  for (;;) {
    const kids = map.get(cur);
    if (!kids || kids.length !== 1 || kids[0].kind !== "dir") break;
    cur = kids[0].path;
    tail.push(cur);
  }
  return tail;
}

/** 树节点：memo 化——同层其他目录加载/展开时，未受影响的节点跳过重渲染 */
const FileNode = memo(function FileNode({
  node,
  depth,
  expanded,
  childrenMap,
  loadingDirs,
  highlightPath,
  selection,
  cutPaths,
  onToggle,
  onLoad,
  onOpen,
  onClick,
  onContextMenu,
  onDelete,
  /** 关闭按钮（仅外部文件分组传入）：点击后关闭对应标签，不触发行点击 */
  onClose,
}: {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  childrenMap: Map<string, TreeNode[]>;
  loadingDirs: Set<string>;
  /** 当前激活 tab 对应的文件路径：只高亮已渲染节点，不自动展开或滚动 */
  highlightPath: string | null;
  /** 多选区：路径 → 节点（保留点击顺序，供粘贴目标推断/批量操作） */
  selection: Map<string, TreeNode>;
  /** 剪切待粘贴（⌘X）的路径集合：半透明标记 */
  cutPaths: Set<string>;
  onToggle: (path: string) => void;
  /** 触加载入一个目录（懒加载层级深处时，自动预载唯一子目录链） */
  onLoad: (path: string, silent?: boolean) => void;
  onOpen: (node: TreeNode) => void;
  /** 节点点击（统一走父组件：普通=单选+打开/展开，⌘=加减选，⇧=范围选） */
  onClick: (e: React.MouseEvent, node: TreeNode) => void;
  onContextMenu: (e: React.MouseEvent, node: TreeNode) => void;
  /** 键盘 Delete/Backspace 删除（走 App 的确认框流程） */
  onDelete: (node: TreeNode) => void;
  onClose?: () => void;
}) {
  const t = useT();
  const isDir = node.kind === "dir";
  const isHidden = node.name.startsWith(".");
  const dirKind = isDir ? folderKind(node.name) : null;
  const isOpen = isDir && expanded.has(node.path);
  const kids = isDir ? childrenMap.get(node.path) : undefined;
  const kidsLoading = isDir && isOpen && loadingDirs.has(node.path);
  const selected = selection.has(node.path);
  const cut = cutPaths.has(node.path);

  // 紧凑折叠：本目录已展开且唯一子项是目录 → 链式压缩显示 A/B/C，
  // 实际内容渲染链末端目录的 children，避免深层目录逐级点开
  let compactDisplay: string | null = null;
  let compactTarget: string | null = null;
  let compactTitle: string | null = null;
  if (isDir && isOpen && kids && kids.length === 1 && kids[0].kind === "dir") {
    const first = kids[0];
    const tail = compactTail(childrenMap, first.path);
    // 显示名 = 自身 + 唯一子目录 + 其下的链（tail 从 first 之下开始，first 需手动拼上）
    compactDisplay = [node.name, first.name, ...tail.map(baseNameOf)].join("/");
    compactTarget = tail.length > 0 ? tail[tail.length - 1] : first.path;
    compactTitle = compactTarget;
  }
  // 生效的 children 来源：压缩时用链末端，否则用自身
  const effKids = compactTarget ? childrenMap.get(compactTarget) : kids;
  const effLoading = compactTarget ? loadingDirs.has(compactTarget) : kidsLoading;

  // 自动预载压缩链末端：处于紧凑折叠且链末端目录未加载时触发加载——
  // 每层加载完重渲染后继续沿链推进（compactTarget 随 childrenMap 更新而延伸），
  // 直到链末端出现可显示的内容。修复：不能只看首层唯一子目录，否则链中部加载后
  // 末端永远不会被加载、内容空白。
  useEffect(() => {
    if (!isDir || !isOpen) return;
    if (compactTarget && !childrenMap.has(compactTarget) && !loadingDirs.has(compactTarget)) {
      // 静默预载：这是"顺手把链末端补齐"而不是用户手动展开了这一层。
      // 非 silent 会先挂一行"加载中"再随响应拔掉，展开任何单子目录链
      // （src → components）都抖一次；reveal 深层未加载路径时同样走这里。
      onLoad(compactTarget, true);
    }
  }, [isDir, isOpen, compactTarget, childrenMap, loadingDirs, onLoad]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <div
        className={`tree-node ${isDir ? "tree-dir" : "tree-file"} ${isHidden ? "tree-hidden" : ""} ${compactTarget ? "tree-compact" : ""} ${highlightPath === node.path ? "tree-active" : ""} ${selected ? "tree-selected" : ""} ${cut ? "tree-cut" : ""}`}
        data-path={node.path}
        style={{ paddingLeft: depth * 10 + 8 }}
        role="button"
        tabIndex={0}
        aria-expanded={isDir ? isOpen : undefined}
        title={compactTitle ?? node.path}
        onClick={(e) => onClick(e, node)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (isDir) onToggle(node.path);
            else onOpen(node);
          } else if (e.key === "Delete" || e.key === "Backspace") {
            // 节点聚焦时按删除键（macOS 键盘 Delete 即 Backspace）：
            // 节点在多选区内则删除整个选区
            e.preventDefault();
            onDelete(node);
          }
        }}
        onContextMenu={(e) => onContextMenu(e, node)}
      >
        <span className="tree-arrow">{isDir ? <Chevron open={isOpen} size={15} /> : null}</span>
        {isDir ? (
          <span className={`tree-icon folder-kind-${dirKind}`}>
            <FolderIcon open={isOpen} kind={dirKind ?? "default"} />
            <FolderKindMark kind={dirKind ?? "default"} />
          </span>
        ) : (
          <span className="tree-icon">
            <FileBadge name={node.name} />
          </span>
        )}
        <span className="tree-name">{compactDisplay ?? node.name}</span>
        {node.status && (
          <span className={`tree-status git-${node.status}`} title={node.status}>
            {node.status}
          </span>
        )}
        {onClose && (
          <button
            type="button"
            className="tree-close-btn"
            title={t("tree.external.close")}
            aria-label={`${t("tree.external.close")} — ${node.name}`}
            // 阻断冒泡：行 click 会打开文件/改选区，window 的 mousedown 关闭器与此无关
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            <CloseIcon />
          </button>
        )}
      </div>
      {isOpen && effLoading && (
        <div className="tree-node tree-info" style={{ paddingLeft: (depth + 1) * 10 + 8 }}>
          {t("tree.loading")}
        </div>
      )}
      {isOpen &&
        effKids?.map((c) => (
          <FileNode
            key={c.path}
            node={c}
            depth={depth + 1}
            expanded={expanded}
            childrenMap={childrenMap}
            loadingDirs={loadingDirs}
            highlightPath={highlightPath}
            selection={selection}
            cutPaths={cutPaths}
            onToggle={onToggle}
            onLoad={onLoad}
            onOpen={onOpen}
            onClick={onClick}
            onContextMenu={onContextMenu}
            onDelete={onDelete}
          />
        ))}
    </>
  );
});

export const FileTree = memo(function FileTree({
  projectPath,
  refresh,
  highlightPath,
  revealRequest,
  externalFiles,
  onCloseExternal,
  pasteSignal,
  selectAllSignal,
  onOpenFile,
  onRefresh,
  onNewFile,
  onNewDir,
  onRename,
  onDelete,
  onReveal,
  onOpenTerminal,
  onError,
  onToast,
}: {
  projectPath: string;
  /**
   * 外部刷新信号：seq 变化即刷新一次。
   * paths === null → 整树刷新（切项目 / git 操作 / 手动刷新）；paths 为变更路径
   * → 增量刷新，只重读这些路径所在且已加载的目录。
   */
  refresh: { seq: number; paths: string[] | null };
  /** 菜单栏 ⌘V（菜单拦截后 keydown 收不到）→ 非编辑区时自增，触发文件粘贴 */
  pasteSignal: number;
  /** 菜单栏 ⌘A → 焦点在文件树时自增，全选当前可见节点 */
  selectAllSignal: number;
  /** 当前激活 tab 的文件路径：只负责高亮已渲染节点 */
  highlightPath: string | null;
  /** 仅编辑器 Tab 点击时产生：展开祖先目录并滚动到目标文件 */
  revealRequest: { path: string; key: number } | null;
  /** 项目外打开的文件（拖入/外部路径）：在树底部"外部文件"分组展示 */
  externalFiles: { name: string; path: string }[];
  /** 关闭外部文件（= 关闭对应标签）：传入 tabId 即文件路径 */
  onCloseExternal: (tabId: string) => void;
  onOpenFile: (node: TreeNode) => void;
  /** 刷新树；带 paths（刚创建的文件）时走增量刷新，不带则整树刷新 */
  onRefresh: (paths?: string[]) => void;
  onNewFile: (dirPath: string) => void;
  onNewDir: (dirPath: string) => void;
  onRename: (node: TreeNode) => void;
  /** 删除：传入多选区（单选即长度 1 的数组） */
  onDelete: (nodes: TreeNode[]) => void;
  onReveal: (node: TreeNode) => void;
  onOpenTerminal: (dirPath: string) => void;
  onError: (msg: string) => void;
  onToast: (msg: string, type?: "success" | "warning") => void;
}) {
  const t = useT();
  // 目录缓存：路径 → 子项。项目根也在里面（键为 projectPath），这样根目录与普通
  // 目录共用一套读写/失效逻辑，增量刷新能一次合并提交、不会出现"根已更新但子目录还是旧的"
  const [childrenMap, setChildrenMap] = useState<Map<string, TreeNode[]>>(new Map());
  const rootNodes = childrenMap.get(projectPath) ?? null;
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<MenuState | null>(null);
  // 多选区：路径 → 节点。Map 保持点击顺序（⇧ 范围选、⌘ 加减选、普通点击重置）
  const [selection, setSelection] = useState<Map<string, TreeNode>>(() => new Map());
  // 剪切待粘贴标记（仅视觉；真实状态在 Rust 侧应用内剪贴板）
  const [cutPaths, setCutPaths] = useState<Set<string>>(() => new Set());
  // ⇧ 范围选择的锚点（最近一次普通/⌘ 点击的节点）
  const anchorRef = useRef<string | null>(null);
  // 整树刷新时自增：丢弃刷新前发出的过期响应
  const seqRef = useRef(0);
  // toggle/刷新回调用 ref 读取最新缓存：身份稳定（FileNode memo 生效），
  // 且不会因渲染闭包过期读到旧值
  const childrenMapRef = useRef(childrenMap);
  childrenMapRef.current = childrenMap;
  // 外部文件分组：折叠态 / 高度均持久化。分组钉在侧栏底部，独立滚动，
  // 顶边拖拽手柄可调高度（同底部面板的 resizer 模式）
  const [externalCollapsed, setExternalCollapsed] = useState(() => localStorage.getItem("ark.treeExternal.collapsed") === "1");
  const [externalHeight, setExternalHeight] = useState(() => {
    const n = Number(localStorage.getItem("ark.treeExternal.height"));
    return Number.isFinite(n) && n >= EXTERNAL_MIN_H ? n : EXTERNAL_DEFAULT_H;
  });
  const [externalResizing, setExternalResizing] = useState(false);

  /**
   * 读取一个目录并合并进缓存。
   * silent：刷新触发的重读不显示"正在加载"——旧内容会一直留在屏幕上直到新列表
   * 返回，多挂一行提示只会让树看起来在抖。
   */
  const loadDir = useCallback(
    async (path: string, force: boolean, silent = false) => {
      const seq = seqRef.current;
      if (!silent) setLoadingDirs((prev) => new Set(prev).add(path));
      try {
        const nodes = await listDir(path, force);
        if (seq !== seqRef.current) return; // 过期响应丢弃
        // 经 mergeDirListing 写入：顺带清掉该目录下已消失的子目录缓存，
        // 避免目录被删后重建时命中旧缓存显示过期内容
        setChildrenMap((prev) => mergeDirListing(prev, path, nodes) ?? prev);
      } catch (e) {
        if (seq !== seqRef.current) return;
        if (path === projectPath) {
          onError(String(e));
        }
        // 加载失败按空目录缓存：避免紧凑折叠的自动加载 effect 无限重试。
        // 注意只写这一个键，不清空整棵树——项目根读取失败也不该让树整体消失
        setChildrenMap((prev) => new Map(prev).set(path, []));
      } finally {
        if (seq === seqRef.current) {
          setLoadingDirs((prev) => {
            // silent 重读（含 reveal 的巡检）从头到尾没往集合里加过这个 path，
            // 无条件 new Set 会平白换掉引用，让 FileNode 的 memo 全部失效、
            // 每次点文件都整树重渲染一遍（内容不变、只换来一次无谓 reconcile）
            if (!prev.has(path)) return prev;
            const next = new Set(prev);
            next.delete(path);
            return next;
          });
        }
      }
    },
    [projectPath, onError],
  );

  // 挂载时加载根目录
  useEffect(() => {
    void loadDir(projectPath, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 整树刷新（切项目 / git 操作 / 手动刷新）：重读根目录 + 全部已展开目录。
  // 不预先清空缓存：旧内容留在屏幕上，新列表到了逐个替换，避免整棵树塌成只剩根再长回来。
  // 注意：expanded 必须经 ref 读取——refreshAll 若直接依赖 expanded，身份会随每次
  // 展开/折叠变化，导致下方 effect 在每次 toggle 时都误触发整树全量刷新。
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const refreshAll = useCallback(() => {
    seqRef.current += 1;
    const seq = seqRef.current;
    // 丢弃在途加载的「正在加载」标记：它们的响应已被 seq 作废，finally 里不会再清
    // （seq 守卫），留着会变成永不消失的加载行、还会挡住该目录后续的展开加载
    setLoadingDirs(new Set());
    // 一次 listDirs 批量读回根 + 全部已展开目录。逐个 loadDir 会把 force 语义
    // 原样传给后端，而 force = 跳缓存重扫：N 个已展开目录就是 N 次全仓
    // git status，且都在 STATUS_CACHE 的全局锁上串行（大仓库上表现为
    // 「每按一次 git 操作，树就卡一两秒」）。批量接口那边按仓库根去重，只扫一次。
    const targets = [projectPath, ...[...expandedRef.current].filter((p) => p !== projectPath)];
    void (async () => {
      try {
        const listings = await listDirs(targets, true);
        if (seq !== seqRef.current) return; // 期间又刷新过，这批作废
        setChildrenMap((prev) => applyDirListings(projectPath, prev, listings).map);
      } catch (e) {
        // 整批失败（极少见）：退回逐个重读，至少让根目录跟上；这里不递归
        // 调用 refreshAll，避免失败时反复重试
        if (seq !== seqRef.current) return;
        void loadDir(projectPath, true, true);
        onError?.(String(e));
      } finally {
        if (seq === seqRef.current) setLoadingDirs(new Set());
      }
    })();
  }, [loadDir, projectPath, onError]);

  /**
   * 增量刷新：watcher 报来的一批变更路径 → 只重读「变更所在 + 已加载」的目录，
   * 一次 IPC 拿回全部结果后合并提交。未展开的目录不读（展开时会读到最新）。
   */
  const refreshDirs = useCallback(
    async (paths: string[]) => {
      const targets = affectedDirs(
        projectPath,
        paths,
        (dir) => dir === projectPath || childrenMapRef.current.has(dir),
      );
      if (targets.length === 0) return; // 变更都在未展开区域，树无需动
      const seq = seqRef.current;
      try {
        const listings = await listDirs(targets);
        if (seq !== seqRef.current) return; // 期间发生过整树刷新，这批结果作废
        setChildrenMap((prev) => applyDirListings(projectPath, prev, listings).map);
      } catch {
        // 读取失败不打断使用：下一次事件或手动刷新兜底
      }
    },
    [projectPath],
  );

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (refresh.paths === null) refreshAll();
    else void refreshDirs(refresh.paths);
  }, [refresh, refreshAll, refreshDirs]);

  // toggle/openMenu 用 useCallback + ref 读取最新状态：身份稳定（FileNode memo 生效），
  // 且不会因渲染闭包过期读到旧 expanded/childrenMap
  const loadingDirsRef = useRef(loadingDirs);
  loadingDirsRef.current = loadingDirs;
  const toggle = useCallback(
    (path: string) => {
      const isOpen = expandedRef.current.has(path);
      setExpanded((prev) => {
        const next = new Set(prev);
        if (isOpen) next.delete(path);
        else next.add(path);
        return next;
      });
      if (!isOpen && !childrenMapRef.current.has(path) && !loadingDirsRef.current.has(path)) {
        void loadDir(path, false);
      }
      // 展开的目录作为后续粘贴的目标
      pasteTargetRef.current = path;
    },
    [loadDir],
  );

  // 文件树根节点用于多选范围计算。当前编辑器文件平时只做视觉高亮；文件、
  // Tab 或定义跳转产生独立 revealRequest 时，才展开祖先目录并滚动定位。
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!revealRequest) return;
    const target = revealRequest.path;
    if (!isPathInProject(projectPath, target)) return;
    let cancelled = false;
    let frame = 0;

    const reveal = async () => {
      const dirs = revealAncestorDirectories(projectPath, target);
      setExpanded((previous) => {
        // 目录都已在集合里时返回原引用：每次点击都新建 Set 会让 FileNode 的
        // memo 全部失效，整棵树跟着重渲染一遍（内容其实没变）
        if (dirs.every((dir) => previous.has(dir))) return previous;
        const next = new Set(previous);
        dirs.forEach((dir) => next.add(dir));
        return next;
      });
      // 根目录也必须等待：应用恢复现场时 Tab 激活可能早于 FileTree 首次根加载完成。
      // 但「已经有缓存的目录」只能用 silent 重读——reveal 是定位不是刷新，
      // 非 silent 会先插一行"加载中"再随响应拔掉，那次行高变化正是点文件时
      // 整树闪一下的来源（项目根不是 FileNode，这行只出现在已展开的祖先目录下）。
      // 未缓存的目录保持非 silent：那里本来就没有内容，提示行是有效的首载反馈。
      // 这里刻意不合并成一次 listDirs：reveal 命中的祖先通常早已缓存，内容没变时
      // mergeDirListing 返回原引用、不引起重渲染，批量读的收益近似为零；而批量会被
      // 最慢的那个目录拖住，定位链整体延后（首载提示反而挂得更久）。
      const cached = childrenMapRef.current;
      await Promise.all([
        loadDir(projectPath, false, cached.has(projectPath)),
        ...dirs.map((dir) => loadDir(dir, false, cached.has(dir))),
      ]);
      if (cancelled) return;
      // React 提交、紧凑目录预载和侧栏布局可能跨多帧完成；短暂重试直到节点出现，
      // 避免恢复现场/深层目录下偶发只高亮却不滚动。
      const scrollWhenReady = (attempt: number) => {
        if (cancelled) return;
        const element = rootRef.current?.querySelector(`[data-path="${CSS.escape(target)}"]`);
        if (element) {
          element.scrollIntoView({ block: "nearest" });
          return;
        }
        if (attempt < 30) frame = window.requestAnimationFrame(() => scrollWhenReady(attempt + 1));
      };
      frame = window.requestAnimationFrame(() => scrollWhenReady(0));
    };
    void reveal();
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [revealRequest?.key, projectPath, loadDir]);

  // 点击/右键别处时关闭菜单
  useEffect(() => {
    const close = () => setMenu(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("resize", close);
    };
  }, []);

  // 粘贴目标目录：最近一次展开/右键的目录，否则项目根。
  // 注意：仅当多选区为空时才用它——选区非空时粘贴目标由选区推断（见 defaultPasteTarget）
  const pasteTargetRef = useRef(projectPath);
  useEffect(() => {
    pasteTargetRef.current = projectPath;
    setSelection(new Map());
    setCutPaths(new Set());
  }, [projectPath]);

  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  /** 路径 → 父目录（用于"粘贴到所选文件的所在目录"） */
  const dirNameOf = (p: string) => {
    const i = p.lastIndexOf("/");
    return i <= 0 ? p : p.slice(0, i);
  };

  /** 无显式目标时的粘贴目录：选区里的第一个非源目录 > 第一个节点的同级目录 >
   *  最近展开/右键的目录。sources = 剪贴板内容路径：选区本身就是剪贴板内容
   *  （⌘C/⌘X 后直接 ⌘V）时目标是其父目录（同级粘贴，Finder 同语义），
   *  否则把目录粘进它自己里面会报「不能复制到自身内部」 */
  const resolvePasteTarget = useCallback((sources: string[] = []): string => {
    const nodes = [...selectionRef.current.values()];
    if (nodes.length > 0) {
      const isSource = (p: string) => sources.some((s) => p === s || p.startsWith(s + "/"));
      const dirNode = nodes.find((n) => n.kind === "dir" && !isSource(n.path));
      if (dirNode) return dirNode.path;
      return dirNameOf(nodes[0].path);
    }
    return pasteTargetRef.current || projectPath;
  }, [projectPath]);

  /** 当前渲染顺序的可见节点（⇧ 范围选择按此序取区间；kind 从 DOM 类名读取，
   * 兼容搜索态/外部文件分组——childrenMap 只缓存目录子项，查不到文件节点） */
  const visibleOrder = (): { name: string; path: string; kind: "file" | "dir" }[] => {
    const els = rootRef.current?.querySelectorAll<HTMLElement>("[data-path]");
    return els
      ? Array.from(els, (el) => {
          const p = el.dataset.path ?? "";
          return {
            name: p.split("/").pop() ?? p,
            path: p,
            kind: el.classList.contains("tree-dir") ? ("dir" as const) : ("file" as const),
          };
        }).filter((n) => n.path)
      : [];
  };

  /** 节点点击统一入口：
   * · ⌘/Ctrl 点击：加入/移出选区（不展开、不打开）
   * · ⇧ 点击：从锚点到本节点按可见顺序范围选择
   * · 普通点击：重置为单选；目录照常折叠/展开，文件照常打开 */
  const handleNodeClick = useCallback(
    (e: React.MouseEvent, node: TreeNode) => {
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        setSelection((prev) => {
          const next = new Map(prev);
          if (next.has(node.path)) next.delete(node.path);
          else next.set(node.path, node);
          return next;
        });
        anchorRef.current = node.path;
        return;
      }
      if (e.shiftKey) {
        e.preventDefault();
        const order = visibleOrder();
        const from = order.findIndex((n) => n.path === (anchorRef.current ?? node.path));
        const to = order.findIndex((n) => n.path === node.path);
        if (from < 0 || to < 0) return;
        const [a, b] = from <= to ? [from, to] : [to, from];
        setSelection(() => {
          const next = new Map<string, TreeNode>();
          for (let i = a; i <= b; i++) next.set(order[i].path, order[i]);
          return next;
        });
        return;
      }
      setSelection(new Map([[node.path, node]]));
      anchorRef.current = node.path;
      if (node.kind === "dir") toggle(node.path);
      else onOpenFile(node);
    },
    // toggle/onOpenFile 身份稳定（useCallback），childrenMapRef 是 ref
    [toggle, onOpenFile],
  );

  const clearSelection = useCallback(() => setSelection(new Map()), []);

  // 把剪贴板内容粘进 targetDir（全局 ⌘V 或右键菜单粘贴）。
  // 来源优先级：应用内剪贴板（⌘C/⌘X 写入，跨窗口共享）> 系统剪贴板文件（Finder 复制）。
  // cut=true 时移动而非复制。pasting：大文件夹复制耗时数秒，树顶部显示"粘贴中"提示。
  // 防抖放在函数本体：菜单路由（pasteSignal）与 keydown 兜底两条路都可能触发，
  // 只防一条会出现一次按键复制两份（历史日志确认过的双触发问题）
  const lastPasteAtRef = useRef(0);
  const [pasting, setPasting] = useState(false);
  const pasteInto = useCallback(
    async (targetDir?: string) => {
      const now = Date.now();
      if (now - lastPasteAtRef.current < 500) return;
      lastPasteAtRef.current = now;

      // 1) 应用内剪贴板优先：读自己写入的内容不触发 macOS 15.4+ 隐私确认框
      let internal: InternalClipboard | null = null;
      try {
        internal = await clipboardGetFiles();
      } catch {
        internal = null; // 后端无该命令（旧版本）时静默回退系统剪贴板
      }
      let dir = targetDir ?? resolvePasteTarget(internal?.paths ?? []);
      // 推断出的目标可能已失效（目录被删/移走）：回退项目根，别让用户撞
      // 「目录不存在」死路。剪贴板为空时提前校验会误报提示，只在确定有
      // 内容可粘时校验
      const ensureDir = async (d: string): Promise<string> => {
        try {
          if ((await pathType(d)) !== "dir") throw new Error("gone");
          return d;
        } catch {
          onToast(t("tree.pasteTargetGone"), "warning");
          return projectPath;
        }
      };
      if (internal && internal.paths.length > 0) {
        setPasting(true);
        try {
          dir = await ensureDir(dir);
          const op = internal.cut ? moveInto : copyInto;
          const created = await op(dir, internal.paths);
          void logAdd("info", "ui", `${internal.cut ? "移动" : "粘贴"}：${created.join(", ")}`);
          if (created.length > 0) {
            onToast(t(internal.cut ? "tree.movedN" : "tree.pastedN", { n: created.length }), "success");
            if (internal.cut) {
              // 移动完成：清空应用内剪贴板与剪切标记，同时清掉系统剪贴板里
              // 已失效的旧路径（后端处理），避免再按一次 ⌘V 报「源不存在」
              try {
                await clipboardSetFiles([], false);
              } catch {
                /* 忽略 */
              }
              setCutPaths(new Set());
              setSelection(new Map());
            }
            onRefresh(created);
          }
        } catch (err) {
          void logAdd("error", "ui", `${internal.cut ? "移动" : "粘贴"}失败：${err}`);
          onError(String(err));
        } finally {
          setPasting(false);
        }
        return;
      }

      // 2) 回退：Finder 复制的文件（系统剪贴板）
      let paths: string[];
      try {
        paths = await clipboardFilePaths();
      } catch (err) {
        void logAdd("error", "ui", `粘贴：读取剪贴板失败 ${err}`);
        onError(String(err));
        return;
      }
      void logAdd("info", "ui", `粘贴：剪贴板 ${paths.length} 个文件，目标 ${dir}`);
      if (paths.length === 0) return; // 剪贴板没有文件（如纯文本），不打扰
      setPasting(true);
      try {
        dir = await ensureDir(dir);
        const created = await copyInto(dir, paths);
        void logAdd("info", "ui", `粘贴：已创建 ${created.join(", ")}`);
        if (created.length > 0) {
          onToast(t("tree.pastedN", { n: created.length }), "success");
          onRefresh(created);
        }
      } catch (err) {
        void logAdd("error", "ui", `粘贴失败：${err}`);
        onError(String(err));
      } finally {
        setPasting(false);
      }
    },
    [onError, onRefresh, onToast, t, resolvePasteTarget, projectPath],
  );

  // 复制/剪切选区（右键菜单或 ⌘C/⌘X）：写入应用内剪贴板并同步系统剪贴板
  // （同步后可直接去 Finder ⌘V）。node 未在选区时先收敛为单选该节点。
  const copyNodes = useCallback(
    async (cut: boolean, node?: TreeNode) => {
      let nodes = [...selectionRef.current.values()];
      if (node && !selectionRef.current.has(node.path)) {
        nodes = [node];
        setSelection(new Map([[node.path, node]]));
      }
      if (nodes.length === 0) return;
      const paths = nodes.map((n) => n.path);
      anchorRef.current = node?.path ?? nodes[nodes.length - 1].path;
      try {
        await clipboardSetFiles(paths, cut);
        if (cut) setCutPaths(new Set(paths));
        else setCutPaths(new Set()); // 新复制覆盖旧剪切标记
        onToast(cut ? t("tree.cutPending", { n: paths.length }) : t("tree.copied", { n: paths.length }));
      } catch (err) {
        onError(String(err));
      }
    },
    [onError, onToast, t],
  );

  // 右键菜单的删除：选区含被右键节点时删整个选区，否则只删它自己
  const deleteNodesForMenu = useCallback(
    (node: TreeNode) => {
      const sel = selectionRef.current;
      onDelete(sel.has(node.path) && sel.size > 1 ? [...sel.values()] : [node]);
    },
    [onDelete],
  );

  // 菜单栏 ⌘V → menu://action "paste" → App 判定非编辑区后 bump pasteSignal →
  // 在这里执行文件粘贴。依赖只有 pasteSignal：经 ref 取最新 pasteInto，
  // 避免 onError/onRefresh 身份变化误触发重复粘贴（历史双份 "xxx 2" 的来源之一）
  const pasteIntoRef = useRef(pasteInto);
  pasteIntoRef.current = pasteInto;
  useEffect(() => {
    if (pasteSignal > 0) void pasteIntoRef.current();
  }, [pasteSignal]);

  // ⌘A 全选（App 按 focus 位置路由过来）：选中当前可见的全部节点。
  // Finder 语义——只选可见项；选区供随后的 ⌘C/⌘X/删除/右键菜单批量操作
  useEffect(() => {
    if (selectAllSignal <= 0) return;
    const next = new Map<string, TreeNode>();
    for (const n of visibleOrder()) next.set(n.path, n as TreeNode);
    setSelection(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectAllSignal]);

  // 全局 ⌘C/⌘X/⌘V/Escape（capture 先于页面其它监听）：
  // 焦点在文本输入/Monaco/xterm 或正在选中文本时放行给原生行为；
  // 树上有选区时 ⌘C=复制、⌘X=剪切、⌘V=粘贴到推断目标、Esc=清除选区。
  // macOS 上 ⌘V 通常被菜单拦截走 pasteSignal，这里是非 macOS / 监视器失效的兜底
  useEffect(() => {
    const editableTarget = (el: HTMLElement | null) =>
      !!el &&
      (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable ||
        !!el.closest(".monaco-editor") || !!el.closest(".xterm"));
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key === "Escape") {
        if (selectionRef.current.size === 0 || editableTarget(el)) return;
        if (document.querySelector(".qi-layer, .ctx-menu")) return; // 弹层自己处理 Esc
        setSelection(new Map());
        return;
      }
      if (!(e.metaKey || e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      if (key !== "c" && key !== "x" && key !== "v") return;
      if (editableTarget(el)) return; // 文本场景交给原生
      if (key !== "v") {
        // 有文字选中（如在预览里复制文本）时不抢原生复制
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        if (selectionRef.current.size === 0) return; // 树上无选区，无事可做
        e.preventDefault();
        void copyNodes(key === "x");
        return;
      }
      e.preventDefault();
      void pasteIntoRef.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [copyNodes]);

  const openMenu = useCallback((e: React.MouseEvent, node: TreeNode | null) => {
    e.preventDefault();
    e.stopPropagation();
    if (node?.kind === "dir") pasteTargetRef.current = node.path;
    // 右键空白处：清选区并把粘贴目标归零到项目根（VS Code 同语义），
    // 否则 ⌘V 仍会粘进之前展开/右键过的目录
    if (!node) {
      setSelection(new Map());
      pasteTargetRef.current = projectPath;
    }
    // 右键未选中的节点：把选区收敛为该节点（与 Finder/VS Code 一致）
    if (node && !selectionRef.current.has(node.path)) {
      setSelection(new Map([[node.path, node]]));
    }
    // 先记录真实点击点；菜单挂载后再按实际尺寸精确钳制，避免短菜单也被
    // 以 300px 的假定高度大幅上移，出现菜单与被右键文件相距很远的问题。
    setMenu({ x: e.clientX, y: e.clientY, node });
  }, [projectPath]);

  const menuRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const margin = 8;
    const rect = menuRef.current.getBoundingClientRect();
    const x = Math.max(margin, Math.min(menu.x, window.innerWidth - rect.width - margin));
    const y = Math.max(margin, Math.min(menu.y, window.innerHeight - rect.height - margin));
    if (x !== menu.x || y !== menu.y) setMenu((prev) => (prev ? { ...prev, x, y } : prev));
  }, [menu]);

  // 紧凑折叠的自动预载入口（loadDir 已 useCallback 稳定，可安全传给 memo 的 FileNode）。
  // silent 默认 true：预载是后台补齐，不该在链末端插一行"加载中"，否则每次展开
  // 单子目录链都会抖一下——用户的说法是"点文件树时整棵树闪一下"。
  // 手动展开（toggle）不走这里，它在 :500 直接调 loadDir(path, false)，仍显示首载提示。
  const handleLoad = useCallback((p: string, silent = true) => void loadDir(p, false, silent), [loadDir]);

  // 外部文件分组：折叠 / 展开并持久化
  const toggleExternal = useCallback(() => {
    setExternalCollapsed((c) => {
      localStorage.setItem("ark.treeExternal.collapsed", c ? "0" : "1");
      return !c;
    });
  }, []);

  // 外部文件分组顶边拖拽调高：向上拖变高（同底部面板 resizer 模式）。
  // 逐帧只写 DOM，松手才 setState + 落 localStorage——这段以前每帧 setExternalHeight，
  // 一次拖拽就是几十次整棵树的重渲染（FileTree 的 childrenMap 又整体换引用，
  // 全部 FileNode 跟着 reconcile），手感发涩
  const externalDrag = useRef<{ startY: number; startH: number } | null>(null);
  const externalRef = useRef<HTMLDivElement | null>(null);
  const externalFrame = useRef<number | null>(null);
  const liveExternalH = useRef(0);
  const startExternalResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      liveExternalH.current = externalHeight;
      externalDrag.current = { startY: e.clientY, startH: externalHeight };
      setExternalResizing(true);
    },
    [externalHeight],
  );
  const moveExternalResize = useCallback((e: MouseEvent) => {
    const d = externalDrag.current;
    if (!d) return;
    const maxH = Math.max(EXTERNAL_MIN_H + 40, (rootRef.current?.clientHeight ?? 600) - EXTERNAL_RESERVE_H);
    liveExternalH.current = Math.min(maxH, Math.max(EXTERNAL_MIN_H, d.startH + (d.startY - e.clientY)));
    if (externalFrame.current !== null) return;
    externalFrame.current = requestAnimationFrame(() => {
      externalFrame.current = null;
      const el = externalRef.current;
      if (el) el.style.height = `${liveExternalH.current}px`;
    });
  }, []);
  const endExternalResize = useCallback(() => {
    const moved = externalDrag.current !== null;
    if (externalFrame.current !== null) {
      cancelAnimationFrame(externalFrame.current);
      externalFrame.current = null;
    }
    externalDrag.current = null;
    setExternalResizing(false);
    if (!moved) return;
    const h = Math.round(liveExternalH.current);
    if (externalRef.current) externalRef.current.style.height = `${h}px`;
    setExternalHeight(h);
    localStorage.setItem("ark.treeExternal.height", String(h));
  }, []);
  useEffect(() => {
    if (!externalResizing) return;
    window.addEventListener("mousemove", moveExternalResize);
    window.addEventListener("mouseup", endExternalResize);
    document.body.style.userSelect = "none";
    document.body.style.cursor = "row-resize";
    return () => {
      window.removeEventListener("mousemove", moveExternalResize);
      window.removeEventListener("mouseup", endExternalResize);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    };
  }, [externalResizing, moveExternalResize, endExternalResize]);

  // 预构建菜单项（避免 JSX 内联闭包的 null 收窄问题）
  // danger：破坏性操作红字；sep：该项前渲染分隔线
  // 删除标签带选区数量；复制/剪切作用于整个选区（右键未选中节点时已收敛为单选）
  const multiCount = selection.size > 1;
  const deleteLabel = multiCount ? t("tree.deleteN", { n: selection.size }) : t("tree.delete");
  const menuItems: { label: string; onClick: () => void; danger?: boolean; sep?: boolean }[] = [];
  if (menu) {
    const node = menu.node;
    if (node && node.kind === "dir") {
      menuItems.push({ label: t("tree.newFile"), onClick: () => onNewFile(node.path) });
      menuItems.push({ label: t("tree.newFolder"), onClick: () => onNewDir(node.path) });
      menuItems.push({ label: t("tree.copy"), onClick: () => void copyNodes(false, node), sep: true });
      menuItems.push({ label: t("tree.cut"), onClick: () => void copyNodes(true, node) });
      menuItems.push({ label: t("tree.paste"), onClick: () => void pasteInto(node.path) });
      menuItems.push({ label: t("tree.rename"), onClick: () => onRename(node), sep: true });
      menuItems.push({ label: deleteLabel, onClick: () => deleteNodesForMenu(node), danger: true });
      menuItems.push({ label: t("tree.reveal"), onClick: () => onReveal(node), sep: true });
      menuItems.push({ label: t("tree.openTerminal"), onClick: () => onOpenTerminal(node.path) });
    } else if (node) {
      menuItems.push({ label: t("tree.openEditor"), onClick: () => onOpenFile(node) });
      menuItems.push({ label: t("tree.copy"), onClick: () => void copyNodes(false, node), sep: true });
      menuItems.push({ label: t("tree.cut"), onClick: () => void copyNodes(true, node) });
      // 粘贴到该文件所在目录（Finder 同语义）
      menuItems.push({ label: t("tree.paste"), onClick: () => void pasteInto(dirNameOf(node.path)) });
      menuItems.push({ label: t("tree.rename"), onClick: () => onRename(node), sep: true });
      menuItems.push({ label: deleteLabel, onClick: () => deleteNodesForMenu(node), danger: true });
      menuItems.push({ label: t("tree.reveal"), onClick: () => onReveal(node), sep: true });
    } else {
      menuItems.push({ label: t("tree.newFile"), onClick: () => onNewFile(projectPath) });
      menuItems.push({ label: t("tree.newFolder"), onClick: () => onNewDir(projectPath) });
      menuItems.push({ label: t("tree.paste"), onClick: () => void pasteInto(projectPath), sep: true });
      menuItems.push({ label: t("tree.reveal"), onClick: () => void revealItemInDir(projectPath), sep: true });
      menuItems.push({ label: t("tree.openTerminal"), onClick: () => onOpenTerminal(projectPath) });
    }
  }

  const rootLoading = loadingDirs.has(projectPath);

  let body: React.ReactNode;
  if (rootLoading && !rootNodes) {
    body = <div className="sidebar-hint">{t("tree.loading")}</div>;
  } else if (!rootNodes || rootNodes.length === 0) {
    body = <div className="sidebar-hint">{t("tree.empty")}</div>;
  } else {
    body = rootNodes.map((n) => (
      <FileNode
        key={n.path}
        node={n}
        depth={0}
        expanded={expanded}
        childrenMap={childrenMap}
        loadingDirs={loadingDirs}
        highlightPath={highlightPath}
        selection={selection}
        cutPaths={cutPaths}
        onToggle={toggle}
        onLoad={handleLoad}
        onOpen={onOpenFile}
        onClick={handleNodeClick}
        onContextMenu={openMenu}
        onDelete={deleteNodesForMenu}
      />
    ));
  }

  // 项目外打开的文件（拖入/外部路径）：主树无法定位，作为独立面板钉在侧栏底部，
  // 当前激活的外部文件同样高亮。可选中/复制（绝对路径操作），不可重命名定位。
  // 标题行点击折叠（收起后只剩标题栏贴底），顶边手柄可拖拽调高
  const externalSection =
    externalFiles.length > 0 ? (
      <div
        ref={externalRef}
        className={`tree-external ${externalCollapsed ? "collapsed" : ""} ${externalResizing ? "dragging" : ""}`}
        style={externalCollapsed ? undefined : { height: externalHeight }}
      >
        {!externalCollapsed && (
          <span
            className="external-resizer"
            title={t("tree.external.resize")}
            onMouseDown={startExternalResize}
            data-dragging={externalResizing || undefined}
          />
        )}
        <button
          type="button"
          className="tree-external-title"
          title={externalCollapsed ? t("tree.external.expand") : t("tree.external.collapse")}
          onClick={toggleExternal}
        >
          <Chevron open={!externalCollapsed} size={12} />
          {t("tree.external")}（{externalFiles.length}）
        </button>
        {!externalCollapsed && (
          <div className="tree-external-body">
            {externalFiles.map((f) => (
              <FileNode
                key={f.path}
                node={{ name: f.name, path: f.path, kind: "file" }}
                depth={0}
                expanded={expanded}
                childrenMap={childrenMap}
                loadingDirs={loadingDirs}
                highlightPath={highlightPath}
                selection={selection}
                cutPaths={cutPaths}
                onToggle={toggle}
                onLoad={handleLoad}
                onOpen={onOpenFile}
                onClick={handleNodeClick}
                onContextMenu={openMenu}
                onDelete={deleteNodesForMenu}
                onClose={() => onCloseExternal(f.path)}
              />
            ))}
          </div>
        )}
      </div>
    ) : null;

  return (
    <div className="sidebar-pane" ref={rootRef} data-filetree="">
      <div className="sidebar-header">
        {/* 项目名改由搜索框空态展示（见 placeholder），标题行只留操作按钮 */}
        <div className="sidebar-actions">
          <button className="icon-btn" title={t("tree.newFile")} aria-label={t("tree.newFile")} onClick={() => onNewFile(projectPath)}>
            <NewFileIcon />
          </button>
          <button className="icon-btn" title={t("tree.newFolder")} aria-label={t("tree.newFolder")} onClick={() => onNewDir(projectPath)}>
            <NewFolderIcon />
          </button>
          <button className="icon-btn" title={t("tree.reveal")} aria-label={t("tree.reveal")} onClick={() => void revealItemInDir(projectPath)}>
            <RevealIcon />
          </button>
          <button
            className="icon-btn"
            title={t("tree.collapseAll")}
            aria-label={t("tree.collapseAll")}
            onClick={() => {
              setExpanded(new Set());
            }}
          >
            <CollapseAllIcon />
          </button>
          <button className="icon-btn" title={t("tree.refresh")} aria-label={t("tree.refresh")} onClick={() => onRefresh()}>
            <RefreshIcon />
          </button>
        </div>
      </div>
      {/* 点空白处（非节点）：清除多选区。mousedown 已被菜单关闭器使用，用 click */}
      <div
        className="sidebar-body"
        onContextMenu={(e) => openMenu(e, null)}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest(".tree-node")) {
            clearSelection();
            // 粘贴目标一并归零到项目根：选区没了，之前展开目录留下的
            // pasteTarget 不能再吞掉下一次 ⌘V（VS Code 同语义）
            pasteTargetRef.current = projectPath;
          }
        }}
      >
        {pasting && <div className="tree-pasting">{t("tree.pasting")}</div>}
        {body}
      </div>
      {/* 外部文件分组：钉在 sidebar-body 之下的底部，不随主树滚动 */}
      {externalSection}
      {menu && (
        <div
          ref={menuRef}
          className="ctx-menu"
          role="menu"
          style={{ left: menu.x, top: menu.y }}
          // 关键：阻断 mousedown 冒泡。window 上的 mousedown 关闭器会在
          // click 之前把菜单卸载（mousedown → 菜单移除 → click 落空），
          // 导致所有菜单项点击无效
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {menuItems.map((item) => (
            <div key={item.label} role="presentation" style={{ display: "contents" }}>
              {item.sep && <div className="ctx-sep" />}
              <button
                type="button"
                role="menuitem"
                className={`ctx-item ${item.danger ? "danger" : ""}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setMenu(null);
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
});
