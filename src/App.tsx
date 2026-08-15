import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { listen } from "@tauri-apps/api/event";
import {
  addProject,
  appClose,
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
  secretDelete,
  secretGet,
  secretSet,
  setSetting,
  touchProject,
  uiReady,
  watchProject,
  writeFile,
  type ProjectInfo,
  type TreeNode,
} from "./api";
import { Sidebar, type View } from "./components/Sidebar";
import { ProjectList } from "./components/ProjectList";
import { ProjectOverview } from "./components/ProjectOverview";
import { FileTree } from "./components/FileTree";
import type { Tab } from "./components/EditorArea";
// 编辑器区（含 Monaco ~4MB）懒加载：项目总览/列表秒开，首次打开文件时才拉取
const EditorArea = lazy(() =>
  import("./components/EditorArea").then((m) => ({ default: m.EditorArea })),
);
import { GitPanel } from "./components/GitPanel";
import { LogView } from "./components/LogView";
import { SettingsModal, DEFAULT_SETTINGS, type AppSettings } from "./components/SettingsModal";
import { StatusBar } from "./components/StatusBar";
import { CheckIcon } from "./components/Chevron";
import { TerminalPane, baseName, type TermToolbar } from "./components/TerminalPane";
import { TitleBar } from "./components/TitleBar";
import { QuickInput, type AskConfig, type AskFn } from "./components/QuickInput";
import { LangProvider, t } from "./i18n";
import { joinPath } from "./path";

