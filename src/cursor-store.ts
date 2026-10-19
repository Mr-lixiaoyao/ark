import { useSyncExternalStore } from "react";

/// 编辑器光标的极简外部 store。
///
/// 为什么不让 App.tsx 用 useState 存：光标每移动一格都会更新，而 App 是全应用
/// 唯一的状态编排组件——一次 setState 就会重渲染整棵树（文件树、全部编辑格、
/// 状态栏……）。真正的消费者只有状态栏那一行「行:列」，用 useSyncExternalStore
/// 让订阅者自己重渲染，可以完全不惊动上层。
export interface CursorPosition {
  line: number;
  col: number;
}

let current: CursorPosition | null = null;
const listeners = new Set<() => void>();

/** 写入光标位置（位置没变时什么都不做，Monaco 会重复派发同一位置） */
export function setCursorStore(pos: CursorPosition | null): void {
  if (current === pos) return;
  if (current && pos && current.line === pos.line && current.col === pos.col) return;
  current = pos;
  for (const listener of listeners) listener();
}

export function getCursorSnapshot(): CursorPosition | null {
  return current;
}

export function subscribeCursor(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 状态栏用：订阅光标位置 */
export function useCursor(): CursorPosition | null {
  return useSyncExternalStore(subscribeCursor, getCursorSnapshot, getCursorSnapshot);
}
