import type { TreeNode } from "./api";

/** 文件树排序方式（持久化在设置里） */
export type SortKey = "name" | "modified" | "type";

const byName = (a: TreeNode, b: TreeNode) =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });

/** 扩展名（不含点，小写）；无扩展名返回空串 */
function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  // 开头的点不算扩展名（.env 是无扩展名的点文件）
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

/**
 * 目录恒在前，组内按 key 排：
 * - modified：新改动的在前（找不到 mtime 的按最旧算）
 * - type：按扩展名分组，同名再按名
 */
export function sortNodes(nodes: TreeNode[], key: SortKey): TreeNode[] {
  const compare = (a: TreeNode, b: TreeNode): number => {
    const aDir = a.kind === "dir";
    const bDir = b.kind === "dir";
    if (aDir !== bDir) return aDir ? -1 : 1;
    if (!aDir) {
      if (key === "modified") {
        const d = (b.mtime ?? 0) - (a.mtime ?? 0);
        if (d !== 0) return d;
      } else if (key === "type") {
        const d = extOf(a.name).localeCompare(extOf(b.name));
        if (d !== 0) return d;
      }
    }
    return byName(a, b);
  };
  return [...nodes].sort(compare);
}
