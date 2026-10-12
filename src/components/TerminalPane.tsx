import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { logAdd, terminalClose, terminalInput, terminalOpen, terminalResize } from "../api";
import { createImeKeyFilter } from "../terminal-ime";
import { useT } from "../i18n";
import {
  buildPreset,
  clampAdjacentDelta,
  closePane,
  paneIdsOf,
  resizeSplit,
  splitPane,
  type LayoutNode,
  type LayoutPreset,
  type SplitDir,
} from "../terminal-layout";

export interface SessionInfo {
  id: number;
  dir: string;
}

/** 一个「格」：持有一个或多个终端会话，同一时刻只显示活动那个 */
interface PaneInfo {
  id: string;
  sessionIds: number[];
  activeId: number | null;
  /** 一键布局补出来的空白格：即使没有会话也占位 */
  placeholder: boolean;
}

/** 拖会话到格子上时的落点（落在边缘 = 在该侧拆出新格） */
type DropEdge = "left" | "right" | "top" | "bottom" | "center";

/** 暴露给面板栏的终端操作（VS Code 式工具条） */
export interface TermToolbar {
  sessions: SessionInfo[];
  activeId: number | null;
  paneCount: number;
  newTerminal: () => void;
  newTerminalInDir: (dir: string) => void;
  select: (id: number) => void;
  kill: (id: number) => void;
  killActive: () => void;
  killAll: () => void;
  /** 拆分「聚焦格」（不是全局随便挑两个会话） */
  split: (dir: SplitDir) => void;
  applyPreset: (preset: LayoutPreset) => void;
  /** 面板栏 chips 开始/结束拖动（dragover 阶段读不到 dataTransfer，用引用传递） */
  onChipDrag: (sessionId: number | null) => void;
}

interface Props {
  /** 新建终端（＋按钮）时使用的默认目录（当前项目根） */
  defaultDir: string | null;
  /** 右键"在终端中打开"信号：每次变化开一个新会话 */
  openSignal: { dir: string; n: number } | null;
  /** 终端视图当前是否可见（面板未收起且处于终端 tab）；可见且无会话时自动创建 */
  visible: boolean;
  /** 会话/活动变化时向面板栏同步工具条状态 */
  onToolbar?: (tb: TermToolbar) => void;
  /** 最后一个会话被关闭且终端视图可见时触发（App 用它收起底部面板） */
  onLastSessionClosed?: () => void;
}

interface TermHandle {
  term: Terminal;
  fit: FitAddon;
  ro: ResizeObserver;
  /** 解绑输入法的 composition 监听（textarea 随 term.dispose 一起销毁，这里只是显式收尾） */
  detachIme: () => void;
}

/** 分隔条拖拽：过程只写 DOM，松手才提交 state */
interface SashDrag {
  path: number[];
  index: number;
  dir: SplitDir;
  sizes: number[];
  startPos: number;
  containerPx: number;
  slotA: HTMLElement;
  slotB: HTMLElement;
}

export function baseName(dir: string): string {
  const trimmed = dir.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed || "/";
}

