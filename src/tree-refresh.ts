import type { TreeNode } from "./api";
import { isPathInProject } from "./tree-reveal";

/**
 * 文件树增量刷新：把 watcher 报来的变更路径折算成「需要重读的目录」。
 *
 * 为什么不整树刷新：清空 childrenMap 会让所有已展开目录的子节点当场卸载，
 * 树塌回只剩根节点再逐层长回来——视觉上就是整块闪一下、滚动位置也被顶回顶部。
 * 一个文件被保存，真正需要重读的只有它所在的那个目录。
 */

/** 批量重读的返回（与 Rust 侧 DirListing 对应）；nodes 为 null 表示目录已不存在 */
export interface DirListing {
  path: string;
  nodes: TreeNode[] | null;
}

/** 统一分隔符，用于比较父子关系（Windows 路径来自 Rust 时是反斜杠） */
function norm(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

/** 路径的父目录；顶层路径（无父目录）返回空串 */
export function parentDirOf(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i <= 0 ? "" : path.slice(0, i);
}

/** path 是否位于 dir 之下（直接或间接子项） */
function isUnder(path: string, dir: string): boolean {
  return norm(path).startsWith(`${norm(dir)}/`);
}

/**
 * 变更路径 → 需要重读的目录。
 * · 只收「已加载」的目录：未展开的目录没有渲染内容，展开时自然会读到最新，不必现在读；
 * · 变更路径本身也可能是已展开的目录（目录被删/整体重建），一并重读；
 * · 项目外的路径直接丢弃（拖入的文件、symlink 指出去的目标）。
 */
export function affectedDirs(
  projectPath: string,
  changedPaths: string[],
  isLoadedDir: (dir: string) => boolean,
): string[] {
  const targets = new Set<string>();
  for (const path of changedPaths) {
    if (!path || !isPathInProject(projectPath, path)) continue;
    const parent = parentDirOf(path);
    if (parent && isLoadedDir(parent)) targets.add(parent);
    if (isLoadedDir(path)) targets.add(path);
  }
  return [...targets];
}

/** 两个目录列表是否完全一致（一致就跳过 setState：避免整树重渲染与状态抖动） */
export function sameListing(cached: TreeNode[] | undefined, next: TreeNode[]): boolean {
  if (!cached || cached.length !== next.length) return false;
  return cached.every((node, i) => {
    const other = next[i];
    return (
      node.path === other.path &&
      node.name === other.name &&
      node.kind === other.kind &&
      node.mtime === other.mtime &&
      node.status === other.status
    );
  });
}

function removeSubtreeInPlace(map: Map<string, TreeNode[]>, dir: string): void {
  map.delete(dir);
  for (const key of [...map.keys()]) {
    if (isUnder(key, dir)) map.delete(key);
  }
}

/** 删除 dir 自身及其整棵子树的缓存；无变化返回 null */
export function removeSubtree(map: Map<string, TreeNode[]>, dir: string): Map<string, TreeNode[]> | null {
  if (!map.has(dir) && ![...map.keys()].some((key) => isUnder(key, dir))) return null;
  const next = new Map(map);
  removeSubtreeInPlace(next, dir);
  return next;
}

/**
 * 目录重新读取后清掉失效缓存：dir 下已不存在的子目录（含其整棵子树）不能再留着，
 * 否则它被重新创建时会命中旧缓存、展开后显示过期内容。
 */
export function pruneStaleDirs(
  map: Map<string, TreeNode[]>,
  dir: string,
  aliveDirPaths: Iterable<string>,
): Map<string, TreeNode[]> | null {
  const alive = new Set<string>();
  for (const path of aliveDirPaths) alive.add(norm(path));
  let next: Map<string, TreeNode[]> | null = null;
  for (const key of map.keys()) {
    if (parentDirOf(key) !== dir) continue; // 只看直接子目录，更深层由各自的父目录负责
    if (alive.has(norm(key))) continue;
    next = next ?? new Map(map);
    removeSubtreeInPlace(next, key);
  }
  return next;
}

/** 用新列表替换 dir 的缓存并清理失效子目录；无变化返回 null */
export function mergeDirListing(
  map: Map<string, TreeNode[]>,
  dir: string,
  nodes: TreeNode[],
): Map<string, TreeNode[]> | null {
  const unchanged = sameListing(map.get(dir), nodes);
  const pruned = pruneStaleDirs(
    map,
    dir,
    nodes.filter((n) => n.kind === "dir").map((n) => n.path),
  );
  if (unchanged) return pruned;
  const next = pruned ?? new Map(map);
  next.set(dir, nodes);
  return next;
}

/**
 * 把一批目录读取结果并入树缓存。纯函数：无变化时原样返回入参引用，
 * 调用方据此跳过 setState（同一文件反复保存不会引起任何重渲染）。
 * 项目根也是缓存里的普通一项（键为 projectPath），所以根与子目录共用同一套
 * 替换/失效规则，一次提交就能保证两者一致。
 */
export function applyDirListings(
  projectPath: string,
  map: Map<string, TreeNode[]>,
  listings: DirListing[],
): { map: Map<string, TreeNode[]>; changed: boolean } {
  if (!listings.length) return { map, changed: false };
  // 一批只扫描一次缓存。逐目录 prune 会在大量目录展开时退化到平方级。
  const alive = new Map<string, Set<string>>();
  const gone = new Set<string>();
  let next = map;
  for (const { path, nodes } of listings) {
    if (!nodes) {
      if (path !== projectPath) gone.add(norm(path));
      continue;
    }
    alive.set(norm(path), new Set(nodes.filter((n) => n.kind === "dir").map((n) => norm(n.path))));
    if (!sameListing(map.get(path), nodes)) {
      if (next === map) next = new Map(map);
      next.set(path, nodes);
    }
  }
  for (const key of next.keys()) {
    const path = norm(key);
    const siblings = alive.get(parentDirOf(path));
    if (siblings && !siblings.has(path)) gone.add(path);
  }
  // 同一批中的过期子目录结果不能复活已被父目录删除的子树。
  if (gone.size) {
    for (const key of next.keys()) {
      for (let path = norm(key); path; path = parentDirOf(path)) {
        if (!gone.has(path)) continue;
        if (next === map) next = new Map(map);
        next.delete(key);
        break;
      }
    }
  }
  return { map: next, changed: next !== map };
}
