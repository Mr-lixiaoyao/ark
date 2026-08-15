import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { listen } from "@tauri-apps/api/event";
import {
  addProject,
  checkRemotesNow,
  createDir,
  createFile,
  deletePath,
  getGitInfo,
  getSetting,
  gitFileAtHead,
  listProjects,
  logAdd,
  readFile,
  removeProject,
  renamePath,
  setSetting,
  touchProject,
  watchProject,
  writeFile,
  type ProjectInfo,
  type TreeNode,
} from "./api";
import { Sidebar, type View } from "./components/Sidebar";
import { ProjectList } from "./components/ProjectList";
import { ProjectOverview } from "./components/ProjectOverview";
import { FileTree } from "./components/FileTree";
import { EditorArea, type Tab } from "./components/EditorArea";
import { GitPanel } from "./components/GitPanel";
import { LogView } from "./components/LogView";
import { SettingsModal, DEFAULT_SETTINGS, type AppSettings } from "./components/SettingsModal";
import { StatusBar } from "./components/StatusBar";
import { TerminalPane, baseName, type TermToolbar } from "./components/TerminalPane";
import { TitleBar } from "./components/TitleBar";
import { QuickInput, type AskConfig, type AskFn } from "./components/QuickInput";
import { LangProvider, t } from "./i18n";
import { joinPath } from "./path";

/** AppSettings 字段 → settings 表键名与序列化 */
const SETTING_KEYS: { [K in keyof AppSettings]: { key: string; ser: (v: AppSettings[K]) => string } } = {
  theme: { key: "theme", ser: (v) => String(v) },
  language: { key: "language", ser: (v) => String(v) },
  pollInterval: { key: "poll_interval_secs", ser: (v) => String(v) },
  badgeInterval: { key: "badge_interval_secs", ser: (v) => String(v) },
  fontSize: { key: "editor_font_size", ser: (v) => String(v) },
  tabSize: { key: "editor_tab_size", ser: (v) => String(v) },
  minimap: { key: "editor_minimap", ser: (v) => (v ? "1" : "0") },
  wordWrap: { key: "editor_word_wrap", ser: (v) => (v ? "1" : "0") },
  sidebarCollapsed: { key: "sidebar_collapsed", ser: (v) => (v ? "1" : "0") },
  aiBaseUrl: { key: "ai_base_url", ser: (v) => v },
  aiApiKey: { key: "ai_api_key", ser: (v) => v },
  aiModel: { key: "ai_model", ser: (v) => v },
};

