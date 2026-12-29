import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { logAdd, terminalClose, terminalInput, terminalOpen, terminalOpenSsh, terminalResize } from "../api";
import {
  createCwdOscParser,
  createShellInputTracker,
  extractCdFromTerminalLine,
  type CwdOscParser,
  type ShellInputTracker,
} from "../terminal-cwd";
import { createImeKeyFilter } from "../terminal-ime";
import { attachSemanticHighlights, type TerminalSemanticHighlighter } from "../terminal-semantic";
import { fitTerminal } from "../terminal-fit";
import { useT } from "../i18n";
import {
  dropEdgeAt,
  exceedsDragThreshold,
  pointInRect,
  type DropEdge,
} from "../terminal-drag";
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

import { baseName, sessionLabel, type SessionInfo, type TermToolbar } from "../terminal-pane-types";

export type { SessionInfo, TermToolbar } from "../terminal-pane-types";
export { baseName };

/**
 * 「会话已建、xterm 还没挂上」这段窗口里最多缓存多少输出。
 * 正常情况只需几十毫秒的量（一个提示符 + 可能一条 banner）；上限只是防止
 * 异常场景（前端卡住 / 挂载一直失败）下无限吃内存。
 */
const PENDING_CHUNKS_MAX = 512;
const PENDING_CHARS_MAX = 256 * 1024;

