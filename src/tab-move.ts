import type { MoveResult } from "./api";

export interface MovePair {
  from: string;
  to: string;
}

/** 只关心这几个字段：调用方传真实的 Tab 联合类型即可 */
export interface MovableTab {
  kind: "file" | "diff";
  tabId: string;
  path: string;
  name: string;
  remote?: unknown;
  dirty?: boolean;
  restoredDraft?: string;
  content?: string | null;
  worktree?: string;
}

function baseNameOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1);
}

export function movePairs(results: MoveResult[]): MovePair[] {
  return results.flatMap(({ from, to }) => to === null ? [] : [{ from, to }]);
}

/** 最长匹配：搬 src 时 src/a/b.ts 要按 src 这一对来改，不能先命中某个更短的前缀 */
function pairFor(path: string, pairs: MovePair[]): MovePair | null {
  let best: MovePair | null = null;
  for (const pair of pairs) {
    const hit = path === pair.from || path.startsWith(`${pair.from}/`);
    if (!hit) continue;
    if (!best || pair.from.length > best.from.length) best = pair;
  }
  return best;
}

/**
 * 标签跟随移动结果；返回 null 表示没有标签受影响（调用方跳过 setState）。
 * idMap 供调用方同步 activeTabId：值 null 表示该标签被关掉了。
 * 干净 diff 随旧路径关闭。移动期间新增的输入和其他窗口的未保存内容必须带到新编辑器。
 */
export function remapTabsAfterMove<T extends MovableTab>(
  tabs: T[],
  pairs: MovePair[],
  liveContents?: ReadonlyMap<string, string>,
): { tabs: T[]; idMap: Map<string, string | null> } | null {
  if (pairs.length === 0) return null;
  const idMap = new Map<string, string | null>();
  const next: T[] = [];
  for (const tab of tabs) {
    const pair = tab.remote ? null : pairFor(tab.path, pairs);
    if (!pair) {
      next.push(tab);
      continue;
    }
    const path = pair.to + tab.path.slice(pair.from.length);
    const live = liveContents?.get(tab.tabId) ?? (tab.dirty ? tab.restoredDraft : undefined);
    const baseline = tab.kind === "file" ? tab.content : tab.worktree;
    const keepDraft = tab.dirty || (live !== undefined && live !== baseline);
    if (tab.kind === "diff" && !keepDraft) {
      idMap.set(tab.tabId, null);
      continue;
    }
    const tabId = tab.kind === "diff" ? path + "@@diff" : path;
    const moved = { ...tab, path, name: baseNameOf(path), tabId };
    if (keepDraft) {
      // 路径同时是 React key，重挂载时只用实时文本作初值，保留磁盘版本作为比较基准。
      moved.dirty = true;
      moved.restoredDraft = live;
      if (tab.kind === "diff") {
        Object.assign(moved, { repoRoot: undefined, relPath: undefined, refreshVersion: 0 });
      } else {
        Object.assign(moved, { reloadToken: 0 });
      }
    } else {
      // 用户撤销编辑回到磁盘内容后，不能在重挂载时再次恢复旧草稿。
      delete moved.restoredDraft;
    }
    idMap.set(tab.tabId, tabId);
    next.push(moved);
  }
  if (idMap.size === 0) return null;
  return { tabs: next, idMap };
}
