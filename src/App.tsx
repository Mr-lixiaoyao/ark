import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { open, save } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  addProject,
  allowAssetFile,
  appClose,
  appendGitIgnore,
  checkRemotesNow,
  copyInto,
  createDir,
  createFile,
  deletePath,
  moveInto,
  restorePath,
  discoverRepos,
  getGitInfo,
  getSetting,
  gitClone,
  hotExitLoad,
  hotExitSave,
  gitFileAtHead,
  gitFileAtRev,
  gitStatus,
  listProjects,
  logAdd,
  pathType,
  readFile,
  fileStamp,
  removeProject,
  renamePath,
  secretDelete,
  secretGet,
  secretSet,
  setAppIcon,
  setSetting,
  sftpCreateFile,
  sftpDelete,
  sftpDownload,
  sftpHold,
  sftpMkdir,
  sftpReadText,
  sftpRelease,
  sftpRename,
  sftpUpload,
  sftpWriteText,
  sshHostRemove,
  sshHostSave,
  sshHostsList,
  sshGroupChange,
  sshHostsReorder,
  sshImportWindterm,
  sshConfigPreview,
  sshImportConfig,
  sshHostTouch,
  terminalInput,
  touchProject,
  transferCancel,
  uiReady,
  watchProject,
  writeFile,
  type ProjectInfo,
  type RepoInfo,
  type SshHost,
  type TreeNode,
  type GitInfo,
  type GitStatus,
} from "./api";
import { SIDEBAR_MIN, clampSidebarWidth, Sidebar, type View } from "./components/Sidebar";
import { ProjectList } from "./components/ProjectList";
import { ProjectOverview } from "./components/ProjectOverview";
import { FileTree } from "./components/FileTree";
import type { FileTab, Tab } from "./components/EditorArea";
import { previewKind } from "./components/BinaryPreview";
import { createDiskRevalidator, staleCandidatePaths } from "./disk-sync";
import { setCursorStore } from "./cursor-store";
import { subscribeEvent } from "./event-subscribe";
import { isLspClientLoaded, setLspMode } from "./lsp-status";
import { parentDirOf } from "./tree-refresh";
import { createEditEpochs, type EditEpochs } from "./edit-epoch";
import { canRefreshDiff } from "./diff-refresh";
import { blockingDirtyTab } from "./tab-guards";
import { applyHotExitDrafts, type HotExitDraft } from "./hot-exit";
import type { SortKey } from "./tree-sort";
import { movePairs, remapTabsAfterMove, type MovePair } from "./tab-move";
import type { DropMode } from "./tree-drag";
import { isPathInProject, needsRevealFallback } from "./tree-reveal";
import type { ChangeFileActions } from "./components/GitPanel";
// 编辑器区（含 Monaco ~4MB）懒加载：项目总览/列表秒开，首次打开文件时才拉取
const EditorArea = lazy(() =>
  import("./components/EditorArea").then((m) => ({ default: m.EditorArea })),
);
// 终端面板同理：xterm + 4 个 addon 打进首屏 chunk 会白白多背 ~200KB（gzip 68KB），
// 而「用户一开应用就切到终端」是少数路径。面板本身是常驻挂载的，Suspense 只在
// 首次真正需要渲染时跑一次
const TerminalPane = lazy(() =>
  import("./components/TerminalPane").then((m) => ({ default: m.TerminalPane })),
);
import { GitPanel } from "./components/GitPanel";
import { LogView } from "./components/LogView";
import { SettingsModal, DEFAULT_SETTINGS, type AppSettings } from "./components/SettingsModal";
import { StatusBar } from "./components/StatusBar";
import { activeSshHostId, type TermToolbar } from "./terminal-pane-types";
import { TitleBar } from "./components/TitleBar";
import { HostList } from "./components/HostList";
import { RemoteFilesPane } from "./components/RemoteFilesPane";
import { RemoteTransferDock } from "./components/RemoteTransferDock";
import type { TransferItem } from "./transfer-types";
import { remoteBaseName, remoteJoin, remoteParent, remoteTabId } from "./remote-path";
import { remoteCdCommand, remoteEmitCwdCommand, resolveCdPath } from "./terminal-cwd";
import { clampRemotePaneWidth, clampRemoteTransferHeight, remotePaneHasRoom } from "./remote-layout";
import { resolveDropUploadTarget, type DropUploadTarget } from "./drop-upload-target";
import { allHostGroupKeys } from "./host-groups";
import { HostModal } from "./components/HostModal";
import { QuickInput, type AskConfig, type AskFn } from "./components/QuickInput";
import { SearchPane } from "./components/SearchPane";
import { CommandPalette, type CommandItem } from "./components/CommandPalette";
import { Toast, type ToastKind, type ToastMessage } from "./components/Toast";
import { LangProvider, t } from "./i18n";
import { langForPath } from "./lang";
import { joinPath } from "./path";
import {
  EMPTY_EDITOR_NAVIGATION,
  editorNavigationAvailability,
  recordEditorNavigation,
  stepEditorNavigation,
  syncEditorNavigation,
  type EditorLocation,
  type EditorNavigationState,
} from "./editor-navigation";

/** 上次生效的主题；index.html 里的首帧脚本读同一个 key（改名字要两处一起改） */
export const THEME_CACHE_KEY = "ark.theme.effective";

/** 读缓存的主题：读不到（首次启动/隐私策略）返回 null，交给默认值走 */
function cachedEffectiveTheme(): "light" | "dark" | null {
  try {
    const v = localStorage.getItem(THEME_CACHE_KEY);
    return v === "dark" || v === "light" ? v : null;
  } catch {
    return null;
  }
}

/** AppSettings 字段 → settings 表键名与序列化（aiApiKey 走 ~/.ark/config.json，不在此表） */
const SETTING_KEYS: Partial<{ [K in keyof AppSettings]: { key: string; ser: (v: AppSettings[K]) => string } }> = {
  theme: { key: "theme", ser: (v) => String(v) },
  themeIcon: { key: "theme_icon", ser: (v) => (v ? "1" : "0") },
  language: { key: "language", ser: (v) => String(v) },
  pollInterval: { key: "poll_interval_secs", ser: (v) => String(v) },
  fontSize: { key: "editor_font_size", ser: (v) => String(v) },
  tabSize: { key: "editor_tab_size", ser: (v) => String(v) },
  minimap: { key: "editor_minimap", ser: (v) => (v ? "1" : "0") },
  wordWrap: { key: "editor_word_wrap", ser: (v) => (v ? "1" : "0") },
  lspMode: { key: "editor_lsp_mode", ser: (v) => String(v) },
  sidebarCollapsed: { key: "sidebar_collapsed", ser: (v) => (v ? "1" : "0") },
  sidebarWidth: { key: "sidebar_width", ser: (v) => String(v) },
  panelHeight: { key: "panel_height", ser: (v) => String(v) },
  remotePaneWidth: { key: "remote_pane_width", ser: (v) => String(v) },
  remoteTransferHeight: { key: "remote_transfer_height", ser: (v) => String(v) },
  treeSort: { key: "tree_sort", ser: (v) => String(v) },
  treeShowHidden: { key: "tree_show_hidden", ser: (v) => (v ? "1" : "0") },
  aiBaseUrl: { key: "ai_base_url", ser: (v) => v },
  aiModel: { key: "ai_model", ser: (v) => v },
};

/** 底部面板高度范围：拖拽与读取持久化值共用一套边界 */
const PANEL_MIN_H = 80;
const PANEL_MAX_H = 900;

const WORKSPACE_SESSION_KEY = "ark.workspace.v1";
const sshPasswordSecretKey = (hostId: number) => `ssh_password_${hostId}`;

function subscribeResize(notify: () => void) {
  let frame = 0;
  const resize = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      notify();
    });
  };
  window.addEventListener("resize", resize);
  return () => {
    window.removeEventListener("resize", resize);
    cancelAnimationFrame(frame);
  };
}

function sameDropTarget(a: DropUploadTarget | null, b: DropUploadTarget | null): boolean {
  return a === b || (
    a !== null && b !== null && a.kind === b.kind && a.hostId === b.hostId &&
    a.path === b.path && a.sessionId === b.sessionId
  );
}

type WorkspaceSession = {
  projectPath: string | null;
  inspectedProjectPath?: string | null;
  view: View;
  filePaths: string[];
  activeFilePath: string | null;
  panelTab: "terminal" | "log" | "search";
  panelCollapsed: boolean;
};

