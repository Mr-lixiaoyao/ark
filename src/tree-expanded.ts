/**
 * 文件树展开状态的持久化（按项目各存一份）。
 *
 * 放 localStorage 而不是设置表：它是纯界面状态、每个项目一份，
 * 而 settings 是全局键值对（塞进去要拼一个 path→expanded 的大 JSON）。
 */
export interface ExpandedStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const KEY_PREFIX = "ark.tree.expanded.v1:";

export function expandedKey(projectPath: string): string {
  return `${KEY_PREFIX}${projectPath}`;
}

/** 项目内的路径才认：项目文件夹改名/移动后，旧记录会带着别的根，别拿来展开 */
function inProject(projectPath: string, p: string): boolean {
  return p === projectPath || p.startsWith(projectPath + "/");
}

export function loadExpanded(store: ExpandedStore, projectPath: string): Set<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(store.getItem(expandedKey(projectPath)) ?? "null");
  } catch {
    return new Set();
  }
  if (!Array.isArray(parsed)) return new Set();
  return new Set(
    parsed.filter((p): p is string => typeof p === "string" && inProject(projectPath, p)),
  );
}

export function saveExpanded(store: ExpandedStore, projectPath: string, expanded: Iterable<string>): void {
  const list = [...new Set([...expanded].filter((p) => inProject(projectPath, p)))].sort();
  try {
    store.setItem(expandedKey(projectPath), JSON.stringify(list));
  } catch {
    // 隐私模式/配额满：展开状态丢了不影响功能，别让它冒泡打断点击
  }
}
