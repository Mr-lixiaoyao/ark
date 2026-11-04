/**
 * 文件/目录被拖动搬运之后，已打开的标签要跟着改路径。
 *
 * 不改的后果：标签还指着旧路径，⌘S 会把内容写回旧位置、把刚搬走的文件"复活"一份；
 * 而直接关掉标签又会丢掉未保存的改动。所以只做路径改写——App 侧另有守卫，
 * 范围内存在有未保存改动的标签时直接拒绝这次移动。
 */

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
}

function baseNameOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? path : path.slice(i + 1);
}

/**
 * 后端返回的「实际创建路径」按源顺序排列，逐个配对即可。
 * 数量对不上说明有源搬运失败（后端只报整体失败，部分失败是静默跳过的），
 * 这时宁可不改标签，也不能按顺序错位地猜——猜错会把标签指向别的文件。
 */
export function movePairs(sources: string[], created: string[]): MovePair[] | null {
  if (created.length !== sources.length) return null;
  return sources.map((from, i) => ({ from, to: created[i] }));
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
 * diff 标签直接关掉：它的 original/modified 两侧都按旧路径取内容，改路径没有意义。
 */
export function remapTabsAfterMove<T extends MovableTab>(
  tabs: T[],
  pairs: MovePair[],
): { tabs: T[]; idMap: Map<string, string | null> } | null {
  if (pairs.length === 0) return null;
  const idMap = new Map<string, string | null>();
  const next: T[] = [];
  for (const tab of tabs) {
    const pair = pairFor(tab.path, pairs);
    if (!pair) {
      next.push(tab);
      continue;
    }
    idMap.set(tab.tabId, null);
    if (tab.kind === "diff") continue;
    const path = pair.to + tab.path.slice(pair.from.length);
    const moved = { ...tab, path, name: baseNameOf(path), tabId: path };
    idMap.set(tab.tabId, path);
    next.push(moved);
  }
  if (idMap.size === 0) return null;
  return { tabs: next, idMap };
}
