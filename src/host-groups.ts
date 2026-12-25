/** WindTerm 的 group 字符串用 `>` 表示子目录，例如「本地虚拟机>k8s」。 */
export interface HostGroupNode<T> {
  key: string;
  label: string;
  items: T[];
  children: HostGroupNode<T>[];
  /** 含所有子目录的 host 总数 */
  count: number;
}

export function groupPath(groupName: string | null | undefined): string[] {
  return (groupName ?? "")
    .split(">")
    .map((part) => part.trim())
    .filter(Boolean);
}

export function inHostGroup(path: string, root: string): boolean {
  return path === root || path.startsWith(root + ">");
}

export function allHostGroupKeys(hosts: Array<{ group_name?: string | null }>, folders: string[] = []): string[] {
  const keys = new Set(folders);
  for (const host of hosts) {
    let key = "";
    for (const part of groupPath(host.group_name)) {
      key = key ? `${key}>${part}` : part;
      keys.add(key);
    }
  }
  return [...keys];
}

export function buildHostGroups<T extends { group_name?: string | null }>(
  hosts: T[],
  folders: string[] = [],
): { groups: HostGroupNode<T>[]; ungrouped: T[] } {
  const groups: HostGroupNode<T>[] = [];
  const nodes = new Map<string, HostGroupNode<T>>();
  const ungrouped: T[] = [];

  const add = (path: string[], host?: T) => {
    let siblings = groups;
    let key = "";
    for (let i = 0; i < path.length; i++) {
      key = key ? `${key}>${path[i]}` : path[i];
      let node = nodes.get(key);
      if (!node) {
        node = { key, label: path[i], items: [], children: [], count: 0 };
        nodes.set(key, node);
        siblings.push(node);
      }
      if (host && i === path.length - 1) node.items.push(host);
      siblings = node.children;
    }
  };
  for (const host of hosts) {
    const path = groupPath(host.group_name);
    if (path.length) add(path, host);
    else ungrouped.push(host);
  }
  for (const folder of folders) add(groupPath(folder));

  const countTree = (node: HostGroupNode<T>): number => {
    node.count = node.items.length + node.children.reduce((sum, child) => sum + countTree(child), 0);
    return node.count;
  };
  for (const group of groups) countTree(group);
  return { groups, ungrouped };
}

/** 按持久化的 groupOrder 给同一层排序；不在 order 里的新分组保持原相对顺序并排在已知分组后。 */
export function sortHostGroups<T>(groups: HostGroupNode<T>[], order: string[]): HostGroupNode<T>[] {
  const index = new Map(order.map((key, i) => [key, i]));
  const sortLevel = (nodes: HostGroupNode<T>[]): HostGroupNode<T>[] => {
    return nodes
      .map((node, originalIndex) => ({ node, originalIndex }))
      .sort((a, b) => {
        const ai = index.get(a.node.key);
        const bi = index.get(b.node.key);
        if (ai !== undefined && bi !== undefined) return ai - bi;
        if (ai !== undefined) return -1;
        if (bi !== undefined) return 1;
        return a.originalIndex - b.originalIndex;
      })
      .map(({ node }) => ({ ...node, children: sortLevel(node.children) }));
  };
  return sortLevel(groups);
}

export function findHostGroup<T>(groups: HostGroupNode<T>[], key: string): HostGroupNode<T> | null {
  for (const group of groups) {
    if (group.key === key) return group;
    const child = findHostGroup(group.children, key);
    if (child) return child;
  }
  return null;
}

/** 把 dragged 放到 target 的前/后，返回新顺序；没有变化/找不到目标时返回 null。 */
export function reorderKeys(keys: string[], dragged: string, target: string, after: boolean): string[] | null {
  if (dragged === target) return null;
  const without = keys.filter((key) => key !== dragged);
  const targetIndex = without.indexOf(target);
  if (targetIndex < 0 || !keys.includes(dragged)) return null;
  without.splice(targetIndex + (after ? 1 : 0), 0, dragged);
  return without.every((key, i) => key === keys[i]) ? null : without;
}

/** 把新的同级 group 顺序写回全局 groupOrder，同时保留其它层级/分组的相对顺序。 */
export function replaceGroupOrder(groupOrder: string[], siblingKeys: string[], nextSiblingKeys: string[]): string[] {
  const siblingSet = new Set(siblingKeys);
  const firstIndex = groupOrder.findIndex((key) => siblingSet.has(key));
  const rest = groupOrder.filter((key) => !siblingSet.has(key));
  const insertAt = firstIndex < 0 ? rest.length : Math.min(firstIndex, rest.length);
  return [...rest.slice(0, insertAt), ...nextSiblingKeys, ...rest.slice(insertAt)];
}
