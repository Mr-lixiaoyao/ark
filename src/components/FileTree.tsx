import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  listDir,
  listDirs,
  searchFiles,
  clipboardFilePaths,
  clipboardGetFiles,
  clipboardSetFiles,
  copyInto,
  pathType,
  type InternalClipboard,
  type TreeNode,
} from "../api";
import { useT } from "../i18n";
import { isImeConfirm } from "../ime-confirm";
import { isPathInProject, revealAncestorDirectories } from "../tree-reveal";
import { sortNodes, type SortKey } from "../tree-sort";
import { normalizeEntryName, stemRange } from "../tree-inline";
import { navTarget, typeAheadJump, type NavRow } from "../tree-keys";
import { loadExpanded, saveExpanded } from "../tree-expanded";
import { affectedDirs, applyDirListings, mergeDirListing } from "../tree-refresh";
import {
  AUTO_EXPAND_DELAY_MS,
  TREE_DRAG_THRESHOLD_PX,
  dragJustEnded,
  dragPathsFor,
  planDrop,
  type DropMode,
} from "../tree-drag";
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
const MoreIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
    <circle cx="5" cy="12" r="1.7" />
    <circle cx="12" cy="12" r="1.7" />
    <circle cx="19" cy="12" r="1.7" />
  </svg>
);
const FilterIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" {...stroke} aria-hidden="true">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.7-3.7" />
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

/** 目录图标：与文件字形一样用 1.2px 描边，只有色相区分角色。
 *  以前这里是实心色块 + 右下角 9px 语义小徽标，在 16px 网格里那是一团糊。 */
function FolderIcon({ open, kind }: { open: boolean; kind: FolderKind }) {
  return (
    <svg className={`folder-icon folder-${kind}`} width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {open ? (
        <>
          <path d="M1.9 6.1h12.2l-1.3 6.3a1 1 0 0 1-1 .8H3a1 1 0 0 1-1-.8z" />
          <path d="M2.4 6.1V4.4a1 1 0 0 1 1-1h2.9l1.3 1.6h4.5a1 1 0 0 1 1 1v.1" opacity="0.5" />
        </>
      ) : (
        <path d="M2.2 4.6a1 1 0 0 1 1-1h2.8a1 1 0 0 1 .8.4l1 1.3h5a1 1 0 0 1 1 1v6.1a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1z" />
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

/** 拖动时指针离列表上下边这么近就自动滚动（长列表里不用先松手、滚完再拖） */
const DRAG_SCROLL_EDGE_PX = 28;
const DRAG_SCROLL_STEP_PX = 14;

/** 一次指针拖动：监听器与定时器挂在会话上，松手/取消时统一摘除 */
interface TreeDragSession {
  startX: number;
  startY: number;
  /** 被拖走的源（多选时是整选区，已剔除被祖先覆盖的子项） */
  paths: string[];
  /** 位移是否过阈值：没过就是普通点击，松手什么都不做 */
  active: boolean;
  /** 当前落点目录；null = 这个落点不接受（不高亮、松手不动作） */
  dir: string | null;
  /** 「模式 + 落点」键：只有真正换落点时才 setState */
  key: string;
  pointerY: number;
  expandPath: string | null;
  expandTimer: number;
  scrollFrame: number;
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
/**
 * 行内名字输入框（新建 / 重命名共用）。
 * 刻意做成非受控：每敲一个键都 setState 会把整棵树重渲染一遍，
 * 而输入框自己就是权威来源，提交时才读 value。
 */
function InlineNameInput({
  defaultValue,
  placeholder,
  selectStem,
  error,
  onSubmit,
  onCancel,
}: {
  defaultValue: string;
  placeholder?: string;
  selectStem: boolean;
  error: string | null;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  // 挂载后立刻聚焦并选中主文件名：重命名 a.ts 时九成只想改 a（stemRange 的注释）
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    if (selectStem && defaultValue) {
      const [start, end] = stemRange(defaultValue);
      el.setSelectionRange(start, end);
    } else {
      el.select();
    }
  }, [selectStem, defaultValue]);

  return (
    <input
      ref={ref}
      className={`tree-rename-input ${error ? "invalid" : ""}`}
      type="text"
      spellCheck={false}
      autoComplete="off"
      defaultValue={defaultValue}
      placeholder={placeholder}
      title={error ?? undefined}
      // 输入框上的鼠标事件不能冒泡到行：行上有拖拽埋点与选中逻辑，一冒泡就成了「边打字边拖树」
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // 输入法「确认候选词」的回车不是业务回车（React 合成事件读不到 isComposing）
        if (isImeConfirm(e)) return;
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          onSubmit(ref.current?.value ?? "");
        } else if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        }
      }}
      onBlur={() => onSubmit(ref.current?.value ?? "")}
    />
  );
}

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
  onMouseDown,
  onDelete,
  dropDir,
  /** 键盘导航/快捷键统一交给父组件（它才看得到完整的可见行列表） */
  onRowKeyDown,
  sortKey,
  showHidden,
  /** 正在行内重命名的节点路径（null=没有） */
  editingPath,
  /** 行内输入框的错误提示（重命名/新建共用，同一时刻只有一个输入框） */
  renameError,
  onRenameSubmit,
  onRenameCancel,
  /** 正在哪个目录里行内新建（null=没有），kind 决定占位文案 */
  creatingDir,
  creatingKind,
  onCreateSubmit,
  onCreateCancel,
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
  /** 拖动中的落点目录：等于本行路径才高亮（文件行的落点是它所在目录） */
  dropDir: string | null;
  onToggle: (path: string) => void;
  /** 触加载入一个目录（懒加载层级深处时，自动预载唯一子目录链） */
  onLoad: (path: string, silent?: boolean) => void;
  onOpen: (node: TreeNode) => void;
  /** 节点点击（统一走父组件：普通=单选+打开/展开，⌘=加减选，⇧=范围选） */
  onClick: (e: React.MouseEvent, node: TreeNode) => void;
  onContextMenu: (e: React.MouseEvent, node: TreeNode) => void;
  /** 按下即埋点：位移过阈值才算拖动（HTML5 拖放在 Tauri 壳里是死的，见 tree-drag.ts） */
  onMouseDown: (e: React.MouseEvent, node: TreeNode) => void;
  /** 键盘 Delete/Backspace 删除（走 App 的确认框流程） */
  onDelete: (node: TreeNode) => void;
  onRowKeyDown: (e: React.KeyboardEvent<HTMLElement>, node: TreeNode) => void;
  sortKey: SortKey;
  showHidden: boolean;
  editingPath: string | null;
  renameError: string | null;
  onRenameSubmit: (name: string) => void;
  onRenameCancel: () => void;
  creatingDir: string | null;
  creatingKind: "file" | "dir" | null;
  onCreateSubmit: (name: string) => void;
  onCreateCancel: () => void;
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
  const isDropTarget = dropDir !== null && dropDir === node.path;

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
  const editing = editingPath === node.path;
  // 生效的 children 来源：压缩时用链末端，否则用自身。
  // 排序/隐藏过滤放在这里而不是写回 childrenMap：换排序方式只需重渲染，
  // 不必把每个已加载目录重新拉一遍；childrenMap 仍是「磁盘上有什么」的真相。
  const rawEffKids = compactTarget ? childrenMap.get(compactTarget) : kids;
  const effKids = useMemo(() => {
    if (!rawEffKids) return undefined;
    const shown = showHidden ? rawEffKids : rawEffKids.filter((k) => !k.name.startsWith("."));
    return sortNodes(shown, sortKey);
  }, [rawEffKids, showHidden, sortKey]);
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
        className={`tree-node ${isDir ? "tree-dir" : "tree-file"} ${isHidden ? "tree-hidden" : ""} ${compactTarget ? "tree-compact" : ""} ${highlightPath === node.path ? "tree-active" : ""} ${selected ? "tree-selected" : ""} ${cut ? "tree-cut" : ""} ${isDropTarget ? "tree-drop-target" : ""} ${editing ? "tree-editing" : ""}`}
        data-path={node.path}
        // 键盘导航要按可见树算「上一行 / 祖先」，深度只能从 DOM 读（列表是按需渲染的）
        data-depth={depth}
        style={{ paddingLeft: depth * 10 + 8 }}
        role="button"
        tabIndex={0}
        aria-expanded={isDir ? isOpen : undefined}
        title={compactTitle ?? node.path}
        onClick={(e) => onClick(e, node)}
        onKeyDown={(e) => onRowKeyDown(e, node)}
        onContextMenu={(e) => onContextMenu(e, node)}
        onMouseDown={(e) => onMouseDown(e, node)}
      >
        <span className="tree-arrow">{isDir ? <Chevron open={isOpen} size={15} /> : null}</span>
        {isDir ? (
          <span className="tree-icon">
            <FolderIcon open={isOpen} kind={dirKind ?? "default"} />
          </span>
        ) : (
          <span className="tree-icon">
            <FileBadge name={node.name} />
          </span>
        )}
        {editing ? (
          <InlineNameInput
            defaultValue={node.name}
            selectStem
            error={renameError}
            onSubmit={onRenameSubmit}
            onCancel={onRenameCancel}
          />
        ) : (
          <span className="tree-name">{compactDisplay ?? node.name}</span>
        )}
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
      {isOpen && creatingDir === node.path && (
        <div className="tree-node tree-creating" style={{ paddingLeft: (depth + 1) * 10 + 8 }}>
          <span className="tree-arrow" />
          <InlineNameInput
            defaultValue=""
            placeholder={t(creatingKind === "dir" ? "tree.newFolderPlaceholder" : "tree.newFilePlaceholder")}
            selectStem={false}
            error={renameError}
            onSubmit={onCreateSubmit}
            onCancel={onCreateCancel}
          />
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
            onMouseDown={onMouseDown}
            onDelete={onDelete}
            dropDir={dropDir}
            onRowKeyDown={onRowKeyDown}
            sortKey={sortKey}
            showHidden={showHidden}
            editingPath={editingPath}
            renameError={renameError}
            onRenameSubmit={onRenameSubmit}
            onRenameCancel={onRenameCancel}
            creatingDir={creatingDir}
            creatingKind={creatingKind}
            onCreateSubmit={onCreateSubmit}
            onCreateCancel={onCreateCancel}
          />
        ))}
    </>
  );
});

