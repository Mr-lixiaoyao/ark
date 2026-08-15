import { useCallback, useEffect, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { listDir, searchFiles, type TreeNode } from "../api";
import { useT } from "../i18n";
import { Chevron, CollapseAllIcon } from "./Chevron";

function FolderIcon({ open }: { open: boolean }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      {open ? (
        <path d="M1.5 3.5h4l1.5 2h7.5v7h-13z" />
      ) : (
        <path d="M1.5 3.5h4l1.5 2h7.5v7h-13z" opacity="0.85" />
      )}
    </svg>
  );
}

function FileIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <path d="M9.5 1H3.5A1.5 1.5 0 0 0 2 2.5v11A1.5 1.5 0 0 0 3.5 15h9a1.5 1.5 0 0 0 1.5-1.5V5.5L9.5 1zM10 5.5V2.26L13.24 5.5H10z" />
    </svg>
  );
}

interface MenuState {
  x: number;
  y: number;
  node: TreeNode | null; // null = 项目根
}

function FileNode({
  node,
  depth,
  expanded,
  childrenMap,
  loadingDirs,
  onToggle,
  onOpen,
  onContextMenu,
}: {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  childrenMap: Map<string, TreeNode[]>;
  loadingDirs: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (node: TreeNode) => void;
  onContextMenu: (e: React.MouseEvent, node: TreeNode) => void;
}) {
  const t = useT();
  const isDir = node.kind === "dir";
  const isOpen = isDir && expanded.has(node.path);
  const kids = isDir ? childrenMap.get(node.path) : undefined;
  const kidsLoading = isDir && isOpen && loadingDirs.has(node.path);
  return (
    <>
      <div
        className={`tree-node ${isDir ? "tree-dir" : "tree-file"}`}
        style={{ paddingLeft: depth * 14 + 8 }}
        title={node.path}
        onClick={() => (isDir ? onToggle(node.path) : onOpen(node))}
        onContextMenu={(e) => onContextMenu(e, node)}
      >
        <span className="tree-arrow">{isDir ? <Chevron open={isOpen} size={15} /> : null}</span>
        {isDir ? (
          <span className="tree-icon">
            <FolderIcon open={isOpen} />
          </span>
        ) : (
          <span className="tree-icon">
            <FileIcon />
          </span>
        )}
        <span className={`tree-name${node.status ? ` git-${node.status}` : ""}`}>{node.name}</span>
      </div>
      {isOpen && kidsLoading && (
        <div className="tree-node tree-info" style={{ paddingLeft: (depth + 1) * 14 + 8 }}>
          {t("tree.loading")}
        </div>
      )}
      {isOpen &&
        kids?.map((c) => (
          <FileNode
            key={c.path}
            node={c}
            depth={depth + 1}
            expanded={expanded}
            childrenMap={childrenMap}
            loadingDirs={loadingDirs}
            onToggle={onToggle}
            onOpen={onOpen}
            onContextMenu={onContextMenu}
          />
        ))}
    </>
  );
}

export function FileTree({
  projectName,
  projectPath,
  refreshKey,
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

  const toggle = (path: string) => {
    const isOpen = expanded.has(path);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (isOpen) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
    if (!isOpen && !childrenMap.has(path) && !loadingDirs.has(path)) {
      void loadDir(path, false);
    }
  };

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

  const openMenu = (e: React.MouseEvent, node: TreeNode | null) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, node });
  };

  // 预构建菜单项（避免 JSX 内联闭包的 null 收窄问题）
  const menuItems: { label: string; onClick: () => void }[] = [];
  if (menu) {
    const node = menu.node;
    if (node && node.kind === "dir") {
      menuItems.push({ label: t("tree.newFile"), onClick: () => onNewFile(node.path) });
      menuItems.push({ label: t("tree.newFolder"), onClick: () => onNewDir(node.path) });
      menuItems.push({ label: t("tree.rename"), onClick: () => onRename(node) });
      menuItems.push({ label: t("tree.delete"), onClick: () => onDelete(node) });
      menuItems.push({ label: t("tree.reveal"), onClick: () => onReveal(node) });
      menuItems.push({ label: t("tree.openTerminal"), onClick: () => onOpenTerminal(node.path) });
    } else if (node) {
      menuItems.push({ label: t("tree.openEditor"), onClick: () => onOpenFile(node) });
      menuItems.push({ label: t("tree.rename"), onClick: () => onRename(node) });
      menuItems.push({ label: t("tree.delete"), onClick: () => onDelete(node) });
      menuItems.push({ label: t("tree.reveal"), onClick: () => onReveal(node) });
    } else {
      menuItems.push({ label: t("tree.newFile"), onClick: () => onNewFile(projectPath) });
      menuItems.push({ label: t("tree.newFolder"), onClick: () => onNewDir(projectPath) });
      menuItems.push({ label: t("tree.reveal"), onClick: () => void revealItemInDir(projectPath) });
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
            onToggle={toggle}
            onOpen={onOpenFile}
            onContextMenu={openMenu}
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
        onToggle={toggle}
        onOpen={onOpenFile}
        onContextMenu={openMenu}
      />
    ));
  }

  return (
    <div className="sidebar-pane">
      <div className="sidebar-header">
        <span className="sidebar-title" title={projectPath}>
          {projectName}
        </span>
        <div className="sidebar-actions">
          <button className="icon-btn" title={t("tree.newFile")} onClick={() => onNewFile(projectPath)}>
            ＋
          </button>
          <button className="icon-btn" title={t("tree.newFolder")} onClick={() => onNewDir(projectPath)}>
            ＋/
          </button>
          <button className="icon-btn" title={t("tree.reveal")} onClick={() => void revealItemInDir(projectPath)}>
            ↗
          </button>
          <button
            className="icon-btn"
            title={t("tree.collapseAll")}
            onClick={() => {
              setExpanded(new Set());
              setSearch("");
            }}
          >
            <CollapseAllIcon />
          </button>
          <button className="icon-btn" title={t("tree.refresh")} onClick={onRefresh}>
            ⟳
          </button>
        </div>
      </div>
      <div className="tree-toolbar">
        <input
          className="tree-search"
          placeholder={t("tree.search")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className="sidebar-body" onContextMenu={(e) => openMenu(e, null)}>
        {body}
      </div>
      {menu && (
        <div className="ctx-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          {menuItems.map((item) => (
            <div
              key={item.label}
              className="ctx-item"
              onClick={(e) => {
                e.stopPropagation();
                setMenu(null);
                item.onClick();
              }}
            >
              {item.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