/** AppSettings 字段 → settings 表键名与序列化（aiApiKey 走 ~/.ark/config.json，不在此表） */
const SETTING_KEYS: Partial<{ [K in keyof AppSettings]: { key: string; ser: (v: AppSettings[K]) => string } }> = {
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
  const resolveAsk = useCallback((v: string[] | null) => {
    askResolve.current?.(v);
    askResolve.current = null;
    setAskCfg(null);
  }, []);

  const selected = projects.find((p) => p.id === selectedId) ?? null;

  // 当前语言的翻译函数（App 自身的 toast/确认框）；useCallback 稳定身份，供下游回调依赖
  const tr = useCallback(
    (key: string, vars?: Record<string, string | number>) => t(settings.language, key, vars),
    [settings.language],
  );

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

  const refreshBadge = useCallback(
    async (path: string) => {
      try {
        const info = await getGitInfo(path);
        setProjects((prev) =>
          prev.map((p) => {
            if (p.path !== path) return p;
            // 字段无变化时保留原对象身份：GitPanel/StatusBar 等 memo 子组件才能跳过重渲染
            if (p.is_git === info.is_git && p.branch === info.branch && p.dirty_count === info.dirty_count) {
              return p;
            }
            return { ...p, ...info };
          }),
        );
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

  const navBack = useCallback(() => {
    if (navIdx.current <= 0) return;
    navIdx.current -= 1;
    applyNav(navHist.current[navIdx.current]);
    setNavCan({ back: navIdx.current > 0, fwd: true });
  }, [applyNav]);

  const navFwd = useCallback(() => {
    if (navIdx.current >= navHist.current.length - 1) return;
    navIdx.current += 1;
    applyNav(navHist.current[navIdx.current]);
    setNavCan({ back: true, fwd: navIdx.current < navHist.current.length - 1 });
  }, [applyNav]);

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

  /// 侧栏导航 / ⌘⇧E / ⌘⇧G 统一入口：切换视图（侧栏折叠时自动展开），
  /// 进入文件浏览时同步启动文件监听与树刷新（与双击项目行为一致）
  const navigateTo = useCallback(
    (v: View) => {
      setView(v);
      setSidebarOpen(true);
      pushNav({ view: v, projectId: selectedRef.current?.id ?? null });
      if (v === "explorer") {
        const proj = selectedRef.current;
        if (proj) {
          bumpTree();
          void refreshBadge(proj.path);
          void watchProject(proj.path);
        }
      }
    },
    [bumpTree, refreshBadge, pushNav],
  );

  /// 侧栏导航：切换视图（侧栏折叠时自动展开）
  const handleViewChange = useCallback((v: View) => navigateTo(v), [navigateTo]);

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
        if (selectedRef.current) navigateTo("explorer");
      } else if (e.shiftKey && k === "g") {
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
  }, [toggleSidebar, navigateTo]);

  // 文件树操作：完成后刷新树 + git 徽标
  const afterFsChange = useCallback(async () => {
    const proj = selectedRef.current;
    if (!proj) return;
    bumpTree();
    void refreshBadge(proj.path);
  }, [bumpTree, refreshBadge]);

  const handleNewFile = useCallback(async (dirPath: string) => {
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
  }, [ask, tr, showError, afterFsChange]);

  const handleNewDir = useCallback(async (dirPath: string) => {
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
  }, [ask, tr, showError, afterFsChange]);

  const handleRename = useCallback(async (node: TreeNode) => {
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
  }, [ask, tr, showError, afterFsChange]);

  const handleDelete = useCallback(async (node: TreeNode) => {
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
  }, [askConfirm, tr, showError, afterFsChange]);

  // 启动：加载项目列表与全部设置，停留在项目总览（首页）
  useEffect(() => {
    void (async () => {
      try {
        const [list, theme, lang, poll, badge, fontSize, tabSize, minimap, wordWrap, collapsed, aiBaseUrl, aiModel] =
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
            getSetting("ai_model"),
          ]);
        // AI Key：优先 ~/.ark/config.json（后端首次运行会自动从旧版钥匙串迁移）；
        // 旧版本明文存在 DB 时迁移到文件
        let aiApiKey: string | null = null;
        let dbKey: string | null = null;
        try {
          aiApiKey = await secretGet("ai_api_key");
        } catch {
          aiApiKey = null;
        }
        try {
          dbKey = await getSetting("ai_api_key");
        } catch {
          dbKey = null;
        }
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
    let reloadSeq = 0; // 外部修改检测序号：事件连发时只认最后一次 readFile 的结果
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
        const seq = ++reloadSeq;
        void (async () => {
          try {
            const fc = await readFile(activeTabRef.path);
            if (seq !== reloadSeq) return; // 过期响应：期间又有新事件，交给最新一次处理
            if (fc.binary) return;
            // 判断全部放进 updater：readFile 期间用户可能继续编辑，
            // 用捕获的 tab.dirty 会误覆盖/误弹提示
            let needConfirm = false;
            setTabs((prev) =>
              prev.map((t) => {
                if (t.tabId !== activeTabRef.tabId || t.kind !== "file") return t;
                if (fc.content === t.content) return t;
                if (t.dirty) {
                  needConfirm = true;
                  return t;
                }
                // 未编辑过：静默重载（bump token 让编辑器 setValue 新内容）
                return { ...t, content: fc.content, reloadToken: t.reloadToken + 1 };
              }),
            );
            if (needConfirm) setExternalModified(true);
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

  // 关窗保护：前端挂载后收到 close://requested（后端已 prevent_close），
  // 有未保存标签则弹确认框，否则/确认后销毁窗口真正退出
  useEffect(() => {
    void uiReady();
    let unlisten: (() => void) | undefined;
    void listen("close://requested", () => {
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
        if (ok !== null) void appClose();
      })();
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 菜单栏动作（后端菜单项 → menu://action）→ 打开设置 / 切换侧栏 / 切换终端面板
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<string>("menu://action", (event) => {
      const action = event.payload;
      if (action === "settings") {
        setSettingsOpen(true);
      } else if (action === "toggle-sidebar") {
        toggleSidebar();
      } else if (action === "toggle-panel") {
        setPanelCollapsed((c) => !c);
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [toggleSidebar]);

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

  const handleRemove = useCallback(async (p: ProjectInfo) => {
    if (!(await askConfirm(tr("proj.removeConfirm", { name: p.name })))) return;
    try {
      await removeProject(p.id);
      const list = await refreshProjects();
      if (selectedRef.current?.id === p.id) {
        const first = list?.filter((x) => x.id !== p.id)[0];
        setSelectedId(first?.id ?? null);
      }
    } catch (e) {
      showError(String(e));
    }
  }, [askConfirm, tr, refreshProjects, showError]);

  const handleOpenFile = useCallback(async (node: TreeNode) => {
    if (node.kind !== "file") return;
    const existing = tabsRef.current.find((t) => t.kind === "file" && t.path === node.path);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    const tabId = node.path;
    setTabs((prev) => [
      ...prev,
      { kind: "file", tabId, name: node.name, path: node.path, content: null, binary: false, dirty: false, reloadToken: 0 },
    ]);
    setActiveTabId(tabId);
    try {
      const fc = await readFile(node.path);
      setTabs((prev) =>
        prev.map((t) => (t.tabId === tabId ? { ...t, content: fc.content, binary: fc.binary } : t)),
      );
    } catch (e) {
      setTabs((prev) => prev.filter((t) => t.tabId !== tabId));
      showError(String(e));
    }
  }, [showError]);

  const handleCloseTab = useCallback(async (tabId: string) => {
    const tab = tabsRef.current.find((t) => t.tabId === tabId);
    if (tab?.dirty && !(await askConfirm(tr("ed.closeConfirm", { name: tab.name })))) return;
    const remaining = tabsRef.current.filter((t) => t.tabId !== tabId);
    setTabs(remaining);
    if (activeTabIdRef.current === tabId) {
      setActiveTabId(remaining.length > 0 ? remaining[remaining.length - 1].tabId : null);
    }
  }, [askConfirm, tr]);

  /// 编辑脏标志同步（内容非受控：编辑只改编辑器内部状态，保存时才取值，
  /// 避免每键 setTabs 触发 App 全树重渲染——大文件下明显卡顿）
  const handleDirty = useCallback((tabId: string, dirty: boolean) => {
    setTabs((prev) =>
      prev.map((t) => (t.tabId === tabId && t.kind === "file" && t.dirty !== dirty ? { ...t, dirty } : t)),
    );
    setExternalModified(false);
  }, []);

  const handleGitChanged = useCallback(() => {
    const proj = selectedRef.current;
    if (!proj) return;
    void refreshBadge(proj.path);
    bumpTree();
  }, [refreshBadge, bumpTree]);

  /// 点击 Git 面板变更文件：在主编辑区打开 diff tab（左侧 HEAD 只读，右侧工作区可编辑）
  const openingDiffRef = useRef<Set<string>>(new Set());
  const handleOpenDiff = useCallback(async (file: string) => {
    const proj = selectedRef.current;
    if (!proj) return;
    // diff tab 必须存绝对路径：相对路径会导致跨项目 tab 串台、保存时写错位置
    const absPath = joinPath(proj.path, file);
    const existing = tabsRef.current.find((t) => t.kind === "diff" && t.path === absPath);
    if (existing) {
      setActiveTabId(existing.tabId);
      return;
    }
    // 并发去重：加载期间重复点击不再发起第二次（tabId 固定，重复添加会产生同 key 冲突）
    if (openingDiffRef.current.has(absPath)) return;
    openingDiffRef.current.add(absPath);
    try {
      const [head, current] = await Promise.all([
        gitFileAtHead(proj.path, file),
        readFile(absPath),
      ]);
      if (current.binary) {
        showError(tr("ed.binaryDiff"));
        return;
      }
      const name = file.split("/").pop() ?? file;
      const tabId = `${absPath}@@diff`;
      setTabs((prev) => [
        ...prev.filter((t) => !(t.kind === "diff" && t.path === absPath)),
        { kind: "diff", tabId, name, path: absPath, head: head ?? "", worktree: current.content, dirty: false },
      ]);
      setActiveTabId(tabId);
    } catch (e) {
      showError(String(e));
    } finally {
      openingDiffRef.current.delete(absPath);
    }
  }, [showError, tr]);

  /// 保存指定标签（content 由编辑器实例提供，非活动标签也能正确保存）
  const handleSave = useCallback(async (tabId: string, content: string) => {
    const tab = tabsRef.current.find((t) => t.tabId === tabId);
    if (!tab || !tab.dirty || tab.kind !== "file") return;
    try {
      await writeFile(tab.path, content);
      // 同步 tab.content 为已保存内容：作为后续 dirty 比较与外部修改检测的基准
      // （不 bump reloadToken，避免 setValue 重置光标）
      setTabs((prev) => prev.map((t) => (t.tabId === tabId ? { ...t, dirty: false, content } : t)));
      setExternalModified(false);
      showError(tr("ed.saved", { name: tab.name }));
      if (selectedRef.current) void refreshBadge(selectedRef.current.path);
    } catch (e) {
      showError(String(e));
    }
  }, [tr, showError, refreshBadge]);

  /// diff tab 保存：内容来自编辑器实例，写回文件后关闭 tab
  const handleSaveDiff = useCallback(async (tabId: string, content: string) => {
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
  }, [tr, showError, refreshBadge, handleGitChanged]);

  /// diff tab 编辑：同步 dirty 状态（内容非受控，保存时从编辑器读取）
  const handleDiffDirtyChange = useCallback((tabId: string, dirty: boolean) => {
    setTabs((prev) =>
      prev.map((t) => (t.tabId === tabId && t.kind === "diff" ? { ...t, dirty } : t)),
    );
  }, []);

  const handleReloadExternal = useCallback(async () => {
    const tab = tabsRef.current.find((t) => t.tabId === activeTabIdRef.current);
    if (!tab || tab.kind !== "file") return;
    try {
      const fc = await readFile(tab.path);
      // bump reloadToken 让 FilePane 把新内容 setValue 进编辑器
      setTabs((prev) =>
        prev.map((t) =>
          t.tabId === tab.tabId && t.kind === "file"
            ? { ...t, content: fc.content, dirty: false, reloadToken: t.reloadToken + 1 }
            : t,
        ),
      );
      setExternalModified(false);
    } catch (e) {
      showError(String(e));
    }
  }, [showError]);

  const handleCheckRemotes = useCallback(async () => {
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
  }, [tr, showError]);

  /// 右键"在终端中打开"：发信号让底部终端新开一个会话
  const handleOpenTerminal = useCallback((dirPath: string) => {
    setPanelCollapsed(false);
    setPanelTab("terminal");
    setTerminalSignal((prev) => ({ dir: dirPath, n: (prev?.n ?? 0) + 1 }));
  }, []);

  const handleReveal = useCallback((n: TreeNode) => void revealItemInDir(n.path), []);
  const togglePanel = useCallback(() => setPanelCollapsed((c) => !c), []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const handleLastSessionClosed = useCallback(() => setPanelCollapsed(true), []);

  return (
    <LangProvider lang={settings.language}>
    <div className="app">
      <TitleBar
        projectPath={selected?.path ?? null}
        canBack={navCan.back}
        canFwd={navCan.fwd}
        onBack={navBack}
        onFwd={navFwd}
        onOpenFile={handleOpenFile}
        panelOpen={!panelCollapsed}
        onTogglePanel={togglePanel}
      />
      <div className="main-row">
        <Sidebar
          view={view}
          hasProject={selected !== null}
          collapsed={!sidebarOpen}
          onViewChange={handleViewChange}
          onToggleCollapse={toggleSidebar}
          onOpenSettings={openSettings}
          onCheckRemotes={handleCheckRemotes}
        >
          {view === "projects" || !selected ? (
            <ProjectList
              projects={projects}
              selectedId={selectedId}
              busy={listLoading}
              updates={updates}
              onSelect={selectProject}
              onOpen={openProject}
              onAdd={handleAdd}
              onRemove={handleRemove}
            />
          ) : view === "git" ? (
            <GitPanel
              project={selected}
              onToast={showError}
              onGitChanged={handleGitChanged}
              onOpenDiff={handleOpenDiff}
              ask={ask}
            />
          ) : (
            <FileTree
              key={selected.id}
              refreshKey={treeVersion}
              projectName={selected.name}
              projectPath={selected.path}
              onOpenFile={handleOpenFile}
              onRefresh={afterFsChange}
              onNewFile={handleNewFile}
              onNewDir={handleNewDir}
              onRename={handleRename}
              onDelete={handleDelete}
              onReveal={handleReveal}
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
                onEnter={openProject}
                onAdd={handleAdd}
                onToast={showError}
                onGitChanged={handleGitChanged}
                ask={ask}
              />
            ) : (
              <Suspense fallback={<div className="editor-empty">{tr("ed.loading")}</div>}>
                <EditorArea
                  tabs={tabs}
                  activeTabId={activeTabId}
                  externalModified={externalModified}
                  theme={effectiveTheme}
                  fontSize={settings.fontSize}
                  tabSize={settings.tabSize}
                  minimap={settings.minimap}
                  wordWrap={settings.wordWrap}
                  onSelectTab={setActiveTabId}
                  onCloseTab={handleCloseTab}
                  onDirty={handleDirty}
                  onSave={handleSave}
                  onSaveDiff={handleSaveDiff}
                  onDiffDirtyChange={handleDiffDirtyChange}
                  onReloadExternal={handleReloadExternal}
                />
              </Suspense>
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
                            role="button"
                            tabIndex={0}
                            aria-pressed={s.id === termTb.activeId}
                            title={s.dir}
                            onClick={() => termTb.select(s.id)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                termTb.select(s.id);
                              }
                            }}
                          >
                            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                              <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
                              <path d="M4.5 6 7 8.5 4.5 11M8 11h3.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            <span className="term-chip-name">{baseName(s.dir)}</span>
                            <span
                              className="term-chip-close"
                              role="button"
                              tabIndex={0}
                              aria-label={tr("term.close")}
                              title={tr("term.close")}
                              onClick={(e) => {
                                e.stopPropagation();
                                termTb.kill(s.id);
                              }}
                            >
                              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                                <path d="M6 6l12 12M18 6 6 18" />
                              </svg>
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
                          {s.id === termTb.activeId ? <CheckIcon /> : null}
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
                  onLastSessionClosed={handleLastSessionClosed}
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
        onClose={closeSettings}
        onChange={updateSettings}
      />
      <QuickInput config={askCfg} onResolve={resolveAsk} />
      {error && <div className="toast">{error}</div>}
    </div>
    </LangProvider>
  );
}