/**
 * 一次性命令号（⌘V 粘贴、⌘A 全选这类「执行一次」的动作）。
 * 命令号 state 住在 App，而 FileTree 切项目时会按 `key={selected.id}` 整体重建：
 * 旧写法只判 `signal > 0`，重挂载时会把上一条命令原样再跑一遍——粘贴拿剪贴板里
 * 残留的文件真的又复制了一份，表现为「删掉的文件切个项目又回来了，而且每次多一个
 * 『xxx 2.md』」。所以挂载时记下当前值，只有命令号前进才执行；树不在场时按下的
 * 命令直接丢弃（没有目标树，不该在下次挂载时补执行）。
 */
function useCommandSignal(signal: number, run: () => void) {
  const seen = useRef(signal);
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (signal === seen.current) return;
    seen.current = signal;
    latest.current();
  }, [signal]);
}

export const FileTree = memo(function FileTree({
  projectPath,
  refresh,
  highlightPath,
  revealRequest,
  externalFiles,
  onCloseExternal,
  onCloseAllExternal,
  pasteSignal,
  selectAllSignal,
  onOpenFile,
  onRefresh,
  onMove,
  outsideDropTarget,
  onMoveTo,
  onCreate,
  onRename,
  onDelete,
  sortKey,
  showHidden,
  onTreeSettings,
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
  refresh: { seq: number; paths: string[] | null; force?: boolean };
  /** 菜单栏 ⌘V（菜单拦截后 keydown 收不到）→ 非编辑区时自增，触发文件粘贴 */
  pasteSignal: number;
  /** 菜单栏 ⌘A → 焦点在文件树时自增，全选当前可见节点 */
  selectAllSignal: number;
  /** 当前激活 tab 的文件路径：只负责高亮已渲染节点 */
  highlightPath: string | null;
  /** 仅编辑器 Tab 点击时产生：展开祖先目录并滚动到目标文件 */
  revealRequest: { path: string; key: number } | null;
  /** 项目外打开的文件（拖入/外部路径）：在树底部「项目外文件」分组展示 */
  externalFiles: { name: string; path: string }[];
  /** 关闭外部文件（= 关闭对应标签）：传入 tabId 即文件路径 */
  onCloseExternal: (tabId: string) => void;
  /** 一键关闭全部项目外文件（脏标签只弹一次确认，见 App.handleCloseTabs） */
  onCloseAllExternal: () => void;
  onOpenFile: (node: TreeNode) => void;
  /** 刷新树；带 paths（刚创建的文件）时走增量刷新，不带则整树刷新 */
  onRefresh: (paths?: string[]) => void;
  outsideDropTarget?: (element: Element) => { label: string; accept: (paths: string[]) => void } | null;
  /** 拖动落点：把 sources 搬进 dir（mode=copy 是按住 ⌥ 的复制） */
  onMove: (sources: string[], dir: string, mode: DropMode) => Promise<string[]>;
  /** 「移动到…/复制到…」：由 App 弹系统目录选择器，选好后走同一条搬运路径 */
  onMoveTo: (sources: string[], mode: DropMode) => void;
  /** 行内新建：createFile/createDir + 刷新；失败时 reject（输入框保持打开） */
  onCreate: (dirPath: string, name: string, kind: "file" | "dir") => Promise<void>;
  /** 行内重命名：renamePath + 标签跟随；失败时 reject */
  onRename: (node: TreeNode, name: string) => Promise<void>;
  /** 排序方式与「显示隐藏文件」（App 持久化在设置里） */
  sortKey: SortKey;
  showHidden: boolean;
  onTreeSettings: (patch: { sortKey?: SortKey; showHidden?: boolean }) => void;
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
  // 初值直接读 localStorage：等到下面那个「切项目」分支才恢复的话，挂载那一刻
  // 是一次空集合，重启后第一次拿到的永远是全折叠（用户报的「展开状态记不住」）
  const [expanded, setExpanded] = useState<Set<string>>(() => loadExpanded(window.localStorage, projectPath));
  const [menu, setMenu] = useState<MenuState | null>(null);
  // 标题栏「…」菜单（排序 / 显示隐藏文件）：与右键菜单分开，因为它不针对任何节点
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number } | null>(null);
  // 多选区：路径 → 节点。Map 保持点击顺序（⇧ 范围选、⌘ 加减选、普通点击重置）
  const [selection, setSelection] = useState<Map<string, TreeNode>>(() => new Map());
  // 剪切待粘贴标记（仅视觉；真实状态在 Rust 侧应用内剪贴板）
  const [cutPaths, setCutPaths] = useState<Set<string>>(() => new Set());
  // ⇧ 范围选择的锚点（最近一次普通/⌘ 点击的节点）
  const anchorRef = useRef<string | null>(null);
  // 不同批次可能只有部分目录重叠，按目录判新旧才能保住同批里其他目录的结果。
  const pendingReads = useRef(new Map<string, symbol>());
  const beginRead = useCallback((paths: string[]) => {
    const pending = pendingReads.current;
    const token = Symbol();
    for (const path of paths) pending.set(path, token);
    const current = (path: string) => pending.get(path) === token;
    const finish = () => {
      // 后来的静默重读也要接管首载提示，旧请求不能清掉新请求的提示。
      const done = paths.filter(current);
      if (!done.length) return;
      for (const path of done) pending.delete(path);
      setLoadingDirs((prev) => {
        if (!prev.size || !done.some((path) => prev.has(path))) return prev;
        const next = new Set(prev);
        for (const path of done) next.delete(path);
        return next;
      });
    };
    return { current, finish };
  }, []);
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
      const read = beginRead([path]);
      if (!silent) setLoadingDirs((prev) => new Set(prev).add(path));
      try {
        const nodes = await listDir(path, force);
        if (!read.current(path)) return;
        // 经 mergeDirListing 写入：顺带清掉该目录下已消失的子目录缓存，
        // 避免目录被删后重建时命中旧缓存显示过期内容
        setChildrenMap((prev) => mergeDirListing(prev, path, nodes) ?? prev);
      } catch (e) {
        if (!read.current(path)) return;
        if (path === projectPath) {
          onError(String(e));
        }
        // 加载失败按空目录缓存：避免紧凑折叠的自动加载 effect 无限重试。
        // 注意只写这一个键，不清空整棵树——项目根读取失败也不该让树整体消失
        setChildrenMap((prev) => new Map(prev).set(path, []));
      } finally {
        read.finish();
      }
    },
    [beginRead, projectPath, onError],
  );

  const loadBatch = useCallback(async (targets: string[], force = false) => {
    if (!targets.length) return;
    const read = beginRead(targets);
    try {
      const listings = force ? await listDirs(targets, true) : await listDirs(targets);
      const fresh = listings.filter(({ path }) => read.current(path));
      if (fresh.length) setChildrenMap((prev) => applyDirListings(projectPath, prev, fresh).map);
    } catch (e) {
      // 旧批次失败时也不能再为已更新的目录发起兜底请求。只有根目录允许强刷一次。
      if (force && read.current(projectPath)) {
        void loadDir(projectPath, true, true);
        onError(String(e));
      }
      for (const path of targets) {
        if (read.current(path) && !childrenMapRef.current.has(path)) void loadDir(path, false, true);
      }
    } finally {
      read.finish();
    }
  }, [beginRead, projectPath, loadDir, onError]);

  // 挂载时加载根目录。
  // force=false：挂载只是"想看看现在长什么样"，没必要让每个目录都跳过 status 缓存。
  // force 只留给整树刷新（refreshAll，git 操作后 / 手动刷新）——否则每次切项目、
  // 切视图、切回文件树都要重扫一遍全仓 status，而 30s 内的快照本来就在缓存里。
  useEffect(() => {
    void loadDir(projectPath, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 展开状态是从 localStorage 恢复的，这些目录的子项还没读过：补一次。
  // 不补的话「记得展开」只记得那根箭头，里面永远是空的，直到手动折一次再展开。
  useEffect(() => {
    const dirs = [...expandedRef.current].filter((dir) => dir !== projectPath);
    void loadBatch(dirs);
    // 只在挂载/切项目时补读：expanded 变化是用户自己展开的，那条路径本来就会读
  }, [projectPath, loadBatch]);

  // 整树刷新（切项目 / git 操作 / 手动刷新）：重读根目录 + 全部已展开目录。
  // 不预先清空缓存：旧内容留在屏幕上，新列表到了逐个替换，避免整棵树塌成只剩根再长回来。
  // 注意：expanded 必须经 ref 读取——refreshAll 若直接依赖 expanded，身份会随每次
  // 展开/折叠变化，导致下方 effect 在每次 toggle 时都误触发整树全量刷新。
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const refreshAll = useCallback((force = true) => {
    // 一次 listDirs 批量读回根 + 全部已展开目录。逐个 loadDir 会把 force 语义
    // 原样传给后端，而 force = 跳缓存重扫：N 个已展开目录就是 N 次全仓
    // git status，且都在 STATUS_CACHE 的全局锁上串行（大仓库上表现为
    // 「每按一次 git 操作，树就卡一两秒」）。批量接口那边按仓库根去重，只扫一次。
    const targets = [projectPath, ...[...expandedRef.current].filter((p) => p !== projectPath)];
    void loadBatch(targets, force);
  }, [loadBatch, projectPath]);

  /**
   * 增量刷新：watcher 报来的一批变更路径 → 只重读「变更所在 + 已加载」的目录，
   * 一次 IPC 拿回全部结果后合并提交。未展开的目录不读（展开时会读到最新）。
   */
  const refreshDirs = useCallback(
    (paths: string[]) => {
      const targets = affectedDirs(
        projectPath,
        paths,
        // 首载尚未返回时缓存还没有该目录，此时错过事件会把旧内容显示到下次刷新。
        (dir) => dir === projectPath || childrenMapRef.current.has(dir) || pendingReads.current.has(dir),
      );
      void loadBatch(targets);
    },
    [loadBatch, projectPath],
  );

  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (refresh.paths === null) refreshAll(refresh.force);
    else refreshDirs(refresh.paths);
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

  // 拖动：state 只驱动「落点高亮 + 跟随指针的浮层」，会话本身放 ref——
  // 拖动期间每帧只写 DOM 样式，不 setState（整棵树重渲染会把手感拖成幻灯片）
  const [dragInfo, setDragInfo] = useState<{ label?: string; paths: string[]; dir: string | null; mode: DropMode } | null>(null);
  const dragPosRef = useRef({ x: 0, y: 0 });
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  /** 松手时刻：浏览器随后补发的那次 click 要忽略（见 tree-drag 的 dragJustEnded） */
  const dragEndedAtRef = useRef(0);

  // 拖动全程要读最新值，但不能进依赖：这几个 useCallback 的身份必须稳定，
  // 否则 memo 化的 FileNode 全部失效、每次渲染都整树 reconcile
  const projectPathRef = useRef(projectPath);
  projectPathRef.current = projectPath;
  const outsideRef = useRef(outsideDropTarget);
  outsideRef.current = outsideDropTarget;
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;
  const toggleRef = useRef(toggle);
  toggleRef.current = toggle;

  // 卸载（切项目/关窗口）时摘掉还挂着的 window 监听：鼠标在窗口外松开时 mouseup
  // 收不到，不摘会留下悬挂监听和永不消失的拖动浮层
  useEffect(() => () => dragCleanupRef.current?.(), []);

  const startDrag = useCallback((e: React.MouseEvent, node: TreeNode) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement | null)?.closest?.(".tree-close-btn")) return;
    const session: TreeDragSession = {
      startX: e.clientX,
      startY: e.clientY,
      paths: dragPathsFor(node.path, selectionRef.current.keys()),
      active: false,
      dir: null,
      key: "",
      pointerY: e.clientY,
      expandPath: null,
      expandTimer: 0,
      scrollFrame: 0,
    };
    dragPosRef.current = { x: e.clientX, y: e.clientY };

    /** 指针下的行 → 落点节点。不按坐标猜：拖动中 mousemove 的 target 就是指针下那个元素 */
    const hitTest = (ev: MouseEvent) => {
      const el = (ev.target as Element | null)?.closest?.("[data-path]") as HTMLElement | null;
      const path = el?.dataset.path;
      if (!path) return null;
      return { path, kind: el!.classList.contains("tree-dir") ? ("dir" as const) : ("file" as const) };
    };

    function moveGhost() {
      const ghost = ghostRef.current;
      if (ghost) {
        ghost.style.transform = `translate(${dragPosRef.current.x + 14}px, ${dragPosRef.current.y + 12}px)`;
      }
    }

    function clearExpand() {
      if (!session.expandTimer) return;
      window.clearTimeout(session.expandTimer);
      session.expandTimer = 0;
      session.expandPath = null;
    }

    /** 悬停在折叠目录上自动展开（VS Code 同款）：换落点时重新计时，别打断刚悬停的那个 */
    function scheduleExpand(dir: string | null) {
      clearExpand();
      if (!dir || expandedRef.current.has(dir)) return;
      session.expandPath = dir;
      session.expandTimer = window.setTimeout(() => {
        session.expandTimer = 0;
        const target = session.expandPath;
        session.expandPath = null;
        if (!target || !session.active) return;
        toggleRef.current(target);
      }, AUTO_EXPAND_DELAY_MS);
    }

    // 树外的空白不能当成项目根，否则跨区拖动会把子目录里的文件挪到根。
    function destination(ev: MouseEvent) {
      const target = ev.target;
      if (!(target instanceof Element)) return null;
      const mode: DropMode = ev.altKey ? "copy" : "move";
      if (!bodyRef.current?.contains(target)) {
        const outside = outsideRef.current?.(target);
        return outside && { dir: null, mode, label: outside.label, accept: () => outside.accept(session.paths) };
      }
      const plan = planDrop(projectPathRef.current, session.paths, hitTest(ev), mode);
      return plan && { dir: plan.dir, mode, label: undefined, accept: () => onMoveRef.current(plan.sources, plan.dir, mode) };
    }

    function applyDrop(ev: MouseEvent) {
      const dest = destination(ev);
      const dir = dest?.dir ?? null;
      const mode = dest?.mode ?? "move";
      const key = JSON.stringify([mode, dir, dest?.label]);
      if (key === session.key) return;
      session.key = key;
      session.dir = dir;
      setDragInfo({ paths: session.paths, dir, mode, label: dest?.label });
      scheduleExpand(dir);
    }

    /** 指针贴近列表上下边就自动滚动：由 rAF 推进，指针停在边上不动也继续滚 */
    function autoScroll() {
      session.scrollFrame = 0;
      if (!session.active) return;
      const body = bodyRef.current;
      const rect = body?.getBoundingClientRect();
      // 未布局（jsdom、面板刚展开）时 rect 全是 0，据此滚动会一路跳到底
      if (body && rect && rect.height > 0 && dragPosRef.current.x >= rect.left && dragPosRef.current.x <= rect.right) {
        if (session.pointerY < rect.top + DRAG_SCROLL_EDGE_PX) body.scrollTop -= DRAG_SCROLL_STEP_PX;
        else if (session.pointerY > rect.bottom - DRAG_SCROLL_EDGE_PX) body.scrollTop += DRAG_SCROLL_STEP_PX;
      }
      session.scrollFrame = requestAnimationFrame(autoScroll);
    }

    function cleanup() {
      window.removeEventListener("mousemove", onPointerMove, true);
      window.removeEventListener("mouseup", onPointerUp, true);
      window.removeEventListener("keydown", onPointerKey, true);
      clearExpand();
      if (session.scrollFrame) {
        cancelAnimationFrame(session.scrollFrame);
        session.scrollFrame = 0;
      }
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      dragCleanupRef.current = null;
    }

    function finish(ev: MouseEvent | null, commit: boolean) {
      const wasActive = session.active;
      session.active = false;
      cleanup();
      setDragInfo(null);
      if (!wasActive) return; // 没过阈值 = 普通点击，交给 click 处理
      dragEndedAtRef.current = Date.now();
      if (!commit || !ev) return;
      destination(ev)?.accept();
    }

    function onPointerMove(ev: MouseEvent) {
      session.pointerY = ev.clientY;
      dragPosRef.current = { x: ev.clientX, y: ev.clientY };
      if (!session.active) {
        if (
          Math.abs(ev.clientX - session.startX) < TREE_DRAG_THRESHOLD_PX &&
          Math.abs(ev.clientY - session.startY) < TREE_DRAG_THRESHOLD_PX
        ) {
          return;
        }
        session.active = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        session.scrollFrame = requestAnimationFrame(autoScroll);
      }
      moveGhost();
      applyDrop(ev);
    }

    function onPointerUp(ev: MouseEvent) {
      finish(ev, true);
    }

    function onPointerKey(ev: KeyboardEvent) {
      if (ev.key === "Escape") finish(null, false);
    }

    dragCleanupRef.current?.(); // 上一轮异常残留先摘掉，避免两套监听同时跑
    dragCleanupRef.current = cleanup;
    window.addEventListener("mousemove", onPointerMove, true);
    window.addEventListener("mouseup", onPointerUp, true);
    window.addEventListener("keydown", onPointerKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
    const close = () => {
      setMenu(null);
      setHeaderMenu(null);
    };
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

  // ---- 行内新建 / 重命名 ----
  const [editing, setEditing] = useState<TreeNode | null>(null);
  const [creating, setCreating] = useState<{ dir: string; kind: "file" | "dir" } | null>(null);
  const [renameError, setRenameError] = useState<string | null>(null);
  // 提交是异步的（等 IPC）：回车后紧跟的 blur 会二次触发，一次编辑只允许提交一次
  const inlineBusyRef = useRef(false);

  const cancelInline = useCallback(() => {
    if (inlineBusyRef.current) return;
    setEditing(null);
    setCreating(null);
    setRenameError(null);
  }, []);

  const startRename = useCallback((node: TreeNode) => {
    setCreating(null);
    setRenameError(null);
    setEditing(node);
  }, []);

  const startCreate = useCallback(
    (dir: string, kind: "file" | "dir") => {
      setEditing(null);
      setRenameError(null);
      setCreating({ dir, kind });
      // 目标目录收起时先展开，否则输入行没有落脚处（项目根不是 FileNode，永远展开）
      if (dir !== projectPath && !expandedRef.current.has(dir)) toggle(dir);
    },
    [projectPath, toggle],
  );

  const submitRename = useCallback(
    async (raw: string) => {
      const node = editing;
      if (!node || inlineBusyRef.current) return;
      const name = normalizeEntryName(raw);
      // 清空 = 取消（VS Code 同语义），非法名字留在框里改
      if (name === null) {
        if (raw.trim()) setRenameError(t("tree.nameEmpty"));
        else setEditing(null);
        return;
      }
      if (name === node.name) {
        setEditing(null);
        setRenameError(null);
        return;
      }
      inlineBusyRef.current = true;
      try {
        await onRename(node, name);
        setEditing(null);
        setRenameError(null);
      } catch (err) {
        // 失败时输入框保持打开，用户改名重试而不是从头再来
        setRenameError(String(err));
      } finally {
        inlineBusyRef.current = false;
      }
    },
    [editing, onRename, t],
  );

  const submitCreate = useCallback(
    async (raw: string) => {
      const target = creating;
      if (!target || inlineBusyRef.current) return;
      const name = normalizeEntryName(raw);
      if (name === null) {
        if (raw.trim()) setRenameError(t("tree.nameEmpty"));
        else setCreating(null);
        return;
      }
      inlineBusyRef.current = true;
      try {
        await onCreate(target.dir, name, target.kind);
        setCreating(null);
        setRenameError(null);
      } catch (err) {
        setRenameError(String(err));
      } finally {
        inlineBusyRef.current = false;
      }
    },
    [creating, onCreate, t],
  );

  /** 「复制路径 / 复制相对路径」：多选时一行一个，按选区顺序 */
  const copyPathOf = useCallback(
    (nodes: TreeNode[], relative: boolean) => {
      if (nodes.length === 0) return;
      const root = projectPath;
      const text = nodes
        .map((n) => (relative && n.path.startsWith(root + "/") ? n.path.slice(root.length + 1) : n.path))
        .join("\n");
      void navigator.clipboard.writeText(text).then(
        () => onToast(t(relative ? "tree.copiedRelativePath" : "tree.copiedPath")),
        (err: unknown) => onError(String(err)),
      );
    },
    [onError, onToast, projectPath, t],
  );

  // ---- 展开状态记忆（按项目分别存 localStorage）----
  // 先用首次渲染时的 projectPath 恢复；切项目时由下面的 effect 重读
  const [expandedProject, setExpandedProject] = useState(projectPath);
  if (expandedProject !== projectPath) {
    setExpandedProject(projectPath);
    setExpanded(loadExpanded(window.localStorage, projectPath));
    setSelection(new Map());
  }
  // expanded 变化就落盘：拖动/键盘/⌘A 都可能一次改很多，这里只做写入，不做脏检查，
  // 因为 saveExpanded 本身会排序去重，写入量就是目录数（几十个）
  useEffect(() => {
    saveExpanded(window.localStorage, projectPath, expanded);
  }, [expanded, projectPath]);


  // ---- 树内过滤 ----
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [filterResults, setFilterResults] = useState<TreeNode[] | null>(null);
  const [filterPending, setFilterPending] = useState(false);
  const filterSeqRef = useRef(0);
  const filterInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const query = filterText.trim();
    if (!query) {
      filterSeqRef.current += 1; // 作废在途请求
      setFilterResults(null);
      setFilterPending(false);
      return;
    }
    const seq = ++filterSeqRef.current;
    setFilterPending(true);
    // 输入防抖：文件名搜索要递归全仓，逐键触发会排队几十个仅供展示的请求
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const results = await searchFiles(projectPath, query, 200, { scope: "tree-filter", generation: seq });
          if (seq !== filterSeqRef.current) return;
          setFilterResults(results);
        } catch {
          if (seq !== filterSeqRef.current) return;
          setFilterResults([]);
        } finally {
          if (seq === filterSeqRef.current) setFilterPending(false);
        }
      })();
    }, 200);
    return () => window.clearTimeout(timer);
  }, [filterText, projectPath]);

  const closeFilter = useCallback(() => {
    filterSeqRef.current += 1;
    setFilterOpen(false);
    setFilterText("");
    setFilterResults(null);
    setFilterPending(false);
  }, []);

  /** 从过滤结果跳回树：展开祖先（目录连自己一起展开）并滚动过去 */
  const revealInTree = useCallback(
    (path: string, isDir: boolean) => {
      const dirs = revealAncestorDirectories(projectPath, path);
      const need = isDir ? [...dirs, path] : dirs;
      setExpanded((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const dir of need) {
          if (!next.has(dir)) {
            next.add(dir);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      for (const dir of need) {
        if (!childrenMapRef.current.has(dir) && !loadingDirsRef.current.has(dir)) void loadDir(dir, false, true);
      }
      setSelection(new Map([[path, { name: baseNameOf(path), path, kind: isDir ? "dir" : "file" }]]));
      closeFilter();
      window.requestAnimationFrame(() => {
        bodyRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: "nearest" });
      });
    },
    [closeFilter, loadDir, projectPath],
  );

  /** 节点点击统一入口：
   * · ⌘/Ctrl 点击：加入/移出选区（不展开、不打开）
   * · ⇧ 点击：从锚点到本节点按可见顺序范围选择
   * · 普通点击：重置为单选；目录照常折叠/展开，文件照常打开 */
  const handleNodeClick = useCallback(
    (e: React.MouseEvent, node: TreeNode) => {
      // 刚拖完松手，浏览器补发的那次 click 不是用户想选中/打开
      if (dragJustEnded(Date.now(), dragEndedAtRef.current)) return;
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
      // 选中项没变就别建新 Map：selection 会经 nodeCommon 下发到每个
      // memo(FileNode)，引用一换整棵可见树的 memo 全部失效（同 :915 的 expanded 守卫）
      setSelection((prev) => (prev.size === 1 && prev.has(node.path) ? prev : new Map([[node.path, node]])));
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
          if (internal.cut) {
            // 与拖动共用脏标签检查和移动结果处理。只消费真正搬走的源。
            const moved = new Set(await onMoveRef.current(internal.paths, dir, "move"));
            if (!moved.size) return;
            const remaining = internal.paths.filter((path) => !moved.has(path));
            setCutPaths(new Set(remaining));
            setSelection((prev) => new Map([...prev].filter(([path]) => !moved.has(path))));
            // 慢移动期间用户可能已复制别的内容，不能清掉新剪贴板。
            const latest = await clipboardGetFiles();
            if (latest?.cut && latest.paths.length === internal.paths.length &&
                latest.paths.every((path, i) => path === internal.paths[i])) {
              await clipboardSetFiles(remaining, remaining.length > 0);
            }
            return;
          }
          const created = await copyInto(dir, internal.paths);
          void logAdd("info", "ui", `粘贴：${created.join(", ")}`);
          if (created.length > 0) {
            onToast(t("tree.pastedN", { n: created.length }), "success");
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

  // ---- 键盘导航 ----
  // 行的 DOM 顺序就是可见顺序，直接读（列表按需渲染，state 里没有"可见行"这份数据）
  const visibleRows = (): NavRow[] => {
    const els = bodyRef.current?.querySelectorAll<HTMLElement>("[data-path]");
    if (!els) return [];
    return Array.from(els, (el) => {
      const path = el.dataset.path ?? "";
      return {
        path,
        name: path.split("/").pop() ?? path,
        kind: el.classList.contains("tree-dir") ? ("dir" as const) : ("file" as const),
        depth: Number(el.dataset.depth ?? 0),
        expanded: el.getAttribute("aria-expanded") === "true",
      };
    }).filter((row) => row.path);
  };

  const focusRow = useCallback((path: string, node?: TreeNode) => {
    const el = bodyRef.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(path)}"]`);
    if (!el) return;
    el.focus();
    // 键盘一口到视口外时也要看得见（block:nearest 不改变已在视口内的位置）
    el.scrollIntoView({ block: "nearest" });
    if (node) {
      setSelection(new Map([[path, node]]));
      anchorRef.current = path;
    }
  }, []);

  // 首字母跳转的输入缓冲：连续敲键累积，停手 500ms 后从空开始
  const typeAheadRef = useRef({ buffer: "", timer: 0 });

  const handleRowKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>, node: TreeNode) => {
      // 输入法「确认候选词」的按键不是导航
      if (isImeConfirm(e)) return;
      if (e.metaKey || e.ctrlKey) return; // ⌘C/⌘V/⌘A 等交给 window 层的既有快捷键
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (node.kind === "dir") toggle(node.path);
        else onOpenFile(node);
        return;
      }
      if (e.key === "Delete" || e.key === "Backspace") {
        // 节点聚焦时按删除键（macOS 键盘 Delete 即 Backspace）：多选区内则删整个选区
        e.preventDefault();
        deleteNodesForMenu(node);
        return;
      }
      if (e.key === "F2") {
        e.preventDefault();
        startRename(node);
        return;
      }
      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "Home" ||
        e.key === "End"
      ) {
        e.preventDefault();
        const rows = visibleRows();
        const action = navTarget(rows, node.path, e.key);
        if (!action) return;
        if (action.type !== "focus") {
          toggle(action.path); // 折叠/展开后焦点留在当前行，符合「键盘调结构、不跳行」的直觉
          return;
        }
        const row = rows.find((r) => r.path === action.path);
        if (row) focusRow(row.path, { name: row.name, path: row.path, kind: row.kind });
        return;
      }
      if (e.key.length === 1 && !e.altKey) {
        const buf = typeAheadRef.current;
        window.clearTimeout(buf.timer);
        buf.buffer += e.key;
        buf.timer = window.setTimeout(() => {
          buf.buffer = "";
        }, 500);
        const rows = visibleRows();
        const target = typeAheadJump(rows, node.path, buf.buffer);
        if (target) {
          const row = rows.find((r) => r.path === target);
          if (row) focusRow(row.path, { name: row.name, path: row.path, kind: row.kind });
        }
      }
    },
    [focusRow, deleteNodesForMenu, onOpenFile, startRename, toggle],
  );


  // 菜单栏 ⌘V → menu://action "paste" → App 判定非编辑区后 bump pasteSignal →
  // 在这里执行文件粘贴。依赖只有 pasteSignal：经 ref 取最新 pasteInto，
  // 避免 onError/onRefresh 身份变化误触发重复粘贴（历史双份 "xxx 2" 的来源之一）
  const pasteIntoRef = useRef(pasteInto);
  pasteIntoRef.current = pasteInto;
  useCommandSignal(pasteSignal, () => void pasteIntoRef.current());

  // ⌘A 全选（App 按 focus 位置路由过来）：选中当前可见的全部节点。
  // Finder 语义——只选可见项；选区供随后的 ⌘C/⌘X/删除/右键菜单批量操作
  useCommandSignal(selectAllSignal, () => {
    const next = new Map<string, TreeNode>();
    for (const n of visibleOrder()) next.set(n.path, n as TreeNode);
    setSelection(next);
  });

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
    window.addEventListener("blur", endExternalResize);
    document.body.style.userSelect = "none";
    document.body.dataset.resize = "y";
    return () => {
      window.removeEventListener("mousemove", moveExternalResize);
      window.removeEventListener("mouseup", endExternalResize);
      window.removeEventListener("blur", endExternalResize);
      document.body.style.userSelect = "";
      delete document.body.dataset.resize;
    };
  }, [externalResizing, moveExternalResize, endExternalResize]);

  // 预构建菜单项（避免 JSX 内联闭包的 null 收窄问题）
  // danger：破坏性操作红字；sep：该项前渲染分隔线
  // 删除标签带选区数量；复制/剪切作用于整个选区（右键未选中节点时已收敛为单选）
  const multiCount = selection.size > 1;
  const deleteLabel = multiCount ? t("tree.deleteN", { n: selection.size }) : t("tree.delete");
  const menuItems: { label: string; onClick: () => void; danger?: boolean; sep?: boolean }[] = [];
  /** 菜单操作的对象：右键落在多选区内时作用于整选区，否则只作用于该节点 */
  const actionNodes = (node: TreeNode) =>
    selection.size > 1 && selection.has(node.path) ? [...selection.values()] : [node];
  if (menu) {
    const node = menu.node;
    if (node && node.kind === "dir") {
      menuItems.push({ label: t("tree.newFile"), onClick: () => startCreate(node.path, "file") });
      menuItems.push({ label: t("tree.newFolder"), onClick: () => startCreate(node.path, "dir") });
      menuItems.push({ label: t("tree.copy"), onClick: () => void copyNodes(false, node), sep: true });
      menuItems.push({ label: t("tree.cut"), onClick: () => void copyNodes(true, node) });
      menuItems.push({ label: t("tree.paste"), onClick: () => void pasteInto(node.path) });
      const moves = actionNodes(node).map((n) => n.path);
      menuItems.push({ label: t("tree.moveTo"), onClick: () => onMoveTo(moves, "move"), sep: true });
      menuItems.push({ label: t("tree.copyTo"), onClick: () => onMoveTo(moves, "copy") });
      menuItems.push({ label: t("tree.rename"), onClick: () => startRename(node), sep: true });
      menuItems.push({ label: deleteLabel, onClick: () => deleteNodesForMenu(node), danger: true });
      menuItems.push({ label: t("tree.reveal"), onClick: () => onReveal(node), sep: true });
      menuItems.push({ label: t("tree.openTerminal"), onClick: () => onOpenTerminal(node.path) });
      menuItems.push({ label: t("tree.copyPath"), onClick: () => copyPathOf(actionNodes(node), false), sep: true });
      menuItems.push({ label: t("tree.copyRelativePath"), onClick: () => copyPathOf(actionNodes(node), true) });
    } else if (node) {
      menuItems.push({ label: t("tree.openEditor"), onClick: () => onOpenFile(node) });
      menuItems.push({ label: t("tree.copy"), onClick: () => void copyNodes(false, node), sep: true });
      menuItems.push({ label: t("tree.cut"), onClick: () => void copyNodes(true, node) });
      // 粘贴到该文件所在目录（Finder 同语义）
      menuItems.push({ label: t("tree.paste"), onClick: () => void pasteInto(dirNameOf(node.path)) });
      const moves = actionNodes(node).map((n) => n.path);
      menuItems.push({ label: t("tree.moveTo"), onClick: () => onMoveTo(moves, "move"), sep: true });
      menuItems.push({ label: t("tree.copyTo"), onClick: () => onMoveTo(moves, "copy") });
      menuItems.push({ label: t("tree.rename"), onClick: () => startRename(node), sep: true });
      menuItems.push({ label: deleteLabel, onClick: () => deleteNodesForMenu(node), danger: true });
      menuItems.push({ label: t("tree.reveal"), onClick: () => onReveal(node), sep: true });
      menuItems.push({ label: t("tree.copyPath"), onClick: () => copyPathOf(actionNodes(node), false), sep: true });
      menuItems.push({ label: t("tree.copyRelativePath"), onClick: () => copyPathOf(actionNodes(node), true) });
    } else {
      menuItems.push({ label: t("tree.newFile"), onClick: () => startCreate(projectPath, "file") });
      menuItems.push({ label: t("tree.newFolder"), onClick: () => startCreate(projectPath, "dir") });
      menuItems.push({ label: t("tree.paste"), onClick: () => void pasteInto(projectPath), sep: true });
      menuItems.push({ label: t("tree.reveal"), onClick: () => void revealItemInDir(projectPath), sep: true });
      menuItems.push({ label: t("tree.openTerminal"), onClick: () => onOpenTerminal(projectPath) });
      menuItems.push({
        label: t("tree.copyPath"),
        onClick: () => copyPathOf([{ name: baseNameOf(projectPath), path: projectPath, kind: "dir" }], false),
        sep: true,
      });
    }
  }

  const rootLoading = loadingDirs.has(projectPath);
  const filtering = filterOpen && filterText.trim().length > 0;

  // FileNode 的公共 props：主树、过滤结果之外的根行、外部文件分组共用，
  // 免得三处各写一遍、漏一个 prop 就静默失效（行内编辑/键盘导航最容易漏）
  const nodeCommon = {
    expanded,
    childrenMap,
    loadingDirs,
    highlightPath,
    selection,
    cutPaths,
    onToggle: toggle,
    onLoad: handleLoad,
    onOpen: onOpenFile,
    onClick: handleNodeClick,
    onContextMenu: openMenu,
    onMouseDown: startDrag,
    onDelete: deleteNodesForMenu,
    dropDir: dragInfo?.dir ?? null,
    onRowKeyDown: handleRowKeyDown,
    sortKey,
    showHidden,
    editingPath: editing?.path ?? null,
    renameError,
    onRenameSubmit: submitRename,
    onRenameCancel: cancelInline,
    creatingDir: creating?.dir ?? null,
    creatingKind: creating?.kind ?? null,
    onCreateSubmit: submitCreate,
    onCreateCancel: cancelInline,
  };

  let body: React.ReactNode;
  if (filtering) {
    if (filterPending && filterResults === null) {
      body = <div className="sidebar-hint">{t("tree.filterHint")}</div>;
    } else if (!filterResults || filterResults.length === 0) {
      body = <div className="sidebar-hint">{t("tree.filterEmpty")}</div>;
    } else {
      body = filterResults.map((n) => {
        const rel = n.path.startsWith(projectPath + "/") ? n.path.slice(projectPath.length + 1) : n.path;
        const slash = rel.lastIndexOf("/");
        const parent = slash > 0 ? rel.slice(0, slash) : "";
        return (
          <div
            key={n.path}
            className={`tree-node ${n.kind === "dir" ? "tree-dir" : "tree-file"} tree-filter-result`}
            data-path={n.path}
            role="button"
            tabIndex={0}
            title={n.path}
            onClick={() => revealInTree(n.path, n.kind === "dir")}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              revealInTree(n.path, n.kind === "dir");
            }}
          >
            <span className="tree-icon">{n.kind === "dir" ? <FolderIcon open={false} kind="default" /> : <FileBadge name={n.name} />}</span>
            <span className="tree-name">{n.name}</span>
            {parent && <span className="tree-filter-dir">{parent}</span>}
          </div>
        );
      });
    }
  } else if (rootLoading && !rootNodes) {
    body = <div className="sidebar-hint">{t("tree.loading")}</div>;
  } else if (!rootNodes || rootNodes.length === 0) {
    body = <div className="sidebar-hint">{t("tree.empty")}</div>;
  } else {
    // 排序/隐藏只影响显示：childrenMap 保存的是磁盘真相，换排序不用重新读目录
    const shownRoots = sortNodes(
      showHidden ? rootNodes : rootNodes.filter((n) => !n.name.startsWith(".")),
      sortKey,
    );
    body = (
      <>
        {creating && creating.dir === projectPath && (
          <div className="tree-node tree-creating" style={{ paddingLeft: 8 }}>
            <span className="tree-arrow" />
            <InlineNameInput
              defaultValue=""
              placeholder={t(creating.kind === "dir" ? "tree.newFolderPlaceholder" : "tree.newFilePlaceholder")}
              selectStem={false}
              error={renameError}
              onSubmit={submitCreate}
              onCancel={cancelInline}
            />
          </div>
        )}
        {shownRoots.map((n) => (
          <FileNode key={n.path} node={n} depth={0} {...nodeCommon} />
        ))}
      </>
    );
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
            data-resize="y"
            title={t("tree.external.resize")}
            onMouseDown={startExternalResize}
            data-dragging={externalResizing || undefined}
          />
        )}
        {/* 标题行拆成「折叠 + 一键关闭」两个按钮：按钮里不能再套按钮（HTML 非法，
            WebKit 会把内层按钮提出去），所以外层是 div，样式挂在 head 上 */}
        <div className="tree-external-head">
          <button
            type="button"
            className="tree-external-title"
            title={externalCollapsed ? t("tree.external.expand") : t("tree.external.collapse")}
            onClick={toggleExternal}
          >
            <Chevron open={!externalCollapsed} size={12} />
            {t("tree.external")}
          </button>
          <button
            type="button"
            className="tree-external-close-all"
            title={t("tree.external.closeAll")}
            aria-label={t("tree.external.closeAll")}
            onClick={onCloseAllExternal}
          >
            <CloseIcon />
          </button>
        </div>
        {!externalCollapsed && (
          <div className="tree-external-body">
            {externalFiles.map((f) => (
              <FileNode
                key={f.path}
                node={{ name: f.name, path: f.path, kind: "file" }}
                depth={0}
                {...nodeCommon}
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
          <button className="icon-btn" title={t("tree.newFile")} aria-label={t("tree.newFile")} onClick={() => startCreate(projectPath, "file")}>
            <NewFileIcon />
          </button>
          <button className="icon-btn" title={t("tree.newFolder")} aria-label={t("tree.newFolder")} onClick={() => startCreate(projectPath, "dir")}>
            <NewFolderIcon />
          </button>
          <button
            className={`icon-btn ${filterOpen ? "active" : ""}`}
            title={t("tree.filter")}
            aria-label={t("tree.filter")}
            aria-pressed={filterOpen}
            onClick={() => {
              if (filterOpen) closeFilter();
              else {
                setFilterOpen(true);
                // 打开后直接能打字：这个按钮的唯一目的就是过滤
                window.setTimeout(() => filterInputRef.current?.focus(), 0);
              }
            }}
          >
            <FilterIcon />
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
          <button
            className={`icon-btn ${headerMenu ? "active" : ""}`}
            title={t("tree.more")}
            aria-label={t("tree.more")}
            aria-haspopup="menu"
            onClick={(e) => {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              setHeaderMenu({ x: Math.round(r.right - 160), y: Math.round(r.bottom + 4) });
            }}
          >
            <MoreIcon />
          </button>
        </div>
      </div>
      {filterOpen && (
        <div className="tree-filter">
          <FilterIcon />
          <input
            ref={filterInputRef}
            className="tree-filter-input"
            type="text"
            value={filterText}
            placeholder={t("tree.filterPlaceholder")}
            spellCheck={false}
            autoComplete="off"
            onChange={(e) => setFilterText(e.target.value)}
            onKeyDown={(e) => {
              // 输入法确认候选词的回车不是「关闭过滤」
              if (isImeConfirm(e)) return;
              e.stopPropagation();
              if (e.key === "Escape") {
                e.preventDefault();
                closeFilter();
              }
            }}
          />
          <button className="icon-btn" title={t("tree.clearFilter")} aria-label={t("tree.clearFilter")} onClick={closeFilter}>
            <CloseIcon />
          </button>
        </div>
      )}
      {/* 点空白处（非节点）：清除多选区。mousedown 已被菜单关闭器使用，用 click */}
      <div
        className="sidebar-body"
        ref={bodyRef}
        onContextMenu={(e) => openMenu(e, null)}
        onClick={(e) => {
          if (dragJustEnded(Date.now(), dragEndedAtRef.current)) return;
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
      {/* 跟随指针的拖动浮层：position: fixed，不受侧栏 overflow 裁剪 */}
      {dragInfo && (
        <div
          ref={ghostRef}
          className={`tree-drag-ghost ${dragInfo.dir || dragInfo.label ? "" : "invalid"}`}
          style={{ transform: `translate(${dragPosRef.current.x + 14}px, ${dragPosRef.current.y + 12}px)` }}
          aria-hidden="true"
        >
          <span className="tree-drag-name">
            {dragInfo.paths.length > 1
              ? t("tree.dragN", { n: dragInfo.paths.length })
              : baseNameOf(dragInfo.paths[0])}
          </span>
          <span className="tree-drag-dest">
            {dragInfo.label ?? (dragInfo.dir
              ? t(dragInfo.mode === "copy" ? "tree.dragCopyInto" : "tree.dragInto", {
                  name: baseNameOf(dragInfo.dir),
                })
              : t("tree.dragNoTarget"))}
          </span>
        </div>
      )}
      {headerMenu && (
        <div
          className="ctx-menu"
          role="menu"
          style={{ left: headerMenu.x, top: headerMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="ctx-label">{t("tree.sortBy")}</div>
          {(
            [
              ["name", "tree.sortName"],
              ["modified", "tree.sortModified"],
              ["type", "tree.sortType"],
            ] as [SortKey, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="menuitemradio"
              aria-checked={sortKey === key}
              className="ctx-item"
              onClick={() => {
                onTreeSettings({ sortKey: key });
                setHeaderMenu(null);
              }}
            >
              <span className="ctx-check">{sortKey === key ? "✓" : ""}</span>
              {t(label)}
            </button>
          ))}
          <div className="ctx-sep" />
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={showHidden}
            className="ctx-item"
            onClick={() => {
              onTreeSettings({ showHidden: !showHidden });
              setHeaderMenu(null);
            }}
          >
            <span className="ctx-check">{showHidden ? "✓" : ""}</span>
            {t("tree.showHidden")}
          </button>
        </div>
      )}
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