/** per-pane 会话标签里的小图标：SSH 是机架，本地终端是终端窗口 */
function SessionKindIcon({ kind }: { kind?: SessionInfo["kind"] }) {
  return kind === "ssh" ? (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="4.5" width="19" height="15" rx="3" />
      <path d="m6.8 9.2 3.2 2.8-3.2 2.8M12.4 14.8h4.8" />
    </svg>
  ) : (
    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.1" />
      <path d="M4.5 6 7 8.5 4.5 11M8 11h3.5" stroke="currentColor" strokeWidth="1.1" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 一个「格」：持有一个或多个终端会话，同一时刻只显示活动那个 */
interface PaneInfo {
  id: string;
  sessionIds: number[];
  activeId: number | null;
  /** 一键布局补出来的空白格：即使没有会话也占位 */
  placeholder: boolean;
}

interface Props {
  /** 新建终端（＋按钮）时使用的默认目录（当前项目根） */
  defaultDir: string | null;
  /** 右键"在终端中打开"信号：每次变化开一个新会话 */
  openSignal: { dir: string; n: number } | null;
  /** 从主机库连接：每次变化新开一个 SSH 会话（认证仍在终端里走 ssh 自己） */
  openSshSignal?: { hostId: number; label: string; n: number } | null;
  /** 终端视图当前是否可见（面板未收起且处于终端 tab）；可见且无会话时自动创建 */
  visible: boolean;
  /** 会话/活动变化时向面板栏同步工具条状态 */
  onToolbar?: (tb: TermToolbar) => void;
  /** 最后一个会话被关闭且终端视图可见时触发（App 用它收起底部面板） */
  onLastSessionClosed?: () => void;
  /** SSH 会话的输出里解析到 OSC 7 / OSC 9;9 的工作目录（终端 → 文件管理器同步） */
  onHostCwd?: (sessionId: number, hostId: number, path: string) => void;
  /** 没有 OSC 7 的 shell 的兜底：输入侧识别到纯 cd 命令，由 App 解析成绝对路径 */
  onHostCdArg?: (sessionId: number, hostId: number, arg: string) => void;
  /** 首次密码提示时从 App 的内存/已保存密码里取值；返回 null/空串则让用户手动输入 */
  getSshPassword?: (hostId: number) => string | null;
  /** 自动发送的密码被拒绝（再次出现密码提示或 Permission denied）→ App 清掉保存的密码并提示 */
  onSshAuthFailed?: (hostId: number) => void;
}

interface TermHandle {
  term: Terminal;
  fit: FitAddon;
  ro: ResizeObserver;
  /** 上次同步给 PTY 的行列数：容器抖动时不重复 invoke */
  lastRows: number;
  lastCols: number;
  /** 解绑输入法的 composition 监听（textarea 随 term.dispose 一起销毁，这里只是显式收尾） */
  detachIme: () => void;
  /** 语义高亮 decoration 清理（必须早于 term.dispose） */
  semantic: TerminalSemanticHighlighter;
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

export const TerminalPane = memo(function TerminalPane({ defaultDir, openSignal, openSshSignal = null, visible, onToolbar, onLastSessionClosed, onHostCwd, onHostCdArg, getSshPassword, onSshAuthFailed }: Props) {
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
   * 「会话已建、xterm 还没挂上」这段窗口里到达的输出。
   *
   * `terminalOpen` 返回时 shell 已经在跑了，banner 和提示符往往在 React commit
   * 之前就推过来；旧实现直接 `handlesRef.get(id)?.term.write(...)`，handle 为
   * undefined 就整块丢掉——新终端首屏空白，用户以为终端没起来。这里按会话缓存，
   * 由 attachHost 建好实例后按序回放。上限防止异常情况下无限增长。
   */
  const pendingOutputRef = useRef<Map<number, { chunks: string[]; chars: number }>>(new Map());
  /** 进程退出事件可能早于 terminalOpen 返回到达；先记下，挂上会话时再补「已断开」。 */
  const pendingExitRef = useRef<Set<number>>(new Set());
  // OSC 目录通知按会话独立解析（输出块可以任意切分）；跨会话输入不能串。
  const cwdParsersRef = useRef<Map<number, CwdOscParser>>(new Map());
  const onHostCwdRef = useRef(onHostCwd);
  onHostCwdRef.current = onHostCwd;
  const shellInputTrackersRef = useRef<Map<number, ShellInputTracker>>(new Map());
  const onHostCdArgRef = useRef(onHostCdArg);
  onHostCdArgRef.current = onHostCdArg;
  const getSshPasswordRef = useRef(getSshPassword);
  getSshPasswordRef.current = getSshPassword;
  const onSshAuthFailedRef = useRef(onSshAuthFailed);
  onSshAuthFailedRef.current = onSshAuthFailed;
  const sshPasswordPromptSeenRef = useRef<Set<number>>(new Set());
  const sshPasswordAutoSentRef = useRef<Set<number>>(new Set());
  const sshPasswordTailRef = useRef<Map<number, string>>(new Map());

  /// 解析一段 SSH 输出：OSC cwd + 首次密码提示自动填充。
  /// 会话注册前到达的输出会先被缓存，注册后由 openSshSession 补喂同一份处理逻辑。
  const processSshOutput = useCallback((session: SessionInfo, data: string) => {
    const id = session.id;
    if (session.kind !== "ssh" || session.hostId == null) return;
    let parser = cwdParsersRef.current.get(id);
    if (!parser) {
      parser = createCwdOscParser();
      cwdParsersRef.current.set(id, parser);
    }
    for (const cwd of parser.feed(data)) onHostCwdRef.current?.(session.id, session.hostId, cwd);

    // 首次 SSH 密码提示：自动送一次内存/保存的密码；密码绝不进日志。
    const hostId = session.hostId;
    const tail = ((sshPasswordTailRef.current.get(id) ?? "") + data).slice(-512);
    // 只认 OpenSSH 的两种密码提示（user@host's password: / 行首 Password:）；
    // 不能用泛化的 /password:/——SSH key 登录后第一次 sudo 提示会被误当成认证而灌入密码。
    const passwordPrompt =
      /@[^\r\n]*'s password:\s*$/i.test(tail) || /(?:^|\r?\n)Password:\s*$/i.test(tail);
    if (!sshPasswordPromptSeenRef.current.has(id)) {
      sshPasswordTailRef.current.set(id, tail);
      if (passwordPrompt) {
        sshPasswordPromptSeenRef.current.add(id);
        sshPasswordTailRef.current.delete(id);
        const password = getSshPasswordRef.current?.(hostId);
        if (password) {
          sshPasswordAutoSentRef.current.add(id);
          void terminalInput(id, `${password}\n`).catch(() => {});
        }
      }
    } else if (sshPasswordAutoSentRef.current.has(id)) {
      // 自动发送后又出现密码提示，或明确 Permission denied：说明保存的密码不对。
      // 用户一旦手动输入，onData 会清掉 autoSent，避免把后续 sudo 提示误判成 SSH 认证失败。
      if (passwordPrompt || /Permission denied|Authentication failed/i.test(tail)) {
        sshPasswordAutoSentRef.current.delete(id);
        sshPasswordTailRef.current.delete(id);
        onSshAuthFailedRef.current?.(hostId);
      } else {
        sshPasswordTailRef.current.set(id, tail);
      }
    }
  }, []);
  /**
   * 正在建的会话（按目标格去重）。只挡同一格的重复请求——例如面板展开的自动建
   * 与同帧的 openSignal 撞车；不能做全局互斥，否则一键四格连开 3 个终端会被自己挡住。
   */
  const openingRef = useRef<Set<string>>(new Set());
  /** xterm key handler 创建得早，重连回调通过 ref 取最新的那个 */
  const reconnectRef = useRef<(sessionId: number) => void>(() => {});
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  /** 这一轮 visible 是因为「从主机库连接」才变 true：自动建本地 shell 的先让一步 */
  const sshRequestedRef = useRef(false);
  const sashDrag = useRef<SashDrag | null>(null);
  const sashFrame = useRef<number | null>(null);

  // ===== 会话生命周期 =====

  /// 释放一个会话在前端持有的全部资源（关闭 PTY + 销毁 xterm/解析缓存）。
  /// 重连替换旧会话与用户关闭会话共用；不负责从 panes 里移除会话 id。
  const releaseSessionResources = useCallback((id: number) => {
    void terminalClose(id);
    const h = handlesRef.current.get(id);
    if (h) {
      h.ro.disconnect();
      h.semantic.dispose();
      h.term.dispose();
    }
    handlesRef.current.delete(id);
    hostRefs.current.delete(id);
    pendingOutputRef.current.delete(id);
    cwdParsersRef.current.delete(id);
    sshPasswordPromptSeenRef.current.delete(id);
    sshPasswordAutoSentRef.current.delete(id);
    sshPasswordTailRef.current.delete(id);
    shellInputTrackersRef.current.delete(id);
  }, []);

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
      if (pendingExitRef.current.delete(id)) {
        applySessions((prev) => prev.map((s) => (s.id === id ? { ...s, disconnected: true } : s)));
      }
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

  /// 从主机库新开 SSH 会话。认证提示（密码/2FA/指纹）由 ssh 在 PTY 里输出，
  /// 与本地会话共用 xterm、布局、IME 与输出管线；只多带 kind/hostId/label。
  /// replaceSessionId 用于断线重连：复用该会话所在的格子与标签位，替换旧会话。
  const openSshSession = useCallback(
    async (hostId: number, label: string, paneId?: string, replaceSessionId?: number): Promise<number | null> => {
      const slot = paneId ?? focusedPaneIdRef.current ?? "auto";
      if (openingRef.current.has(slot)) return null;
      openingRef.current.add(slot);
      let id: number;
      try {
        id = await terminalOpenSsh(hostId, 24, 80);
      } catch (e) {
        void logAdd("error", "ssh", String(e));
        return null;
      } finally {
        openingRef.current.delete(slot);
      }
      const replacePane =
        replaceSessionId != null && sessionsRef.current.some((s) => s.id === replaceSessionId)
          ? panesRef.current.find((p) => p.sessionIds.includes(replaceSessionId))
          : undefined;
      const info: SessionInfo = { id, dir: label, kind: "ssh", hostId, label };
      if (pendingExitRef.current.delete(id)) info.disconnected = true;

      if (replacePane && replaceSessionId != null) {
        // 重连复用旧标签位：同一格、同一顺序替换成新会话，不新增标签。
        applySessions((prev) => [...prev.filter((s) => s.id !== replaceSessionId), info]);
        applyPanes((prev) =>
          prev.map((p) =>
            p.id === replacePane.id
              ? {
                  ...p,
                  sessionIds: p.sessionIds.map((x) => (x === replaceSessionId ? id : x)),
                  activeId: id,
                  placeholder: false,
                }
              : p,
          ),
        );
        releaseSessionResources(replaceSessionId);
        setFocus(replacePane.id);
      } else {
        applySessions((prev) => [...prev, info]);
        const live = (p: string | undefined) => !!p && panesRef.current.some((x) => x.id === p);
        let target = paneId ?? focusedPaneIdRef.current;
        if (!live(target)) {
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
      }

      // 终端刚启动时的 banner / 密码提示 / OSC 7 可能早于会话注册到达；输出监听这时
      // 只会把它攒进 pendingOutputRef（拿不到 hostId 没法解析）。注册后在这里补喂
      // 同一份解析逻辑，等 attachHost 再照旧把文本回放到 xterm。
      const pending = pendingOutputRef.current.get(id);
      if (pending && pending.chunks.length > 0) processSshOutput(info, pending.chunks.join(""));
      return id;
    },
    [nextPaneId, processSshOutput, releaseSessionResources],
  );

  /// 断线重连：复用当前会话所在的格子和标签位，替换旧会话而不是新开标签。
  const reconnectSession = useCallback(
    (sessionId: number) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session || session.kind !== "ssh" || session.hostId == null || !session.disconnected) return;
      const pane = panesRef.current.find((p) => p.sessionIds.includes(sessionId));
      if (!pane) return;
      void openSshSession(session.hostId, session.label ?? "", pane.id, sessionId);
    },
    [openSshSession],
  );
  reconnectRef.current = reconnectSession;

  /// 关闭会话：杀 PTY + 销毁 xterm；所属格被掏空就从布局里收拢（少一条多余分隔条）
  const closeSession = useCallback(
    (id: number) => {
      releaseSessionResources(id);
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
    [nextPaneId, releaseSessionResources],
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

  /** 每个格的 DOM（落点命中判定用 getBoundingClientRect 自己算，不依赖原生拖放层） */
  const paneRefs = useRef<Map<string, HTMLElement>>(new Map());
  /** 正在拖的这套 window 监听：卸载 / 新一轮拖拽开始时必须摘掉，别留下悬挂的会话 */
  const chipDragTeardown = useRef<(() => void) | null>(null);
  /** 刚拖完的那一下 click 是拖拽的尾巴，不该再当成"点一下切终端"（带时限，自愈） */
  const suppressSelectUntil = useRef(0);

  /** 指针落在哪个格、落在该格的哪一块 */
  const hitPane = useCallback((x: number, y: number): { paneId: string; edge: DropEdge } | null => {
    for (const [paneId, el] of paneRefs.current) {
      const rect = el.getBoundingClientRect();
      if (pointInRect(rect, x, y)) return { paneId, edge: dropEdgeAt(rect, x, y) };
    }
    return null;
  }, []);

  const applyDrop = useCallback(
    (sessionId: number, paneId: string, edge: DropEdge) => {
      if (edge === "center") moveToPane(sessionId, paneId);
      else splitWith(sessionId, paneId, edge);
    },
    [moveToPane, splitWith],
  );

  /**
   * 开始拖一个会话（面板栏 chip / 格内 tab 条共用）。
   *
   * 用 mousemove/mouseup 而不是 HTML5 拖放：macOS 的 Tauri 壳里 dragover/drop 根本
   * 到不了 DOM（wry 覆写了 AppKit 的拖放回调且 Tauri 的 handler 恒 true，见
   * ../terminal-drag.ts 顶部说明），旧实现单测全绿但真机毫无反应。
   *
   * 位移超过阈值才算「拖」——否则一次普通点击也会闪出落点提示。
   * 移动过程中只调 setDropHint，且落点没变时返回原引用，React 直接 bail out，
   * 所以不需要再套 rAF 合帧。
   */
  const startChipDrag = useCallback(
    (e: ReactMouseEvent, sessionId: number) => {
      if (e.button !== 0) return;
      chipDragTeardown.current?.(); // 上一轮没收干净（比如鼠标在窗口外松开）先清掉
      const startX = e.clientX;
      const startY = e.clientY;
      let lastX = startX;
      let lastY = startY;
      let dragging = false;

      const onMove = (ev: MouseEvent) => {
        lastX = ev.clientX;
        lastY = ev.clientY;
        if (!dragging) {
          if (!exceedsDragThreshold(startX, startY, lastX, lastY)) return;
          dragging = true;
          // 拖过终端上方时别顺手把终端里的文字选中
          document.body.style.userSelect = "none";
          document.body.style.cursor = "grabbing";
        }
        const hit = hitPane(lastX, lastY);
        setDropHint((prev) => {
          if (!hit) return prev === null ? prev : null;
          return prev && prev.paneId === hit.paneId && prev.edge === hit.edge ? prev : hit;
        });
      };

      const finish = (apply: boolean) => {
        detach();
        document.body.style.userSelect = "";
        document.body.style.cursor = "";
        setDropHint(null);
        if (!dragging) return; // 没拖动：这就是一次普通点击，交给 onClick
        suppressSelectUntil.current = Date.now() + 250;
        if (!apply) return;
        // 落点用松手时的坐标算：dropHint 可能还停在上一帧
        const hit = hitPane(lastX, lastY);
        if (hit) applyDrop(sessionId, hit.paneId, hit.edge);
      };

      const onUp = () => finish(true);
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") finish(false);
      };
      const detach = () => {
        chipDragTeardown.current = null;
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        window.removeEventListener("keydown", onKey);
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
      window.addEventListener("keydown", onKey);
      chipDragTeardown.current = detach;
    },
    [applyDrop, hitPane],
  );

  // ===== 工具条动作（供面板栏调用） =====
  /** 刚拖完的那一下 click（面板栏 chip 上 mouseup 后必来的 click）不该再切终端 */
  const dragJustEnded = useCallback(() => Date.now() < suppressSelectUntil.current, []);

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
        h.semantic.dispose();
        h.term.dispose();
      }
      handlesRef.current.delete(s.id);
      pendingOutputRef.current.delete(s.id);
      cwdParsersRef.current.delete(s.id);
      sshPasswordPromptSeenRef.current.delete(s.id);
      sshPasswordAutoSentRef.current.delete(s.id);
      sshPasswordTailRef.current.delete(s.id);
      shellInputTrackersRef.current.delete(s.id);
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
    startChipDrag,
    dragJustEnded,
  });
  actionsRef.current = {
    newTerminal,
    newTerminalInDir,
    select,
    kill,
    killActive,
    killAll,
    split,
    applyPreset,
    startChipDrag,
    dragJustEnded,
  };
  useEffect(() => {
    onToolbar?.({ sessions, activeId, paneCount: panes.length, ...actionsRef.current });
  }, [sessions, activeId, panes.length, onToolbar]);

  /// 右键信号变化：在新目录开会话
  useEffect(() => {
    if (openSignal) void openSession(openSignal.dir);
  }, [openSignal, openSession]);

  /// 主机库连接信号：在底部终端里新开 SSH 会话（认证就在 xterm 中，不新弹窗）
  useEffect(() => {
    if (!openSshSignal) return;
    sshRequestedRef.current = true;
    void openSshSession(openSshSignal.hostId, openSshSignal.label);
  }, [openSshSignal, openSshSession]);

  /// 终端视图可见且没有任何会话时，自动在当前项目根创建一个终端。
  /// 不依赖"隐藏→可见"跳变：启动即展开面板、项目加载完成、收起后再展开等场景都会建；
  /// openSession 内部按格去重，与同一帧的 openSignal 撞车时只会建一个。
  useEffect(() => {
    if (!visible || !defaultDir || sessions.length > 0) return;
    // SSH 刚给出打开信号的那一轮不能顺手再建本地 shell：两者争同一个聚焦格的
    // openingRef，本地先一步就会把 SSH 请求当成重复而吞掉（点主机却得到本地终端）。
    if (sshRequestedRef.current) {
      sshRequestedRef.current = false;
      return;
    }
    void openSession(defaultDir);
  }, [visible, defaultDir, openSession, sessions.length, openSshSignal]);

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

  /// 窗口输出监听（按 id 分发）+ 卸载清理
  useEffect(() => {
    const unlisten = getCurrentWindow().listen<{ id: number; data: string }>("terminal://output", (e) => {
      const { id, data } = e.payload;
      const session = sessionsRef.current.find((s) => s.id === id);
      if (session?.kind === "ssh" && session.hostId != null) processSshOutput(session, data);
      const h = handlesRef.current.get(id);
      if (h) {
        h.term.write(data);
        return;
      }
      // 还没挂上（terminalOpen 刚返回、React 尚未 commit）：先攒着，
      // 由 attachHost 建好实例后回放——否则新终端首屏是空的
      const queue = pendingOutputRef.current.get(id) ?? { chunks: [], chars: 0 };
      queue.chunks.push(data);
      queue.chars += data.length;
      // 超限时从最旧的开始丢：丢弃窗口只可能发生在异常场景里，此时保留最近的
      // 提示符比保留古老的 banner 更有用
      while (queue.chunks.length > 1 && (queue.chunks.length > PENDING_CHUNKS_MAX || queue.chars > PENDING_CHARS_MAX)) {
        queue.chars -= queue.chunks.shift()!.length;
      }
      pendingOutputRef.current.set(id, queue);
    });

    const unlistenExit = getCurrentWindow().listen<{ id: number }>("terminal://exit", (e) => {
      const { id } = e.payload;
      if (sessionsRef.current.some((s) => s.id === id)) {
        applySessions((prev) => prev.map((s) => (s.id === id ? { ...s, disconnected: true } : s)));
      } else {
        // exit 可能早于 terminalOpen 返回到达：先记下，open*Session 挂上时会补「已断开」
        pendingExitRef.current.add(id);
      }
    });

    return () => {
      void unlisten.then((fn) => fn());
      void unlistenExit.then((fn) => fn());
      // 卸载时可能正拖着一个会话：不摘监听，松手会落在已经拆掉的组件上
      chipDragTeardown.current?.();
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      for (const [id, h] of handlesRef.current) {
        h.detachIme();
        h.ro.disconnect();
        h.semantic.dispose();
        h.term.dispose();
        void terminalClose(id);
      }
      handlesRef.current.clear();
      hostRefs.current.clear();
      pendingOutputRef.current.clear();
      cwdParsersRef.current.clear();
      sshPasswordPromptSeenRef.current.clear();
      sshPasswordAutoSentRef.current.clear();
      sshPasswordTailRef.current.clear();
      shellInputTrackersRef.current.clear();
    };
  }, [processSshOutput]);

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
            fitTerminal(existing.term, existing.fit, node);
          } catch {
            /* 容器还没布局完 */
            return;
          }
          // 换格/重排后行列可能没变：不必为此再发一次 IPC
          if (existing.term.rows === existing.lastRows && existing.term.cols === existing.lastCols) return;
          existing.lastRows = existing.term.rows;
          existing.lastCols = existing.term.cols;
          void terminalResize(id, existing.term.rows, existing.term.cols);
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
        // 语义高亮用 xterm registerDecoration（experimental API）；不开启会在调用时抛错
        allowProposedApi: true,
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
      const semantic = attachSemanticHighlights(term);
      try {
        fitTerminal(term, fit, node);
      } catch {
        /* 容器暂不可见 */
      }
      const textarea = term.textarea;
      term.onData((d) => {
        void terminalInput(id, d);
        sshPasswordAutoSentRef.current.delete(id);
        const sess = sessionsRef.current.find((s) => s.id === id);
        if (sess?.kind === "ssh" && sess.hostId != null) {
          let tracker = shellInputTrackersRef.current.get(id);
          if (!tracker) {
            tracker = createShellInputTracker();
            shellInputTrackersRef.current.set(id, tracker);
          }
          const args = tracker.feed(d);
          for (const arg of args) onHostCdArgRef.current?.(id, sess.hostId, arg);
          // Tab 补全 / 方向键历史回放会改掉 shell 行内容，输入侧 tracker 不知道补全后的文字。
          // 这时读 xterm 当前输入行（含提示符）兜底：只认提示符后的 cd token。
          if (args.length === 0 && (d.includes("\r") || d.includes("\n"))) {
            const buf = term.buffer?.active;
            if (buf) {
              const line = buf.getLine(buf.baseY + buf.cursorY);
              if (line) {
                const screenLine = line.translateToString(true).slice(0, buf.cursorX);
                const fallback = extractCdFromTerminalLine(screenLine);
                if (fallback !== null) onHostCdArgRef.current?.(id, sess.hostId, fallback);
              }
            }
          }
        }
      });
      // 输入法：合成中的按键与「确认候选词」那次按键的尾巴都不能交给 xterm，
      // 否则会把拼音或空格/回车重复发到 PTY（详见 terminal-ime.ts）
      const ime = createImeKeyFilter();
      textarea?.addEventListener("compositionstart", ime.onCompositionStart);
      textarea?.addEventListener("compositionend", ime.onCompositionEnd);
      term.attachCustomKeyEventHandler((e) => {
        if (!ime.shouldHandle(e)) return false;
        // 断开的 SSH 会话里按 Enter = 重连（xterm 此时还在，把回车发给死 PTY 没意义）。
        if (e.type === "keydown" && (e.key === "Enter" || e.code === "NumpadEnter")) {
          const sess = sessionsRef.current.find((s) => s.id === id);
          if (sess?.disconnected && sess.kind === "ssh") {
            e.preventDefault();
            reconnectRef.current(id);
            return false;
          }
        }
        return true;
      });

      // 一个格一次容器变化 = 一次 fit + 一次 IPC。拖分隔条时 ResizeObserver 会按
      // 帧连发（4 格就是每秒上百次 invoke，Rust 那边还要抢全局 sessions 锁做 ioctl），
      // 所以这里合帧到 rAF，并且行列没变就什么都不发。
      let pendingFrame = 0;
      const sync = () => {
        pendingFrame = 0;
        const h = handlesRef.current.get(id);
        if (!h) return;
        try {
          fitTerminal(term, fit, node);
        } catch {
          return; // 容器暂不可见（折叠/切走），下次容器变化再算
        }
        if (term.rows === h.lastRows && term.cols === h.lastCols) return;
        h.lastRows = term.rows;
        h.lastCols = term.cols;
        void terminalResize(id, term.rows, term.cols);
      };
      const ro = new ResizeObserver(() => {
        if (pendingFrame !== 0) return;
        pendingFrame = requestAnimationFrame(sync);
      });
      ro.observe(node);
      handlesRef.current.set(id, {
        term,
        fit,
        ro,
        lastRows: term.rows,
        lastCols: term.cols,
        semantic,
        detachIme: () => {
          if (pendingFrame !== 0) cancelAnimationFrame(pendingFrame);
          textarea?.removeEventListener("compositionstart", ime.onCompositionStart);
          textarea?.removeEventListener("compositionend", ime.onCompositionEnd);
        },
      });
      // 新会话挂载即聚焦（只有落在聚焦格里才抢焦点，别把用户正在输入的终端抢走）
      const pane = panesRef.current.find((p) => p.sessionIds.includes(id));
      if (!pane || pane.id === focusedPaneIdRef.current) term.focus();
      // 回放挂载前攒下的输出（terminalOpen 返回与本次 commit 之间 shell 已经打印的）
      const buffered = pendingOutputRef.current.get(id);
      if (buffered) {
        pendingOutputRef.current.delete(id);
        if (buffered.chunks.length > 0) term.write(buffered.chunks.join(""));
      }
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
      document.body.dataset.resize = dir === "col" ? "x" : "y";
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
      delete document.body.dataset.resize;
      setSashDragging(false);
    };
    const onBlur = () => {
      sashDrag.current = null;
      setSashDragging(false);
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("blur", onBlur);
      delete document.body.dataset.resize;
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
    const activeSession = sessions.find((s) => s.id === paneActive) ?? null;
    const hint = dropHint?.paneId === paneId ? dropHint.edge : null;
    return (
      <div
        className={`term-pane ${paneId === focusedPaneId ? "focused" : ""} ${hint ? `drop-${hint}` : ""}`}
        data-active-session-id={paneActive ?? undefined}
        ref={(el) => {
          if (el) paneRefs.current.set(paneId, el);
          else paneRefs.current.delete(paneId);
        }}
        onMouseDown={() => focusPane(paneId)}
      >
        {sessionIds.length > 0 && (
          <div className="term-pane-tabs">
            {sessionIds.map((id) => {
              const sess = sessions.find((s) => s.id === id);
              const label = sess ? sessionLabel(sess) : "";
              return (
                <span
                  key={id}
                  className={`term-pane-tab ${id === paneActive ? "active" : ""} ${sess?.disconnected ? "disconnected" : ""}`}
                  role="button"
                  tabIndex={0}
                  title={label}
                  onClick={() => {
                    // 拖拽松手后浏览器还会补一次 click：别把它当成"点一下切终端"
                    if (dragJustEnded()) return;
                    select(id);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      select(id);
                    }
                  }}
                  onMouseDown={(e) => {
                    // 别抢 xterm 的焦点，但要让 pointer 拖拽拿得到起点
                    if (e.button === 0) startChipDrag(e, id);
                  }}
                >
                  <SessionKindIcon kind={sess?.kind} />
                  <span className="term-pane-tab-name">{label}</span>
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
        {activeSession?.disconnected && (
          <div className="term-disconnected" role="status">
            <span className="term-disconnected-text">
              {activeSession.kind === "ssh"
                ? t("term.sshDisconnected", { name: sessionLabel(activeSession) })
                : t("term.localExited")}
            </span>
            {activeSession.kind === "ssh" && activeSession.hostId != null && (
              <button
                type="button"
                className="term-disconnected-btn"
                onClick={() => reconnectSession(activeSession.id)}
              >
                {t("term.reconnect")}
              </button>
            )}
            <button type="button" className="term-disconnected-btn" onClick={() => closeSession(activeSession.id)}>
              {t("term.close")}
            </button>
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
              <span
                className="term-sash"
                data-resize={node.dir === "col" ? "x" : "y"}
                onMouseDown={(e) => startSashDrag(e, path, i - 1, node.dir, node.sizes)}
              />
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
      {/* multi 只决定「聚焦描边」画不画：单格时没有"拆哪个格"的歧义，
          那圈强调色描边是纯噪声（用户报的"终端为什么有一个线框"）。
          .focused 类本身始终照旧施加，聚焦语义与测试判据都不变 */}
      <div className={`term-layout ${panes.length > 1 ? "multi" : ""}`}>{renderNode(layout, [])}</div>
      {/* 全部关光时给全局提示；还有别的终端在跑时，空格自己显示「新建」按钮 */}
      {sessions.length === 0 && <div className="terminal-hint">{t("term.hint")}</div>}
    </div>
  );
});
