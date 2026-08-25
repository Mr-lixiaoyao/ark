import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  listDir,
  searchFiles,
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
}: {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  childrenMap: Map<string, TreeNode[]>;
  loadingDirs: Set<string>;
  /** 当前激活 tab 对应的文件路径：匹配的节点高亮（reveal 定位） */
  highlightPath: string | null;
  /** 多选区：路径 → 节点（保留点击顺序，供粘贴目标推断/批量操作） */
  selection: Map<string, TreeNode>;
  /** 剪切待粘贴（⌘X）的路径集合：半透明标记 */
  cutPaths: Set<string>;
  onToggle: (path: string) => void;
  /** 触加载入一个目录（懒加载层级深处时，自动预载唯一子目录链） */
  onLoad: (path: string) => void;
  onOpen: (node: TreeNode) => void;
  /** 节点点击（统一走父组件：普通=单选+打开/展开，⌘=加减选，⇧=范围选） */
  onClick: (e: React.MouseEvent, node: TreeNode) => void;
  onContextMenu: (e: React.MouseEvent, node: TreeNode) => void;
  /** 键盘 Delete/Backspace 删除（走 App 的确认框流程） */
  onDelete: (node: TreeNode) => void;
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
      onLoad(compactTarget);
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
  projectName,
  projectPath,
  refreshKey,
  revealPath,
  externalFiles,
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
  projectName: string;
  projectPath: string;
  /** 外部触发整树刷新时自增（watcher 事件 / git 操作 / 文件增删改） */
  refreshKey: number;
  /** 菜单栏 ⌘V（菜单拦截后 keydown 收不到）→ 非编辑区时自增，触发文件粘贴 */
  pasteSignal: number;
  /** 菜单栏 ⌘A → 焦点在文件树时自增，全选当前可见节点 */
  selectAllSignal: number;
  /** 当前激活 tab 的文件路径：切换 tab 时自动展开祖先目录并高亮滚动到该文件 */
  revealPath: string | null;
  /** 项目外打开的文件（拖入/外部路径）：在树底部"外部文件"分组展示 */
  externalFiles: { name: string; path: string }[];
  onOpenFile: (node: TreeNode) => void;
  onRefresh: () => void;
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
  const [rootNodes, setRootNodes] = useState<TreeNode[] | null>(null);
  const [childrenMap, setChildrenMap] = useState<Map<string, TreeNode[]>>(new Map());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<TreeNode[] | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  // 多选区：路径 → 节点。Map 保持点击顺序（⇧ 范围选、⌘ 加减选、普通点击重置）
  const [selection, setSelection] = useState<Map<string, TreeNode>>(() => new Map());
  // 剪切待粘贴标记（仅视觉；真实状态在 Rust 侧应用内剪贴板）
  const [cutPaths, setCutPaths] = useState<Set<string>>(() => new Set());
  // ⇧ 范围选择的锚点（最近一次普通/⌘ 点击的节点）
  const anchorRef = useRef<string | null>(null);
  // 整树刷新时自增：丢弃刷新前发出的过期响应
  const seqRef = useRef(0);
  const searchSeq = useRef(0);
  const searchTimer = useRef(0);

  const loadDir = useCallback(
    async (path: string, force: boolean) => {
      const seq = seqRef.current;
      setLoadingDirs((prev) => new Set(prev).add(path));
      try {
        const nodes = await listDir(path, force);
        if (seq !== seqRef.current) return; // 过期响应丢弃
        if (path === projectPath) {
          setRootNodes(nodes);
        } else {
          setChildrenMap((prev) => new Map(prev).set(path, nodes));
        }
      } catch (e) {
        if (seq !== seqRef.current) return;
        if (path === projectPath) {
          onError(String(e));
          setRootNodes([]);
        } else {
          // 加载失败按空目录缓存：避免紧凑折叠的自动加载 effect 无限重试
          setChildrenMap((prev) => new Map(prev).set(path, []));
        }
      } finally {
        if (seq === seqRef.current) {
          setLoadingDirs((prev) => {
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

  // 外部触发刷新：重载根目录 + 全部已展开目录。
  // 注意：expanded 必须经 ref 读取——refreshAll 若直接依赖 expanded，身份会随每次
  // 展开/折叠变化，导致下方 effect 在每次 toggle 时都误触发整树全量刷新（清空缓存、闪烁）。
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const refreshAll = useCallback(() => {
    seqRef.current += 1;
    setChildrenMap(new Map());
    setLoadingDirs(new Set());
    void loadDir(projectPath, true);
    for (const p of expandedRef.current) void loadDir(p, true);
  }, [loadDir, projectPath]);

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    refreshAll();
  }, [refreshKey, refreshAll]);

  // toggle/openMenu 用 useCallback + ref 读取最新状态：身份稳定（FileNode memo 生效），
  // 且不会因渲染闭包过期读到旧 expanded/childrenMap
  const childrenMapRef = useRef(childrenMap);
  childrenMapRef.current = childrenMap;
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

  // 文件名搜索：走后端遍历（懒加载树的查找入口），250ms 防抖
  useEffect(() => {
    const q = search.trim();
    window.clearTimeout(searchTimer.current);
    if (!q) {
      searchSeq.current += 1;
      setResults(null);
      return;
    }
    searchTimer.current = window.setTimeout(() => {
      const seq = ++searchSeq.current;
      void (async () => {
        try {
          const r = await searchFiles(projectPath, q, 200);
          if (seq === searchSeq.current) setResults(r);
        } catch (e) {
          if (seq === searchSeq.current) {
            onError(String(e));
            setResults([]);
          }
        }
      })();
    }, 250);
  }, [search, projectPath, onError]);

  // 切换 tab 时自动定位：展开目标文件的全部祖先目录（逐级懒加载，每次目录
  // 加载完成重渲染后本 effect 重跑推进下一级），高亮并滚动到目标节点。
  // 项目外的文件（拖入/外部路径）不定位主树，由"外部文件"分组展示。
  const rootRef = useRef<HTMLDivElement | null>(null);
  // 已定位过的 revealPath：childrenMap 变化（用户手动展开目录等）会重跑本 effect，
  // 若不记录会导致树频繁"跳回"当前 tab 文件——只在 revealPath 变化（切 tab）时定位一次
  const revealedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!revealPath) return;
    const inProject =
      revealPath === projectPath || revealPath.startsWith(projectPath + "/");
    if (!inProject) return;
    // 搜索态会替换整棵树的渲染，先退出搜索才能看到定位结果
    if (search.trim()) {
      setSearch("");
      return; // setSearch 触发重渲染后本 effect 重跑继续
    }
    // 计算祖先目录链（不含文件本身）：projectPath/a、projectPath/a/b …
    const rel = revealPath.slice(projectPath.length + 1);
    const parts = rel.split("/");
    let cur = projectPath;
    const dirs: string[] = [];
    for (let i = 0; i < parts.length - 1; i++) {
      cur = `${cur}/${parts[i]}`;
      dirs.push(cur);
    }
    setExpanded((prev) => {
      let changed = false;
      const next = new Set(prev);
      for (const d of dirs) {
        if (!next.has(d)) {
          next.add(d);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    for (const d of dirs) {
      if (!childrenMapRef.current.has(d) && !loadingDirsRef.current.has(d)) {
        void loadDir(d, false);
      }
    }
    // 节点已在 DOM（祖先均已加载）时滚动到可见；否则等待下次加载完成重试。
    // 限定在本组件根元素内查询，避免多窗口/搜索结果误匹配。
    // revealedRef 命中（本路径已定位过）则跳过滚动：目录展开/加载只会重跑
    // effect，不应再次拖拽视口；切回其他 tab 再切回来（路径变化）才会重新定位
    const el = rootRef.current?.querySelector(`[data-path="${CSS.escape(revealPath)}"]`);
    if (el && revealedRef.current !== revealPath) {
      el.scrollIntoView({ block: "nearest" });
      revealedRef.current = revealPath;
    }
  }, [revealPath, projectPath, childrenMap, loadingDirs, loadDir, search]);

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
            onRefresh();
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
          onRefresh();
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
    // 右键未选中的节点：把选区收敛为该节点（与 Finder/VS Code 一致）
    if (node && !selectionRef.current.has(node.path)) {
      setSelection(new Map([[node.path, node]]));
    }
    // 先记录真实点击点；菜单挂载后再按实际尺寸精确钳制，避免短菜单也被
    // 以 300px 的假定高度大幅上移，出现菜单与被右键文件相距很远的问题。
    setMenu({ x: e.clientX, y: e.clientY, node });
  }, []);

  const menuRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!menu || !menuRef.current) return;
    const margin = 8;
    const rect = menuRef.current.getBoundingClientRect();
    const x = Math.max(margin, Math.min(menu.x, window.innerWidth - rect.width - margin));
    const y = Math.max(margin, Math.min(menu.y, window.innerHeight - rect.height - margin));
    if (x !== menu.x || y !== menu.y) setMenu((prev) => (prev ? { ...prev, x, y } : prev));
  }, [menu]);

  // 紧凑折叠的自动预载入口（loadDir 已 useCallback 稳定，可安全传给 memo 的 FileNode）
  const handleLoad = useCallback((p: string) => void loadDir(p, false), [loadDir]);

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

  const searching = search.trim().length > 0;
  const rootLoading = loadingDirs.has(projectPath);

  let body: React.ReactNode;
  if (searching) {
    body =
      results === null ? (
        <div className="sidebar-hint">{t("tree.loading")}</div>
      ) : results.length === 0 ? (
        <div className="sidebar-hint">{t("tree.noMatch")}</div>
      ) : (
        results.map((n) => (
          <FileNode
            key={n.path}
            node={n}
            depth={0}
            expanded={expanded}
            childrenMap={childrenMap}
            loadingDirs={loadingDirs}
            highlightPath={null}
            selection={selection}
            cutPaths={cutPaths}
            onToggle={toggle}
            onLoad={handleLoad}
            onOpen={onOpenFile}
            onClick={handleNodeClick}
            onContextMenu={openMenu}
            onDelete={deleteNodesForMenu}
          />
        ))
      );
  } else if (rootLoading && !rootNodes) {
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
        highlightPath={revealPath}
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

  // 项目外打开的文件（拖入/外部路径）：主树无法定位，单独分组展示，
  // 当前激活的外部文件同样高亮。可选中/复制（绝对路径操作），不可重命名定位
  const externalSection =
    !searching && externalFiles.length > 0 ? (
      <div className="tree-external">
        <div className="tree-external-title">{t("tree.external")}</div>
        {externalFiles.map((f) => (
          <FileNode
            key={f.path}
            node={{ name: f.name, path: f.path, kind: "file" }}
            depth={0}
            expanded={expanded}
            childrenMap={childrenMap}
            loadingDirs={loadingDirs}
            highlightPath={revealPath}
            selection={selection}
            cutPaths={cutPaths}
            onToggle={toggle}
            onLoad={handleLoad}
            onOpen={onOpenFile}
            onClick={handleNodeClick}
            onContextMenu={openMenu}
            onDelete={deleteNodesForMenu}
          />
        ))}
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
              setSearch("");
            }}
          >
            <CollapseAllIcon />
          </button>
          <button className="icon-btn" title={t("tree.refresh")} aria-label={t("tree.refresh")} onClick={onRefresh}>
            <RefreshIcon />
          </button>
        </div>
      </div>
      <div className="tree-toolbar">
        <input
          className="tree-search"
          // 未输入时默认显示当前项目名（需求：搜索框空态即项目名）
          placeholder={projectName}
          title={`${t("tree.search")} — ${projectPath}`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      {/* 点空白处（非节点）：清除多选区。mousedown 已被菜单关闭器使用，用 click */}
      <div
        className="sidebar-body"
        onContextMenu={(e) => openMenu(e, null)}
        onClick={(e) => {
          if (!(e.target as HTMLElement).closest(".tree-node")) clearSelection();
        }}
      >
        {pasting && <div className="tree-pasting">{t("tree.pasting")}</div>}
        {body}
        {externalSection}
      </div>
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
