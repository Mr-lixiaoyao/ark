import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { listDir, searchFiles, clipboardFilePaths, copyInto, type TreeNode } from "../api";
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
  onToggle,
  onLoad,
  onOpen,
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
  onToggle: (path: string) => void;
  /** 触加载入一个目录（懒加载层级深处时，自动预载唯一子目录链） */
  onLoad: (path: string) => void;
  onOpen: (node: TreeNode) => void;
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
        className={`tree-node ${isDir ? "tree-dir" : "tree-file"} ${isHidden ? "tree-hidden" : ""} ${compactTarget ? "tree-compact" : ""} ${highlightPath === node.path ? "tree-active" : ""}`}
        data-path={node.path}
        style={{ paddingLeft: depth * 10 + 8 }}
        role="button"
        tabIndex={0}
        aria-expanded={isDir ? isOpen : undefined}
        title={compactTitle ?? node.path}
        onClick={() => (isDir ? onToggle(node.path) : onOpen(node))}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (isDir) onToggle(node.path);
            else onOpen(node);
          } else if (e.key === "Delete" || e.key === "Backspace") {
            // 节点聚焦时按删除键（macOS 键盘 Delete 即 Backspace）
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
            onToggle={onToggle}
            onLoad={onLoad}
            onOpen={onOpen}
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
  onOpenFile,
  onRefresh,
  onNewFile,
  onNewDir,
  onRename,
  onDelete,
  onReveal,
  onOpenTerminal,
  onError,
}: {
  projectName: string;
  projectPath: string;
  /** 外部触发整树刷新时自增（watcher 事件 / git 操作 / 文件增删改） */
  refreshKey: number;
  /** 菜单栏 ⌘V（菜单拦截后 keydown 收不到）→ 非编辑区时自增，触发文件粘贴 */
  pasteSignal: number;
  /** 当前激活 tab 的文件路径：切换 tab 时自动展开祖先目录并高亮滚动到该文件 */
  revealPath: string | null;
  /** 项目外打开的文件（拖入/外部路径）：在树底部"外部文件"分组展示 */
  externalFiles: { name: string; path: string }[];
  onOpenFile: (node: TreeNode) => void;
  onRefresh: () => void;
  onNewFile: (dirPath: string) => void;
  onNewDir: (dirPath: string) => void;
  onRename: (node: TreeNode) => void;
  onDelete: (node: TreeNode) => void;
  onReveal: (node: TreeNode) => void;
  onOpenTerminal: (dirPath: string) => void;
  onError: (msg: string) => void;
}) {
  const t = useT();
  const [rootNodes, setRootNodes] = useState<TreeNode[] | null>(null);
  const [childrenMap, setChildrenMap] = useState<Map<string, TreeNode[]>>(new Map());
  const [loadingDirs, setLoadingDirs] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<TreeNode[] | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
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
    // 限定在本组件根元素内查询，避免多窗口/搜索结果误匹配
    const el = rootRef.current?.querySelector(`[data-path="${CSS.escape(revealPath)}"]`);
    el?.scrollIntoView({ block: "nearest" });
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

  // 粘贴目标目录：最近一次展开/右键的目录，否则项目根
  const pasteTargetRef = useRef(projectPath);
  useEffect(() => {
    pasteTargetRef.current = projectPath;
  }, [projectPath]);

  // 把剪贴板中的文件/文件夹复制进 targetDir（全局 ⌘V 或右键菜单粘贴）
  // pasting：复制大文件夹可能耗时数秒，树顶部显示"粘贴中"提示
  const [pasting, setPasting] = useState(false);
  const pasteInto = useCallback(
    async (targetDir: string) => {
      let paths: string[];
      try {
        paths = await clipboardFilePaths();
      } catch (err) {
        void logAdd("error", "ui", `粘贴：读取剪贴板失败 ${err}`);
        onError(String(err));
        return;
      }
      void logAdd("info", "ui", `粘贴：剪贴板 ${paths.length} 个文件，目标 ${targetDir}`);
      if (paths.length === 0) return; // 剪贴板没有文件（如纯文本），不打扰
      setPasting(true);
      try {
        const created = await copyInto(targetDir, paths);
        void logAdd("info", "ui", `粘贴：已创建 ${created.join(", ")}`);
        if (created.length > 0) onRefresh();
      } catch (err) {
        void logAdd("error", "ui", `粘贴失败：${err}`);
        onError(String(err));
      } finally {
        setPasting(false);
      }
    },
    [onError, onRefresh],
  );

  // 菜单栏 ⌘V → menu://action "paste" → App 判定非编辑区后 bump pasteSignal →
  // 在这里执行文件粘贴（与 keydown 兜底分支同一条 pasteInto 路径）。
  // 无文件在剪贴板时 pasteInto 直接返回，不打扰
  useEffect(() => {
    if (pasteSignal > 0) void pasteInto(pasteTargetRef.current);
  }, [pasteSignal, pasteInto]);

  // 全局 ⌘V：任意位置（Finder 复制文件后）直接粘贴到当前目标目录。
  // 焦点在文本输入场景（输入框 / Monaco 编辑器）时放行，保留默认文本粘贴。
  // 兜底：正常浏览器路径收到 ⌘V 时（非 macOS 等），keydown 直接处理。
  // 600ms 防抖：系统按键重复（keydown repeat）会让一次 ⌘V 触发多次粘贴，
  // 大文件夹被重复复制多份（实测日志确认过双触发）。
  const lastPasteRef = useRef(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || (e.key !== "v" && e.key !== "V")) return;
      const el = e.target as HTMLElement | null;
      if (!el) return;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) return;
      if (el.closest(".monaco-editor")) return; // 编辑器内 ⌘V 粘贴文本
      e.preventDefault();
      const now = Date.now();
      if (now - lastPasteRef.current < 600) return;
      lastPasteRef.current = now;
      void pasteInto(pasteTargetRef.current);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pasteInto]);

  const openMenu = useCallback((e: React.MouseEvent, node: TreeNode | null) => {
    e.preventDefault();
    e.stopPropagation();
    if (node?.kind === "dir") pasteTargetRef.current = node.path;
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
  const menuItems: { label: string; onClick: () => void; danger?: boolean; sep?: boolean }[] = [];
  if (menu) {
    const node = menu.node;
    if (node && node.kind === "dir") {
      menuItems.push({ label: t("tree.newFile"), onClick: () => onNewFile(node.path) });
      menuItems.push({ label: t("tree.newFolder"), onClick: () => onNewDir(node.path) });
      menuItems.push({ label: t("tree.paste"), onClick: () => void pasteInto(node.path) });
      menuItems.push({ label: t("tree.rename"), onClick: () => onRename(node) });
      menuItems.push({ label: t("tree.delete"), onClick: () => onDelete(node), danger: true });
      menuItems.push({ label: t("tree.reveal"), onClick: () => onReveal(node), sep: true });
      menuItems.push({ label: t("tree.openTerminal"), onClick: () => onOpenTerminal(node.path) });
    } else if (node) {
      menuItems.push({ label: t("tree.openEditor"), onClick: () => onOpenFile(node) });
      menuItems.push({ label: t("tree.rename"), onClick: () => onRename(node) });
      menuItems.push({ label: t("tree.delete"), onClick: () => onDelete(node), danger: true });
      menuItems.push({ label: t("tree.reveal"), onClick: () => onReveal(node), sep: true });
    } else {
      menuItems.push({ label: t("tree.newFile"), onClick: () => onNewFile(projectPath) });
      menuItems.push({ label: t("tree.newFolder"), onClick: () => onNewDir(projectPath) });
      menuItems.push({ label: t("tree.paste"), onClick: () => void pasteInto(projectPath) });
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
            onToggle={toggle}
            onLoad={handleLoad}
            onOpen={onOpenFile}
            onContextMenu={openMenu}
            onDelete={onDelete}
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
        onToggle={toggle}
        onLoad={handleLoad}
        onOpen={onOpenFile}
        onContextMenu={openMenu}
        onDelete={onDelete}
      />
    ));
  }

  // 项目外打开的文件（拖入/外部路径）：主树无法定位，单独分组展示，
  // 当前激活的外部文件同样高亮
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
            onToggle={toggle}
            onLoad={handleLoad}
            onOpen={onOpenFile}
            onContextMenu={openMenu}
            onDelete={onDelete}
          />
        ))}
      </div>
    ) : null;

  return (
    <div className="sidebar-pane" ref={rootRef}>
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
      <div className="sidebar-body" onContextMenu={(e) => openMenu(e, null)}>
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