export default function App() {
  const [view, setView] = useState<View>("projects");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // sidebarOpen 的同步镜像：toggleSidebar 在事件回调里读它算下一态，
  // 不能靠先 setSidebarOpen 再读 state（同一轮里还是旧值）
  const sidebarOpenRef = useRef(true);
  // afterFsChange 在 handleGitChanged 之前定义；用 ref 解掉声明顺序（TDZ）
  const handleGitChangedRef = useRef<() => void>(() => {});
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  // 项目总览当前查看的项目。单击项目只改变它，不切换实际工作区。
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // 文件树、编辑器、搜索、Git 操作和终端统一绑定到已打开项目。
  const [activeProjectId, setActiveProjectId] = useState<number | null>(null);
  // 多仓库工作区：项目内发现的 git 仓库根列表 + 当前操作仓库 + 其 git 信息
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [activeRepoPath, setActiveRepoPath] = useState<string | null>(null);
  const [activeRepoGit, setActiveRepoGit] = useState<GitInfo | null>(null);
  const activeRepoRef = useRef<string | null>(null);
  activeRepoRef.current = activeRepoPath;
  // 文件树刷新信号：paths=null 整树重载（切项目/git 操作/手动刷新）；带路径走增量（tree-refresh）
  const [treeRefresh, setTreeRefresh] = useState<{ seq: number; paths: string[] | null; force?: boolean }>({ seq: 0, paths: null });
  // Git 面板重读信号：文件树/右键菜单改了工作区（新建、重命名、删除、.gitignore）时
  // 让面板重读状态列表。刻意与 handleGitChanged 分开——后者是面板自己操作完回调过来的，
  // 复用它会让"刷新 → 回调 → 再刷新"打成死循环
  const commitDrafts = useRef(new Map<string, string>());
  const [worktreeRefresh, setWorktreeRefresh] = useState(0);
  const [gitPanelRefresh, setGitPanelRefresh] = useState(0);
  const bumpTree = useCallback((force = true) => setTreeRefresh((r) => ({ seq: r.seq + 1, paths: null, force })), []);
  const bumpTreePaths = useCallback((paths: string[]) => setTreeRefresh((r) => ({ seq: r.seq + 1, paths })), []);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  // 活动编辑器光标位置（行/列，1 基），状态栏右下角显示
  // 光标位置不走 useState：它每移动一格就变一次，唯一消费者是状态栏。
  // 存在外部 store 里，由状态栏自己订阅（见 src/cursor-store.ts）

  const cursorByTab = useRef(new Map<string, { line: number; col: number }>());
  // 编辑器实时内容镜像（非受控编辑器不把内容写进 state）：hot exit 退出前从这里取未保存缓冲
  const liveContentsRef = useRef(new Map<string, string>());
  // 总览会隐藏编辑器；只有真正关掉标签，才能释放退出时需要的实时缓冲。
  useEffect(() => {
    const ids = new Set(tabs.map((t) => t.tabId));
    for (const id of liveContentsRef.current.keys()) {
      if (!ids.has(id)) liveContentsRef.current.delete(id);
    }
    for (const id of cursorByTab.current.keys()) {
      if (!ids.has(id)) cursorByTab.current.delete(id);
    }
  }, [tabs]);
  // 编辑世代：diff 保存落盘期间若又编辑过，回来时不能关标签（会丢掉新输入）
  const editEpochsRef = useRef<EditEpochs | null>(null);
  // diff 重读的请求序号：并发响应乱序时只接受最新一次（旧结果不能覆盖新内容）
  const diffRefreshSeqRef = useRef(new Map<string, number>());
  if (!editEpochsRef.current) editEpochsRef.current = createEditEpochs();
  // 命令面板（⌘⇧P）
  const [commandOpen, setCommandOpen] = useState(false);
  // 全局搜索跳行（搜索结果点击 → 打开文件后定位到行）
  const revealSeq = useRef(0);
  const [revealRequest, setRevealRequest] = useState<{ path: string; line: number; column?: number; key: number } | null>(null);
  // 所有编辑器文件切换统一触发文件树定位；key 允许重复点击活动 Tab 再次定位。
  const treeRevealSeq = useRef(0);
  const [treeRevealRequest, setTreeRevealRequest] = useState<{ path: string; key: number } | null>(null);
  // 搜索 tab 聚焦信号（⌘⇧F 触发时聚焦输入框）
  const [searchFocusSignal, setSearchFocusSignal] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [sessionReady, setSessionReady] = useState(false);
  const [updates, setUpdates] = useState<Record<number, number>>({});
  // 主题初值取上次生效值：默认是 "system"，等 SQLite 设置回来才 apply 的话，
  // 系统浅色 + Ark 深色会先渲染一帧浅色再翻成深色——启动白闪的另一半原因
  const [settings, setSettings] = useState<AppSettings>(() => {
    const cached = cachedEffectiveTheme();
    return cached ? { ...DEFAULT_SETTINGS, theme: cached } : DEFAULT_SETTINGS;
  });
  const [effectiveTheme, setEffectiveTheme] = useState<"light" | "dark">(() => cachedEffectiveTheme() ?? "light");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<"terminal" | "log" | "search">("terminal");
  const [panelCollapsed, setPanelCollapsed] = useState(true);
  const [panelMaximized, setPanelMaximized] = useState(false);
  // 底部面板高度拖拽（受控 → settings.panelHeight 持久化）
  const [panelResizing, setPanelResizing] = useState(false);
  // 拖放打开：Finder 拖文件/文件夹进窗口时的全屏提示
  const [dropActive, setDropActive] = useState(false);
  const [dropEditor, setDropEditor] = useState(false);
  const [dropTarget, setDropTarget] = useState<DropUploadTarget | null>(null);
  const [terminalSignal, setTerminalSignal] = useState<{ dir: string; n: number } | null>(null);
  // SSH：主机库与右侧远程文件栏。remote pane 是独立于左侧 view 的状态（不是第五个 View），
  // 本地文件浏览留在左栏，连接成功后右栏自动打开。
  const [hosts, setHosts] = useState<SshHost[]>([]);
  const [folders, setFolders] = useState<string[]>([]);
  const hostsRef = useRef<SshHost[]>([]);
  hostsRef.current = hosts;
  const [hostsLoaded, setHostsLoaded] = useState(false);
  const [sshSignal, setSshSignal] = useState<{ hostId: number; label: string; n: number } | null>(null);
  const [remotePaneOpen, setRemotePaneOpen] = useState(false);
  const [remoteHostId, setRemoteHostId] = useState<number | null>(null);
  const remoteRootRef = useRef<{ hostId: number; path: string } | null>(null);
  // 本次运行已输入的 SSH 密码（不永久保存的也在内存里复用到退出）；永久保存走 ~/.ark/config.json
  const sshPasswordsRef = useRef<Map<number, string>>(new Map());
  const connectingHostsRef = useRef<Set<number>>(new Set());
  // 切换主机只过滤右栏，后台任务仍然要接收进度和完成事件。
  const [transfers, setTransfers] = useState<TransferItem[]>([]);
  const transfersRef = useRef<TransferItem[]>([]);
  transfersRef.current = transfers;
  const transferIdRef = useRef(0);
  const openingRemoteRef = useRef<Set<string>>(new Set());
  // 远端写操作（上传、新建、重命名、删除）完成后让右侧树重读根目录。
  const [remoteRefreshSignal, setRemoteRefreshSignal] = useState(0);
  const [remoteSyncRequest, setRemoteSyncRequest] = useState<{ hostId: number; path: string; n: number } | null>(null);
  const syncSeqRef = useRef(0);
  // 终端会话 id → 它自己最近的 cwd（目录同步按会话隔离；切会话时右栏显示当前会话目录）
  const sessionCwdsRef = useRef<Map<number, string>>(new Map());
  const hostHomesRef = useRef<Record<number, string>>({});
  // 远端标签存在期间向 Rust 连接注册表持有 lease：终端关掉后 mux 仍由 keepalive 保住。
  const remoteHoldRef = useRef<Set<number>>(new Set());
  const remoteTabHostsKey = useMemo(
    () => {
      const ids = new Set<number>();
      for (const tab of tabs) {
        if (tab.kind === "file" && tab.remote) ids.add(tab.remote.hostId);
      }
      return [...ids].sort((a, b) => a - b).join(",");
    },
    [tabs],
  );
  useEffect(() => {
    const wanted = new Set(remoteTabHostsKey ? remoteTabHostsKey.split(",").map(Number) : []);
    for (const id of [...remoteHoldRef.current]) {
      if (!wanted.has(id)) {
        remoteHoldRef.current.delete(id);
        void sftpRelease(id).catch(() => {});
      }
    }
    for (const id of wanted) {
      if (!remoteHoldRef.current.has(id)) {
        remoteHoldRef.current.add(id);
        void sftpHold(id).catch(() => {});
      }
    }
  }, [remoteTabHostsKey]);
  useEffect(
    () => () => {
      for (const id of remoteHoldRef.current) void sftpRelease(id).catch(() => {});
      remoteHoldRef.current.clear();
    },
    [],
  );
  // 终端面板什么时候真正挂载：xterm 是懒加载 chunk（~90KB gzip），首屏挂着它
  // 等于白拉。一旦用户展开过终端就常驻（切 tab/收起面板都不卸载），
  // 否则收起面板会把 PTY 会话连同屏幕内容一起丢掉
  const [terminalMounted, setTerminalMounted] = useState(false);
  const [termTb, setTermTb] = useState<TermToolbar | null>(null);
  const [termMenu, setTermMenu] = useState<"new" | "more" | "layout" | null>(null);
  const [navCan, setNavCan] = useState({ back: false, fwd: false });
  // 克隆项目进行中（总览卡片显示进度并禁用重复触发）
  const [cloning, setCloning] = useState(false);

  // ===== 顶部询问弹层（window.prompt/confirm 在 Tauri macOS 下不可用，全部走 QuickInput） =====
  const [askCfg, setAskCfg] = useState<AskConfig | null>(null);
  const askResolve = useRef<((v: string[] | null) => void) | null>(null);
  const ask: AskFn = useCallback(
    (cfg) =>
      new Promise<string[] | null>((resolve) => {
        askResolve.current?.(null);
        askResolve.current = resolve;
        setAskCfg(cfg);
      }),
    [],
  );
  const askConfirm = useCallback(
    async (title: string) => (await ask({ title })) !== null,
    [ask],
  );
  const resolveAsk = useCallback((v: string[] | null) => {
    askResolve.current?.(v);
    askResolve.current = null;
    setAskCfg(null);
  }, []);

  const inspectedProject = projects.find((p) => p.id === selectedId) ?? null;
  // 保留 selected 作为“活动工作区”，避免各操作模块误跟随总览选择。
  const selected = projects.find((p) => p.id === activeProjectId) ?? null;
  const activeTab = tabs.find((t) => t.tabId === activeTabId) ?? null;
  const lspProjectRef = useRef<string | null>(null);

  // 开关立即生效：模式本身存在 lsp-status（轻量模块）里，lsp-client 只在真有文件
  // 打开时才会被 EditorArea 拉起来，加载后自己读这个模式。
  // 已经加载过（用户开过文件）时还要走 configureLspMode：切到 full 要把已打开的
  // 文档全部起会话、切到 off 要把在跑的会话停掉，光改标志位不够。
  useEffect(() => {
    setLspMode(settings.lspMode);
    if (isLspClientLoaded()) {
      void import("./lsp-client").then((lsp) => lsp.configureLspMode(settings.lspMode));
    }
  }, [settings.lspMode]);

  // 下面两个是"维护性"副作用，只在 lsp-client 已经加载过时才需要：
  // 之前无条件 import，等于每次启动都白拉 monaco + definition-model（3.9MB raw）
  useEffect(() => {
    if (settings.lspMode !== "balanced") return;
    const id = setInterval(() => {
      if (!isLspClientLoaded()) return;
      void import("./lsp-client").then((lsp) => lsp.cleanupIdleLsp());
    }, 60_000);
    return () => clearInterval(id);
  }, [settings.lspMode]);

  useEffect(() => {
    const next = selected?.path ?? null;
    const previous = lspProjectRef.current;
    lspProjectRef.current = next;
    if (previous && previous !== next && isLspClientLoaded()) {
      void import("./lsp-client").then((lsp) => lsp.stopProjectLsp(previous));
    }
  }, [selected?.path]);

  // 当前激活文件只用于文件树高亮，不触发自动展开或滚动定位。
  const treeHighlightPath =
    activeTab && ((activeTab.kind === "file" && !activeTab.remote) || activeTab.kind === "diff") ? activeTab.path : null;
  // activateEditorLocation 已经为这次切换发过 revealRequest 时，这里不再补发：
  // 一次点击发两个请求（key 各 +1）会让祖先目录被重读两遍，
  // 那是点文件树时整树闪一下的放大器。判据见 tree-reveal 的 needsRevealFallback。
  useEffect(() => {
    if (!activeTab || (activeTab.kind !== "file" && activeTab.kind !== "diff")) return;
    if (activeTab.kind === "file" && activeTab.remote) return;
    if (!needsRevealFallback(treeRevealRequest, treeRevealSeq.current, activeTab.path)) return;
    setTreeRevealRequest({ path: activeTab.path, key: ++treeRevealSeq.current });
  }, [activeTabId, activeTab?.path]); // eslint-disable-line react-hooks/exhaustive-deps
  // 项目外打开的文件（拖入等场景）：文件树单独分组展示
  const externalFiles = useMemo(
    () =>
      selected
        ? tabs
            .filter(
              (t) =>
                t.kind === "file" &&
                !t.remote &&
                t.path !== selected.path &&
                !t.path.startsWith(selected.path + "/"),
            )
            .map((t) => ({ name: t.name, path: t.path }))
        : [],
    [tabs, selected],
  );

  // 当前语言的翻译函数（App 自身的 toast/确认框）；useCallback 稳定身份，供下游回调依赖
  const tr = useCallback(
    (key: string, vars?: Record<string, string | number>) => t(settings.language, key, vars),
    [settings.language],
  );

  // 事件回调里取最新值
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  sidebarOpenRef.current = sidebarOpen;
  const inspectedProjectRef = useRef(inspectedProject);
  inspectedProjectRef.current = inspectedProject;
  const viewRef = useRef(view);
  viewRef.current = view;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const termTbRef = useRef<TermToolbar | null>(null);
  const handleCursor = useCallback((pos: { line: number; col: number } | null) => {
    const tabId = activeTabIdRef.current;
    if (tabId && pos) cursorByTab.current.set(tabId, pos);
    // 只推给外部 store（去重也在 store 里做）。以前这里是 setState，等于光标
    // 每挪一格就重渲染整个 App——文件树、所有编辑格、终端面板都跟着重跑一遍
    setCursorStore(pos);
  }, []);

  const toastSeq = useRef(0);
  const treeTimer = useRef(0);
  /// 徽标刷新的节流句柄（与文件树的 500ms 分开：两者节奏不同，合并会互相拖）
  const badgeTimer = useRef(0);
  const showToast = useCallback((msg: string, kind: ToastKind = "info", duration?: number) => {
    const id = ++toastSeq.current;
    setToast({ id, message: msg, kind, duration: duration ?? (kind === "error" ? 7000 : 4200) });
  }, []);
  const dismissToast = useCallback(() => setToast(null), []);
  const errorTranslation = useRef(tr);
  errorTranslation.current = tr;
  const showError = useCallback((msg: string) => {
    if (msg === "ed.invalidEncoding" || msg === "git.invalidIgnore") msg = errorTranslation.current(msg);
    void logAdd("error", "ui", msg);
    showToast(msg, "error");
  }, [showToast]);

  /** 刷新项目列表；返回最新列表（调用方需基于返回值继续操作，闭包里的 projects 是旧值） */
  const refreshProjects = useCallback(async (): Promise<ProjectInfo[] | null> => {
    try {
      setListLoading(true);
      const list = await listProjects();
      setProjects(list);
      return list;
    } catch (e) {
      showError(String(e));
      return null;
    } finally {
      setListLoading(false);
    }
  }, [showError]);

  // ===== SSH 主机库 ===== 这里只读 SQLite（ssh_hosts）；认证/私钥/2FA 都交给系统 ssh。
  const refreshHosts = useCallback(async (): Promise<void> => {
    try {
      const library = await sshHostsList();
      setHosts(library.hosts);
      setFolders(library.groups);
    } catch (e) {
      showError(String(e));
    } finally {
      setHostsLoaded(true);
    }
  }, [showError]);

  useEffect(() => {
    void refreshHosts();
  }, [refreshHosts]);

  const [hostForm, setHostForm] = useState<{ host: SshHost | null; group?: string; copy?: SshHost } | null>(null);
  const groupKeys = useMemo(() => allHostGroupKeys(hosts, folders).sort((a, b) => a.localeCompare(b, "zh")), [hosts, folders]);

  const handleImportConfig = useCallback(async (group?: string) => {
    try {
      const choices = await sshConfigPreview();
      if (!choices.length) {
        await refreshHosts();
        showToast(tr("hosts.configExists"), "info");
        return;
      }
      const selected = await ask({
        title: tr("hosts.configTitle"),
        subtitle: tr("hosts.configHint"),
        choices,
        okText: tr("hosts.menuImport"),
      });
      if (!selected?.length) return;
      const n = await sshImportConfig(selected, group);
      void logAdd("info", "ssh", tr("hosts.configDone", { n }));
      await refreshHosts();
      showToast(n ? tr("hosts.configDone", { n }) : tr("hosts.configExists"), n ? "success" : "info");
    } catch (e) {
      showError(tr(String(e)));
    }
  }, [ask, refreshHosts, showError, showToast, tr]);

  const handleImportWindterm = useCallback(async (group?: string) => {
    showToast(tr("hosts.importing"), "info", 2500);
    try {
      const res = await sshImportWindterm(group);
      await refreshHosts();
      if (res.imported === 0) {
        showToast(tr("hosts.importNone", { skipped: res.skipped }), "info", 5000);
      } else if (res.proxy > 0) {
        showToast(tr("hosts.importedWithProxy", { n: res.imported, skipped: res.skipped, proxy: res.proxy }), "warning", 8000);
      } else {
        showToast(tr("hosts.imported", { n: res.imported, skipped: res.skipped }), "success", 5000);
      }
    } catch (e) {
      showError(String(e));
    }
  }, [refreshHosts, showError, showToast, tr]);

  const handleDeleteHost = useCallback(
    async (host: SshHost) => {
      const active = (termTbRef.current?.sessions ?? []).some(
        (session) => session.kind === "ssh" && session.hostId === host.id && !session.disconnected,
      );
      const hasRemoteFile = tabsRef.current.some((tab) => tab.kind === "file" && tab.remote?.hostId === host.id);
      if (active || hasRemoteFile || connectingHostsRef.current.has(host.id)) {
        showError(tr("hosts.removeBusy"));
        return;
      }
      if (!(await askConfirm(tr("hosts.removeConfirm", { name: host.label })))) return;
      try {
        await sshHostRemove(host.id);
        sshPasswordsRef.current.delete(host.id);
        delete hostHomesRef.current[host.id];
        if (remoteHostId === host.id) setRemoteHostId(null);
        setRemoteSyncRequest((prev) => (prev?.hostId === host.id ? null : prev));
        try {
          await secretDelete(sshPasswordSecretKey(host.id));
        } catch (e) {
          showError(String(e));
        }
        await refreshHosts();
        showToast(tr("hosts.removed", { label: host.label }), "success");
      } catch (e) {
        showError(tr(String(e)));
      }
    },
    [askConfirm, tr, refreshHosts, showError, showToast, remoteHostId],
  );

  const handleReorderHosts = useCallback(
    async (ids: number[]) => {
      try {
        await sshHostsReorder(ids);
        await refreshHosts();
      } catch (e) {
        showError(String(e));
      }
    },
    [refreshHosts, showError],
  );

  /// 连接 = 打开底部终端 + 新开 SSH 会话 + 自动打开右侧远程文件栏。
  /// 左侧保持主机库，不切走本地「文件浏览」（想对照本地文件就点左侧那个入口）。
  /// 第一次连接没有已存密码时先弹一次 QuickInput；可勾选永久保存，否则只留在本次运行内存里。
  const handleConnectHost = useCallback(async (host: SshHost) => {
    if (connectingHostsRef.current.has(host.id)) return;
    connectingHostsRef.current.add(host.id);
    try {
      const passwordKey = sshPasswordSecretKey(host.id);
      let password = sshPasswordsRef.current.get(host.id);
      if (password === undefined) {
        try {
          const saved = await secretGet(passwordKey);
          if (saved) password = saved;
        } catch (e) {
          showError(String(e));
        }
      }
      if (password === undefined) {
        const vals = await ask({
          title: tr("hosts.passwordTitle", { label: host.label, target: host.target }),
          subtitle: tr("hosts.passwordSubtitle"),
          okText: tr("hosts.connect"),
          fields: [
            { label: tr("hosts.passwordField"), placeholder: tr("hosts.passwordPlaceholder"), password: true, initial: "" },
            { label: tr("hosts.savePassword"), checkbox: { initial: true } },
          ],
        });
        if (!vals) return;
        password = vals[0] ?? "";
        if (password && vals[1] === "1") {
          try {
            await secretSet(passwordKey, password);
          } catch (e) {
            showError(String(e));
          }
        }
      }
      sshPasswordsRef.current.set(host.id, password);
      setRemoteHostId(host.id);
      setRemotePaneOpen(true);
      setPanelCollapsed(false);
      setPanelTab("terminal");
      setSshSignal((prev) => ({ hostId: host.id, label: host.label, n: (prev?.n ?? 0) + 1 }));
      void sshHostTouch(host.id).catch(() => {});
    } finally {
      connectingHostsRef.current.delete(host.id);
    }
  }, [ask, tr, showError]);

  const handleGetSshPassword = useCallback((hostId: number) => sshPasswordsRef.current.get(hostId) ?? null, []);
  const handleSshAuthFailed = useCallback((hostId: number) => {
    sshPasswordsRef.current.delete(hostId);
    void secretDelete(sshPasswordSecretKey(hostId)).catch(() => {});
    showToast(tr("hosts.passwordFailed"), "warning", 6000);
  }, [showToast, tr]);

  // ===== 传输：上传/下载（后端按 chunk 发 sftp://progress，完成后 sftp://done） =====
  const startTransfer = useCallback(
    async (direction: "upload" | "download", hostId: number, remotePath: string, localPath: string, name: string, fromDrop = false) => {
      const id = ++transferIdRef.current;
      setTransfers((prev) => [
        ...prev,
        { id, direction, hostId, name, localPath, remotePath, done: 0, total: 0, status: "running", startedAt: Date.now() },
      ]);
      // 传输区现在在右侧远程栏里：开始任务时把它展开并切到目标主机，不抢底部终端面板。
      setRemoteHostId(hostId);
      setRemotePaneOpen(true);
      try {
        if (direction === "download") {
          showToast(tr("transfer.started", { name }), "info", 2500);
          await sftpDownload(id, hostId, remotePath, localPath);
          return;
        }
        const result = await sftpUpload(id, hostId, localPath, remotePath, fromDrop);
        if (result === "cancelled") {
          setTransfers((prev) => prev.map((t) => t.id === id ? { ...t, status: "cancelled" } : t));
          showToast(tr("transfer.cancelledToast", { name }), "info");
          return;
        }
        if (fromDrop && (result === "directoryDenied" || result === "permissionDenied")) {
          // 进度事件可能早于 IPC 返回，先占位，没启动的任务再撤回。
          setTransfers((prev) => prev.filter((item) => item.id !== id));
          return result;
        }
        if (result !== "started") {
          throw tr(result === "unreadable" ? "transfer.localUnreadable" : "transfer.localDenied", { name });
        }
        void logAdd("info", "sftp", `上传已启动 #${id}，主机 #${hostId}`);
        showToast(tr("transfer.started", { name }), "info", 2500);
      } catch (e) {
        setTransfers((prev) => prev.map((t) => (t.id === id ? { ...t, status: "failed", reason: String(e) } : t)));
        showError(String(e));
      }
    },
    [showError, showToast, tr],
  );

  const handleDownloadRemote = useCallback(
    async (host: SshHost, remotePath: string) => {
      const name = remoteBaseName(remotePath);
      try {
        const localPath = await save({ title: tr("transfer.saveTitle"), defaultPath: name });
        if (typeof localPath !== "string" || !localPath) return;
        startTransfer("download", host.id, remotePath, localPath, name);
      } catch (e) {
        showError(String(e));
      }
    },
    [startTransfer, showError, tr],
  );

  const handleUploadPaths = useCallback(
    async (host: SshHost, dirPath: string, paths: string[], fromDrop = false) => {
      const upload = (localPath: string, dropped: boolean) => {
        const name = localPath.replace(/\/+$/, "").split("/").pop();
        if (!name || name === "." || name === "..") {
          showError(tr("transfer.localUnreadable", { name: localPath }));
          return;
        }
        return startTransfer("upload", host.id, remoteJoin(dirPath, name), localPath, name, dropped);
      };
      const files = new Set<string>();
      const folders = new Set<string>();
      for (const path of new Set(paths)) {
        const status = await upload(path, fromDrop);
        if (status === "permissionDenied") files.add(path);
        if (status === "directoryDenied") folders.add(path);
      }
      // 原生选择框要区分文件和文件夹，误选的同名文件不能发到服务器。
      for (const denied of [files, folders]) {
        if (!denied.size) continue;
        void logAdd("info", "sftp", `本地读取被拒，申请重新选择 ${denied.size} 项`);
        try {
          const picked = await open({
            directory: denied === folders,
            multiple: denied.size > 1,
            defaultPath: [...denied][0],
            title: tr("transfer.authorizeUpload", { host: host.label, path: dirPath }),
          });
          if (!picked) return;
          const selected = new Set(Array.isArray(picked) ? picked : [picked]);
          if ([...selected].some((path) => !denied.has(path))) {
            showError(tr("transfer.wrongSource"));
            return;
          }
          for (const path of selected) await upload(path, false);
        } catch (e) {
          showError(String(e));
        }
      }
    },
    [startTransfer, showError, tr],
  );

  const handleUploadRemote = useCallback(
    async (host: SshHost, dirPath: string) => {
      try {
        const picked = await open({ multiple: true, title: tr("transfer.uploadTitle") });
        const paths: string[] = Array.isArray(picked) ? picked : picked ? [picked] : [];
        await handleUploadPaths(host, dirPath, paths);
      } catch (e) {
        showError(String(e));
      }
    },
    [handleUploadPaths, showError, tr],
  );

  const handleCancelTransfer = useCallback((id: number) => {
    void transferCancel(id).catch((e) => showError(String(e)));
  }, [showError]);

  const handleRetryTransfer = useCallback((item: TransferItem) => {
    startTransfer(item.direction, item.hostId, item.remotePath, item.localPath, item.name);
  }, [startTransfer]);

  const handleClearFinishedTransfers = useCallback(() => {
    setTransfers((prev) => prev.filter((t) => t.hostId !== remoteHostId || (t.status !== "done" && t.status !== "cancelled")));
  }, [remoteHostId]);

  // 事件可能先于命令返回，所以按前端分配的 id 匹配。
  useEffect(() => {
    const offProgress = subscribeEvent(() => getCurrentWindow().listen<{ transferId: number; done: number; total: number }>("sftp://progress", (event) => {
      const { transferId, done, total } = event.payload;
      setTransfers((prev) =>
        prev.map((t) => (t.id === transferId && t.status === "running" ? { ...t, done, total: total || t.total } : t)),
      );
    }));
    const offDone = subscribeEvent(() => getCurrentWindow().listen<{ transferId: number; ok: boolean; cancelled?: boolean; reason?: string | null }>("sftp://done", (event) => {
      const { transferId, ok, cancelled, reason: raw } = event.payload;
      const reason = raw === "transfer.folderExists" || raw === "transfer.sourceChanged" ? tr(raw) : raw;
      const item = transfersRef.current.find((t) => t.id === transferId);
      const name = item?.name ?? "";
      setTransfers((prev) =>
        prev.map((t) => {
          if (t.id !== transferId) return t;
          if (ok) return { ...t, status: "done", done: t.total || t.done, reason: undefined };
          if (cancelled) return { ...t, status: "cancelled", reason: undefined };
          return { ...t, status: "failed", reason: reason ?? undefined };
        }),
      );
      if (ok) {
        if (item?.direction === "upload" && item.hostId === remoteRootRef.current?.hostId) {
          setRemoteRefreshSignal((n) => n + 1);
        }
        showToast(tr("transfer.finished", { name }), "success");
      } else if (cancelled) {
        showToast(tr("transfer.cancelledToast", { name }), "info");
      } else {
        showError(`${tr("transfer.failedToast", { name })}${reason ? `：${reason}` : ""}`);
      }
    }));
    return () => {
      offProgress();
      offDone();
    };
  }, [showToast, showError, tr]);

  // ===== 远端编辑：打开/新建/重命名/删除走 SFTP；本地文件浏览逻辑不参与 =====
  const handleOpenRemoteFile = useCallback(
    async (host: SshHost, remotePath: string) => {
      const tabId = remoteTabId(host.id, remotePath);
      const existing = tabsRef.current.find((t) => t.tabId === tabId);
      if (existing) {
        setActiveTabId(tabId);
        if (viewRef.current === "projects") {
          setView("hosts");
          setSidebarOpen(true);
        }
        return;
      }
      if (openingRemoteRef.current.has(tabId)) return;
      openingRemoteRef.current.add(tabId);
      try {
        const text = await sftpReadText(host.id, remotePath);
        const name = remoteBaseName(remotePath);
        setTabs((prev) =>
          prev.some((t) => t.tabId === tabId)
            ? prev
            : [
                ...prev,
                {
                  kind: "file",
                  tabId,
                  name,
                  path: remotePath,
                  content: text.content,
                  binary: false,
                  dirty: false,
                  reloadToken: 0,
                  gitVersion: 0,
                  diskStamp: text.stamp,
                  externalModified: false,
                  remote: { hostId: host.id, hostLabel: host.label },
                },
              ],
        );
        setActiveTabId(tabId);
        if (viewRef.current === "projects") {
          setView("hosts");
          setSidebarOpen(true);
        }
      } catch (e) {
        showError(String(e));
      } finally {
        openingRemoteRef.current.delete(tabId);
      }
    },
    [showError],
  );

  const handleNewRemoteFile = useCallback(
    async (host: SshHost, dirPath: string) => {
      const vals = await ask({ title: tr("remote.newFilePrompt"), fields: [{}] });
      if (!vals) return;
      const name = vals[0]?.trim() ?? "";
      if (!name || name.includes("/") || name === "." || name === "..") {
        showError(tr("remote.invalidName"));
        return;
      }
      const path = remoteJoin(dirPath, name);
      try {
        await sftpCreateFile(host.id, path);
        setRemoteRefreshSignal((n) => n + 1);
        void handleOpenRemoteFile(host, path);
      } catch (e) {
        showError(String(e));
      }
    },
    [ask, tr, showError, handleOpenRemoteFile],
  );

  const handleNewRemoteFolder = useCallback(
    async (host: SshHost, dirPath: string) => {
      const vals = await ask({ title: tr("remote.newFolderPrompt"), fields: [{}] });
      if (!vals) return;
      const name = vals[0]?.trim() ?? "";
      if (!name || name.includes("/") || name === "." || name === "..") {
        showError(tr("remote.invalidName"));
        return;
      }
      try {
        await sftpMkdir(host.id, remoteJoin(dirPath, name));
        setRemoteRefreshSignal((n) => n + 1);
      } catch (e) {
        showError(String(e));
      }
    },
    [ask, tr, showError],
  );

  const handleRenameRemote = useCallback(
    async (host: SshHost, path: string, oldName: string) => {
      const vals = await ask({ title: tr("remote.renamePrompt"), fields: [{ initial: oldName }] });
      if (!vals) return;
      const name = vals[0]?.trim() ?? "";
      if (!name || name.includes("/") || name === "." || name === "..") {
        showError(tr("remote.invalidName"));
        return;
      }
      const parent = remoteParent(path) ?? "/";
      try {
        await sftpRename(host.id, path, remoteJoin(parent, name));
        setRemoteRefreshSignal((n) => n + 1);
      } catch (e) {
        showError(String(e));
      }
    },
    [ask, tr, showError],
  );

  const handleDeleteRemote = useCallback(
    async (host: SshHost, path: string, name: string) => {
      if (!(await askConfirm(tr("remote.deleteConfirm", { name })))) return;
      try {
        await sftpDelete(host.id, path);
        setRemoteRefreshSignal((n) => n + 1);
      } catch (e) {
        showError(String(e));
      }
    },
    [askConfirm, tr, showError],
  );

  const handleSendCwd = useCallback((hostId: number, path: string) => {
    const session = (termTbRef.current?.sessions ?? []).find(
      (s) => s.kind === "ssh" && s.hostId === hostId && !s.disconnected,
    );
    if (!session) {
      showError(tr("remote.noTerminalForHost"));
      return;
    }
    void terminalInput(session.id, remoteCdCommand(path)).catch((e) => showError(String(e)));
    setPanelCollapsed(false);
    setPanelTab("terminal");
  }, [showError, tr]);

  /// 只有「当前聚焦的终端会话」的 cwd 才驱动右侧栏：切会话 → 右栏跟着显示该会话的目录。
  const focusRemoteOnSessionCwd = useCallback((sessionId: number, hostId: number, path: string, fromUserInput = false) => {
    const active = termTbRef.current?.activeId ?? null;
    // 键盘输入只可能进入聚焦的终端会话：来自输入侧的 cd 不需要等 onToolbar 的 activeId 再同步
    // （onToolbar 是 effect 异步回来的，刚切会话/刚建会话时它可能还停在旧值或 null）。
    if (!fromUserInput && active !== null && active !== sessionId) return;
    setRemoteHostId(hostId);
    // 每次都递增 n：终端再报同一个目录也要能让用户手动浏览后的右栏回到该目录；
    // 真正已在同一目录时由 RemoteFilesPane 的 path === rootPath 短路，不会重复 sftp_list。
    setRemoteSyncRequest({ hostId, path, n: ++syncSeqRef.current });
  }, []);

  /// OSC 7/9;9 是权威 cwd：记录在会话 id 上（同一主机多个会话各自独立）。
  const handleTerminalCwd = useCallback((sessionId: number, hostId: number, path: string) => {
    sessionCwdsRef.current.set(sessionId, path);
    focusRemoteOnSessionCwd(sessionId, hostId, path);
  }, [focusRemoteOnSessionCwd]);

  /// 无 shell integration 的兜底：把输入的纯 `cd` 参数按该会话的当前 cwd 解析成绝对路径。
  /// 拿不准的（cd -、变量、管道）返回 null → 不动，等真实的 OSC 7 或用户手动同步。
  const handleHostCdArg = useCallback((sessionId: number, hostId: number, arg: string) => {
    const current = sessionCwdsRef.current.get(sessionId) ?? hostHomesRef.current[hostId] ?? null;
    const next = resolveCdPath(current, arg, hostHomesRef.current[hostId] ?? null);
    if (!next) return;
    void logAdd("info", "ssh", `cwd（cd 输入）：${arg || "~"} → ${next}（会话 #${sessionId}）`);
    sessionCwdsRef.current.set(sessionId, next);
    focusRemoteOnSessionCwd(sessionId, hostId, next, true);
  }, [focusRemoteOnSessionCwd]);

  /// 右侧栏首次读到 home 时记下来：新会话起点的默认 cwd（登录 shell 默认在 home）。
  const handleHostHome = useCallback((hostId: number, home: string) => {
    hostHomesRef.current[hostId] = home;
    for (const session of termTbRef.current?.sessions ?? []) {
      if (session.kind === "ssh" && session.hostId === hostId && !sessionCwdsRef.current.has(session.id)) {
        sessionCwdsRef.current.set(session.id, home);
      }
    }
    // 不在这里重发 focusRemoteOnSessionCwd：sftpHome 可能在用户手动导航后才返回，
    // 再发一次同步会把右栏拉回 home。新会话的 cwd 由 activeSshHost effect 负责。
  }, []);

  /// 右栏根目录同步给 App：拖入文件时按它决定上传目标。
  const handleRemoteRootChange = useCallback((hostId: number | null, path: string | null) => {
    remoteRootRef.current = hostId != null && path ? { hostId, path } : null;
  }, []);

  // 切换终端会话（chip / 聚焦格 / SSH 新会话）：右栏切到同一主机、同一会话的 cwd。
  // 当前聚焦的不是可用 SSH 会话（本地终端 / 已断开 / 没有会话）时清空 remoteHostId，
  // 让右栏退出旧主机并停止继续发 SFTP 请求——关闭 SSH 会话后不能还挂着旧远程文件。
  const activeSshHost = termTb ? activeSshHostId(termTb.sessions, termTb.activeId) : null;
  useEffect(() => {
    if (activeSshHost == null) {
      setRemoteHostId(null);
      setRemoteSyncRequest(null);
      return;
    }
    const active = termTb?.sessions.find((s) => s.id === termTb.activeId);
    if (!active) return;
    setRemoteHostId(activeSshHost);
    const cwd = sessionCwdsRef.current.get(active.id) ?? hostHomesRef.current[activeSshHost];
    if (!cwd) return;
    if (!sessionCwdsRef.current.has(active.id)) sessionCwdsRef.current.set(active.id, cwd);
    setRemoteSyncRequest({ hostId: activeSshHost, path: cwd, n: ++syncSeqRef.current });
  }, [termTb?.activeId, activeSshHost]);

  // 关掉的终端会话别把 cwd 映射留在内存里。
  useEffect(() => {
    const ids = new Set((termTb?.sessions ?? []).map((s) => s.id));
    for (const id of sessionCwdsRef.current.keys()) {
      if (!ids.has(id)) sessionCwdsRef.current.delete(id);
    }
  }, [termTb?.sessions]);

  /// 手动同步：shell 没配置 OSC 7 时，向同一台主机的 SSH 终端发一条 printf 让它报一次当前目录。
  const handleSyncFromTerminal = useCallback((hostId: number) => {
    const session = (termTbRef.current?.sessions ?? []).find(
      (s) => s.kind === "ssh" && s.hostId === hostId && !s.disconnected,
    );
    if (!session) {
      showError(tr("remote.noTerminalForHost"));
      return;
    }
    void terminalInput(session.id, remoteEmitCwdCommand()).catch((e) => showError(String(e)));
  }, [showError, tr]);

  /// 把一个项目的 git 信息合并进项目列表：字段无变化时保留原对象身份，
  /// GitPanel/StatusBar 等 memo 子组件才能跳过重渲染。refreshBadge 与
  /// handleGitChanged 共用（单仓库项目里两边要的是同一份数据，别再扫两遍）。
  const applyGitInfo = useCallback((path: string, info: GitInfo) => {
    setProjects((prev) => {
      // 先找目标再决定要不要造新数组：徽标轮询每 N 秒跑一次，字段没变时
      // 也返回新数组会让整个 App（含文件树/编辑器槽）白白重渲染一遍。
      const index = prev.findIndex((p) => p.path === path);
      if (index < 0) return prev;
      const target = prev[index];
      if (
        target.is_git === info.is_git &&
        target.branch === info.branch &&
        target.dirty_count === info.dirty_count
      ) {
        return prev;
      }
      const next = prev.slice();
      next[index] = { ...target, ...info };
      return next;
    });
  }, []);

  const badgeRequests = useRef(new Map<string, symbol>());
  const refreshBadge = useCallback(
    async (path: string) => {
      const token = Symbol();
      badgeRequests.current.set(path, token);
      try {
        const info = await getGitInfo(path);
        if (badgeRequests.current.get(path) === token) applyGitInfo(path, info);
      } catch {
        // 徽标刷新失败静默
      } finally {
        if (badgeRequests.current.get(path) === token) badgeRequests.current.delete(path);
      }
    },
    [applyGitInfo],
  );

  // ===== 多仓库工作区支持 =====
  // 仓库发现和仓库详情各自可能乱序，旧请求不能把另一个项目变成写操作的目标。
  const discoverySeq = useRef(0);
  const repoInfoSeq = useRef(0);
  const loadRepoInfo = useCallback(async (root: string) => {
    const seq = ++repoInfoSeq.current;
    const info = await getGitInfo(root).catch(() => null);
    if (seq !== repoInfoSeq.current) return null;
    setActiveRepoGit(info);
    return info;
  }, []);

  // 面板已经扫描过的状态直接用于徽标和仓库头。只重读着色变化的已展开目录。
  const previousStatus = useRef<{ root: string; files: Map<string, string> } | null>(null);
  const handleStatusLoaded = useCallback((root: string, status: GitStatus) => {
    const proj = selectedRef.current;
    if (!proj || root !== (activeRepoRef.current ?? proj.path)) return;
    const info = { is_git: status.is_git, branch: status.branch, dirty_count: status.files.length };
    repoInfoSeq.current++;
    setActiveRepoGit((prev) => prev?.is_git === info.is_git && prev.branch === info.branch &&
      prev.dirty_count === info.dirty_count ? prev : info);
    if (proj.path === root) {
      badgeRequests.current.delete(root);
      applyGitInfo(root, info);
    }
    const previous = previousStatus.current;
    const files = new Map(status.files.map((f) => [f.path, f.kind + "/" + (f.worktree_kind ?? "")]));
    previousStatus.current = { root, files };
    if (!previous || previous.root !== root) return;
    const changed: string[] = [];
    for (const [path, kind] of files) {
      if (previous.files.get(path) !== kind) changed.push(joinPath(root, path));
    }
    for (const path of previous.files.keys()) {
      if (!files.has(path)) changed.push(joinPath(root, path));
    }
    if (!changed.length) return;
    // 直接把仓库子目录当项目打开时，变更路径相对外层仓库，无法拼到项目根上。
    if (!activeRepoRef.current) bumpTree(false);
    else bumpTreePaths(changed);
  }, [applyGitInfo, bumpTree, bumpTreePaths]);

  const refreshWorktree = useCallback((includeHistory = false) => {
    if (sidebarOpenRef.current) {
      if (includeHistory) setGitPanelRefresh((n) => n + 1);
      else setWorktreeRefresh((n) => n + 1);
      return;
    }
    // 折叠侧栏会卸载 GitPanel，此时只递增刷新信号没有消费者。
    const proj = selectedRef.current;
    const root = activeRepoRef.current ?? (proj?.is_git ? proj.path : null);
    if (!root) return;
    const seq = ++repoInfoSeq.current;
    void gitStatus(root, true).then((status) => {
      if (seq === repoInfoSeq.current) handleStatusLoaded(root, status);
    }).catch(() => { /* 后台刷新失败，保留上一份状态 */ });
  }, [handleStatusLoaded]);

  const resetRepos = useCallback(() => {
    previousStatus.current = null;
    discoverySeq.current++;
    repoInfoSeq.current++;
    activeRepoRef.current = null;
    setRepos([]);
    setActiveRepoPath(null);
    setActiveRepoGit(null);
  }, []);

  const ensureRepos = useCallback(async (root: string) => {
    const seq = ++discoverySeq.current;
    const list = await discoverRepos(root).catch(() => []);
    if (seq !== discoverySeq.current) return;
    const keep = list.find((r) => r.root === activeRepoRef.current)?.root ?? list[0]?.root ?? null;
    setRepos(list);
    if (keep !== activeRepoRef.current) setActiveRepoGit(null);
    activeRepoRef.current = keep;
    setActiveRepoPath(keep);
    if (keep) void loadRepoInfo(keep);
    else repoInfoSeq.current++;
  }, [loadRepoInfo]);

  const switchRepo = useCallback(
    (root: string) => {
      activeRepoRef.current = root;
      setActiveRepoPath(root);
      setActiveRepoGit(null);
      void loadRepoInfo(root);
      bumpTree();
    },
    [bumpTree, loadRepoInfo],
  );

  // ===== 顶部标题栏：编辑器文件/代码位置历史（不记录侧栏视图） =====
  const editorNav = useRef<EditorNavigationState>(EMPTY_EDITOR_NAVIGATION);

  const currentEditorLocation = useCallback((): EditorLocation | null => {
    const tab = tabsRef.current.find((item) => item.tabId === activeTabIdRef.current);
    if (!tab) return null;
    const pos = cursorByTab.current.get(tab.tabId) ?? { line: 1, col: 1 };
    return { tabId: tab.tabId, path: tab.path, line: pos.line, column: pos.col };
  }, []);

  const updateNavAvailability = useCallback(() => {
    setNavCan(editorNavigationAvailability(editorNav.current));
  }, []);

  /** 所有文件/Tab/定义跳转的统一入口：同步编辑器、文件树与顶栏位置历史。 */
  const activateEditorLocation = useCallback((
    target: EditorLocation,
    options: { record?: boolean; revealPosition?: boolean } = {},
  ) => {
    if (options.record !== false) {
      editorNav.current = recordEditorNavigation(editorNav.current, currentEditorLocation(), target);
      updateNavAvailability();
    }
    setActiveTabId(target.tabId);
    setTreeRevealRequest({ path: target.path, key: ++treeRevealSeq.current });
    if (options.revealPosition) {
      setRevealRequest({
        path: target.tabId,
        line: target.line,
        column: target.column,
        key: ++revealSeq.current,
      });
    }
  }, [currentEditorLocation, updateNavAvailability]);

  /// 终端工具条状态同步（TerminalPane → 面板栏）
  const handleTermToolbar = useCallback((tb: TermToolbar) => {
    termTbRef.current = tb;
    setTermTb(tb);
  }, []);

  /// ＋⌄ 菜单：选择目录新建终端
  const pickTerminalDir = useCallback(async () => {
    try {
      const dir = await open({ directory: true, multiple: false, title: tr("term.newInDir") });
      if (dir) termTbRef.current?.newTerminalInDir(dir);
    } catch {
      /* 用户取消 */
    }
  }, [tr]);

  /// 单击项目：仅选中（总览 + 底部 Git 面板跟随切换），不进入项目
  const selectProject = useCallback(async (p: ProjectInfo) => {
    setSelectedId(p.id);
    setSidebarOpen(true);
    // 总览会读取实时 Git 状态；同步刷新侧栏缓存，避免同屏修改数不一致。
    void refreshBadge(p.path);
  }, [refreshBadge]);

  /// 双击项目：进入项目详情（文件树 + 编辑器），启动文件监听，后台索引 TS/JS 源文件
  const openProject = useCallback(
    async (p: ProjectInfo) => {
      setSelectedId(p.id);
      if (selectedRef.current?.id !== p.id) resetRepos();
      setActiveProjectId(p.id);
      void touchProject(p.id);
      setView("explorer");
      setSidebarOpen(true);
      bumpTree();
      void refreshBadge(p.path);
      void watchProject(p.path);
      // 项目级 TS/JS 智能提示：动态加载（monaco 已在编辑器首次使用时加载）
      void import("./tsProject").then((m) => m.indexProject(p.path));
      void ensureRepos(p.path);
    },
    [bumpTree, refreshBadge, ensureRepos, resetRepos],
  );

  /// 侧栏导航 / ⌘⇧E / ⌘⇧G 统一入口：切换视图（侧栏折叠时自动展开），
  /// 进入文件浏览时同步启动文件监听与树刷新（与双击项目行为一致）
  const navigateTo = useCallback(
    (v: View) => {
      setView(v);
      setSidebarOpen(true);
      if (v === "explorer") {
        const proj = selectedRef.current;
        if (proj) {
          bumpTree();
          void refreshBadge(proj.path);
          void watchProject(proj.path);
          void import("./tsProject").then((m) => m.indexProject(proj.path));
          void ensureRepos(proj.path);
        }
      } else if (v === "git") {
        // 多仓库：进 Git 面板也要发现仓库（否则 repos 是上一个项目的）
        const proj = selectedRef.current;
        if (proj) void ensureRepos(proj.path);
      }
    },
    [bumpTree, refreshBadge, ensureRepos],
  );

  /// 侧栏导航：点当前视图的图标收起内容面板（VS Code 行为）；切别的视图/折叠时自动展开。
  const handleViewChange = useCallback((v: View) => {
    if (v === view && sidebarOpen) {
      sidebarOpenRef.current = false;
      setSidebarOpen(false);
      void setSetting("sidebar_collapsed", "1");
      return;
    }
    navigateTo(v);
  }, [view, sidebarOpen, navigateTo]);

  /// 更新设置：合并状态 + 逐项持久化（AI Key 走 ~/.ark/config.json，其余走 settings 表）。
  /// 文本输入类设置（AI Key/URL/模型）防抖 400ms 再落盘：避免逐击键写库/写文件
  const settingSaveTimers = useRef<Partial<Record<keyof AppSettings, ReturnType<typeof setTimeout>>>>({});
  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    for (const k of Object.keys(patch) as (keyof AppSettings)[]) {
      if (k === "aiApiKey" || k === "aiBaseUrl" || k === "aiModel") {
        const v = String(patch[k] ?? "");
        const old = settingSaveTimers.current[k];
        if (old) clearTimeout(old);
        settingSaveTimers.current[k] = setTimeout(() => {
          delete settingSaveTimers.current[k];
          if (k === "aiApiKey") {
            // 写入失败要显式提示，避免"填了 key 却存不进去"还不知情
            if (v) void secretSet("ai_api_key", v).catch((e) => showError(`保存 API Key 失败：${e}`));
            else void secretDelete("ai_api_key").catch((e) => showError(`删除 API Key 失败：${e}`));
          } else {
            const meta = SETTING_KEYS[k];
            if (meta) void setSetting(meta.key, v);
          }
        }, 400);
        continue;
      }
      const meta = SETTING_KEYS[k];
      if (!meta) continue;
      void setSetting(meta.key, meta.ser(patch[k] as never));
    }
  }, [showError]);

  /// 侧栏宽度（拖拽只在松手时调一次，见 Sidebar.tsx）
  const handleSidebarWidthChange = useCallback(
    (w: number) => updateSettings({ sidebarWidth: w }),
    [updateSettings],
  );

  /// 折叠/展开侧栏（状态即设置，随用随存）。
  /// 落库不能写在 setState 的 updater 里：StrictMode 下 updater 会跑两遍，
  /// 等于一次点击写两次 SQLite（WAL fsync）。
  const toggleSidebar = useCallback(() => {
    const next = !sidebarOpenRef.current;
    sidebarOpenRef.current = next;
    setSidebarOpen(next);
    void setSetting("sidebar_collapsed", next ? "0" : "1");
  }, []);

  // WebView 兜底快捷键。macOS 原生菜单已注册的组合会先通过 menu://action；
  // 这里覆盖开发模式/非 macOS，并补 VS Code 的 Ctrl+` 与 Ctrl+Tab。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+Tab / Ctrl+Shift+Tab：循环切换打开的编辑器（VS Code 默认）。
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === "Tab") {
        const openTabs = tabsRef.current;
        if (openTabs.length < 2) return;
        e.preventDefault();
        const current = openTabs.findIndex((tab) => tab.tabId === activeTabIdRef.current);
        const delta = e.shiftKey ? -1 : 1;
        const next = (Math.max(0, current) + delta + openTabs.length) % openTabs.length;
        const tab = openTabs[next];
        const pos = cursorByTab.current.get(tab.tabId) ?? { line: 1, col: 1 };
        activateEditorLocation({ tabId: tab.tabId, path: tab.path, line: pos.line, column: pos.col });
        return;
      }
      // Ctrl+`：显示/隐藏底部终端面板。
      if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.code === "Backquote") {
        e.preventDefault();
        setPanelTab("terminal");
        setPanelCollapsed((c) => !c);
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      // ⌘D / ⌘⇧D：向右 / 向下拆分「当前终端」。只在焦点确实落在终端里时生效，
      // 否则会抢 Monaco 的 ⌘D（选择下一次出现）
      if (k === "d") {
        const target = e.target as HTMLElement | null;
        if (target?.closest?.(".terminal-wrap")) {
          e.preventDefault();
          void termTbRef.current?.split(e.shiftKey ? "row" : "col");
          return;
        }
      }
      if (e.shiftKey && k === "p") {
        // ⌘⇧P 命令面板（Monaco standalone 未绑定该组合，冒泡到 window 安全）
        e.preventDefault();
        setCommandOpen(true);
        return;
      }
      if (e.shiftKey && k === "f") {
        // ⌘⇧F 全局搜索
        e.preventDefault();
        setPanelTab("search");
        setPanelCollapsed(false);
        setSearchFocusSignal((s) => s + 1);
        return;
      }
      if (k === "b") {
        e.preventDefault();
        toggleSidebar();
      } else if (k === "j") {
        e.preventDefault();
        setPanelCollapsed((c) => !c);
      } else if (k === ",") {
        e.preventDefault();
        setSettingsOpen(true);
      } else if (e.shiftKey && k === "e") {
        e.preventDefault();
        if (selectedRef.current) navigateTo("explorer");
      } else if (e.ctrlKey && !e.metaKey && e.shiftKey && k === "g") {
        e.preventDefault();
        if (selectedRef.current) navigateTo("git");
      }
    };
    // 禁用 WebView 自带的右键菜单（Reload/Inspect 等浏览器样式）；
    // Monaco/xterm 与自定义 ctx-menu 自己监听 contextmenu，不受影响
    const onCtx = (e: Event) => e.preventDefault();
    window.addEventListener("keydown", onKey);
    window.addEventListener("contextmenu", onCtx);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("contextmenu", onCtx);
    };
  }, [toggleSidebar, navigateTo, activateEditorLocation]);

  // 文件树操作：完成后刷新树 + git 徽标
  const afterFsChange = useCallback(async () => {
    const proj = selectedRef.current;
    if (!proj) return;
    handleGitChangedRef.current();
    refreshWorktree(true);
  }, [refreshWorktree]);

  /** p 是否等于 ancestor 或在它的子树内（路径边界判断，别用裸 startsWith） */
  const isUnder = (p: string, ancestor: string) => p === ancestor || p.startsWith(`${ancestor}/`);

  /** 标签跟随路径变更（移动/重命名）：active 被关时激活最后一个，还在树上就跟着切 */
  const applyTabRemap = useCallback((pairs: MovePair[]) => {
    if (pairs.length === 0) return;
    const remapped = remapTabsAfterMove(tabsRef.current, pairs, liveContentsRef.current);
    if (!remapped) return;
    setTabs(remapped.tabs);
    const next = remapped.idMap.get(activeTabIdRef.current ?? "");
    if (next === null) {
      setActiveTabId(remapped.tabs.length > 0 ? remapped.tabs[remapped.tabs.length - 1].tabId : null);
    } else if (next) {
      setActiveTabId(next);
    }
  }, []);

  useEffect(() => subscribeEvent(() =>
    listen<{ origin: string; pairs: MovePair[] }>("fs://moved", ({ payload }) => {
      // 剪切和粘贴可来自不同窗口。发起窗口以 IPC 返回值为准，避免重放。
      if (payload.origin !== getCurrentWindow().label) applyTabRemap(payload.pairs);
    }),
  ), [applyTabRemap]);

  const handleMove = useCallback(async (sources: string[], dir: string, mode: DropMode): Promise<string[]> => {
    const proj = selectedRef.current;
    if (!proj || sources.length === 0) return [];
    const dirty = mode === "move" && blockingDirtyTab(tabsRef.current, sources);
    if (dirty) {
      showToast(tr("tree.dragDirty", { name: dirty.name }), "warning", 5000);
      return [];
    }
    try {
      const name = dir === proj.path ? proj.name : (dir.split("/").pop() ?? dir);
      if (mode === "copy") {
        const created = await copyInto(dir, sources);
        if (created.length) {
          showToast(tr("tree.copiedTo", { n: created.length, name }), "success");
          await afterFsChange();
        }
        return [];
      }
      const results = await moveInto(dir, sources);
      const pairs = movePairs(results);
      const errors = results.filter((r) => r.error).map((r) => r.from + " — " + r.error);
      applyTabRemap(pairs);
      if (errors.length) showError(errors.join("\n"));
      else if (pairs.length) showToast(tr("tree.movedTo", { n: pairs.length, name }), "success");
      if (pairs.length || errors.length) {
        void logAdd("info", "ui", `移动：${pairs.map((pair) => pair.to).join(", ")}`);
        await afterFsChange();
      }
      return pairs.map((pair) => pair.from);
    } catch (e) {
      showError(String(e));
      return [];
    }
  }, [applyTabRemap, tr, showToast, showError, afterFsChange]);

  /** 「移动到…/复制到…」：系统目录选择器选目标，之后与拖动同一条路径 */
  const handleMoveTo = useCallback(async (sources: string[], mode: DropMode) => {
    const proj = selectedRef.current;
    if (!proj || sources.length === 0) return;
    try {
      const picked = await open({
        directory: true,
        multiple: false,
        title: tr(mode === "copy" ? "tree.copyToTitle" : "tree.moveToTitle"),
        defaultPath: proj.path,
      });
      if (typeof picked !== "string" || !picked) return;
      // 落进源自身/子树里后端会报错，这里先给一句人话
      if (sources.some((src) => isUnder(picked, src))) {
        showError(tr("tree.dragNoTarget"));
        return;
      }
      await handleMove(sources, picked, mode);
    } catch (e) {
      showError(String(e));
    }
  }, [handleMove, showError, tr]);

  /** 行内新建：失败直接把异常抛回输入框（它负责显示错误并保持打开） */
  const handleTreeCreate = useCallback(async (dirPath: string, name: string, kind: "file" | "dir") => {
    if (kind === "dir") await createDir(dirPath, name);
    else await createFile(dirPath, name);
    showToast(tr("tree.created", { name }), "success");
    await afterFsChange();
  }, [tr, showToast, afterFsChange]);

  /**
   * 改名（行内输入框与顶部模态共用）：目录改名要带走整个子树的标签，
   * 只按精确路径关标签会留下指向已不存在路径的标签。
   */
  const renameTo = useCallback(async (node: TreeNode, name: string) => {
    if (name === node.name) return;
    const dirty = blockingDirtyTab(tabsRef.current, [node.path]);
    if (dirty) {
      showToast(tr("tree.dragDirty", { name: dirty.name }), "warning", 5000);
      throw new Error(tr("tree.dragDirty", { name: dirty.name }));
    }
    await renamePath(node.path, name);
    showToast(tr("tree.renamed", { name }), "success");
    applyTabRemap([{ from: node.path, to: `${parentDirOf(node.path)}/${name}` }]);
    await afterFsChange();
  }, [applyTabRemap, tr, showToast, afterFsChange]);

  /** 旧入口（命令面板 / 菜单栏）：问名字后走同一条 renameTo */
  const handleRename = useCallback(async (node: TreeNode) => {
    const vals = await ask({ title: tr("tree.renameTo"), fields: [{ initial: node.name }] });
    const name = vals?.[0]?.trim();
    if (!name || name === node.name) return;
    try {
      await renameTo(node, name);
    } catch (e) {
      showError(String(e));
    }
  }, [ask, tr, renameTo, showError]);

  /** 排序 / 显示隐藏文件：字段名与 AppSettings 不同，在这里做一次映射 */
  const handleTreeSettings = useCallback((patch: { sortKey?: SortKey; showHidden?: boolean }) => {
    const next: Partial<AppSettings> = {};
    if (patch.sortKey) next.treeSort = patch.sortKey;
    if (patch.showHidden !== undefined) next.treeShowHidden = patch.showHidden;
    updateSettings(next);
  }, [updateSettings]);

  // 删除撤销栈（⌘Z）：删除成功后压入 {原路径, 废纸篓路径}，上限 20 条
  const undoStackRef = useRef<{ original: string; trash: string; name: string }[]>([]);
  const handleDelete = useCallback(async (nodes: TreeNode[]) => {
    // 不弹确认框：删除只是移入废纸篓，可 ⌘Z 撤销。多选区并行删除，
    // 单项失败不中断其余（最后统一报错）；撤销栈逐项压入，⌘Z 一次撤一个
    if (nodes.length === 0) return;
    // 删除目录会连带关掉子树里的标签；有未保存改动的先拦住（与 rename / move 同款保护）。
    // ⌘Z 只能把文件从废纸篓搬回来，编辑器里没保存的内容回不来。
    const dirtyTab = blockingDirtyTab(tabsRef.current, nodes.map((n) => n.path));
    if (dirtyTab) {
      showToast(tr("tree.deleteDirty", { name: dirtyTab.name }), "warning", 5000);
      return;
    }
    const errors: string[] = [];
    // 并行删除：串行时 N 个文件就是 N 趟 IPC 往返（每个还要等主线程处理），
    // 框选一批文件后按 Delete 会有明显的「一个个消失」停顿。结果按原顺序回收，
    // 撤销栈的顺序仍与框选顺序一致（⌘Z 逐个撤时才符合直觉）。
    const results = await Promise.allSettled(nodes.map((node) => deletePath(node.path)));
    results.forEach((result, index) => {
      const node = nodes[index];
      if (result.status === "fulfilled") {
        undoStackRef.current.push({ original: node.path, trash: result.value, name: node.name });
        if (undoStackRef.current.length > 20) undoStackRef.current.shift();
      } else {
        errors.push(`${node.name}: ${result.reason}`);
      }
    });
    if (errors.length > 0) {
      showError(errors.join("、"));
      if (errors.length === nodes.length) return; // 全部失败：无需刷新/关标签
    } else {
      showToast(
        nodes.length > 1 ? tr("tree.deletedUndoN", { n: nodes.length }) : tr("tree.deletedUndo", { name: nodes[0].name }),
        "warning",
        6500,
      );
    }
    // 删目录要连带关掉子树里的标签：只比精确路径会留下一堆指向已不存在路径的标签
    // 失败项仍在原地。删除等待期间新输入的内容也不能随标签丢掉。
    const deleted = nodes.filter((_, i) => results[i].status === "fulfilled");
    const remaining = tabsRef.current.filter((t) =>
      (t.kind === "file" && t.remote) || t.dirty || !deleted.some((n) => isUnder(t.path, n.path)),
    );
    setTabs(remaining);
    if (!remaining.some((t) => t.tabId === activeTabIdRef.current)) {
      setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].tabId : null);
    }
    await afterFsChange();
  }, [tr, showError, showToast, afterFsChange]);

  // ⌘Z 撤销最近一次删除：从废纸篓移回原路径。
  // 焦点在输入框/Monaco 时放行（那是文本编辑的撤销）。
  useEffect(() => {
    let restoring = false; // 恢复中忽略重复按键
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || (e.key !== "z" && e.key !== "Z")) return;
      const el = e.target as HTMLElement | null;
      if (!el) return;
      if (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable) return;
      if (el.closest(".monaco-editor")) return;
      const entry = undoStackRef.current.pop();
      if (!entry) return; // 无可撤销项：不拦截，交由系统默认行为
      e.preventDefault();
      if (restoring) {
        undoStackRef.current.push(entry); // 还原栈顶，稍后重试
        return;
      }
      restoring = true;
      void (async () => {
        try {
          await restorePath(entry.trash, entry.original);
          showToast(tr("tree.restored", { name: entry.name }), "success");
          await afterFsChange();
        } catch (err) {
          showError(String(err));
        } finally {
          restoring = false;
        }
      })();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [tr, afterFsChange, showToast, showError]);

  const startupStarted = useRef(false);
  // 启动：加载项目列表、设置与上次工作现场。只恢复文件路径，不持久化源码内容。
  useEffect(() => {
    if (startupStarted.current) return;
    startupStarted.current = true;
    void (async () => {
      try {
        const [
          list, theme, lang, poll, fontSize, tabSize, minimap, wordWrap, lspMode, collapsed,
          sidebarWidth, panelHeight, remotePaneWidth, remoteTransferHeight, aiBaseUrl, aiModel, treeSortRaw, treeHiddenRaw, themeIconRaw, keyFromFile, keyFromDb,
        ] = await Promise.all([
            listProjects(),
            getSetting("theme"),
            getSetting("language"),
            getSetting("poll_interval_secs"),
            getSetting("editor_font_size"),
            getSetting("editor_tab_size"),
            getSetting("editor_minimap"),
            getSetting("editor_word_wrap"),
            getSetting("editor_lsp_mode"),
            getSetting("sidebar_collapsed"),
            getSetting("sidebar_width"),
            getSetting("panel_height"),
            getSetting("remote_pane_width"),
            getSetting("remote_transfer_height"),
            getSetting("ai_base_url"),
            getSetting("ai_model"),
            getSetting("tree_sort"),
            getSetting("tree_show_hidden"),
            getSetting("theme_icon"),
            // 这两个原先跟在 Promise.all 之后串行 await：启动凭空多两趟 IPC 往返，
            // 而且它们与上面那批毫无依赖关系。键可能不存在/读取失败，各自吞掉错误。
            secretGet("ai_api_key").catch(() => null),
            getSetting("ai_api_key").catch(() => null),
          ]);
        // AI Key：优先 ~/.ark/config.json（后端首次运行会自动从旧版钥匙串迁移）；
        // 旧版本明文存在 DB 时迁移到文件
        let aiApiKey: string | null = keyFromFile;
        const dbKey: string | null = keyFromDb;
        if (!aiApiKey && dbKey) {
          const migrated = await secretSet("ai_api_key", dbKey).then(() => true).catch(() => false);
          if (migrated) {
            aiApiKey = dbKey;
            void setSetting("ai_api_key", "");
          } else {
            aiApiKey = dbKey; // 配置文件不可用，继续用 DB 兜底
          }
        }
        setProjects(list);
        const next: AppSettings = { ...DEFAULT_SETTINGS };
        if (theme === "light" || theme === "dark" || theme === "system") next.theme = theme;
        if (lang === "zh" || lang === "en") next.language = lang;
        const secs = Number(poll);
        if (Number.isFinite(secs) && secs > 0) next.pollInterval = secs;
        const fs = Number(fontSize);
        if (Number.isFinite(fs) && fs >= 10 && fs <= 24) next.fontSize = fs;
        const ts = Number(tabSize);
        if (Number.isFinite(ts) && ts >= 1 && ts <= 8) next.tabSize = ts;
        if (minimap !== null) next.minimap = minimap === "1";
        if (wordWrap !== null) next.wordWrap = wordWrap === "1";
        if (lspMode === "off" || lspMode === "balanced" || lspMode === "full") next.lspMode = lspMode;
        if (collapsed !== null) next.sidebarCollapsed = collapsed === "1";
        // 侧栏宽度与面板高度以前只写不读：拖过的宽度重启就回到默认值（默认偏窄、长文件名老被截断）
        const sw = Number(sidebarWidth);
        if (Number.isFinite(sw) && sw >= SIDEBAR_MIN) next.sidebarWidth = sw;
        const ph = Number(panelHeight);
        if (Number.isFinite(ph) && ph >= PANEL_MIN_H && ph <= PANEL_MAX_H) next.panelHeight = ph;
        // 写+读成对：只写不读会让下次启动悄悄回默认宽度；越界值统一夹回合法范围
        const rpw = Number(remotePaneWidth);
        if (Number.isFinite(rpw) && rpw > 0) next.remotePaneWidth = clampRemotePaneWidth(rpw, Infinity, 0);
        const rth = Number(remoteTransferHeight);
        if (Number.isFinite(rth) && rth > 0) next.remoteTransferHeight = clampRemoteTransferHeight(rth, Infinity);
        if (typeof aiBaseUrl === "string" && aiBaseUrl.trim()) next.aiBaseUrl = aiBaseUrl;
        if (typeof aiApiKey === "string") next.aiApiKey = aiApiKey;
        if (typeof aiModel === "string" && aiModel.trim()) next.aiModel = aiModel;
        // 排序/隐藏文件：写了不读的话表现为「设置一次、重启就回默认」
        if (treeSortRaw === "name" || treeSortRaw === "modified" || treeSortRaw === "type") next.treeSort = treeSortRaw;
        if (treeHiddenRaw !== null) next.treeShowHidden = treeHiddenRaw === "1";
        if (themeIconRaw !== null) next.themeIcon = themeIconRaw === "1";
        setSettings(next);
        setSidebarOpen(!next.sidebarCollapsed);
        let saved: WorkspaceSession | null = null;
        try {
          saved = JSON.parse(localStorage.getItem(WORKSPACE_SESSION_KEY) ?? "null") as WorkspaceSession | null;
        } catch {
          localStorage.removeItem(WORKSPACE_SESSION_KEY);
        }
        const savedProject = saved?.projectPath ? list.find((p) => p.path === saved!.projectPath) : null;
        const inspectedProject = saved?.inspectedProjectPath
          ? list.find((p) => p.path === saved!.inspectedProjectPath)
          : null;
        const initialInspectedProject = inspectedProject ?? savedProject ?? list[0] ?? null;
        setSelectedId(initialInspectedProject?.id ?? null);
        setActiveProjectId(savedProject?.id ?? null);
        const restoredView = saved && (saved.view === "hosts" || (savedProject && ["projects", "explorer", "git"].includes(saved.view)))
          ? saved.view
          : "projects";
        setView(restoredView);
        if (
          saved?.panelTab === "terminal" ||
          saved?.panelTab === "log" ||
          saved?.panelTab === "search"
        ) {
          setPanelTab(saved.panelTab);
        }
        if (typeof saved?.panelCollapsed === "boolean") setPanelCollapsed(saved.panelCollapsed);

        const paths = Array.isArray(saved?.filePaths)
          ? [...new Set(saved.filePaths.filter((p): p is string => typeof p === "string"))].slice(0, 20)
          : [];
        const restored = await Promise.all(paths.map(async (path): Promise<Tab | null> => {
          if (previewKind(path)) {
            // 二进制预览文件无需读内容（恢复时文件可能已超大，readFile 会失败）
            try {
              await allowAssetFile(path);
            } catch {
              return null;
            }
            return {
              kind: "file", tabId: path, name: path.split("/").pop() ?? path, path,
              content: "", binary: true, dirty: false, reloadToken: 0, gitVersion: 0,
              diskStamp: "", externalModified: false,
            };
          }
          try {
            const fc = await readFile(path);
            return {
              kind: "file", tabId: path, name: path.split("/").pop() ?? path, path,
              content: fc.content, binary: fc.binary, dirty: false, reloadToken: 0, gitVersion: 0,
              diskStamp: fc.stamp, externalModified: false,
            };
          } catch {
            return null;
          }
        }));
        const restoredTabs = restored.filter((tab): tab is Tab => tab !== null);
        // hot exit：上次退出时留下的未保存缓冲 → 套回对应标签（content 仍是磁盘基准）
        let startupTabs = restoredTabs;
        try {
          const drafts = await hotExitLoad();
          if (drafts.length > 0) {
            const applied = applyHotExitDrafts(restoredTabs, drafts);
            startupTabs = applied.tabs;
            // 只把「已被套用」的草稿清掉；没套用的（标签不在恢复列表 / 读失败）
            // 必须留到下次，不能因为一条没恢复成功就把整份未保存内容删光。
            const consumed = drafts.filter((d) => !applied.skipped.includes(d));
            if (consumed.length) await hotExitSave([], consumed);
          }
        } catch (e) {
          void logAdd("warn", "hot-exit", `读取未保存草稿失败：${e}`);
        }
        setTabs(startupTabs);
        const savedActive = saved?.activeFilePath;
        setActiveTabId(startupTabs.some((tab) => tab.tabId === savedActive)
          ? savedActive ?? null
          : startupTabs.length > 0 ? startupTabs[startupTabs.length - 1].tabId : null);

        if (savedProject && restoredView !== "projects" && restoredView !== "hosts") {
          void watchProject(savedProject.path);
          void ensureRepos(savedProject.path);
          if (restoredView === "explorer") void import("./tsProject").then((m) => m.indexProject(savedProject.path));
        }
        setSessionReady(true);
      } catch (e) {
        showError(String(e));
        setSessionReady(true);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 工作现场轻量持久化：项目/视图/文件标签/底部面板。防抖避免频繁写入。
  useEffect(() => {
    if (!sessionReady) return;
    const timer = window.setTimeout(() => {
      const snapshot: WorkspaceSession = {
        projectPath: selected?.path ?? null,
        inspectedProjectPath: inspectedProject?.path ?? null,
        view,
        // 远端标签不恢复：下次启动没有连接，恢复成本地路径会误开本地同名文件。
        filePaths: tabs.filter((tab) => tab.kind === "file" && !tab.remote).map((tab) => tab.path).slice(-20),
        activeFilePath: activeTab?.kind === "file" && !activeTab.remote ? activeTab.path : null,
        panelTab,
        panelCollapsed,
      };
      try {
        localStorage.setItem(WORKSPACE_SESSION_KEY, JSON.stringify(snapshot));
      } catch {
        // WebView 隐私策略或存储配额异常时不影响主流程，下次启动只是不恢复现场。
      }
    }, 250);
    return () => window.clearTimeout(timer);
  }, [sessionReady, selected?.path, inspectedProject?.path, view, tabs, activeTab, panelTab, panelCollapsed]);

  // 主题应用：system 跟随系统偏好；写入 <html data-theme> 驱动 CSS 变量
  useEffect(() => {
    const theme = settings.theme;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const eff = theme === "system" ? (media.matches ? "dark" : "light") : theme;
      setEffectiveTheme(eff);
      document.documentElement.dataset.theme = eff;
      // 缓存生效主题：index.html 的首帧脚本靠它同步上色，避免启动白闪
      try {
        localStorage.setItem(THEME_CACHE_KEY, eff);
      } catch {
        /* 隐私策略下不可写：不影响主题应用 */
      }
    };
    document.body.dataset.platform = /Macintosh|Mac OS X|macOS/i.test(navigator.userAgent) ? "macos" : "other";
    apply();
    if (theme === "system") {
      media.addEventListener("change", apply);
      return () => media.removeEventListener("change", apply);
    }
  }, [settings.theme]);

  // Dock 图标跟随当前生效主题（「跟随系统」时系统明暗一变就跟着变）：
  // 深底白帆 / 浅底深帆；设置里的「Dock 图标跟随主题」可关掉（→ 恢复默认图标）。
  // 等 sessionReady 再调：否则已保存的 false 还没读回来，会先按默认 true 闪一下浅色图标。
  useEffect(() => {
    if (!sessionReady) return;
    void setAppIcon(settings.themeIcon ? effectiveTheme : null).catch(() => {});
  }, [sessionReady, effectiveTheme, settings.themeIcon]);

  // 徽标由 watcher 事件驱动刷新（`fs://changed` → 节流 → refreshBadge），
  // 所以这里不再有"定时重查"的开关：分支名与改动数属于正确性，不该交给
  // 用户用旋钮决定。窗口回到前台补一次兜底：项目外的文件没有 watcher。
  // 依赖只取路径字符串：applyGitInfo 会更新 projects 里的 branch/dirty_count，
  // 若依赖整个 selected 对象，每次刷新回来都把 effect 清掉重建。
  const selectedPath = selected?.path ?? null;
  useEffect(() => {
    if (!selectedPath) {
      return;
    }
    const un = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (payload) void refreshBadge(selectedPath);
    });
    return () => {
      void un.then((f) => f());
    };
  }, [selectedPath, refreshBadge]);

  // ===== 磁盘巡检：已打开标签的内容过期时重读 =====
  // 三条触发路径共用：标签被激活、watcher 报来变更、窗口回到前台。
  // 历史 bug：只有「watcher 事件 + 该标签正好是活动标签」才重读，后台标签放久了
  // 就是旧内容，切过去/在文件树点它都只激活不重读——用户感知为"文件内容有缓存"。
  // 并发细节（重复触发排队、读取期间被编辑/保存）都在 disk-sync.ts 里，有回归测试。
  const disk = useMemo(
    () =>
      createDiskRevalidator<Tab, FileTab>({
        // 过滤掉 remote：disk-sync 的 findTab 按 path 取第一个 file 标签，远端同名路径
        // 若排在本地标签前面会让本地巡检拿不到可同步标签而静默跳过。
        getTabs: () => tabsRef.current.filter((t) => t.kind !== "file" || !t.remote),
        updateTabs: (updater) => setTabs((prev) => updater(prev)),
        // 远端标签不归本地 disk-sync 管（否则会拿远程路径去 fileStamp/readFile 本地磁盘）
        asFile: (tab) => (tab.kind === "file" && !tab.remote ? tab : null),
        readStamp: fileStamp,
        readContent: readFile,
        isPreview: previewKind,
        log: (message) => void logAdd("info", "editor", message),
      }),
    [],
  );

  // 标签激活即巡检：切到一个放了很久的后台标签时必须看到磁盘上的最新内容
  useEffect(() => {
    if (!activeTab || activeTab.kind !== "file" || activeTab.remote) return;
    void disk.revalidate(activeTab.path);
  }, [activeTabId, activeTab?.path, disk]); // eslint-disable-line react-hooks/exhaustive-deps

  // 窗口回到前台兜底：项目外的文件（拖入打开）没有 watcher，只有这条能发现外部改动
  useEffect(() => {
    const un = getCurrentWindow().onFocusChanged(({ payload }) => {
      if (!payload) return;
      const tab = tabsRef.current.find((t) => t.tabId === activeTabIdRef.current);
      if (tab && tab.kind === "file" && !tab.remote) void disk.revalidate(tab.path);
    });
    return () => {
      void un.then((f) => f());
    };
  }, [disk]);

  // 文件变化事件：刷新文件树（节流）+ 外部修改巡检
  useEffect(() => {
    let changedRepo: string | null = null;
    let pendingPaths: string[] = []; // watcher 路径累积：节流窗口内合并，到期一次增量刷新
    const off = subscribeEvent(() => listen<string[]>("fs://changed", (event) => {
      const paths = event.payload;
      // 文件树增量刷新（500ms 节流）
      if (selectedRef.current) {
        pendingPaths.push(...paths);
        if (treeTimer.current === 0) {
          treeTimer.current = window.setTimeout(() => {
            treeTimer.current = 0;
            const merged = pendingPaths;
            pendingPaths = [];
            bumpTreePaths(merged);
          }, 500);
        }
      }
      // 所有已打开的文本标签都巡检（不只活动标签）：后台标签也要跟上磁盘。
      // force：事件已经证明磁盘变了，不再靠版本戳精度判断
      for (const path of staleCandidatePaths(tabsRef.current, paths, previewKind)) {
        void disk.revalidate(path, true);
      }
      // 工作区文件变了：干净的工作区 diff 标签也重读（脏的跳过，别覆盖正在编辑的内容）
      for (const t of tabsRef.current) {
        if (t.kind === "diff" && paths.includes(t.path)) void refreshDiffTab(t.tabId);
      }
      // 一次保存会连发多个事件，3s 内只请求一次最新快照，避免每条事件都扫全仓。
      const project = selectedRef.current;
      const root = activeRepoRef.current ?? (project?.is_git ? project.path : null);
      if (root && paths.some((path) => isPathInProject(root, path))) changedRepo = root;
      if (project && badgeTimer.current === 0 && paths.some((path) => isPathInProject(project.path, path))) {
        badgeTimer.current = window.setTimeout(() => {
          badgeTimer.current = 0;
          const cur = selectedRef.current;
          const active = activeRepoRef.current ?? (cur?.is_git ? cur.path : null);
          if (active && active === changedRepo) refreshWorktree();
          if (cur && (cur.path !== active || active !== changedRepo)) void refreshBadge(cur.path);
          changedRepo = null;
        }, 3000);
      }
    }));
    return () => {
      off();
      if (treeTimer.current) window.clearTimeout(treeTimer.current);
      if (badgeTimer.current) window.clearTimeout(badgeTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // watcher 通道溢出：后端丢过事件（构建/安装时高频写盘），此时增量刷新已经
  // 不可信——整树重读 + 巡检全部已开标签，别让文件树停在旧状态
  useEffect(() => {
    const off = subscribeEvent(() =>
      listen("fs://overflow", () => {
        bumpTree();
        refreshWorktree();
        for (const tab of tabsRef.current) {
          if (tab.kind === "file") void disk.revalidate(tab.path, true);
        }
      }),
    );
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 远程更新事件：更新项目卡片橙色圆点
  useEffect(() => {
    return subscribeEvent(() =>
      listen<{ project_id: number; behind: number }>("remote://updates", (event) => {
        setUpdates((prev) => ({ ...prev, [event.payload.project_id]: event.payload.behind }));
      }),
    );
  }, []);

  // 关窗保护：前端挂载后收到 close://requested（后端已 prevent_close），
  // 有未保存标签则弹确认框，否则/确认后销毁窗口真正退出。
  // 必须用窗口级监听：全局 listen 会收到其他窗口的关闭事件（多窗口下会全关）
  useEffect(() => {
    const off = subscribeEvent(() =>
      getCurrentWindow().listen("close://requested", () => {
        void (async () => {
          const dirty = tabsRef.current.filter((t) => t.dirty);
          if (dirty.length === 0) {
            void appClose();
            return;
          }
          const names = dirty
            .slice(0, 4)
            .map((t) => t.name)
            .join("、");
          const ok = await ask({ title: tr("app.closeConfirm", { n: dirty.length, names }) });
          if (ok === null) return;
          // hot exit：把本地文本标签的未保存缓冲写盘，下次启动恢复。
          // diff / 远端标签不在此列（现有确认文案已告知要丢弃）。
          const drafts: HotExitDraft[] = [];
          for (const t of dirty) {
            if (t.kind !== "file" || t.remote) continue;
            const live = liveContentsRef.current.get(t.tabId) ?? t.restoredDraft ?? t.content ?? "";
            if (live === (t.content ?? "")) continue; // 脏标记残留，与磁盘一致就不用存
            drafts.push({ path: t.path, name: t.name, content: live, disk_stamp: t.diskStamp });
          }
          try {
            await hotExitSave(drafts);
          } catch (e) {
            showError(String(e));
            return; // 草稿没存上就别关，先保住用户内容
          }
          void appClose();
        })();
      }),
    );
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleAdd = useCallback(async () => {
    try {
      const dir = await open({ directory: true, multiple: false, title: tr("proj.chooseTitle") });
      if (!dir) return;
      await addProject(dir);
      // 使用 refreshProjects 返回的最新列表（闭包里的 projects 是旧值，找不到新项目）
      const list = await refreshProjects();
      const added = list?.find((p) => p.path === dir);
      if (added) {
        setSelectedId(added.id);
        setView("projects");
      }
    } catch (e) {
      showError(String(e));
    }
  }, [tr, refreshProjects, showError]);

  /// 克隆项目：输入仓库地址 → 选择本地父目录 → git clone → 添加为项目
  const handleClone = useCallback(async () => {
    if (cloning) return;
    try {
      const vals = await ask({
        title: tr("ov.clonePrompt"),
        fields: [{ label: tr("ov.cloneUrlLabel"), placeholder: "https://github.com/user/repo.git" }],
        okText: tr("common.ok"),
      });
      if (!vals) return;
      const url = vals[0]?.trim();
      if (!url) return;
      const dir = await open({ directory: true, multiple: false, title: tr("ov.cloneChooseDir") });
      if (!dir) return;
      setCloning(true);
      const path = await gitClone(url, dir);
      await addProject(path);
      const list = await refreshProjects();
      const added = list?.find((p) => p.path === path);
      if (added) {
        setSelectedId(added.id);
        setView("projects");
      }
      showToast(tr("ov.cloneDone", { name: added?.name ?? path.split("/").pop() ?? path }));
    } catch (e) {
      showError(String(e));
    } finally {
      setCloning(false);
    }
  }, [cloning, ask, tr, refreshProjects, showToast, showError]);

  const handleRemove = useCallback(async (p: ProjectInfo) => {
    if (!(await askConfirm(tr("proj.removeConfirm", { name: p.name })))) return;
    try {
      await removeProject(p.id);
      const list = await refreshProjects();
      if (inspectedProjectRef.current?.id === p.id) {
        const first = list?.filter((x) => x.id !== p.id)[0];
        setSelectedId(first?.id ?? null);
      }
      if (selectedRef.current?.id === p.id) {
        setActiveProjectId(null);
        resetRepos();
        setView("projects");
      }
    } catch (e) {
      showError(String(e));
    }
  }, [askConfirm, tr, refreshProjects, showError, resetRepos]);

  const handleOpenFile = useCallback(async (
    node: TreeNode,
    location?: { line: number; column?: number; record?: boolean },
  ) => {
    if (node.kind !== "file") return;
    // 默认文件编辑器行为：项目总览视图下打开外部文件（拖放/搜索等）时
    // 切到文件浏览视图，让编辑器可见；无需先进入项目
    if (viewRef.current === "projects") navigateTo("explorer");
    const existing = tabsRef.current.find((t) => t.kind === "file" && !t.remote && t.path === node.path);
    if (existing) {
      const saved = cursorByTab.current.get(existing.tabId) ?? { line: 1, col: 1 };
      activateEditorLocation({
        tabId: existing.tabId,
        path: existing.path,
        line: location?.line ?? saved.line,
        column: location?.column ?? saved.col,
      }, { record: location?.record, revealPosition: location?.line !== undefined });
      // 已经在活动标签上再点一次时 activeTabId 不变（激活 effect 不会跑），
      // 但用户点文件树的语义就是"给我看这个文件"，所以这里主动巡检一次
      void disk.revalidate(existing.path);
      return;
    }
    const tabId = node.path;
    const target = {
      tabId,
      path: node.path,
      line: location?.line ?? 1,
      column: location?.column ?? 1,
    };
    // 图片/PDF/音视频/Office 文档等二进制预览不走 readFile：前两者 asset 协议直读磁盘，
    // Office 文档由预览组件经 read_file_binary 拉取解析（均不受文本打开上限约束）
    if (previewKind(node.path)) {
      // asset 协议按需授权。项目目录通常已由 list_projects 整目录放行，但这里再显式放行
      // 一次：否则预览能否成功就依赖「项目列表已加载过」这个前置条件——一旦目录授权没
      // 跑到（或文件来自项目之外），图片/PDF/视频请求会被 asset 处理器判 403 而静默空白。
      try {
        await allowAssetFile(node.path);
      } catch (e) {
        showError(String(e));
        return;
      }
      setTabs((prev) => [
        ...prev,
        { kind: "file", tabId, name: node.name, path: node.path, content: "", binary: true, dirty: false, reloadToken: 0, gitVersion: 0, diskStamp: "", externalModified: false },
      ]);
      activateEditorLocation(target, { record: location?.record, revealPosition: location?.line !== undefined });
      return;
    }
    const loadingToken = Symbol();
    setTabs((prev) => [
      ...prev,
      { kind: "file", tabId, loadingToken, name: node.name, path: node.path, content: null, binary: false, dirty: false, reloadToken: 0, gitVersion: 0, diskStamp: "", externalModified: false },
    ]);
    activateEditorLocation(target, { record: location?.record, revealPosition: location?.line !== undefined });
    try {
      const fc = await readFile(node.path);
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === "file" && t.loadingToken === loadingToken
            ? { ...t, loadingToken: undefined, content: fc.content, binary: fc.binary, diskStamp: fc.stamp }
            : t,
        ),
      );
    } catch (e) {
      const matches = (t: Tab) => t.kind === "file" && t.loadingToken === loadingToken;
      const failed = tabsRef.current.find(matches);
      if (!failed && tabsRef.current.some((t) => t.tabId === tabId)) return;
      const remaining = tabsRef.current.filter((t) => !matches(t));
      setTabs((prev) => prev.filter((t) => !matches(t)));
      setActiveTabId((id) => id === (failed?.tabId ?? tabId) ? remaining[remaining.length - 1]?.tabId ?? null : id);
      showError(String(e));
    }
  }, [showError, navigateTo, activateEditorLocation, disk]);

  const pendingOpenPaths = useRef<{ paths: string[]; allowProjects: boolean }[]>([]);
  const sessionReadyRef = useRef(false);
  // 只有 Finder 明确发出的打开目录请求才允许添加项目，拖到编辑器始终按原路径打开。
  const handleDrop = useCallback(
    async (paths: string[], allowProjects = false) => {
      setDropActive(false);
      if (paths.length === 0) return;
      // 恢复完成前收到的 Finder 和拖入请求要排队，否则 setTabs(startupTabs) 会覆盖新标签。
      if (!sessionReadyRef.current) {
        pendingOpenPaths.current.push({ paths, allowProjects });
        return;
      }
      // 先并行探明类型：拖一堆文件进来时逐个 await 是 N 趟串行 IPC，
      // 表现为第 2 个起明显延迟。addProject/openProject 有先后依赖（要先加进
      // 列表才能拿到 ProjectInfo），所以只把「判断类型」这一步并行化。
      const kinds = await Promise.all(
        paths.map(async (p) => {
          try {
            return { path: p, kind: await pathType(p) };
          } catch (e) {
            showError(String(e));
            return null;
          }
        }),
      );
      for (const item of kinds) {
        if (!item) continue;
        const { path: p, kind } = item;
        try {
          if (kind === "dir") {
            if (!allowProjects) {
              showToast(tr("drop.folder"), "warning");
              continue;
            }
            await addProject(p);
            const list = await refreshProjects();
            const added = list?.find((x) => x.path === p);
            if (added) await openProject(added);
          } else {
            const name = p.split("/").pop() ?? p;
            await handleOpenFile({ name, path: p, kind: "file" });
          }
        } catch (e) {
          showError(String(e));
        }
      }
    },
    [addProject, refreshProjects, openProject, handleOpenFile, showError, showToast, tr],
  );

  /// 用窗口内 CSS 坐标命中「远程文件区」或「终端格」：OS 拖入的文件按落点决定上传目标，而不是一律打开到编辑器。
  const resolveDropTarget = useCallback((element: Element | null): DropUploadTarget | null => {
    return resolveDropUploadTarget(element, {
      remoteRoot: remoteRootRef.current,
      terminalCwd: (sessionId) => {
        const session = termTbRef.current?.sessions.find((item) => item.id === sessionId);
        if (session?.kind !== "ssh" || session.hostId == null || session.disconnected) return null;
        const path = sessionCwdsRef.current.get(sessionId) ?? hostHomesRef.current[session.hostId];
        return path ? { hostId: session.hostId, path } : null;
      },
    });
  }, []);

  const handleRemoteDrop = useCallback(async (paths: string[], target: DropUploadTarget, fromDrop: boolean) => {
    const host = hostsRef.current.find((item) => item.id === target.hostId);
    if (!host) {
      showError(tr("transfer.uploadHostMissing"));
      return;
    }
    setRemoteHostId(target.hostId);
    setRemotePaneOpen(true);
    if (target.kind === "terminal") {
      // 右侧栏跟到终端当前目录；上传完成后也能看到落点目录。
      setRemoteSyncRequest({ hostId: target.hostId, path: target.path, n: ++syncSeqRef.current });
    }
    await handleUploadPaths(host, target.path, paths, fromDrop);
  }, [handleUploadPaths, showError, tr]);

  // 编辑器里点路径（import/相对链接）时打开它。包成 useCallback 而不是内联箭头：
  // EditorArea 收的是 props 引用，每次 App 重渲染都换新函数会让它的 memo 失效
  const handleOpenPathInline = useCallback(
    (p: string) => {
      const name = p.split("/").pop() ?? p;
      void handleOpenFile({ name, path: p, kind: "file" });
    },
    [handleOpenFile],
  );

  // Ark 文件树使用指针事件，外部拖入使用 Tauri；两者共用同一套落点和目标目录。
  const treeDropTarget = useCallback((element: Element) => {
    const target = resolveDropTarget(element);
    if (target) return {
      label: tr("drop.uploadTitle", { path: target.path }),
      accept: (paths: string[]) => void handleRemoteDrop(paths, target, false),
    };
    if (element.closest(".main-area")) return {
      label: tr("drop.title"),
      accept: (paths: string[]) => void handleDrop(paths),
    };
    return null;
  }, [resolveDropTarget, tr, handleRemoteDrop, handleDrop]);

  useEffect(() => {
    return subscribeEvent(() =>
      getCurrentWebview().onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "leave") {
          setDropActive(false);
          setDropTarget(null);
          return;
        }
        // wry 0.55 的 macOS 后端直接转发 AppKit 的点坐标，Retina 上再除一次会落到编辑器。
        const scale = document.body.dataset.platform === "macos" ? 1 : window.devicePixelRatio || 1;
        const element = document.elementFromPoint(p.position.x / scale, p.position.y / scale);
        const target = resolveDropTarget(element);
        const editor = !!element?.closest(".main-area");
        if (p.type === "enter" || p.type === "over") {
          setDropActive(true);
          setDropEditor(editor);
          setDropTarget((prev) => (sameDropTarget(prev, target) ? prev : target));
          return;
        }
        setDropActive(false);
        setDropTarget(null);
        if (target) void handleRemoteDrop(p.paths, target, true);
        else if (editor) void handleDrop(p.paths);
      }),
    );
  }, [handleDrop, handleRemoteDrop, resolveDropTarget]);

  useEffect(() => {
    if (!sessionReady) return;
    sessionReadyRef.current = true;
    const pending = pendingOpenPaths.current.splice(0);
    void (async () => {
      for (const { paths, allowProjects } of pending) await handleDrop([...new Set(paths)], allowProjects);
    })();
  }, [sessionReady, handleDrop]);

  // Finder「打开方式」/ Dock 图标打开：后端 RunEvent::Opened 转发（冷启动排队补发），
  // 与拖到编辑器不同，Finder 明确打开的文件夹仍作为项目处理。
  // 必须用 getCurrentWindow().listen（Window target）：后端 emit_to(AnyLabel)
  // 只投递给同 label 的 Window/Webview 监听器，默认 listen 的 Any target 收不到
  useEffect(() => {
    let cancelled = false;
    const un = getCurrentWindow().listen<string[]>("open://paths", (e) => {
      void logAdd("info", "ui", `open://paths 收到: ${e.payload.join(" | ")}`);
      if (!cancelled) void handleDrop(e.payload, true);
    });
    // ui_ready 会立即补发冷启动路径，必须先注册监听。
    const ready = () => { if (!cancelled) void uiReady(); };
    void un.then(ready, ready);
    return () => {
      cancelled = true;
      void un.then((f) => f(), () => {});
    };
  }, [handleDrop]);

  /// 搜索/大纲等通过绝对路径+行号打开文件：先打开/激活标签，再定位到行
  const handleOpenFileAtLine = useCallback(
    (absPath: string, line: number, column = 1) => {
      const name = absPath.split("/").pop() ?? absPath;
      void handleOpenFile({ name, path: absPath, kind: "file" }, { line, column });
    },
    [handleOpenFile],
  );

  /** 用户点击编辑器顶部 Tab：切换编辑器，并明确请求文件树定位到对应文件。 */
  const handleSelectEditorTab = useCallback((tabId: string) => {
    const tab = tabsRef.current.find((item) => item.tabId === tabId);
    // 远端标签不存在本地文件树里：只切标签，不触发 reveal（否则拿远程路径展开本地树）
    if (tab && tab.kind === "file" && tab.remote) {
      setActiveTabId(tabId);
      return;
    }
    if (tab && (tab.kind === "file" || tab.kind === "diff")) {
      const saved = cursorByTab.current.get(tab.tabId) ?? { line: 1, col: 1 };
      activateEditorLocation({ tabId: tab.tabId, path: tab.path, line: saved.line, column: saved.col });
    }
  }, [activateEditorLocation]);

  const applyEditorNavTarget = useCallback(async (target: EditorLocation) => {
    const existing = tabsRef.current.find((tab) => tab.tabId === target.tabId);
    if (existing) {
      activateEditorLocation(target, { record: false, revealPosition: true });
      return;
    }
    // 普通文件标签关闭后仍可通过历史重新打开；历史 diff 缺少版本内容，不伪造。
    if (target.tabId === target.path) {
      const name = target.path.split("/").pop() ?? target.path;
      await handleOpenFile(
        { name, path: target.path, kind: "file" },
        { line: target.line, column: target.column, record: false },
      );
    }
  }, [activateEditorLocation, handleOpenFile]);

  const stepEditorHistory = useCallback((delta: -1 | 1) => {
    editorNav.current = syncEditorNavigation(editorNav.current, currentEditorLocation());
    const stepped = stepEditorNavigation(editorNav.current, delta);
    if (!stepped.target) return;
    editorNav.current = stepped.state;
    updateNavAvailability();
    void applyEditorNavTarget(stepped.target);
  }, [applyEditorNavTarget, currentEditorLocation, updateNavAvailability]);

  const navBack = useCallback(() => stepEditorHistory(-1), [stepEditorHistory]);
  const navFwd = useCallback(() => stepEditorHistory(1), [stepEditorHistory]);

  const handleCloseTab = useCallback(async (tabId: string) => {
    const tab = tabsRef.current.find((t) => t.tabId === tabId);
    if (tab?.dirty && !(await askConfirm(tr("ed.closeConfirm", { name: tab.name })))) return;
    const remaining = tabsRef.current.filter((t) => t.tabId !== tabId);
    setTabs(remaining);
    if (activeTabIdRef.current === tabId) {
      setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].tabId : null);
    }
  }, [askConfirm, tr]);

  /// 批量关标签（右键菜单的"关闭其他/右侧/全部"）：脏标签只弹一次确认，
  /// 避免逐个弹窗打断操作流
  const handleCloseTabs = useCallback(async (tabIds: string[]) => {
    if (tabIds.length === 0) return;
    const dirty = tabsRef.current.filter((t) => tabIds.includes(t.tabId) && t.dirty);
    if (dirty.length > 0) {
      const label = dirty.length === 1 ? `「${dirty[0].name}」` : tr("ed.dirtyTabsLabel", { n: dirty.length });
      if (!(await askConfirm(tr("ed.closeConfirm", { name: label })))) return;
    }
    const ids = new Set(tabIds);
    const remaining = tabsRef.current.filter((t) => !ids.has(t.tabId));
    setTabs(remaining);
    if (!remaining.some((t) => t.tabId === activeTabIdRef.current)) {
      setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].tabId : null);
    }
  }, [askConfirm, tr]);

  // ⌘V 粘贴分发（菜单栏"粘贴"→ menu://action "paste"）。
  // 文本粘贴已由 Rust 侧原生 paste: 完成（WKWebView 响应链，macOS 15.4+
  // 不弹剪贴板隐私确认框），这里只负责文件粘贴：
  // 非编辑区按 ⌘V 时 bump pasteSignal，FileTree 收到后粘贴剪贴板中的文件
  const [pasteSignal, setPasteSignal] = useState(0);
  const handlePasteCommand = useCallback(() => {
    const el = document.activeElement as HTMLElement | null;
    const editable =
      !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
    if (editable) return; // 文本粘贴已由原生 paste: 处理
    setPasteSignal((s) => s + 1);
  }, []);

  // 侧栏「项目外文件」分组的一键全关。tabId 就是文件路径（见 handleOpenPathInline
  // 里的 `tabId: path`），所以直接拿 path 当 id 交给批量关闭；脏标签由
  // handleCloseTabs 只问一次，不会连弹 N 个确认
  const handleCloseAllExternal = useCallback(
    () => void handleCloseTabs(externalFiles.map((f) => f.path)),
    [handleCloseTabs, externalFiles],
  );

  // ⌘A 不能依赖 WKWebView 的原生 selectAll: 转发：Monaco/xterm 都使用
  // 隐藏 textarea，AppKit 会“命中菜单但没有选中模型”。按焦点显式分发。
  // 文件树用信号（selectAllSignal）通知 FileTree 全选可见节点。
  const [selectAllSignal, setSelectAllSignal] = useState(0);
  const handleSelectAllCommand = useCallback(() => {
    const el = document.activeElement as HTMLElement | null;
    if (el?.closest(".monaco-editor")) {
      window.dispatchEvent(new CustomEvent("ark://editor-command", { detail: "select-all" }));
      return;
    }
    if (el?.closest(".xterm")) {
      window.dispatchEvent(new Event("ark://terminal-select-all"));
      return;
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      el.select();
      return;
    }
    if (el?.isContentEditable) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return;
    }
    // 文件树：树节点可聚焦，focus 在树上时全选当前可见节点
    // （日志确认过用户在此场景反复按 ⌘A 无任何反馈）
    if (el?.closest("[data-filetree]")) {
      setSelectAllSignal((s) => s + 1);
    }
  }, []);

  // 菜单栏动作（后端菜单项 → menu://action）→ 工作区命令。
  // 窗口级监听：全局 listen 会收到其他窗口的菜单动作，两个窗口同时响应
  useEffect(() => {
    return subscribeEvent(() => getCurrentWindow().listen("menu://action", (event) => {
      const action = event.payload;
      if (action === "settings") {
        setSettingsOpen(true);
      } else if (action === "toggle-sidebar") {
        toggleSidebar();
      } else if (action === "toggle-panel") {
        setPanelCollapsed((c) => !c);
      } else if (action === "close-tab") {
        const tabId = activeTabIdRef.current;
        if (tabId) void handleCloseTab(tabId);
        else void getCurrentWindow().close(); // 无标签时回落到系统行为：关窗口
      } else if (action === "close-window") {
        void getCurrentWindow().close();
      } else if (action === "paste") {
        void handlePasteCommand();
      } else if (action === "save") {
        window.dispatchEvent(new CustomEvent("ark://editor-command", { detail: "save" }));
      } else if (action === "command-palette") {
        setCommandOpen(true);
      } else if (action === "view-explorer") {
        if (selectedRef.current) navigateTo("explorer");
      } else if (action === "view-git") {
        if (selectedRef.current) navigateTo("git");
      } else if (action === "global-search") {
        setPanelTab("search");
        setPanelCollapsed(false);
        setSearchFocusSignal((s) => s + 1);
      } else if (action === "select-all") {
        handleSelectAllCommand();
      }
    }));
  }, [toggleSidebar, handleCloseTab, handlePasteCommand, handleSelectAllCommand, navigateTo]);

  /// 编辑脏标志同步（内容非受控：编辑只改编辑器内部状态，保存时才取值，
  /// 避免每键 setTabs 触发 App 全树重渲染——大文件下明显卡顿）
  const handleDirty = useCallback((tabId: string, dirty: boolean) => {
    // 外部修改标记不在这里清：它是"冲突未解决"的状态，继续打字不代表冲突消失
    // （清了之后重新巡检又会挂上，反而像提示在闪）。消解只有三条路：
    // 重新加载（取磁盘版）、保留我的修改（显式忽略）、保存（用我的覆盖磁盘）。
    setTabs((prev) => {
      // 状态没变必须返回 prev 本身：这是每键都会调的（onChange 里算 dirty），
      // 返回新数组会让 tabs 引用每键变化 → externalFiles useMemo 重建 →
      // memo(FileTree) 每键重渲染一遍（打一个字符就整棵树 reconcile 一次）
      const target = prev.find((t) => t.tabId === tabId);
      if (!target || target.kind !== "file" || target.dirty === dirty) return prev;
      return prev.map((t) => (t.tabId === tabId && t.kind === "file" ? { ...t, dirty } : t));
    });
  }, []);

  /// 重读一个「HEAD vs 工作区」diff 标签：内容变了才自增 refreshVersion 让 DiffPane 重新灌值。
  /// 只刷新干净标签——脏标签的编辑不能被覆盖（判据见 diff-refresh.ts）。
  const refreshDiffTab = useCallback(async (tabId: string) => {
    const tab = tabsRef.current.find((t) => t.tabId === tabId);
    if (!tab || tab.kind !== "diff" || !canRefreshDiff(tab) || !tab.repoRoot || !tab.relPath) return;
    const seq = (diffRefreshSeqRef.current.get(tabId) ?? 0) + 1;
    diffRefreshSeqRef.current.set(tabId, seq);
    try {
      const [head, current] = await Promise.all([
        gitFileAtHead(tab.repoRoot, tab.relPath),
        readFile(tab.path, true),
      ]);
      if (current.binary) return;
      // 读取期间又发起了一次更晚的重读（watcher / 保存 / 激活都会触发）：
      // 本次是过期结果，丢掉；否则旧内容会把刚读到的新内容覆盖回去
      if (diffRefreshSeqRef.current.get(tabId) !== seq) return;
      setTabs((prev) =>
        prev.map((t) => {
          if (t.tabId !== tabId || t.kind !== "diff" || t.dirty || t.rev !== undefined) return t;
          const nextHead = head ?? "";
          if (t.head === nextHead && t.worktree === current.content) return t;
          return { ...t, head: nextHead, worktree: current.content, refreshVersion: (t.refreshVersion ?? 0) + 1 };
        }),
      );
    } catch {
      // 文件/仓库已不在等场景保留旧内容，等下一次触发再试
    }
  }, []);
  const handleGitChanged = useCallback(() => {
    const proj = selectedRef.current;
    if (!proj) return;
    // 单仓库已有 GitPanel 强刷，树复用同一快照。多仓库仍要更新其他仓库。
    bumpTree(!proj.is_git || (activeRepoRef.current !== null && activeRepoRef.current !== proj.path));
    // Git 操作后 HEAD / 工作区会变：干净的工作区 diff 重读（脏的跳过）
    for (const t of tabsRef.current) {
      if (t.kind === "diff") void refreshDiffTab(t.tabId);
    }
    // 当前仓库的 git 信息同步刷新（分支/脏文件数随操作变化）。单仓库项目里
    // 项目根就是仓库根：原来这里 refreshBadge + getGitInfo 各扫一遍 status，
    // 现在只留一趟，把结果同时喂给项目徽标与仓库头。
    const repoRoot = activeRepoRef.current;
    if (!repoRoot) {
      void refreshBadge(proj.path);
      return;
    }
    void loadRepoInfo(repoRoot).then((info) => {
      if (info && repoRoot === proj.path) applyGitInfo(proj.path, info);
    });
  }, [refreshBadge, bumpTree, applyGitInfo, refreshDiffTab, loadRepoInfo]);
  handleGitChangedRef.current = handleGitChanged;

  /// 状态栏切分支成功后：树、徽标之外，常驻的 Git 面板也要重读（变更列表/历史都变了）
  const handleBranchSwitched = useCallback(() => {
    handleGitChanged();
    refreshWorktree(true);
  }, [handleGitChanged, refreshWorktree]);

  // 标签激活即巡检 diff：切回一个放了很久的干净 diff 时读到最新 HEAD / 工作区
  useEffect(() => {
    const tab = tabsRef.current.find((t) => t.tabId === activeTabId);
    if (tab && tab.kind === "diff" && canRefreshDiff(tab)) void refreshDiffTab(tab.tabId);
  }, [activeTabId, refreshDiffTab]);

  /// 点击 Git 面板变更文件：新增文件直接打开工作区（无 HEAD 对照，不进 diff）；
  /// 其余打开 diff tab（左侧 HEAD 只读，右侧工作区可编辑）
  const openingDiffRef = useRef<Set<string>>(new Set());
  const handleOpenDiff = useCallback(async (file: string, kind?: string) => {
    // diff 文件相对路径以“当前仓库根”为基准（多仓库时不是项目根）
    const proj = selectedRef.current;
    const base = activeRepoRef.current ?? (proj?.is_git ? proj.path : null);
    if (!base) {
      showToast(tr("git.noRepoForDiff"), "warning");
      return;
    }
    // added/untracked：没有 HEAD 侧对照，diff 分区无意义，直接打开文件编辑
    if (kind === "added") {
      const absPath = joinPath(base, file);
      const name = file.split("/").pop() ?? file;
      await handleOpenFile({ name, path: absPath, kind: "file" });
      return;
    }
    // diff tab 必须存绝对路径：相对路径会导致跨项目 tab 串台、保存时写错位置
    const absPath = joinPath(base, file);
    const tabId = absPath + "@@diff";
    const existing = tabsRef.current.find((t) => t.tabId === tabId);
    if (existing) {
      // 重新点了同一个变更文件：内容可能早已变了（保存 / 外部改动 / HEAD 变了），
      // 干净的 diff 要重读，不能只把旧标签切出来
      if (existing.kind === "diff") await refreshDiffTab(existing.tabId);
      const pos = cursorByTab.current.get(existing.tabId) ?? { line: 1, col: 1 };
      activateEditorLocation({ tabId: existing.tabId, path: existing.path, line: pos.line, column: pos.col });
      return;
    }
    // 并发去重：加载期间重复点击不再发起第二次（tabId 固定，重复添加会产生同 key 冲突）
    if (openingDiffRef.current.has(absPath)) return;
    openingDiffRef.current.add(absPath);
    try {
      const [head, current] = await Promise.all([
        kind === "deleted" ? gitFileAtRev(base, file, "HEAD") : gitFileAtHead(base, file),
        readFile(absPath, kind === "deleted"),
      ]);
      if (head && typeof head === "object" && head.kind === "too_large") {
        showToast(tr("ed.tooLargeDiff"), "warning");
        return;
      }
      if (current.binary || (head && typeof head === "object" && head.kind === "binary")) {
        showToast(tr("ed.binaryDiff"), "warning");
        return;
      }
      const name = file.split("/").pop() ?? file;
      diffRefreshSeqRef.current.set(tabId, (diffRefreshSeqRef.current.get(tabId) ?? 0) + 1);
      setTabs((prev) => [
        ...prev.filter((t) => t.tabId !== tabId),
        {
          kind: "diff",
          tabId,
          name,
          path: absPath,
          head: typeof head === "string" ? head : head?.text ?? "",
          worktree: current.content,
          dirty: false,
          repoRoot: base,
          relPath: file,
        },
      ]);
      activateEditorLocation({ tabId, path: absPath, line: 1, column: 1 });
    } catch (e) {
      showError(String(e));
    } finally {
      openingDiffRef.current.delete(absPath);
    }
  }, [showError, showToast, tr, handleOpenFile, activateEditorLocation, refreshDiffTab]);

  /// 点击提交历史里的文件：打开该提交与其父提交的只读 diff
  /// （左 = 父版本，右 = 提交版本；新增文件左空、删除文件右空）
  const handleOpenCommitDiff = useCallback(async (file: string, id: string) => {
    const proj = selectedRef.current;
    const base = activeRepoRef.current ?? (proj?.is_git ? proj.path : null);
    if (!base) {
      showToast(tr("git.noRepoForDiff"), "warning");
      return;
    }
    const absPath = joinPath(base, file);
    const tabId = `${absPath}@@cdiff@@${id}`;
    const existing = tabsRef.current.find((t) => t.tabId === tabId);
    if (existing) {
      const pos = cursorByTab.current.get(existing.tabId) ?? { line: 1, col: 1 };
      activateEditorLocation({ tabId: existing.tabId, path: existing.path, line: pos.line, column: pos.col });
      return;
    }
    try {
      const [parent, cur] = await Promise.all([
        gitFileAtRev(base, file, `${id}^`),
        gitFileAtRev(base, file, id),
      ]);
      if (parent.kind === "binary" || cur.kind === "binary") {
        showToast(tr("ed.binaryDiff"), "warning");
        return;
      }
      if (parent.kind === "too_large" || cur.kind === "too_large") {
        showToast(tr("ed.tooLargeDiff"), "warning");
        return;
      }
      if (parent.kind === "missing" && cur.kind === "missing") {
        showToast(tr("git.revFileMissing", { path: file }), "warning");
        return;
      }
      const name = file.split("/").pop() ?? file;
      setTabs((prev) => [
        ...prev.filter((t) => t.tabId !== tabId),
        {
          kind: "diff",
          tabId,
          name: `${name} · ${id}`,
          path: absPath,
          head: parent.text ?? "",
          worktree: cur.text ?? "",
          dirty: false,
          rev: id,
        },
      ]);
      activateEditorLocation({ tabId, path: absPath, line: 1, column: 1 });
    } catch (e) {
      showError(String(e));
    }
  }, [showError, showToast, tr, activateEditorLocation]);

  /// 「添加到 .gitignore」：把仓库根相对路径（前导 / 锚定，避免误匹配同名子目录）追加到根 .gitignore。
  /// 只对未跟踪文件开放（已跟踪文件加规则不生效，是 git 的既定行为）
  const handleGitIgnore = useCallback(async (file: string) => {
    const proj = selectedRef.current;
    const base = activeRepoRef.current ?? (proj?.is_git ? proj.path : null);
    if (!base) {
      showToast(tr("git.noRepoForDiff"), "warning");
      return;
    }
    try {
      if (!(await appendGitIgnore(base, file))) {
        showToast(tr("git.ignoreExists", { path: file }), "warning");
        return;
      }
      showToast(tr("git.ignored", { path: file }), "success");
      await disk.revalidate(joinPath(base, ".gitignore"), true);
      await afterFsChange();
    } catch (e) {
      showError(String(e));
    }
  }, [tr, showToast, showError, afterFsChange, disk]);

  /// 保存指定标签（content 由编辑器实例提供，非活动标签也能正确保存）
  const handleSave = useCallback(async (tabId: string, content: string) => {
    const tab = tabsRef.current.find((t) => t.tabId === tabId);
    if (!tab || !tab.dirty || tab.kind !== "file") return;
    if (tab.remote) {
      // 远端标签：绝不能落到 writeFile(local path)。带 stamp 防覆盖远程刚被别的程序改掉的文件。
      try {
        const stamp = await sftpWriteText(tab.remote.hostId, tab.path, content, tab.diskStamp || null);
        setTabs((prev) =>
          prev.map((t) =>
            t.kind === "file" && t.tabId === tabId
              ? { ...t, dirty: false, content, diskStamp: stamp, externalModified: false, restoredDraft: undefined }
              : t,
          ),
        );
        showToast(tr("ed.saved", { name: tab.name }), "success");
      } catch (e) {
        showError(String(e));
      }
      return;
    }
    // 保存期间挂上"勿巡检"标记：写盘同样会触发 watcher，否则回读到的可能是写前内容
    disk.beginSave(tab.path);
    try {
      const stamp = await writeFile(tab.path, content);
      // 同步 tab.content 为已保存内容：作为后续 dirty 比较与外部修改检测的基准。
      // diskStamp 用后端回传的落盘戳，自己的保存才不会被当成"外部修改"
      // （不 bump reloadToken，避免 setValue 重置光标）；gitVersion+1 让 gutter 刷新
      setTabs((prev) =>
        prev.map((t) =>
          t.kind === "file" && t.tabId === tabId
            ? { ...t, dirty: false, content, gitVersion: t.gitVersion + 1, diskStamp: stamp.stamp, externalModified: false, restoredDraft: undefined }
            : t,
        ),
      );
      showToast(tr("ed.saved", { name: tab.name }), "success");
      // 普通保存不会改变提交历史或 stash。
      refreshWorktree();
      // 同一文件若开着「HEAD vs 工作区」diff，也重读（HEAD 侧可能刚被提交/暂存变动）
      for (const t of tabsRef.current) {
        if (t.kind === "diff" && t.path === tab.path) void refreshDiffTab(t.tabId);
      }
    } catch (e) {
      showError(String(e));
    } finally {
      disk.endSave(tab.path);
    }
  }, [tr, showError, showToast, refreshDiffTab, refreshWorktree]);

  /// diff tab 保存：内容来自编辑器实例，写回文件后关闭 tab
  const handleSaveDiff = useCallback(async (tabId: string, content: string) => {
    const tab = tabsRef.current.find((t) => t.tabId === tabId && t.kind === "diff");
    if (!tab || !tab.dirty) return;
    // 写盘是异步的：回来时若这个标签又编辑过，不能关标签、也不能把新输入当已保存
    const epoch = editEpochsRef.current!.snapshot(tabId);
    disk.beginSave(tab.path);
    let saved = false;
    try {
      await writeFile(tab.path, content);
      saved = true;
      if (editEpochsRef.current!.unchanged(tabId, epoch)) {
        const remaining = tabsRef.current.filter((t) => t.tabId !== tabId);
        setTabs(remaining);
        if (activeTabIdRef.current === tabId) {
          setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].tabId : null);
        }
      } else {
        // 写盘期间又编辑了：不关标签。把基准推进到刚写盘的内容，DiffPane 会按
        // 编辑器实时内容重判 dirty；下一次保存成功再关。
        setTabs((prev) =>
          prev.map((t) => (t.tabId === tabId && t.kind === "diff" ? { ...t, worktree: content } : t)),
        );
      }
      showToast(tr("ed.saved", { name: tab.name }), "success");
      if (selectedRef.current) {
        handleGitChanged();
      }
      refreshWorktree(true);
    } catch (e) {
      showError(String(e));
    } finally {
      disk.endSave(tab.path);
    }
    // 同一文件可能另外开着文本标签：diff 保存后按常规巡检刷新它（脏标签只挂冲突标记、不覆盖）
    if (saved) void disk.revalidate(tab.path);
  }, [tr, showError, showToast, handleGitChanged, refreshWorktree, disk]);

  /// diff tab 编辑：同步 dirty 状态（内容非受控，保存时从编辑器读取）
  const handleDiffDirtyChange = useCallback((tabId: string, dirty: boolean) => {
    editEpochsRef.current!.bump(tabId);
    setTabs((prev) => {
      // 每键都会调：状态没变必须返回 prev 本身，否则 tabs 引用每键变化会让 App 整棵树重渲染
      const target = prev.find((t) => t.tabId === tabId);
      if (!target || target.kind !== "diff" || target.dirty === dirty) return prev;
      return prev.map((t) => (t.tabId === tabId && t.kind === "diff" ? { ...t, dirty } : t));
    });
  }, []);

  /// 外部修改横幅的「重新加载」：放弃标签里的未保存改动，读回磁盘版本
  const handleReloadExternal = useCallback(async () => {
    const tab = tabsRef.current.find((t) => t.tabId === activeTabIdRef.current);
    if (!tab || tab.kind !== "file" || tab.remote) return;
    try {
      const fc = await readFile(tab.path);
      if (fc.binary) {
        // 路径被替换成了二进制文件：读回来是空内容，覆盖会把编辑器清空，宁可不动作
        showToast(tr("ed.binary"), "warning");
        return;
      }
      // bump reloadToken 让 FilePane 把新内容 setValue 进编辑器
      setTabs((prev) =>
        prev.map((t) =>
          t.tabId === tab.tabId && t.kind === "file"
            ? {
                ...t,
                content: fc.content,
                dirty: false,
                diskStamp: fc.stamp,
                externalModified: false,
                reloadToken: t.reloadToken + 1,
                restoredDraft: undefined,
              }
            : t,
        ),
      );
    } catch (e) {
      showError(String(e));
    }
  }, [showError, showToast, tr]);

  /// 冲突横幅的「保留我的修改」：显式忽略这次外部改动。
  /// 必须把 diskStamp 推进到磁盘当前版本——只清标记的话，下次巡检（切标签/事件）
  /// 会因为戳仍然对不上而再次重读并重新挂上标记，看起来像提示清不掉。
  const handleKeepExternal = useCallback(async () => {
    const tab = tabsRef.current.find((t) => t.tabId === activeTabIdRef.current);
    if (!tab || tab.kind !== "file" || tab.remote) return;
    try {
      const st = await fileStamp(tab.path);
      setTabs((prev) =>
        prev.map((t) =>
          t.tabId === tab.tabId && t.kind === "file" && t.externalModified
            ? { ...t, externalModified: false, diskStamp: st.exists ? st.stamp : t.diskStamp, restoredDraft: undefined }
            : t,
        ),
      );
      void logAdd("info", "editor", `保留本地修改、忽略外部改动：${tab.path}`);
    } catch (e) {
      showError(String(e));
    }
  }, [showError]);

  // 同 handleOpenPathInline：避免 EditorArea 每次渲染都收到新的内联箭头
  const keepExternalNoop = useCallback(() => void handleKeepExternal(), [handleKeepExternal]);

  const handleCheckRemotes = useCallback(async () => {
    try {
      const result = await checkRemotesNow();
      const map: Record<number, number> = {};
      for (const u of result) map[u.project_id] = u.behind;
      // 无法检查的仓库没有新的基准，保留上次成功取得的徽标。
      setUpdates((prev) => ({ ...prev, ...map }));
      const behind = result.filter((u) => u.behind > 0);
      if (!result.length) {
        showToast(tr("common.remoteUnavailable"), "warning");
      } else if (!behind.length) {
        showToast(tr("common.checkedSynced", { n: result.length }), "success");
      } else {
        showToast(tr("common.remoteUpdates", {
          n: behind.length,
          list: behind.map((u) => `${u.name} ↓${u.behind}`).join(", "),
        }), "info");
      }
    } catch (e) {
      showError(String(e));
    }
  }, [tr, showError, showToast]);

  /// 命令面板动作注册表（⌘⇧P）：标题就地生成展示当前状态，run 触发动作
  const commands = useMemo<CommandItem[]>(() => {
    const openSearch = () => {
      setPanelTab("search");
      setPanelCollapsed(false);
      setSearchFocusSignal((s) => s + 1);
    };
    const hasProject = activeProjectId !== null;
    return [
      {
        id: "toggle-theme",
        title: effectiveTheme === "dark" ? tr("cmd.toLight") : tr("cmd.toDark"),
        run: () => updateSettings({ theme: effectiveTheme === "dark" ? "light" : "dark" }),
      },
      {
        id: "toggle-sidebar",
        title: sidebarOpen ? tr("cmd.collapseSidebar") : tr("cmd.expandSidebar"),
        run: toggleSidebar,
      },
      {
        id: "toggle-panel",
        title: panelCollapsed ? tr("cmd.openPanel") : tr("cmd.closePanel"),
        run: () => setPanelCollapsed((c) => !c),
      },
      { id: "open-settings", title: tr("cmd.settings"), run: () => setSettingsOpen(true) },
      { id: "global-search", title: tr("cmd.globalSearch"), run: openSearch },
      {
        id: "view-explorer",
        title: tr("cmd.viewExplorer"),
        enabled: hasProject,
        run: () => navigateTo("explorer"),
      },
      {
        id: "view-git",
        title: tr("cmd.viewGit"),
        enabled: hasProject,
        run: () => navigateTo("git"),
      },
      { id: "view-projects", title: tr("cmd.viewProjects"), run: () => navigateTo("projects") },
      { id: "view-hosts", title: tr("cmd.viewHosts"), run: () => navigateTo("hosts") },
      { id: "check-remotes", title: tr("cmd.checkRemotes"), run: () => void handleCheckRemotes() },
      {
        id: "close-all-tabs",
        title: tr("cmd.closeAllTabs"),
        enabled: tabs.length > 0,
        run: () => {
          if (tabs.some((t) => t.dirty)) {
            showToast(tr("cmd.unsavedBlock"), "warning");
            return;
          }
          setTabs([]);
          setActiveTabId(null);
        },
      },
    ];
  }, [
    effectiveTheme,
    sidebarOpen,
    panelCollapsed,
    activeProjectId,
    tabs,
    tr,
    updateSettings,
    toggleSidebar,
    navigateTo,
    handleCheckRemotes,
    showError,
    showToast,
  ]);

  /// 终端面板首次可见时再挂载（懒加载 chunk + xterm 实例都省到真正要用时）
  useEffect(() => {
    if (panelTab === "terminal" && !panelCollapsed) setTerminalMounted(true);
  }, [panelTab, panelCollapsed]);

  /// 右键"在终端中打开"：发信号让底部终端新开一个会话
  const handleOpenTerminal = useCallback((dirPath: string) => {
    setPanelCollapsed(false);
    setPanelTab("terminal");
    setTerminalSignal((prev) => ({ dir: dirPath, n: (prev?.n ?? 0) + 1 }));
  }, []);

  const handleReveal = useCallback((n: TreeNode) => void revealItemInDir(n.path), []);

  /// 变更行右键菜单动作：入参统一是"仓库根相对路径"，绝对路径在这里拼
  const gitFileActions = useMemo<ChangeFileActions>(() => {
    const baseOf = () => {
      const proj = selectedRef.current;
      return activeRepoRef.current ?? (proj?.is_git ? proj.path : null);
    };
    const absOf = (file: string) => {
      const base = baseOf();
      return base ? joinPath(base, file) : file;
    };
    const nodeOf = (file: string): TreeNode => {
      const abs = absOf(file);
      return { name: abs.split("/").pop() ?? file, path: abs, kind: "file" };
    };
    return {
      openFile: (file) => void handleOpenFile(nodeOf(file)),
      copyPath: (file, relative) => {
        void (async () => {
          try {
            await navigator.clipboard.writeText(relative ? file : absOf(file));
            showToast(tr("git.pathCopied"), "success", 2000);
          } catch {
            showToast(tr("git.copyFailed"), "error");
          }
        })();
      },
      reveal: (file) => void revealItemInDir(absOf(file)),
      openTerminal: (file) => handleOpenTerminal(parentDirOf(absOf(file))),
      revealInTree: (file) => {
        // 切到文件树并让它展开到该文件（tree-reveal 有项目内路径围栏，
        // 项目外/仓库外的文件会静默不动，不会把树展开到项目根之外）
        navigateTo("explorer");
        setTreeRevealRequest({ path: absOf(file), key: ++treeRevealSeq.current });
      },
      ignore: (file) => void handleGitIgnore(file),
      rename: (file) => void handleRename(nodeOf(file)),
      remove: (file) => void handleDelete([nodeOf(file)]),
    };
  }, [handleOpenFile, showToast, tr, handleOpenTerminal, handleGitIgnore, handleRename, handleDelete, navigateTo]);

  const togglePanel = useCallback(() => setPanelCollapsed((c) => !c), []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const handleLastSessionClosed = useCallback(() => {
    // 还有传输在跑时不要把底部面板收掉：传输 tab 的进度/失败信息就在里面，收掉会看起来像任务丢了
    if (transfersRef.current.some((t) => t.status === "running")) return;
    setPanelCollapsed(true);
  }, []);

  // ===== 底部面板高度拖拽（顶部手柄）=====
  // 与侧栏同理：拖拽过程只写 DOM，松手才 updateSettings —— 每帧走 state 会重渲染整棵树 + 写库
  const panelWrapRef = useRef<HTMLDivElement>(null);
  const panelDrag = useRef<{ startY: number; startH: number } | null>(null);
  const livePanelH = useRef(settings.panelHeight);
  const panelFrameRef = useRef<number | null>(null);
  const startPanelResize = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      panelDrag.current = { startY: e.clientY, startH: settings.panelHeight };
      livePanelH.current = settings.panelHeight;
      setPanelResizing(true);
      setPanelMaximized(false); // 拖拽即退出最大化
    },
    [settings.panelHeight],
  );
  const movePanelResize = useCallback((e: MouseEvent) => {
    const d = panelDrag.current;
    if (!d) return;
    // 向上拖（clientY 减小）→ 面板变高
    livePanelH.current = Math.min(PANEL_MAX_H, Math.max(PANEL_MIN_H, d.startH + (d.startY - e.clientY)));
    if (panelFrameRef.current !== null) return;
    panelFrameRef.current = requestAnimationFrame(() => {
      panelFrameRef.current = null;
      const el = panelWrapRef.current;
      if (el) el.style.height = `${livePanelH.current}px`;
    });
  }, []);
  const endPanelResize = useCallback(() => {
    if (panelFrameRef.current !== null) {
      cancelAnimationFrame(panelFrameRef.current);
      panelFrameRef.current = null;
    }
    const moved = panelDrag.current !== null;
    panelDrag.current = null;
    setPanelResizing(false);
    if (moved) updateSettings({ panelHeight: livePanelH.current });
  }, [updateSettings]);
  useEffect(
    () => () => {
      if (panelFrameRef.current !== null) cancelAnimationFrame(panelFrameRef.current);
    },
    [],
  );
  useEffect(() => {
    if (!panelResizing) return;
    window.addEventListener("mousemove", movePanelResize);
    window.addEventListener("mouseup", endPanelResize);
    window.addEventListener("blur", endPanelResize);
    document.body.style.userSelect = "none";
    document.body.dataset.resize = "y";
    return () => {
      window.removeEventListener("mousemove", movePanelResize);
      window.removeEventListener("mouseup", endPanelResize);
      window.removeEventListener("blur", endPanelResize);
      document.body.style.userSelect = "";
      delete document.body.dataset.resize;
    };
  }, [panelResizing, movePanelResize, endPanelResize]);

  // 多仓库：Git 面板 / 状态栏操作的“项目”= 当前仓库视角（找不到时退回项目根自身）
  const activeRepo: RepoInfo | null = useMemo(() => {
    if (!selected) return null;
    return repos.find((r) => r.root === activeRepoPath) ?? repos[0] ?? null;
  }, [selected, repos, activeRepoPath]);
  const gitProject: ProjectInfo | null = useMemo(() => {
    if (!selected) return null;
    if (!activeRepo) return selected;
    return {
      ...selected,
      path: activeRepo.root,
      name: activeRepo.name,
      is_git: true,
      branch: activeRepoGit?.branch ?? null,
      dirty_count: activeRepoGit?.dirty_count ?? 0,
    };
  }, [selected, activeRepo, activeRepoGit]);

  // ===== SSH 派生状态（只读现有 state，不写回、不触碰本地 FileTree） =====
  const hostTerminalCounts = useMemo(() => {
    const counts: Record<number, number> = {};
    for (const session of termTb?.sessions ?? []) {
      if (session.kind === "ssh" && session.hostId != null && !session.disconnected) {
        counts[session.hostId] = (counts[session.hostId] ?? 0) + 1;
      }
    }
    return counts;
  }, [termTb?.sessions]);

  const remoteHost = useMemo(() => hosts.find((h) => h.id === remoteHostId) ?? null, [hosts, remoteHostId]);
  const remoteTransfers = useMemo(() => transfers.filter((item) => item.hostId === remoteHostId), [transfers, remoteHostId]);
  const showOverview = view === "projects" || (view !== "hosts" && !selected && tabs.length === 0);
  // 首次进总览不预加载 Monaco；看过编辑器后，切总览保留未保存内容、光标与撤销栈。
  const visitedEditor = useRef(false);
  useEffect(() => {
    if (!showOverview) visitedEditor.current = true;
  }, [showOverview]);
  // 只订阅实际显示尺寸。窗口缩放时若各栏仍能保持原宽高，不触发 App 整树重渲染。
  const sidebarWidthNow = useSyncExternalStore(subscribeResize, () =>
    sidebarOpen ? clampSidebarWidth(settings.sidebarWidth) : 48,
  );
  const remotePaneWidthNow = useSyncExternalStore(subscribeResize, () =>
    remotePaneOpen && remotePaneHasRoom(window.innerWidth, sidebarWidthNow)
      ? clampRemotePaneWidth(settings.remotePaneWidth, window.innerWidth, sidebarWidthNow)
      : 0,
  );
  const remotePaneShown = remotePaneWidthNow > 0;
  const remoteTransferHeightNow = useSyncExternalStore(subscribeResize, () =>
    remotePaneShown ? clampRemoteTransferHeight(settings.remoteTransferHeight, window.innerHeight) : 0,
  );

  return (
    <LangProvider lang={settings.language}>
    <div className="app">
      <TitleBar
        projectPath={selected?.path ?? null}
        projectName={selected?.name ?? null}
        sidebarOpen={sidebarOpen}
        onToggleSidebar={toggleSidebar}
        canBack={navCan.back}
        canFwd={navCan.fwd}
        onBack={navBack}
        onFwd={navFwd}
        onOpenFile={handleOpenFile}
        onOpenFileAt={handleOpenFileAtLine}
        panelOpen={!panelCollapsed}
        onTogglePanel={togglePanel}
        remoteOpen={remotePaneShown}
        onToggleRemote={() => setRemotePaneOpen((open) => !open)}
      />
      <div className="main-row">
        <Sidebar
          view={view}
          hasProject={selected !== null}
          collapsed={!sidebarOpen}
          sidebarWidth={sidebarWidthNow}
          onSidebarWidthChange={handleSidebarWidthChange}
          onViewChange={handleViewChange}
          onOpenSettings={openSettings}
        >
          {view === "hosts" ? (
            <HostList
              hosts={hosts}
              loaded={hostsLoaded}
              terminalCounts={hostTerminalCounts}
              onConnect={handleConnectHost}
              folders={groupKeys}
              onAdd={(group) => setHostForm({ host: null, group })}
              onImport={(source, group) => void (source === "config" ? handleImportConfig(group) : handleImportWindterm(group))}
              onEdit={(host) => setHostForm({ host })}
              onDuplicate={(copy) => setHostForm({ host: null, copy })}
              onGroupChange={async (change) => {
                if (change.kind === "remove" && change.ids.some((id) => connectingHostsRef.current.has(id) || hostTerminalCounts[id])) {
                  throw new Error(tr("groups.busy"));
                }
                const cleanupError = await sshGroupChange(change).catch(async (error) => {
                  if (error === "groups.changed" || error === "groups.missing") await refreshHosts();
                  throw error;
                });
                if (change.kind === "remove") {
                  const ids = new Set(change.ids);
                  for (const id of ids) {
                    sshPasswordsRef.current.delete(id);
                    delete hostHomesRef.current[id];
                  }
                  setRemoteHostId((id) => id !== null && ids.has(id) ? null : id);
                  setRemoteSyncRequest((prev) => prev && ids.has(prev.hostId) ? null : prev);
                  if (cleanupError) showError(tr("groups.cleanupFailed", { error: cleanupError }));
                }
                void logAdd("info", "ssh", `group: ${change.kind}`);
                await refreshHosts();
              }}
              onDelete={(host) => void handleDeleteHost(host)}
              onReorderHosts={handleReorderHosts}
            />
          ) : view === "projects" || !selected ? (
            <ProjectList
              projects={projects}
              selectedId={selectedId}
              activeProjectId={activeProjectId}
              busy={listLoading}
              updates={updates}
              onSelect={selectProject}
              onOpen={openProject}
              onAdd={handleAdd}
              onRemove={handleRemove}
            />
          ) : view === "git" ? null : (
            <FileTree
              key={selected.id}
              refresh={treeRefresh}
              pasteSignal={pasteSignal}
              selectAllSignal={selectAllSignal}
              projectPath={selected.path}
              highlightPath={treeHighlightPath}
              revealRequest={treeRevealRequest}
              externalFiles={externalFiles}
              onCloseExternal={handleCloseTab}
              onCloseAllExternal={handleCloseAllExternal}
              onOpenFile={handleOpenFile}
              onRefresh={afterFsChange}
              outsideDropTarget={treeDropTarget}
              onMove={handleMove}
              onMoveTo={handleMoveTo}
              onCreate={handleTreeCreate}
              onRename={renameTo}
              sortKey={settings.treeSort}
              showHidden={settings.treeShowHidden}
              onTreeSettings={handleTreeSettings}
              onDelete={handleDelete}
              onReveal={handleReveal}
              onOpenTerminal={handleOpenTerminal}
              onError={showError}
              onToast={showToast}
            />
          )}
          {/* GitPanel 始终挂载（只在切到 git 视图时显示）：切侧栏不重新加载、不丢提交草稿，
              也避免 status 回来后 meta 行把提交框顶得跳一下。 */}
          {selected && (
            <div className="sidebar-pane" style={{ display: view === "git" ? undefined : "none" }}>
              <GitPanel
                project={gitProject}
                repos={repos}
                activeRepo={activeRepo?.root ?? ""}
                onSwitchRepo={switchRepo}
                onToast={showToast}
                onGitChanged={handleGitChanged}
                onStatusLoaded={handleStatusLoaded}
                onOpenDiff={handleOpenDiff}
                onOpenCommitFile={handleOpenCommitDiff}
                fileActions={gitFileActions}
                refreshSignal={gitPanelRefresh}
                worktreeSignal={worktreeRefresh}
                commitDrafts={commitDrafts.current}
                ask={ask}
              />
            </div>
          )}
        </Sidebar>
        <div className={`main-col ${panelMaximized && !panelCollapsed ? "panel-max" : ""}`}>
          <div className="main-area">
            {showOverview && (
              <ProjectOverview
                key={inspectedProject?.path}
                project={inspectedProject}
                isActive={inspectedProject?.id === activeProjectId}
                onEnter={openProject}
                onAdd={handleAdd}
                onClone={handleClone}
                cloning={cloning}
                onToast={showToast}
                onGitChanged={handleGitChanged}
                ask={ask}
              />
            )}
            {(!showOverview || (visitedEditor.current && tabs.length > 0)) && (
              <Suspense fallback={showOverview ? null : <div className="editor-empty">{tr("ed.loading")}</div>}>
                <EditorArea
                  tabs={tabs}
                  activeTabId={activeTabId}
                  hidden={showOverview}
                  externalModified={activeTab?.kind === "file" && !activeTab.remote && activeTab.externalModified}
                  onKeepExternal={keepExternalNoop}
                  theme={effectiveTheme}
                  fontSize={settings.fontSize}
                  tabSize={settings.tabSize}
                  minimap={settings.minimap}
                  wordWrap={settings.wordWrap}
                  onSelectTab={handleSelectEditorTab}
                  onCloseTab={handleCloseTab}
                  onCloseTabs={handleCloseTabs}
                  onDirty={handleDirty}
                  onSave={handleSave}
                  onSaveDiff={handleSaveDiff}
                  onDiffDirtyChange={handleDiffDirtyChange}
                  liveContents={liveContentsRef.current}
                  onReloadExternal={handleReloadExternal}
                  onCursor={handleCursor}
                  projectRoot={selected?.path ?? null}
                  revealRequest={revealRequest}
                  onOpenFileAt={handleOpenFileAtLine}
                  onToast={showToast}
                  onOpenPath={handleOpenPathInline}
                />
              </Suspense>
            )}
          </div>
          <span
            className={`panel-resizer ${panelCollapsed ? "collapsed" : ""}`}
            data-resize="y"
            onMouseDown={startPanelResize}
            data-dragging={panelResizing || undefined}
          />
          <div
            ref={panelWrapRef}
            className={`bottom-panel ${panelCollapsed ? "collapsed" : ""} ${panelResizing ? "dragging" : ""}`}
            style={{ height: settings.panelHeight }}
          >
            <div className="panel-bar">
              <div className="panel-tabs">
                <button
                  className={`panel-tab ${panelTab === "terminal" ? "active" : ""}`}
                  onClick={() => {
                    setPanelTab("terminal");
                    setPanelCollapsed(false);
                  }}
                >
                  {tr("panel.terminal")}
                </button>
                <button
                  className={`panel-tab ${panelTab === "log" ? "active" : ""}`}
                  onClick={() => {
                    setPanelTab("log");
                    setPanelCollapsed(false);
                  }}
                >
                  {tr("panel.log")}
                </button>
                <button
                  className={`panel-tab ${panelTab === "search" ? "active" : ""}`}
                  title={tr("panel.search")}
                  onClick={() => {
                    setPanelTab("search");
                    setPanelCollapsed(false);
                    setSearchFocusSignal((s) => s + 1);
                  }}
                >
                  {tr("panel.search")}
                </button>
              </div>
              <div className="panel-actions">
                {panelTab === "terminal" && termTb && (
                  <>
                    <button
                      className="panel-icon-btn"
                      title={tr("term.new")}
                      onClick={() => termTb.newTerminal()}
                    >
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                        <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                      </svg>
                    </button>
                    <button
                      className="panel-icon-btn"
                      title={tr("term.new")}
                      onClick={() => setTermMenu((m) => (m === "new" ? null : "new"))}
                    >
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                        <path d="M4 6.5 8 10.5 12 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                    <button
                      className="panel-icon-btn"
                      title={tr("term.layout")}
                      onClick={() => setTermMenu((m) => (m === "layout" ? null : "layout"))}
                    >
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                        <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
                        <path d="M8 2.75v10.5M1.75 8h12.5" stroke="currentColor" strokeWidth="1.1" />
                      </svg>
                    </button>
                    <button
                      className="panel-icon-btn"
                      title={tr("term.kill")}
                      disabled={termTb.activeId == null}
                      onClick={() => termTb.killActive()}
                    >
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                        <path d="M2.5 4h11M6.5 4V2.9c0-.5.4-.9.9-.9h1.2c.5 0 .9.4.9.9V4M4 4l.6 8.6c0 .8.7 1.4 1.5 1.4h3.8c.8 0 1.5-.6 1.5-1.4L12 4M6.7 6.8v4.4M9.3 6.8v4.4" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </button>
                    <button
                      className="panel-icon-btn"
                      title={tr("term.more")}
                      onClick={() => setTermMenu((m) => (m === "more" ? null : "more"))}
                    >
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                        <circle cx="3.5" cy="8" r="1.3" />
                        <circle cx="8" cy="8" r="1.3" />
                        <circle cx="12.5" cy="8" r="1.3" />
                      </svg>
                    </button>
                  </>
                )}
                <button
                  className="panel-icon-btn"
                  title={panelMaximized ? tr("panel.restore") : tr("panel.maximize")}
                  onClick={() => setPanelMaximized((m) => !m)}
                >
                  {panelMaximized ? (
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
                      <path d="M13.5 2.5V6.5L9.5 2.5Z" />
                      <path d="M2.5 13.5V9.5L6.5 13.5Z" />
                    </svg>
                  ) : (
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
                      <path d="M2.5 2.5H6.5L2.5 6.5Z" />
                      <path d="M13.5 13.5H9.5L13.5 9.5Z" />
                    </svg>
                  )}
                </button>
                <button
                  className="panel-icon-btn"
                  title={tr("panel.close")}
                  onClick={() => setPanelCollapsed(true)}
                >
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                    <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
              {termMenu && termTb && (
                <>
                  <div className="status-mask" onClick={() => setTermMenu(null)} />
                  {termMenu === "new" ? (
                    <div className="gv-menu panel-menu">
                      <button
                        className="gv-menu-item"
                        onClick={() => {
                          setTermMenu(null);
                          termTb.newTerminal();
                        }}
                      >
                        {tr("term.new")}
                      </button>
                      <button
                        className="gv-menu-item"
                        onClick={() => {
                          setTermMenu(null);
                          void pickTerminalDir();
                        }}
                      >
                        {tr("term.newInDir")}
                      </button>
                    </div>
                  ) : termMenu === "layout" ? (
                    <div className="gv-menu panel-menu">
                      <button
                        className="gv-menu-item"
                        disabled={termTb.activeId == null}
                        onClick={() => {
                          setTermMenu(null);
                          void termTb.split("col");
                        }}
                      >
                        {tr("term.splitRight")}
                      </button>
                      <button
                        className="gv-menu-item"
                        disabled={termTb.activeId == null}
                        onClick={() => {
                          setTermMenu(null);
                          void termTb.split("row");
                        }}
                      >
                        {tr("term.splitDown")}
                      </button>
                      <div className="gv-menu-sep" />
                      <button
                        className="gv-menu-item"
                        disabled={termTb.paneCount <= 1}
                        onClick={() => {
                          setTermMenu(null);
                          termTb.applyPreset("single");
                        }}
                      >
                        {tr("term.layoutSingle")}
                      </button>
                      <button
                        className="gv-menu-item"
                        onClick={() => {
                          setTermMenu(null);
                          termTb.applyPreset("twoCol");
                        }}
                      >
                        {tr("term.layoutTwoCol")}
                      </button>
                      <button
                        className="gv-menu-item"
                        onClick={() => {
                          setTermMenu(null);
                          termTb.applyPreset("twoRow");
                        }}
                      >
                        {tr("term.layoutTwoRow")}
                      </button>
                      <button
                        className="gv-menu-item"
                        onClick={() => {
                          setTermMenu(null);
                          termTb.applyPreset("grid");
                        }}
                      >
                        {tr("term.layoutGrid")}
                      </button>
                    </div>
                  ) : (
                    <div className="gv-menu panel-menu">
                      <button
                        className="gv-menu-item"
                        disabled={termTb.sessions.length === 0}
                        onClick={() => {
                          setTermMenu(null);
                          termTb.killAll();
                        }}
                      >
                        {tr("term.killAll")}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="panel-body">
              <div className={`panel-view ${panelTab === "terminal" ? "" : "hidden"}`}>
                {terminalMounted && (
                  <Suspense fallback={null}>
                    <TerminalPane
                      defaultDir={selected?.path ?? null}
                      openSignal={terminalSignal}
                      openSshSignal={sshSignal}
                      onHostCwd={handleTerminalCwd}
                      onHostCdArg={handleHostCdArg}
                      getSshPassword={handleGetSshPassword}
                      onSshAuthFailed={handleSshAuthFailed}
                      visible={panelTab === "terminal" && !panelCollapsed}
                      onToolbar={handleTermToolbar}
                      onLastSessionClosed={handleLastSessionClosed}
                    />
                  </Suspense>
                )}
              </div>
              <div className={`panel-view ${panelTab === "log" ? "" : "hidden"}`}>
                <LogView active={panelTab === "log" && !panelCollapsed} ask={ask} />
              </div>
              <div className={`panel-view ${panelTab === "search" ? "" : "hidden"}`}>
                <SearchPane
                  projectPath={selected?.path ?? null}
                  focusSignal={searchFocusSignal}
                  onOpenFile={handleOpenFileAtLine}
                  onToast={showToast}
                />
              </div>
            </div>
          </div>
        </div>
        {remotePaneShown && (
          <RemoteFilesPane
            host={remoteHost}
            width={remotePaneWidthNow}
            sidebarWidth={sidebarWidthNow}
            onWidthChange={(width) => updateSettings({ remotePaneWidth: width })}
            onManageHosts={() => navigateTo("hosts")}
            onHide={() => setRemotePaneOpen(false)}
            refreshSignal={remoteRefreshSignal}
            onOpenRemote={handleOpenRemoteFile}
            onDownload={handleDownloadRemote}
            onUpload={handleUploadRemote}
            onNewFile={handleNewRemoteFile}
            onNewFolder={handleNewRemoteFolder}
            onRename={handleRenameRemote}
            onDelete={handleDeleteRemote}
            onSendCd={handleSendCwd}
            onSyncFromTerminal={handleSyncFromTerminal}
            syncRequest={remoteSyncRequest}
            onHomeKnown={handleHostHome}
            onRootPathChange={handleRemoteRootChange}
            transferPane={remoteHost &&
              <RemoteTransferDock
                items={remoteTransfers}
                height={remoteTransferHeightNow}
                onHeightChange={(height) => updateSettings({ remoteTransferHeight: height })}
                onCancel={handleCancelTransfer}
                onRetry={handleRetryTransfer}
                onClearFinished={handleClearFinishedTransfers}
              />
            }
          />
        )}
      </div>
      <StatusBar
        key={gitProject?.path}
        project={gitProject}
        language={activeTab && activeTab.kind === "file" ? langForPath(activeTab.path) : null}
        lspRoot={selected?.path ?? null}
        indent={`${settings.tabSize}`}
        onToast={showToast}
        onGitChanged={handleBranchSwitched}
      />
      {hostForm && (
        <HostModal
          host={hostForm.host}
          groups={groupKeys}
          group={hostForm.group}
          copy={hostForm.copy}
          onClose={() => setHostForm(null)}
          onSave={async (input) => {
            const saved = await sshHostSave(input);
            await refreshHosts();
            showToast(tr(hostForm.host ? "hosts.saved" : "hosts.added", { label: saved.label }), "success");
          }}
        />
      )}
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onClose={closeSettings}
        onChange={updateSettings}
      />
      <QuickInput config={askCfg} onResolve={resolveAsk} />
      <CommandPalette open={commandOpen} commands={commands} onClose={() => setCommandOpen(false)} />
      {dropActive && (
        <div className="drop-overlay">
          <div className="drop-overlay-inner">
            <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />
            </svg>
            <div className="drop-overlay-title">
              {dropTarget ? tr("drop.uploadTitle", { path: dropTarget.path }) : tr(dropEditor ? "drop.title" : "drop.hint")}
            </div>
            <div className="drop-overlay-sub">
              {dropTarget ? tr("drop.uploadSub") : tr(dropEditor ? "drop.sub" : "drop.targets")}
            </div>
          </div>
        </div>
      )}
      <Toast key={toast?.id ?? 0} toast={toast} onClose={dismissToast} />
    </div>
    </LangProvider>
  );
}
