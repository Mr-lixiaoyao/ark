/**
 * 终端布局树。
 *
 * 历史包袱：旧实现只有 `splitPair`（两个会话"全局并排"、写死左右两列），
 * 开到第 3 个终端就没法同时看，分隔条也不能拖。这里改成可嵌套的拆分树：
 * 叶子是一个「格」（pane，持有一个或多个会话），节点是一次拆分。
 */

/** row = 上下排列，col = 左右排列 */
export type SplitDir = "row" | "col";

export type LayoutPreset = "single" | "twoCol" | "twoRow" | "grid";

export type LayoutNode =
  | { kind: "leaf"; pane: string }
  | { kind: "split"; dir: SplitDir; sizes: number[]; children: LayoutNode[] };

/** 单格占比下限：再小 xterm 只剩几列，光标都找不着 */
export const MIN_PANE_FRAC = 0.12;

/** 视觉顺序（从左到右、从上到下）取出所有格 id */
export function paneIdsOf(node: LayoutNode): string[] {
  if (node.kind === "leaf") return [node.pane];
  const out: string[] = [];
  for (const child of node.children) out.push(...paneIdsOf(child));
  return out;
}

export function containsPane(node: LayoutNode, pane: string): boolean {
  return node.kind === "leaf" ? node.pane === pane : node.children.some((c) => containsPane(c, pane));
}

/**
 * 在指定格旁边拆出新格。
 * 同向时新格作为兄弟插入（不再套一层 split，否则分隔条层级越拆越深），
 * 与原格对半共享它原本占据的空间；before 控制新格放前面还是后面。
 */
export function splitPane(
  node: LayoutNode,
  pane: string,
  dir: SplitDir,
  newPane: string,
  before = false,
): LayoutNode {
  if (node.kind === "leaf") {
    if (node.pane !== pane) return node;
    const children = before ? [{ kind: "leaf" as const, pane: newPane }, node] : [node, { kind: "leaf" as const, pane: newPane }];
    return { kind: "split", dir, sizes: [0.5, 0.5], children };
  }
  const idx = node.children.findIndex((c) => containsPane(c, pane));
  if (idx < 0) return node;
  if (node.dir === dir) {
    const at = before ? idx : idx + 1;
    const half = node.sizes[idx] / 2;
    const children = [...node.children];
    children.splice(at, 0, { kind: "leaf", pane: newPane });
    const sizes = [...node.sizes];
    sizes[idx] = half;
    sizes.splice(at, 0, half);
    return { kind: "split", dir: node.dir, sizes, children };
  }
  const children = node.children.map((c, i) => (i === idx ? splitPane(c, pane, dir, newPane, before) : c));
  return { ...node, children };
}

/**
 * 关掉一格：从树里摘掉该叶子，剩余格按原占比重新归一；
 * 摘完父节点只剩一个孩子时把这层拆分也拆掉（少一次无意义的分隔条）。
 */
export function closePane(node: LayoutNode, pane: string): LayoutNode {
  if (node.kind === "leaf") return node;
  const keep: { child: LayoutNode; size: number }[] = [];
  let changed = false;
  for (let i = 0; i < node.children.length; i++) {
    const original = node.children[i];
    const child = closePane(original, pane);
    if (child !== original) changed = true;
    // 目标格：可能是本层直接关掉的叶子，也可能是更深一层被摘掉后收拢回来的
    if (child.kind === "leaf" && child.pane === pane) {
      changed = true;
      continue;
    }
    keep.push({ child, size: node.sizes[i] ?? 0 });
  }
  if (!changed) return node; // 树里没有这一格
  if (keep.length === 1) return keep[0].child;
  const total = keep.reduce((sum, k) => sum + k.size, 0) || 1;
  return {
    kind: "split",
    dir: node.dir,
    sizes: keep.map((k) => k.size / total),
    children: keep.map((k) => k.child),
  };
}

/**
 * 拖分隔条时相邻两格的占比变化量（已按最小格宽夹紧）。
 * 只有 index / index+1 这一对受影响，其余格的占比原样保留。
 */
export function clampAdjacentDelta(sizes: number[], index: number, delta: number): number {
  const a = sizes[index];
  const b = sizes[index + 1];
  if (a === undefined || b === undefined) return 0;
  const others = sizes.reduce((sum, v, i) => (i === index || i === index + 1 ? sum : sum + v), 0);
  const max = Math.max(MIN_PANE_FRAC, 1 - MIN_PANE_FRAC - others);
  const next = Math.min(max, Math.max(MIN_PANE_FRAC, a + delta));
  return next - a;
}

/** path 指向被拖的 split 容器（子下标序列），index 是左/上那个子格 */
export function resizeSplit(node: LayoutNode, path: number[], index: number, delta: number): LayoutNode {
  if (node.kind === "leaf") return node;
  if (path.length === 0) {
    const d = clampAdjacentDelta(node.sizes, index, delta);
    if (d === 0) return node;
    const sizes = [...node.sizes];
    sizes[index] += d;
    sizes[index + 1] -= d;
    return { ...node, sizes };
  }
  const [head, ...rest] = path;
  if (head === undefined || head >= node.children.length) return node;
  const replaced = resizeSplit(node.children[head], rest, index, delta);
  if (replaced === node.children[head]) return node;
  const children = node.children.map((c, i) => (i === head ? replaced : c));
  return { ...node, children };
}

function stack(dir: SplitDir, panes: string[]): LayoutNode {
  if (panes.length === 1) return { kind: "leaf", pane: panes[0] };
  const size = 1 / panes.length;
  return {
    kind: "split",
    dir,
    sizes: panes.map(() => size),
    children: panes.map((p) => ({ kind: "leaf", pane: p })),
  };
}

/** 把 panes 顺序连续地尽量均匀切成 n 组（保持视觉顺序） */
function chunk(panes: string[], n: number): string[][] {
  const groups: string[][] = [];
  let i = 0;
  for (let g = 0; g < n; g++) {
    const size = Math.ceil((panes.length - i) / (n - g));
    groups.push(panes.slice(i, i + size));
    i += size;
  }
  return groups;
}

/**
 * 一键布局。格子少了调用方先补空格，多了也不丢：两列/两行不限格数，
 * 四格把多出来的格继续叠在对应行列里。
 */
export function buildPreset(preset: LayoutPreset, panes: string[]): LayoutNode {
  if (panes.length === 0) return { kind: "leaf", pane: "" };
  if (preset === "single" || panes.length === 1) return { kind: "leaf", pane: panes[0] };
  if (preset === "twoCol") return stack("col", panes);
  if (preset === "twoRow") return stack("row", panes);
  const rows = chunk(panes, 2);
  return {
    kind: "split",
    dir: "row",
    sizes: [0.5, 0.5],
    children: rows.map((r) => stack("col", r)),
  };
}

/** 预设至少需要几个格（不足时调用方补空白格） */
export function presetSlotCount(preset: LayoutPreset): number {
  return preset === "grid" ? 4 : 1;
}