export const TerminalPane = memo(function TerminalPane({ defaultDir, openSignal, visible, onToolbar, onLastSessionClosed }: Props) {
  const t = useT();
  /** 全部会话（创建顺序 = 面板栏 chips 顺序） */
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  /** 每个格持有的会话 + 活动会话 */
  const [panes, setPanes] = useState<PaneInfo[]>(() => [{ id: "p0", sessionIds: [], activeId: null, placeholder: false }]);
  const [layout, setLayout] = useState<LayoutNode>({ kind: "leaf", pane: "p0" });
  /** 聚焦格：拆分 / 新终端的落点，也是所有快捷键的作用对象 */
  const [focusedPaneId, setFocusedPaneId] = useState("p0");
  /** 拖会话到格子上时的高亮提示 */
  const [dropHint, setDropHint] = useState<{ paneId: string; edge: DropEdge } | null>(null);
  const [sashDragging, setSashDragging] = useState(false);

  const sessionsRef = useRef(sessions);
  const panesRef = useRef(panes);
  const layoutRef = useRef(layout);
  const focusedPaneIdRef = useRef(focusedPaneId);
  /** defaultDir 跟"当前项目"走，切项目要跟着变（上面几个 ref 由 apply* 同步回写，这个靠渲染） */
  const defaultDirRef = useRef(defaultDir);
  defaultDirRef.current = defaultDir;

  /**
   * 这几个 setter 都同步回写 ref：一次操作里会连带改「格 + 布局 + 聚焦格」
   * （例如一键四格要同时补 3 个格、摆树、再往里开 3 个终端），
   * 只靠 setState 的话后一次读到的是渲染前的旧值，格子会被反复重置。
   */
  const applySessions = useCallback((updater: (prev: SessionInfo[]) => SessionInfo[]) => {
    const next = updater(sessionsRef.current);
    sessionsRef.current = next;
    setSessions(next);
  }, []);
  const applyPanes = useCallback((updater: (prev: PaneInfo[]) => PaneInfo[]) => {
    const next = updater(panesRef.current);
    panesRef.current = next;
    setPanes(next);
  }, []);
  const applyLayout = useCallback((updater: (prev: LayoutNode) => LayoutNode) => {
    const next = updater(layoutRef.current);
    layoutRef.current = next;
    setLayout(next);
  }, []);
  const setFocus = useCallback((paneId: string) => {
    focusedPaneIdRef.current = paneId;
    setFocusedPaneId(paneId);
  }, []);

  const paneSeq = useRef(1);
  const nextPaneId = useCallback(() => `p${paneSeq.current++}`, []);
  const handlesRef = useRef<Map<number, TermHandle>>(new Map());
  const hostRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  /**
   * 正在建的会话（按目标格去重）。只挡同一格的重复请求——例如面板展开的自动建
   * 与同帧的 openSignal 撞车；不能做全局互斥，否则一键四格连开 3 个终端会被自己挡住。
   */
  const openingRef = useRef<Set<string>>(new Set());
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  /** 正在拖的会话 id（面板栏 chips / 格内 tab 条都会写） */
  const dragSessionRef = useRef<number | null>(null);
  const sashDrag = useRef<SashDrag | null>(null);
  const sashFrame = useRef<number | null>(null);

  // ===== 会话生命周期 =====

  /// 新建一个会话（先建 PTY 拿到 id，再挂 xterm），返回新会话 id。
  /// paneId 指定放进哪个格；默认放进聚焦格（没有可用格时自动补一格）
  const openSession = useCallback(
    async (dir: string, paneId?: string): Promise<number | null> => {
      const slot = paneId ?? focusedPaneIdRef.current ?? "auto";
      if (openingRef.current.has(slot)) return null;
      openingRef.current.add(slot);
      let id: number;
      try {
        id = await terminalOpen(dir, 24, 80);
      } catch (e) {
        void logAdd("error", "terminal", String(e));
        return null;
      } finally {
        openingRef.current.delete(slot);
      }
      applySessions((prev) => [...prev, { id, dir }]);
      const live = (p: string | undefined) => !!p && panesRef.current.some((x) => x.id === p);
      let target = paneId ?? focusedPaneIdRef.current;
      if (!live(target)) {
        // 聚焦格已经不在布局里（会话全关过 / 竞态）：重新起一个空布局
        target = nextPaneId();
        applyLayout(() => ({ kind: "leaf", pane: target as string }));
        applyPanes((prev) => [...prev, { id: target as string, sessionIds: [], activeId: null, placeholder: false }]);
      }
      applyPanes((prev) =>
        prev.map((p) =>
          p.id === target
            ? { ...p, sessionIds: [...p.sessionIds, id], activeId: id, placeholder: false }
            : p,
        ),
      );
      setFocus(target);
      return id;
    },
    [nextPaneId],
  );

  /// 关闭会话：杀 PTY + 销毁 xterm；所属格被掏空就从布局里收拢（少一条多余分隔条）
  const closeSession = useCallback(
    (id: number) => {
      void terminalClose(id);
      const h = handlesRef.current.get(id);
      if (h) {
        h.ro.disconnect();
        h.term.dispose();
      }
      handlesRef.current.delete(id);
      hostRefs.current.delete(id);
      applySessions((prev) => prev.filter((s) => s.id !== id));

      const pane = panesRef.current.find((p) => p.sessionIds.includes(id));
      if (!pane) return;
      const rest = pane.sessionIds.filter((x) => x !== id);
      if (rest.length > 0 || pane.placeholder) {
        applyPanes((prev) =>
          prev.map((p) =>
            p.id === pane.id
              ? {
                  ...p,
                  sessionIds: rest,
                  activeId: p.activeId === id ? (rest[rest.length - 1] ?? null) : p.activeId,
                }
              : p,
          ),
        );
        return;
      }
      // 这一格没内容了：摘掉它；若它是最后一格则重新起一个空布局
      const others = panesRef.current.filter((p) => p.id !== pane.id);
      const pruned = closePane(layoutRef.current, pane.id);
      if (others.length === 0) {
        const fresh = nextPaneId();
        applyLayout(() => ({ kind: "leaf", pane: fresh }));
        applyPanes(() => [{ id: fresh, sessionIds: [], activeId: null, placeholder: false }]);
        setFocus(fresh);
        return;
      }
      applyLayout(() => pruned);
      applyPanes(() => others);
      if (focusedPaneIdRef.current === pane.id) {
        const next = paneIdsOf(pruned).find((p) => others.some((o) => o.id === p)) ?? others[0].id;
        setFocus(next);
      }
    },
    [nextPaneId],
  );

  // ===== 格 / 布局操作 =====

  const focusPane = setFocus;

  /// 工具条 chips 点击：聚焦该会话所在格并激活它
  const select = useCallback((id: number) => {
    const pane = panesRef.current.find((p) => p.sessionIds.includes(id));
    if (!pane) return;
    applyPanes((prev) => prev.map((p) => (p.id === pane.id ? { ...p, activeId: id } : p)));
    focusPane(pane.id);
    requestAnimationFrame(() => handlesRef.current.get(id)?.term.focus());
  }, [focusPane]);

  /// 拆分聚焦格：在旁边开一格，并复制当前格的工作目录（VS Code 的拆分语义）
  const split = useCallback(
    async (dir: SplitDir) => {
      const paneId = focusedPaneIdRef.current ?? panesRef.current[0]?.id;
      if (!paneId) return;
      const pane = panesRef.current.find((p) => p.id === paneId);
      const seed = pane?.activeId ?? pane?.sessionIds[pane.sessionIds.length - 1];
      const dirPath = sessionsRef.current.find((s) => s.id === seed)?.dir ?? defaultDirRef.current;
      if (!dirPath) return;
      const newPane = nextPaneId();
      applyLayout((prev) => splitPane(prev, paneId, dir, newPane));
      applyPanes((prev) => [...prev, { id: newPane, sessionIds: [], activeId: null, placeholder: false }]);
      focusPane(newPane);
      await openSession(dirPath, newPane);
    },
    [focusPane, nextPaneId, openSession],
  );

  /// 一键布局。格子不够就补空格（有默认目录时直接把终端开起来）；
  /// 选「单格」时其余格的会话合并进来，进程都在，只是不再各占一格
  const applyPreset = useCallback(
    (preset: LayoutPreset) => {
      const order = paneIdsOf(layoutRef.current);
      if (order.length === 0) return;
      if (preset === "single" && order.length > 1) {
        const keep = order[0];
        const focused = focusedPaneIdRef.current;
        const sources = panesRef.current
          .filter((p) => order.includes(p.id))
          .sort((a, b) => (a.id === focused ? -1 : b.id === focused ? 1 : order.indexOf(a.id) - order.indexOf(b.id)));
        const sessionIds: number[] = [];
        let activeId: number | null = null;
        for (const p of sources) {
          for (const id of p.sessionIds) {
            sessionIds.push(id);
            if (p.activeId === id) activeId = id;
          }
        }
        applyPanes((prev) => [
          ...prev.filter((p) => !order.includes(p.id)),
          { id: keep, sessionIds, activeId: activeId ?? sessionIds[sessionIds.length - 1] ?? null, placeholder: false },
        ]);
        applyLayout(() => ({ kind: "leaf", pane: keep }));
        focusPane(keep);
        requestAnimationFrame(() => {
          const last = sessionIds[sessionIds.length - 1];
          if (last != null) handlesRef.current.get(last)?.term.focus();
        });
        return;
      }
      // 左右/上下至少要两格才有得分：只有一格时按拆分补一格（否则点了没反应）
      const want = preset === "grid" ? 4 : preset === "single" ? 1 : 2;
      const list = [...order];
      const created: string[] = [];
      for (let i = list.length; i < want; i++) {
        const id = nextPaneId();
        created.push(id);
        list.push(id);
      }
      applyLayout(() => buildPreset(preset, list));
      if (created.length > 0) {
        applyPanes((prev) => [
          ...prev,
          ...created.map((id) => ({ id, sessionIds: [], activeId: null, placeholder: true })),
        ]);
      }
      if (!order.includes(focusedPaneIdRef.current)) focusPane(list[0]);
      const dir = defaultDirRef.current;
      if (dir) for (const id of created) void openSession(dir, id);
    },
    [focusPane, nextPaneId, openSession],
  );

  /// 把会话移进目标格（中心落点）
  const moveToPane = useCallback(
    (sessionId: number, paneId: string) => {
      const from = panesRef.current.find((p) => p.sessionIds.includes(sessionId));
      if (!from || from.id === paneId) return;
      const drains = from.sessionIds.length === 1 && !from.placeholder;
      applyPanes((prev) =>
        prev
          .map((p) => {
            if (p.id === paneId) {
              return { ...p, sessionIds: [...p.sessionIds, sessionId], activeId: sessionId, placeholder: false };
            }
            if (p.id === from.id) {
              const rest = p.sessionIds.filter((x) => x !== sessionId);
              return {
                ...p,
                sessionIds: rest,
                activeId: p.activeId === sessionId ? (rest[rest.length - 1] ?? null) : p.activeId,
              };
            }
            return p;
          })
          .filter((p) => p.id !== from.id || !drains),
      );
      if (drains) applyLayout((prev) => closePane(prev, from.id));
      focusPane(paneId);
      requestAnimationFrame(() => handlesRef.current.get(sessionId)?.term.focus());
    },
    [focusPane],
  );

  /// 把会话拆到目标格旁边（边缘落点）：VS Code 里"选一个终端拖动拆分"的那条路
  const splitWith = useCallback(
    (sessionId: number, paneId: string, edge: Exclude<DropEdge, "center">) => {
      const from = panesRef.current.find((p) => p.sessionIds.includes(sessionId));
      if (!from) return;
      const dir: SplitDir = edge === "left" || edge === "right" ? "col" : "row";
      const before = edge === "left" || edge === "top";
      const newPane = nextPaneId();
      applyLayout((prev) => splitPane(prev, paneId, dir, newPane, before));
      const drains = from.sessionIds.length === 1 && !from.placeholder;
      const rest = from.sessionIds.filter((x) => x !== sessionId);
      applyPanes((prev) => [
        ...prev
          .map((p) =>
            p.id === from.id
              ? {
                  ...p,
                  sessionIds: rest,
                  activeId: p.activeId === sessionId ? (rest[rest.length - 1] ?? null) : p.activeId,
                }
              : p,
          )
          .filter((p) => p.id !== from.id || !drains),
        { id: newPane, sessionIds: [sessionId], activeId: sessionId, placeholder: false },
      ]);
      // 源格被掏空就把这一格从树里摘掉，否则会留下一个点不动的空壳格
      if (drains) applyLayout((prev) => closePane(prev, from.id));
      focusPane(newPane);
      requestAnimationFrame(() => handlesRef.current.get(sessionId)?.term.focus());
    },
    [focusPane, nextPaneId],
  );

  const onChipDrag = useCallback((sessionId: number | null) => {
    dragSessionRef.current = sessionId;
    if (sessionId == null) setDropHint(null);
  }, []);

  /// 落点判定：离某条边框 22% 以内就算"在那侧拆分"，其余算移入该格
  const onPaneDragOver = useCallback((e: ReactDragEvent, paneId: string) => {
    if (dragSessionRef.current == null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / Math.max(1, r.width);
    const y = (e.clientY - r.top) / Math.max(1, r.height);
    const edges: [DropEdge, number][] = [
      ["left", x],
      ["right", 1 - x],
      ["top", y],
      ["bottom", 1 - y],
    ];
    edges.sort((a, b) => a[1] - b[1]);
    const edge = edges[0][1] < 0.22 ? edges[0][0] : "center";
    setDropHint((prev) => (prev && prev.paneId === paneId && prev.edge === edge ? prev : { paneId, edge }));
  }, []);

  const onPaneDragLeave = useCallback((e: ReactDragEvent, paneId: string) => {
    // 只是在格内部子元素间移动：别清了又画，抖得厉害
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDropHint((prev) => (prev?.paneId === paneId ? null : prev));
  }, []);

  const onPaneDrop = useCallback(
    (e: ReactDragEvent, paneId: string) => {
      const sessionId = dragSessionRef.current;
      dragSessionRef.current = null;
      setDropHint(null);
      if (sessionId == null) return;
      e.preventDefault();
      const edge = dropHint?.paneId === paneId ? dropHint.edge : "center";
      if (edge === "center") moveToPane(sessionId, paneId);
      else splitWith(sessionId, paneId, edge);
    },
    [dropHint, moveToPane, splitWith],
  );

  // ===== 工具条动作（供面板栏调用） =====
  const newTerminal = useCallback(() => {
    const dir = defaultDirRef.current;
    if (dir) void openSession(dir);
  }, [openSession]);

  const newTerminalInDir = useCallback(
    (dir: string) => {
      void openSession(dir);
    },
    [openSession],
  );

  const kill = useCallback((id: number) => closeSession(id), [closeSession]);

  const killActive = useCallback(() => {
    const pane = panesRef.current.find((p) => p.id === focusedPaneIdRef.current);
    const id = pane?.activeId;
    if (id != null) closeSession(id);
  }, [closeSession]);

  const killAll = useCallback(() => {
    for (const s of sessionsRef.current) {
      void terminalClose(s.id);
      const h = handlesRef.current.get(s.id);
      if (h) {
        h.ro.disconnect();
        h.detachIme();
        h.term.dispose();
      }
      handlesRef.current.delete(s.id);
    }
    applySessions(() => []);
    const fresh = nextPaneId();
    applyLayout(() => ({ kind: "leaf", pane: fresh }));
    applyPanes(() => [{ id: fresh, sessionIds: [], activeId: null, placeholder: false }]);
    setFocus(fresh);
  }, [nextPaneId]);

  const focusedPane = panes.find((p) => p.id === focusedPaneId) ?? panes[0] ?? null;
  const activeId = focusedPane?.activeId ?? null;

  /// 向面板栏同步工具条状态
  const actionsRef = useRef({
    newTerminal,
    newTerminalInDir,
    select,
    kill,
    killActive,
    killAll,
    split,
    applyPreset,
    onChipDrag,
  });
  actionsRef.current = { newTerminal, newTerminalInDir, select, kill, killActive, killAll, split, applyPreset, onChipDrag };
  useEffect(() => {
    onToolbar?.({ sessions, activeId, paneCount: panes.length, ...actionsRef.current });
  }, [sessions, activeId, panes.length, onToolbar]);

  /// 右键信号变化：在新目录开会话
  useEffect(() => {
    if (openSignal) void openSession(openSignal.dir);
  }, [openSignal, openSession]);

  /// 终端视图可见且没有任何会话时，自动在当前项目根创建一个终端。
  /// 不依赖"隐藏→可见"跳变：启动即展开面板、项目加载完成、收起后再展开等场景都会建；
  /// openSession 内部按格去重，与同一帧的 openSignal 撞车时只会建一个。
  useEffect(() => {
    if (!visible || !defaultDir || sessions.length > 0) return;
    void openSession(defaultDir);
  }, [visible, defaultDir, openSession, sessions.length]);

  /// 面板从收起变为可见时，把焦点还给聚焦格的活动终端
  useEffect(() => {
    if (!visible) return;
    const pane = panesRef.current.find((p) => p.id === focusedPaneIdRef.current);
    const id = pane?.activeId;
    if (id != null) handlesRef.current.get(id)?.term.focus();
  }, [visible]);

  // 原生菜单 ⌘A：xterm 的 textarea 只是输入代理，需调用缓冲区全选 API。
  useEffect(() => {
    const selectAll = () => {
      const pane = panesRef.current.find((p) => p.id === focusedPaneIdRef.current);
      const id = pane?.activeId;
      if (id != null) handlesRef.current.get(id)?.term.selectAll();
    };
    window.addEventListener("ark://terminal-select-all", selectAll);
    return () => window.removeEventListener("ark://terminal-select-all", selectAll);
  }, []);

  /// 最后一个会话被关闭（会话数降到 0）且终端视图可见时，收起底部面板。
  /// 用 prevLen 区分"刚降为 0"与"初始就是 0"（启动/重开面板时 0→自动建，不误收起）。
  const prevLen = useRef(sessions.length);
  useEffect(() => {
    if (prevLen.current > 0 && sessions.length === 0 && visibleRef.current) {
      onLastSessionClosed?.();
    }
    prevLen.current = sessions.length;
  }, [sessions.length, onLastSessionClosed]);

  /// 全局输出监听（按 id 分发）+ 卸载清理
  useEffect(() => {
    const unlisten = listen<{ id: number; data: string }>("terminal://output", (e) => {
      handlesRef.current.get(e.payload.id)?.term.write(e.payload.data);
    });
    return () => {
      void unlisten.then((fn) => fn());
      for (const [id, h] of handlesRef.current) {
        h.detachIme();
        h.ro.disconnect();
        h.term.dispose();
        void terminalClose(id);
      }
      handlesRef.current.clear();
      hostRefs.current.clear();
    };
  }, []);

  /// 会话宿主挂载：创建 xterm 并绑定；换格/布局重排导致容器更换时，把已有的
  /// xterm DOM 搬进新容器（重新 new Terminal 会丢屏幕内容——PTY 不会重放已打印的输出）
  const attachHost = useCallback(
    (id: number) => (node: HTMLDivElement | null) => {
      if (!node) return;
      const existing = handlesRef.current.get(id);
      if (existing) {
        if (hostRefs.current.get(id) === node) return;
        hostRefs.current.set(id, node);
        node.appendChild(existing.term.element!);
        existing.ro.disconnect();
        existing.ro.observe(node);
        requestAnimationFrame(() => {
          try {
            existing.fit.fit();
            void terminalResize(id, existing.term.rows, existing.term.cols);
          } catch {
            /* 容器还没布局完 */
          }
        });
        return;
      }
      hostRefs.current.set(id, node);
      const term = new Terminal({
        fontFamily: "SFMono-Regular, 'JetBrains Mono', Menlo, Monaco, Consolas, monospace",
        fontSize: 13,
        fontWeight: "400",
        lineHeight: 1.18,
        letterSpacing: 0.1,
        cursorBlink: true,
        // 与 styles.css 的 --panel-bg 同色（原来的 #111216 接近纯黑，整块面板压得发闷），
        // ANSI 八色取 One Dark 一套，让 ls / git 的彩色输出也跟界面同色系
        theme: {
          background: "#1f242b",
          foreground: "#dfe4ec",
          cursor: "#61afef",
          selectionBackground: "#39445c",
          black: "#282c34",
          red: "#e06c75",
          green: "#98c379",
          yellow: "#e5c07b",
          blue: "#61afef",
          magenta: "#c678dd",
          cyan: "#56b6c2",
          white: "#d3d8e0",
          brightBlack: "#5c6370",
          brightRed: "#e06c75",
          brightGreen: "#98c379",
          brightYellow: "#e5c07b",
          brightBlue: "#61afef",
          brightMagenta: "#c678dd",
          brightCyan: "#56b6c2",
          brightWhite: "#ffffff",
        },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(node);
      try {
        fit.fit();
      } catch {
        /* 容器暂不可见 */
      }
      const textarea = term.textarea;
      term.onData((d) => void terminalInput(id, d));
      // 输入法：合成中的按键与「确认候选词」那次按键的尾巴都不能交给 xterm，
      // 否则会把拼音或空格/回车重复发到 PTY（详见 terminal-ime.ts）
      const ime = createImeKeyFilter();
      textarea?.addEventListener("compositionstart", ime.onCompositionStart);
      textarea?.addEventListener("compositionend", ime.onCompositionEnd);
      term.attachCustomKeyEventHandler((e) => ime.shouldHandle(e));

      const ro = new ResizeObserver(() => {
        try {
          fit.fit();
          void terminalResize(id, term.rows, term.cols);
        } catch {
          /* 忽略隐藏时的 fit 失败 */
        }
      });
      ro.observe(node);
      handlesRef.current.set(id, {
        term,
        fit,
        ro,
        detachIme: () => {
          textarea?.removeEventListener("compositionstart", ime.onCompositionStart);
          textarea?.removeEventListener("compositionend", ime.onCompositionEnd);
        },
      });
      // 新会话挂载即聚焦（只有落在聚焦格里才抢焦点，别把用户正在输入的终端抢走）
      const pane = panesRef.current.find((p) => p.sessionIds.includes(id));
      if (!pane || pane.id === focusedPaneIdRef.current) term.focus();
    },
    [],
  );

  // ===== 布局渲染 =====

  /// 分隔条拖拽：rAF 期间只写相邻两槽的 flexGrow，松手才 resizeSplit 提交 state
  const startSashDrag = useCallback(
    (e: ReactMouseEvent, path: number[], index: number, dir: SplitDir, sizes: number[]) => {
      e.preventDefault();
      const sash = e.currentTarget as HTMLElement;
      const container = sash.parentElement;
      const slotA = sash.previousElementSibling as HTMLElement | null;
      const slotB = sash.nextElementSibling as HTMLElement | null;
      if (!container || !slotA || !slotB) return;
      sashDrag.current = {
        path,
        index,
        dir,
        sizes,
        startPos: dir === "col" ? e.clientX : e.clientY,
        containerPx: (dir === "col" ? container.clientWidth : container.clientHeight) || 1,
        slotA,
        slotB,
      };
      document.body.style.cursor = dir === "col" ? "col-resize" : "row-resize";
      setSashDragging(true);
    },
    [],
  );

  useEffect(() => {
    if (!sashDragging) return;
    const onMove = (e: MouseEvent) => {
      const d = sashDrag.current;
      if (!d || sashFrame.current !== null) return;
      sashFrame.current = requestAnimationFrame(() => {
        sashFrame.current = null;
        const drag = sashDrag.current;
        if (!drag) return;
        const pos = drag.dir === "col" ? e.clientX : e.clientY;
        const delta = clampAdjacentDelta(drag.sizes, drag.index, (pos - drag.startPos) / drag.containerPx);
        drag.slotA.style.flexGrow = String((drag.sizes[drag.index] + delta) * 1000);
        drag.slotB.style.flexGrow = String((drag.sizes[drag.index + 1] - delta) * 1000);
      });
    };
    const onUp = (e: MouseEvent) => {
      const d = sashDrag.current;
      sashDrag.current = null;
      if (d) {
        const pos = d.dir === "col" ? e.clientX : e.clientY;
        const delta = clampAdjacentDelta(d.sizes, d.index, (pos - d.startPos) / d.containerPx);
        applyLayout((prev) => resizeSplit(prev, d.path, d.index, delta));
      }
      document.body.style.cursor = "";
      setSashDragging(false);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.userSelect = "";
      if (sashFrame.current !== null) {
        cancelAnimationFrame(sashFrame.current);
        sashFrame.current = null;
      }
    };
  }, [sashDragging]);

  const renderPane = (paneId: string): ReactNode => {
    const pane = panes.find((p) => p.id === paneId);
    const sessionIds = pane?.sessionIds ?? [];
    const paneActive = pane?.activeId ?? null;
    const hint = dropHint?.paneId === paneId ? dropHint.edge : null;
    return (
      <div
        className={`term-pane ${paneId === focusedPaneId ? "focused" : ""} ${hint ? `drop-${hint}` : ""}`}
        onMouseDown={() => focusPane(paneId)}
        onDragOver={(e) => onPaneDragOver(e, paneId)}
        onDragLeave={(e) => onPaneDragLeave(e, paneId)}
        onDrop={(e) => onPaneDrop(e, paneId)}
      >
        {sessionIds.length > 1 && (
          <div className="term-pane-tabs">
            {sessionIds.map((id) => {
              const dir = sessions.find((s) => s.id === id)?.dir ?? "";
              return (
                <span
                  key={id}
                  className={`term-pane-tab ${id === paneActive ? "active" : ""}`}
                  role="button"
                  tabIndex={0}
                  title={dir}
                  onClick={() => select(id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      select(id);
                    }
                  }}
                  draggable
                  onDragStart={(e) => {
                    dragSessionRef.current = id;
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(id));
                  }}
                  onDragEnd={() => onChipDrag(null)}
                >
                  <span className="term-pane-tab-name">{baseName(dir)}</span>
                  <span
                    className="term-chip-close"
                    role="button"
                    tabIndex={0}
                    aria-label={t("term.close")}
                    title={t("term.close")}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeSession(id);
                    }}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                      <path d="M6 6l12 12M18 6 6 18" />
                    </svg>
                  </span>
                </span>
              );
            })}
            <span
              className="term-pane-tab term-pane-tab-add"
              role="button"
              tabIndex={0}
              title={t("term.paneNew")}
              onClick={() => {
                const dir = defaultDirRef.current;
                if (dir) void openSession(dir, paneId);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  const dir = defaultDirRef.current;
                  if (dir) void openSession(dir, paneId);
                }
              }}
            >
              +
            </span>
          </div>
        )}
        <div className="term-pane-body">
          {sessionIds.map((id) => (
            <div key={id} className={`term-host ${id === paneActive ? "active" : ""}`} ref={attachHost(id)} />
          ))}
          {sessionIds.length === 0 && (
            <button
              className="term-pane-empty"
              title={t("term.paneNew")}
              onClick={() => {
                const dir = defaultDirRef.current;
                if (dir) void openSession(dir, paneId);
              }}
            >
              {t("term.paneNew")}
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderNode = (node: LayoutNode, path: number[]): ReactNode => {
    if (node.kind === "leaf") return renderPane(node.pane);
    return (
      <div className={`term-split term-split-${node.dir}`}>
        {node.children.map((child, i) => (
          <Fragment key={paneIdsOf(child).join("+")}>
            {i > 0 && (
              <span className="term-sash" onMouseDown={(e) => startSashDrag(e, path, i - 1, node.dir, node.sizes)} />
            )}
            <div className="term-slot" style={{ flexGrow: node.sizes[i] * 1000 }}>
              {renderNode(child, [...path, i])}
            </div>
          </Fragment>
        ))}
      </div>
    );
  };

  return (
    <div className="terminal-wrap">
      <div className="term-layout">{renderNode(layout, [])}</div>
      {/* 全部关光时给全局提示；还有别的终端在跑时，空格自己显示「新建」按钮 */}
      {sessions.length === 0 && <div className="terminal-hint">{t("term.hint")}</div>}
    </div>
  );
});
