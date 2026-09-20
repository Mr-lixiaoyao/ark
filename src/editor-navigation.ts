export type EditorLocation = {
  tabId: string;
  path: string;
  line: number;
  column: number;
};

export type EditorNavigationState = {
  entries: EditorLocation[];
  index: number;
};

export const EMPTY_EDITOR_NAVIGATION: EditorNavigationState = { entries: [], index: -1 };

function samePosition(a: EditorLocation, b: EditorLocation): boolean {
  return a.tabId === b.tabId && a.line === b.line && a.column === b.column;
}

/**
 * 在发生显式文件/定义跳转时记录历史。current 会先覆盖当前槽位，确保用户在
 * 文件内移动光标后再跳走，回退能回到刚才真正停留的位置。
 */
export function recordEditorNavigation(
  state: EditorNavigationState,
  current: EditorLocation | null,
  target: EditorLocation,
): EditorNavigationState {
  let entries = state.entries.slice(0, state.index + 1);
  let index = state.index;

  if (current) {
    if (index >= 0 && entries[index]?.tabId === current.tabId) {
      entries[index] = current;
    } else {
      entries.push(current);
      index = entries.length - 1;
    }
  }

  if (index >= 0 && samePosition(entries[index], target)) return { entries, index };
  entries.push(target);
  return { entries, index: entries.length - 1 };
}

/** 回退/前进前同步当前光标，但不新增历史条目。 */
export function syncEditorNavigation(
  state: EditorNavigationState,
  current: EditorLocation | null,
): EditorNavigationState {
  if (!current || state.index < 0 || state.entries[state.index]?.tabId !== current.tabId) return state;
  const entries = [...state.entries];
  entries[state.index] = current;
  return { entries, index: state.index };
}

export function stepEditorNavigation(
  state: EditorNavigationState,
  delta: -1 | 1,
): { state: EditorNavigationState; target: EditorLocation | null } {
  const index = state.index + delta;
  if (index < 0 || index >= state.entries.length) return { state, target: null };
  return { state: { entries: state.entries, index }, target: state.entries[index] };
}

export function editorNavigationAvailability(state: EditorNavigationState): { back: boolean; fwd: boolean } {
  return { back: state.index > 0, fwd: state.index >= 0 && state.index < state.entries.length - 1 };
}