export default function App() {
  const [view, setView] = useState<View>("projects");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [projects, setProjects] = useState<ProjectInfo[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // 文件树刷新信号：watcher 事件 / git 操作 / 文件增删改后自增，FileTree 收到后重载
  const [treeVersion, setTreeVersion] = useState(0);
  const bumpTree = useCallback(() => setTreeVersion((v) => v + 1), []);
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [externalModified, setExternalModified] = useState(false);
  const [updates, setUpdates] = useState<Record<number, number>>({});
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [effectiveTheme, setEffectiveTheme] = useState<"light" | "dark">("light");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<"terminal" | "log">("terminal");
  const [panelCollapsed, setPanelCollapsed] = useState(true);
  const [panelMaximized, setPanelMaximized] = useState(false);
  const [terminalSignal, setTerminalSignal] = useState<{ dir: string; n: number } | null>(null);
  const [termTb, setTermTb] = useState<TermToolbar | null>(null);
  const [termMenu, setTermMenu] = useState<"new" | "more" | null>(null);
  const [navCan, setNavCan] = useState({ back: false, fwd: false });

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
  const resolveAsk = (v: string[] | null) => {
    askResolve.current?.(v);
    askResolve.current = null;
    setAskCfg(null);
  };

  const selected = projects.find((p) => p.id === selectedId) ?? null;
  const activeTab = tabs.find((t) => t.tabId === activeTabId) ?? null;

  // 当前语言的翻译函数（App 自身的 toast/确认框）
  const tr = (key: string, vars?: Record<string, string | number>) => t(settings.language, key, vars);

  // 事件回调里取最新值
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;
  const projectsRef = useRef(projects);
  projectsRef.current = projects;
  const termTbRef = useRef<TermToolbar | null>(null);

  const errSeq = useRef(0);
  const treeTimer = useRef(0);
  const showError = useCallback((msg: string) => {
    void logAdd("error", "ui", msg);
    const id = ++errSeq.current;
    setError(msg);
    setTimeout(() => {
      if (errSeq.current === id) setError(null);
    }, 5000);
  }, []);

  const refreshProjects = useCallback(async () => {
    try {
      setListLoading(true);
      setProjects(await listProjects());
    } catch (e) {
      showError(String(e));
    } finally {
      setListLoading(false);
    }
  }, [showError]);

  const refreshBadge = useCallback(
    async (path: string) => {
      try {
        const info = await getGitInfo(path);
        setProjects((prev) => prev.map((p) => (p.path === path ? { ...p, ...info } : p)));
      } catch {
        // 徽标刷新失败静默
      }
    },
    [],
  );

  // ===== 顶部标题栏：视图导航历史（前进/后退） =====
  type NavEntry = { view: View; projectId: number | null };
  const navHist = useRef<NavEntry[]>([{ view: "projects", projectId: null }]);
  const navIdx = useRef(0);

  /// 记录一次导航（连续相同条目去重；新条目截断前进栈）
  const pushNav = useCallback((e: NavEntry) => {
    const cur = navHist.current[navIdx.current];
    if (cur && cur.view === e.view && cur.projectId === e.projectId) return;
    navHist.current.splice(navIdx.current + 1);
    navHist.current.push(e);
    navIdx.current = navHist.current.length - 1;
    setNavCan({ back: true, fwd: false });
  }, []);

  /// 应用历史条目：切换视图，进入文件浏览时按需重载文件树
  const applyNav = useCallback(
    (e: NavEntry) => {
      setSelectedId(e.projectId);
      setView(e.view);
      if (e.view === "explorer") {
        const proj = projectsRef.current.find((p) => p.id === e.projectId);
        if (proj) {
          bumpTree();
          void refreshBadge(proj.path);
          void watchProject(proj.path);
        }
      }
    },
    [bumpTree, refreshBadge],
  );

  const navBack = () => {
    if (navIdx.current <= 0) return;
    navIdx.current -= 1;
    applyNav(navHist.current[navIdx.current]);
    setNavCan({ back: navIdx.current > 0, fwd: true });
  };

  const navFwd = () => {
    if (navIdx.current >= navHist.current.length - 1) return;
    navIdx.current += 1;
    applyNav(navHist.current[navIdx.current]);
    setNavCan({ back: true, fwd: navIdx.current < navHist.current.length - 1 });
  };

  /// 终端工具条状态同步（TerminalPane → 面板栏）
  const handleTermToolbar = useCallback((tb: TermToolbar) => {
    termTbRef.current = tb;
    setTermTb(tb);
  }, []);

  /// ＋⌄ 菜单：选择目录新建终端
  const pickTerminalDir = async () => {
    try {
      const dir = await open({ directory: true, multiple: false, title: tr("term.newInDir") });
      if (dir) termTbRef.current?.newTerminalInDir(dir);
    } catch {
      /* 用户取消 */
    }
  };

  /// 单击项目：仅选中（总览 + 底部 Git 面板跟随切换），不进入项目
  const selectProject = useCallback(async (p: ProjectInfo) => {
    setSelectedId(p.id);
    setSidebarOpen(true);
    pushNav({ view: "projects", projectId: p.id });
  }, [pushNav]);

  /// 双击项目：进入项目详情（文件树 + 编辑器），启动文件监听
  const openProject = useCallback(
    async (p: ProjectInfo) => {
      setSelectedId(p.id);
      void touchProject(p.id);
      setView("explorer");
      setSidebarOpen(true);
      bumpTree();
      void refreshBadge(p.path);
      void watchProject(p.path);
      pushNav({ view: "explorer", projectId: p.id });
    },
    [bumpTree, refreshBadge, pushNav],
  );

  /// 侧栏导航：切换视图（侧栏折叠时自动展开）
  const handleViewChange = (v: View) => {
    setView(v);
    setSidebarOpen(true);
    pushNav({ view: v, projectId: selectedRef.current?.id ?? null });
  };

  /// 更新设置：合并状态 + 逐项持久化到 settings 表
  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
    for (const k of Object.keys(patch) as (keyof AppSettings)[]) {
      const meta = SETTING_KEYS[k];
      void setSetting(meta.key, meta.ser(patch[k] as never));
    }
  }, []);

  /// 折叠/展开侧栏（状态即设置，随用随存）
  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => {
      void setSetting("sidebar_collapsed", open ? "1" : "0");
      return !open;
    });
  }, []);

  // 全局快捷键：⌘B 侧栏 / ⌘J 终端 / ⌘, 设置 / ⌘⇧E 文件 / ⌘⇧G 变更
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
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
        if (selectedRef.current) setView("explorer");
      } else if (e.shiftKey && k === "g") {
        e.preventDefault();
        if (selectedRef.current) setView("git");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);

  // 文件树操作：完成后刷新树 + git 徽标
  const afterFsChange = useCallback(async () => {
    const proj = selectedRef.current;
    if (!proj) return;
    bumpTree();
    void refreshBadge(proj.path);
  }, [bumpTree, refreshBadge]);

  const handleNewFile = async (dirPath: string) => {
    const vals = await ask({ title: tr("tree.newFileName"), fields: [{ initial: "untitled" }] });
    const name = vals?.[0]?.trim();
    if (!name) return;
    try {
      await createFile(dirPath, name);
      showError(tr("tree.created", { name }));
      await afterFsChange();
    } catch (e) {
      showError(String(e));
    }
  };

  const handleNewDir = async (dirPath: string) => {
    const vals = await ask({ title: tr("tree.newFolderName"), fields: [{ initial: "new-folder" }] });
    const name = vals?.[0]?.trim();
    if (!name) return;
    try {
      await createDir(dirPath, name);
      showError(tr("tree.created", { name }));
      await afterFsChange();
    } catch (e) {
      showError(String(e));
    }
  };

  const handleRename = async (node: TreeNode) => {
    const vals = await ask({ title: tr("tree.renameTo"), fields: [{ initial: node.name }] });
    const name = vals?.[0]?.trim();
    if (!name || name === node.name) return;
    try {
      await renamePath(node.path, name);
      showError(tr("tree.renamed", { name }));
      // 关闭指向旧路径的标签（内容已失效）
      const remaining = tabsRef.current.filter((t) => t.path !== node.path);
      setTabs(remaining);
      if (!remaining.some((t) => t.tabId === activeTabIdRef.current)) {
        setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].tabId : null);
      }
      await afterFsChange();
    } catch (e) {
      showError(String(e));
    }
  };

  const handleDelete = async (node: TreeNode) => {
    const isDir = node.kind === "dir";
    if (!(await askConfirm(tr("tree.deleteConfirm", { kind: tr(isDir ? "tree.dir" : "tree.file"), name: node.name })))) return;
    try {
      await deletePath(node.path);
      showError(tr("tree.deleted", { name: node.name }));
      const remaining = tabsRef.current.filter((t) => t.path !== node.path);
      setTabs(remaining);
      if (!remaining.some((t) => t.tabId === activeTabIdRef.current)) {
        setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].tabId : null);
      }
      await afterFsChange();
    } catch (e) {
      showError(String(e));
    }
  };

  // 启动：加载项目列表与全部设置，停留在项目总览（首页）
  useEffect(() => {
    void (async () => {
      try {
        const [list, theme, lang, poll, badge, fontSize, tabSize, minimap, wordWrap, collapsed, aiBaseUrl, aiApiKey, aiModel] =
          await Promise.all([
            listProjects(),
            getSetting("theme"),
            getSetting("language"),
            getSetting("poll_interval_secs"),
            getSetting("badge_interval_secs"),
            getSetting("editor_font_size"),
            getSetting("editor_tab_size"),
            getSetting("editor_minimap"),
            getSetting("editor_word_wrap"),
            getSetting("sidebar_collapsed"),
            getSetting("ai_base_url"),
            getSetting("ai_api_key"),
            getSetting("ai_model"),
          ]);
        setProjects(list);
        const next: AppSettings = { ...DEFAULT_SETTINGS };
        if (theme === "light" || theme === "dark" || theme === "system") next.theme = theme;
        if (lang === "zh" || lang === "en") next.language = lang;
        const secs = Number(poll);
        if (Number.isFinite(secs) && secs > 0) next.pollInterval = secs;
        const badgeSecs = Number(badge);
        if (Number.isFinite(badgeSecs) && badgeSecs >= 0) next.badgeInterval = badgeSecs;
        const fs = Number(fontSize);
        if (Number.isFinite(fs) && fs >= 10 && fs <= 24) next.fontSize = fs;
        const ts = Number(tabSize);
        if (Number.isFinite(ts) && ts >= 1 && ts <= 8) next.tabSize = ts;
        if (minimap !== null) next.minimap = minimap === "1";
        if (wordWrap !== null) next.wordWrap = wordWrap === "1";
        if (collapsed !== null) next.sidebarCollapsed = collapsed === "1";
        if (typeof aiBaseUrl === "string" && aiBaseUrl.trim()) next.aiBaseUrl = aiBaseUrl;
        if (typeof aiApiKey === "string") next.aiApiKey = aiApiKey;
        if (typeof aiModel === "string" && aiModel.trim()) next.aiModel = aiModel;
        setSettings(next);
        setSidebarOpen(!next.sidebarCollapsed);
        if (list.length > 0) {
          setSelectedId(list[0].id);
        }
      } catch (e) {
        showError(String(e));
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 主题应用：system 跟随系统偏好；写入 <html data-theme> 驱动 CSS 变量
  useEffect(() => {
    const theme = settings.theme;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const eff = theme === "system" ? (media.matches ? "dark" : "light") : theme;
      setEffectiveTheme(eff);
      document.documentElement.dataset.theme = eff;
    };
    document.body.dataset.platform = /Macintosh|Mac OS X|macOS/i.test(navigator.userAgent) ? "macos" : "other";
    apply();
    if (theme === "system") {
      media.addEventListener("change", apply);
      return () => media.removeEventListener("change", apply);
    }
  }, [settings.theme]);

  // 徽标自动刷新：按设置间隔重查选中项目的 git 状态（0 = 关闭）
  useEffect(() => {
    if (!selected) return;
    const secs = settings.badgeInterval;
    if (secs <= 0) return;
    const t = setInterval(() => void refreshBadge(selected.path), secs * 1000);
    return () => clearInterval(t);
  }, [selected, refreshBadge, settings.badgeInterval]);

  // 文件变化事件：刷新文件树（节流）+ 外部修改检测
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<string[]>("fs://changed", (event) => {
      const paths = event.payload;
      // 文件树刷新（500ms 节流）
      if (selectedRef.current) {
        if (treeTimer.current === 0) {
          treeTimer.current = window.setTimeout(() => {
            treeTimer.current = 0;
            bumpTree();
          }, 500);
        }
      }
      // 当前打开文件被外部修改（diff tab 使用快照，跳过）
      const activeTabRef = tabsRef.current.find((t) => t.tabId === activeTabIdRef.current);
      if (activeTabRef?.kind === "file" && paths.includes(activeTabRef.path)) {
        void (async () => {
          try {
            const fc = await readFile(activeTabRef.path);
            const tab = tabsRef.current.find((t) => t.tabId === activeTabRef.tabId);
            if (!tab || tab.kind !== "file" || fc.binary || fc.content === tab.content) return;
            if (tab.dirty) {
              setExternalModified(true);
            } else {
              setTabs((prev) => prev.map((t) => (t.tabId === tab.tabId ? { ...t, content: fc.content } : t)));
            }
          } catch {
            /* 文件可能已被删除 */
          }
        })();
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
      if (treeTimer.current) window.clearTimeout(treeTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 远程更新事件：更新项目卡片橙色圆点
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<{ project_id: number; behind: number }>("remote://updates", (event) => {
      setUpdates((prev) => ({ ...prev, [event.payload.project_id]: event.payload.behind }));
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  const handleAdd = async () => {
    try {
      const dir = await open({ directory: true, multiple: false, title: tr("proj.chooseTitle") });
      if (!dir) return;
      await addProject(dir);
      await refreshProjects();
      const added = projects.find((p) => p.path === dir);
      if (added) {
        setSelectedId(added.id);
        setView("projects");
      }
    } catch (e) {
      showError(String(e));
    }
  };

  const handleRemove = async (p: ProjectInfo) => {
    if (!(await askConfirm(tr("proj.removeConfirm", { name: p.name })))) return;
    try {
      await removeProject(p.id);
      await refreshProjects();
      if (selectedId === p.id) {
        const first = projects.filter((x) => x.id !== p.id)[0];
        setSelectedId(first?.id ?? null);
      }
    } catch (e) {
      showError(String(e));
    }
  };

  const handleOpenFile = async (node: TreeNode) => {
    if (node.kind !== "file") return;
    const existing = tabsRef.current.find((t) => t.kind === "file" && t.path === node.path);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    const tabId = node.path;
    setTabs((prev) => [
      ...prev,
      { kind: "file", tabId, name: node.name, path: node.path, content: null, binary: false, dirty: false },
    ]);
    setActiveTabId(tabId);
    setFileLoading(true);
    try {
      const fc = await readFile(node.path);
      setTabs((prev) =>
        prev.map((t) => (t.tabId === tabId ? { ...t, content: fc.content, binary: fc.binary } : t)),
      );
    } catch (e) {
      setTabs((prev) => prev.filter((t) => t.tabId !== tabId));
      showError(String(e));
    } finally {
      setFileLoading(false);
    }
  };

  const handleCloseTab = async (tabId: string) => {
    const tab = tabsRef.current.find((t) => t.tabId === tabId);
    if (tab?.dirty && !(await askConfirm(tr("ed.closeConfirm", { name: tab.name })))) return;
    const remaining = tabsRef.current.filter((t) => t.tabId !== tabId);
    setTabs(remaining);
    if (activeTabId === tabId) {
      setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].tabId : null);
    }
  };

  const handleEdit = (tabId: string, content: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.tabId === tabId && t.kind === "file" ? { ...t, content, dirty: true } : t)),
    );
    setExternalModified(false);
  };

  /// 点击 Git 面板变更文件：在主编辑区打开 diff tab（左侧 HEAD 只读，右侧工作区可编辑）
  const handleOpenDiff = async (file: string) => {
    const proj = selectedRef.current;
    if (!proj) return;
    const existing = tabsRef.current.find((t) => t.kind === "diff" && t.path === file);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    try {
      const [head, current] = await Promise.all([
        gitFileAtHead(proj.path, file),
        readFile(joinPath(proj.path, file)),
      ]);
      if (current.binary) {
        showError(tr("ed.binaryDiff"));
        return;
      }
      const name = file.split("/").pop() ?? file;
      const tabId = `${file}@@diff`;
      setTabs((prev) => [
        ...prev.filter((t) => !(t.kind === "diff" && t.path === file)),
        { kind: "diff", tabId, name, path: file, head: head ?? "", worktree: current.content, dirty: false },
      ]);
      setActiveTabId(tabId);
    } catch (e) {
      showError(String(e));
    }
  };

  const handleSave = async () => {
    if (!activeTab || !activeTab.dirty || activeTab.kind !== "file") return;
    try {
      await writeFile(activeTab.path, activeTab.content ?? "");
      setTabs((prev) => prev.map((t) => (t.tabId === activeTab.tabId ? { ...t, dirty: false } : t)));
      setExternalModified(false);
      showError(tr("ed.saved", { name: activeTab.name }));
      if (selectedRef.current) void refreshBadge(selectedRef.current.path);
    } catch (e) {
      showError(String(e));
    }
  };

  /// diff tab 保存：内容来自编辑器实例，写回文件后关闭 tab
  const handleSaveDiff = async (tabId: string, content: string) => {
    const tab = tabsRef.current.find((t) => t.tabId === tabId && t.kind === "diff");
    if (!tab || !tab.dirty) return;
    try {
      await writeFile(tab.path, content);
      const remaining = tabsRef.current.filter((t) => t.tabId !== tabId);
      setTabs(remaining);
      if (activeTabIdRef.current === tabId) {
        setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].tabId : null);
      }
      showError(tr("ed.saved", { name: tab.name }));
      if (selectedRef.current) {
        void refreshBadge(selectedRef.current.path);
        void handleGitChanged();
      }
    } catch (e) {
      showError(String(e));
    }
  };

  /// diff tab 编辑：同步 dirty 状态（内容非受控，保存时从编辑器读取）
  const handleDiffDirtyChange = (tabId: string, dirty: boolean) => {
    setTabs((prev) =>
      prev.map((t) => (t.tabId === tabId && t.kind === "diff" ? { ...t, dirty } : t)),
    );
  };

  const handleReloadExternal = async () => {
    if (!activeTab || activeTab.kind !== "file") return;
    try {
      const fc = await readFile(activeTab.path);
      setTabs((prev) =>
        prev.map((t) => (t.tabId === activeTab.tabId ? { ...t, content: fc.content, dirty: false } : t)),
      );
      setExternalModified(false);
    } catch (e) {
      showError(String(e));
    }
  };

  const handleCheckRemotes = async () => {
    try {
      const result = await checkRemotesNow();
      const map: Record<number, number> = {};
      for (const u of result) map[u.project_id] = u.behind;
      setUpdates(map);
      showError(
        result.length === 0
          ? tr("common.allSynced")
          : tr("common.remoteUpdates", {
              n: result.length,
              list: result.map((u) => `${u.name} ↓${u.behind}`).join(", "),
            }),
      );
    } catch (e) {
      showError(String(e));
    }
  };

  const handleGitChanged = useCallback(() => {
    const proj = selectedRef.current;
    if (!proj) return;
    void refreshBadge(proj.path);
    bumpTree();
  }, [refreshBadge, bumpTree]);

  /// 右键"在终端中打开"：发信号让底部终端新开一个会话
  const handleOpenTerminal = (dirPath: string) => {
    setPanelCollapsed(false);
    setPanelTab("terminal");
    setTerminalSignal((prev) => ({ dir: dirPath, n: (prev?.n ?? 0) + 1 }));
  };

  return (
    <LangProvider lang={settings.language}>
    <div className="app">
      <TitleBar
        projectPath={selected?.path ?? null}
        canBack={navCan.back}
        canFwd={navCan.fwd}
        onBack={navBack}
        onFwd={navFwd}
        onOpenFile={(n) => void handleOpenFile(n)}
        panelOpen={!panelCollapsed}
        onTogglePanel={() => setPanelCollapsed((c) => !c)}
      />
      <div className="main-row">
        <Sidebar
          view={view}
          hasProject={selected !== null}
          collapsed={!sidebarOpen}
          onViewChange={handleViewChange}
          onToggleCollapse={toggleSidebar}
          onOpenSettings={() => setSettingsOpen(true)}
          onCheckRemotes={() => void handleCheckRemotes()}
        >
          {view === "projects" || !selected ? (
            <ProjectList
              projects={projects}
              selectedId={selectedId}
              busy={listLoading}
              updates={updates}
              onSelect={(p) => void selectProject(p)}
              onOpen={(p) => void openProject(p)}
              onAdd={() => void handleAdd()}
              onRemove={(p) => void handleRemove(p)}
            />
          ) : view === "git" ? (
            <GitPanel
              project={selected}
              onToast={showError}
              onGitChanged={handleGitChanged}
              onOpenDiff={(f) => void handleOpenDiff(f)}
              ask={ask}
            />
          ) : (
            <FileTree
              key={selected.id}
              refreshKey={treeVersion}
              projectName={selected.name}
              projectPath={selected.path}
              onOpenFile={(n) => void handleOpenFile(n)}
              onRefresh={() => void afterFsChange()}
              onNewFile={(d) => void handleNewFile(d)}
              onNewDir={(d) => void handleNewDir(d)}
              onRename={(n) => void handleRename(n)}
              onDelete={(n) => void handleDelete(n)}
              onReveal={(n) => void revealItemInDir(n.path)}
              onOpenTerminal={handleOpenTerminal}
              onError={showError}
            />
          )}
        </Sidebar>
        <div className={`main-col ${panelMaximized && !panelCollapsed ? "panel-max" : ""}`}>
          <div className="main-area">
            {view === "projects" || !selected ? (
              <ProjectOverview
                project={selected}
                onEnter={(p) => void openProject(p)}
                onAdd={() => void handleAdd()}
                onToast={showError}
                onGitChanged={handleGitChanged}
              />
            ) : (
              <EditorArea
                tabs={tabs}
                activeTabId={activeTabId}
                loading={fileLoading}
                externalModified={externalModified}
                theme={effectiveTheme}
                fontSize={settings.fontSize}
                tabSize={settings.tabSize}
                minimap={settings.minimap}
                wordWrap={settings.wordWrap}
                onSelectTab={setActiveTabId}
                onCloseTab={handleCloseTab}
                onEdit={handleEdit}
                onSave={() => void handleSave()}
                onSaveDiff={(p, c) => void handleSaveDiff(p, c)}
                onDiffDirtyChange={handleDiffDirtyChange}
                onReloadExternal={() => void handleReloadExternal()}
              />
            )}
          </div>
          <div className={`bottom-panel ${panelCollapsed ? "collapsed" : ""}`}>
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
                    {termTb.sessions.length > 0 && (
                      <div className="term-chips">
                        {termTb.sessions.map((s) => (
                          <span
                            key={s.id}
                            className={`term-chip ${s.id === termTb.activeId ? "active" : ""}`}
                            title={s.dir}
                            onClick={() => termTb.select(s.id)}
                          >
                            <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                              <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
                              <path d="M4.5 6 7 8.5 4.5 11M8 11h3.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            <span className="term-chip-name">{baseName(s.dir)}</span>
                            <span
                              className="term-chip-close"
                              title={tr("term.close")}
                              onClick={(e) => {
                                e.stopPropagation();
                                termTb.kill(s.id);
                              }}
                            >
                              ×
                            </span>
                          </span>
                        ))}
                      </div>
                    )}
                    <button
                      className="panel-icon-btn"
                      title={tr("term.split")}
                      disabled={termTb.activeId == null}
                      onClick={() => void termTb.split()}
                    >
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                        <rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
                        <path d="M8 2.75v10.5" stroke="currentColor" strokeWidth="1.1" />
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
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                      <path d="M4 9.5 8 5.5 12 9.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ) : (
                    <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                      <path d="M4 6.5 8 10.5 12 6.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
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
                      {termTb.sessions.length > 0 && <div className="gv-menu-sep" />}
                      {termTb.sessions.map((s) => (
                        <button
                          key={s.id}
                          className="gv-menu-item"
                          onClick={() => {
                            setTermMenu(null);
                            termTb.select(s.id);
                          }}
                        >
                          {s.id === termTb.activeId ? "✓ " : ""}
                          {baseName(s.dir)}
                        </button>
                      ))}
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
                <TerminalPane
                  defaultDir={selected?.path ?? null}
                  openSignal={terminalSignal}
                  visible={panelTab === "terminal" && !panelCollapsed}
                  onToolbar={handleTermToolbar}
                  onLastSessionClosed={() => setPanelCollapsed(true)}
                />
              </div>
              <div className={`panel-view ${panelTab === "log" ? "" : "hidden"}`}>
                <LogView active={panelTab === "log" && !panelCollapsed} ask={ask} />
              </div>
            </div>
          </div>
        </div>
      </div>
      <StatusBar
        project={selected}
        onToast={showError}
        onGitChanged={handleGitChanged}
      />
      <SettingsModal
        open={settingsOpen}
        settings={settings}
        onClose={() => setSettingsOpen(false)}
        onChange={updateSettings}
      />
      <QuickInput config={askCfg} onResolve={resolveAsk} />
      {error && <div className="toast">{error}</div>}
    </div>
    </LangProvider>
  );
}
