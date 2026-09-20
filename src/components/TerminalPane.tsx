import { memo, useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { logAdd, terminalClose, terminalInput, terminalOpen, terminalResize } from "../api";
import { createImeKeyFilter } from "../terminal-ime";
import { useT } from "../i18n";

export interface SessionInfo {
  id: number;
  dir: string;
}

/** 暴露给面板栏的终端操作（VS Code 式工具条） */
export interface TermToolbar {
  sessions: SessionInfo[];
  activeId: number | null;
  newTerminal: () => void;
  newTerminalInDir: (dir: string) => void;
  select: (id: number) => void;
  kill: (id: number) => void;
  killActive: () => void;
  killAll: () => void;
  split: () => void;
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

export function baseName(dir: string): string {
  const trimmed = dir.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed || "/";
}

export const TerminalPane = memo(function TerminalPane({ defaultDir, openSignal, visible, onToolbar, onLastSessionClosed }: Props) {
  const t = useT();
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  /** 拆分对：[原会话, 新会话]，仅当活动会话属于该对时并排显示 */
  const [splitPair, setSplitPair] = useState<[number, number] | null>(null);

  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const handlesRef = useRef<Map<number, TermHandle>>(new Map());
  const defaultDirRef = useRef(defaultDir);
  defaultDirRef.current = defaultDir;
  const hostRefs = useRef<Map<number, HTMLDivElement>>(new Map());
  /** 建会话进行中标记：防止同一帧内 visible 自动建 + openSignal 建出两个会话 */
  const openingRef = useRef(false);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;

  /// 新建一个会话（先建 PTY 拿到 id，再挂 xterm），返回新会话 id
  const openSession = useCallback(async (dir: string): Promise<number | null> => {
    if (openingRef.current) return null;
    openingRef.current = true;
    let id: number;
    try {
      id = await terminalOpen(dir, 24, 80);
    } catch (e) {
      void logAdd("error", "terminal", String(e));
      return null;
    } finally {
      openingRef.current = false;
    }
    setSessions((prev) => [...prev, { id, dir }]);
    setActiveId(id);
    return id;
  }, []);

  /// 关闭会话：杀 PTY + 销毁 xterm + 断开 ResizeObserver
  const closeSession = useCallback((id: number) => {
    void terminalClose(id);
    const h = handlesRef.current.get(id);
    if (h) {
      h.ro.disconnect();
      h.term.dispose();
    }
    handlesRef.current.delete(id);
    hostRefs.current.delete(id);
    setSplitPair((prev) => (prev && (prev[0] === id || prev[1] === id) ? null : prev));
    setSessions((prev) => {
      const remaining = prev.filter((s) => s.id !== id);
      if (activeIdRef.current === id) {
        setActiveId(remaining.length > 0 ? remaining[remaining.length - 1].id : null);
      }
      return remaining;
    });
  }, []);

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

  /// 切换会话；切到拆分对之外的会话时退出拆分视图
  const select = useCallback((id: number) => {
    setActiveId(id);
    setSplitPair((prev) => (prev && prev[0] !== id && prev[1] !== id ? null : prev));
    // 等布局完成（display 切换）后再聚焦新会话，让用户直接输入
    requestAnimationFrame(() => handlesRef.current.get(id)?.term.focus());
  }, []);

  const kill = useCallback((id: number) => closeSession(id), [closeSession]);

  const killActive = useCallback(() => {
    const id = activeIdRef.current;
    if (id != null) closeSession(id);
  }, [closeSession]);

  const killAll = useCallback(() => {
    for (const s of sessionsRef.current) closeSession(s.id);
  }, [closeSession]);

  /// 拆分终端：在活动会话同目录开新会话，并与其并排显示
  const split = useCallback(async () => {
    const prevId = activeIdRef.current;
    const base = sessionsRef.current.find((s) => s.id === prevId);
    const dir = base?.dir ?? defaultDirRef.current;
    if (!dir) return;
    const id = await openSession(dir);
    if (id != null && prevId != null) setSplitPair([prevId, id]);
  }, [openSession]);

  /// 向面板栏同步工具条状态
  const actionsRef = useRef({ newTerminal, newTerminalInDir, select, kill, killActive, killAll, split });
  actionsRef.current = { newTerminal, newTerminalInDir, select, kill, killActive, killAll, split };
  useEffect(() => {
    onToolbar?.({ sessions, activeId, ...actionsRef.current });
  }, [sessions, activeId, onToolbar]);

  /// 右键信号变化：在新目录开会话
  useEffect(() => {
    if (openSignal) void openSession(openSignal.dir);
  }, [openSignal, openSession]);

  /// 终端视图可见且没有任何会话时，自动在当前项目根创建一个终端。
  /// 不依赖"隐藏→可见"跳变：启动即展开面板、项目加载完成、收起后再展开等场景都会建；
  /// openingRef 防止与同一帧内的 openSignal 建重。
  useEffect(() => {
    if (!visible || !defaultDir || sessions.length > 0 || openingRef.current) return;
    void openSession(defaultDir);
  }, [visible, defaultDir, openSession]);

  /// 面板从收起变为可见时，把焦点还给活动终端
  useEffect(() => {
    if (!visible) return;
    const id = activeIdRef.current;
    if (id != null) handlesRef.current.get(id)?.term.focus();
  }, [visible]);

  // 原生菜单 ⌘A：xterm 的 textarea 只是输入代理，需调用缓冲区全选 API。
  useEffect(() => {
    const selectAll = () => {
      const id = activeIdRef.current;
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
    };
  }, []);

  /// 会话宿主挂载：创建 xterm 并绑定；卸载（node=null）时断开 RO 防泄漏
  const attachHost = useCallback(
    (id: number) => (node: HTMLDivElement | null) => {
      if (!node) return;
      if (handlesRef.current.has(id)) return;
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
      // 新会话挂载即聚焦：让用户可以直接输入命令
      term.focus();
    },
    [],
  );

  const pairValid =
    splitPair !== null &&
    sessions.some((s) => s.id === splitPair[0]) &&
    sessions.some((s) => s.id === splitPair[1]);
  const pairActive = pairValid && activeId !== null && (activeId === splitPair![0] || activeId === splitPair![1]);
  const isShown = (id: number) => (pairActive ? id === splitPair![0] || id === splitPair![1] : id === activeId);

  return (
    <div className="terminal-wrap">
      <div className={`term-hosts ${pairActive ? "split" : ""}`}>
        {sessions.map((s) => (
          <div
            key={s.id}
            className={`term-host ${isShown(s.id) ? "active" : ""} ${s.id === activeId ? "focused" : ""}`}
            onMouseDown={() => {
              if (s.id !== activeIdRef.current) {
                setActiveId(s.id);
                requestAnimationFrame(() => handlesRef.current.get(s.id)?.term.focus());
              }
            }}
            ref={attachHost(s.id)}
          />
        ))}
        {sessions.length === 0 && (
          <div className="terminal-hint">
            {t("term.hint")}
          </div>
        )}
      </div>
    </div>
  );
});
