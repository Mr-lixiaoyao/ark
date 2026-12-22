/**
 * 终端面板的公共类型与纯工具函数。
 *
 * 拆出来的原因：`App.tsx` 要用 `TermToolbar` / `SessionInfo` / `baseName`，如果直接从
 * `TerminalPane.tsx` import，就会把 xterm 与 4 个 addon 静态拖进首屏 chunk（实测
 * 入口 chunk 223KB gzip 里的 68KB 是 xterm）。类型用 `import type` 无害，但
 * `baseName` 这种运行时函数不行——于是它单独住在这里，TerminalPane 再 re-export 给
 * 测试与旧调用方。
 */
import type { LayoutPreset, SplitDir } from "./terminal-layout";
import type { MouseEvent as ReactMouseEvent } from "react";

export interface SessionInfo {
  id: number;
  /** 本地会话用目录；SSH 会话没有本地目录（dir 仍作 path 提示用，不参与标题）。 */
  dir: string;
  /** 省略 = local（兼容已有测试夹具） */
  kind?: "local" | "ssh";
  /** SSH 会话所属主机（用于重连、主机行状态与 chip 区分） */
  hostId?: number;
  /** SSH 会话显示名（主机 label；本地会话允许为空） */
  label?: string;
  /** ssh / shell 进程已退出，屏幕保留；前端据此显示「已断开」与重连 */
  disconnected?: boolean;
}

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
  /** 在面板栏 chip 上按下就开始拖（拖到格子中间=移入，边缘=在那一侧拆出新格） */
  startChipDrag: (e: ReactMouseEvent, sessionId: number) => void;
  /** 判断这次 click 是不是刚拖完的尾巴（是就别再当"点一下切终端"） */
  dragJustEnded: () => boolean;
}

/** 目录 → 显示名（终端 chip / 面板标题用） */
export function baseName(dir: string): string {
  const trimmed = dir.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed || "/";
}

/** chip / 格内标签显示名：SSH 用主机 label，本地用目录名（保留旧行为）。 */
export function sessionLabel(s: SessionInfo): string {
  return s.kind === "ssh" ? (s.label ?? `主机 #${s.hostId ?? "?"}`) : baseName(s.dir);
}

/** 当前聚焦会话若是未断开的 SSH 会话，返回其 hostId；否则返回 null。 */
export function activeSshHostId(sessions: SessionInfo[], activeId: number | null): number | null {
  const active = sessions.find((s) => s.id === activeId);
  return active?.kind === "ssh" && active.hostId != null && !active.disconnected ? active.hostId : null;
}
