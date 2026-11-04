import { isPathInProject } from "./tree-reveal";
import { parentDirOf } from "./tree-refresh";

/**
 * 文件树拖拽的纯逻辑：载荷（拖哪些）与落点（搬到哪）。
 *
 * 为什么不走 HTML5 拖放：macOS 的 Tauri 壳里 wry 覆写了 NSView 的 draggingEntered:/
 * draggingUpdated:/performDragOperation:，Tauri 注册的 handler 恒返回 true 且不调 super，
 * WebKit 因此从不向 DOM 派发 dragover/drop——`onDragOver` 写了等于没写，单测全绿、
 * 真机毫无反应（终端拖拽踩过同一个坑）。所以这里只负责「坐标 → 落点」的判定，
 * 事件由 mousedown + window mousemove/mouseup 驱动。
 */

/** 位移阈值：小于它按点击处理（与终端拖拽同一个数，手感一致） */
export const TREE_DRAG_THRESHOLD_PX = 4;
/** 悬停在折叠目录上自动展开前的等待：太短会被「横穿目录行」误触发，太长像卡住 */
export const AUTO_EXPAND_DELAY_MS = 600;

/** 松手之后浏览器一定会补发一次 click：这个窗口内的点击不算用户的操作 */
export const DRAG_CLICK_GUARD_MS = 150;

/**
 * 刚结束拖动的那一下 click 要忽略，否则「拖完顺手把选区清掉 / 把文件打开」。
 * 判据用时间窗而不是布尔 flag：flag 一旦漏清（例如 mouseup 没收到）就永久失效，
 * 时间窗会自己恢复。
 */
export function dragJustEnded(nowMs: number, endedAtMs: number): boolean {
  return nowMs - endedAtMs < DRAG_CLICK_GUARD_MS;
}

export type DropMode = "move" | "copy";

/** 指针下的节点；null = 树空白处（落到项目根） */
export type DropTarget = { path: string; kind: "dir" | "file" } | null;

export interface DropPlan {
  /** 目标目录（绝对路径） */
  dir: string;
  /** 真正参与本次操作的源：move 时已剔除本来就在目标目录里的（否则会凭空多出「xxx 2」） */
  sources: string[];
}

/**
 * 按下某个节点开始拖动时，真正被拖走的路径集合。
 * · 节点在多选区里 → 拖整个选区；不在 → 只拖它自己（与右键菜单同语义）
 * · 祖先已在这批里时子项不再单独列出：搬 src 已经把 src/a.ts 一起带走了
 */
export function dragPathsFor(pressed: string, selection: Iterable<string>): string[] {
  const all = [...selection];
  const paths = all.includes(pressed) ? all : [pressed];
  return paths.filter((path) => !paths.some((other) => other !== path && path.startsWith(`${other}/`)));
}

/**
 * 指针落点 → 搬运计划；返回 null 表示这个落点不接受（不给高亮、松手不动作）。
 * · 落在目录行 → 搬进该目录；落在文件行 → 搬进它所在的目录（Finder 同语义）
 * · 落在空白处 → 搬到项目根
 * · 搬进自己/自己的子目录 → 后端会报「不能复制到自身内部」，前端直接拒绝
 * · 所有源都已在目标目录 → 不算一次移动（拖了没反应是对的，别硬造一次拷贝）
 */
export function planDrop(
  projectPath: string,
  sources: string[],
  target: DropTarget,
  mode: DropMode,
): DropPlan | null {
  if (sources.length === 0) return null;
  const dir =
    target === null ? projectPath : target.kind === "dir" ? target.path : parentDirOf(target.path);
  if (!dir) return null;
  // 项目外的落点没有意义：外部文件分组的行、symlink 指出去的行
  if (!isPathInProject(projectPath, dir)) return null;
  for (const source of sources) {
    if (dir === source || dir.startsWith(`${source}/`)) return null;
  }
  // 拷贝到同一目录是合法的（⌥ 拖动 = Finder 的原地复制），移动则无事可做
  const movable = mode === "copy" ? sources : sources.filter((s) => parentDirOf(s) !== dir);
  if (movable.length === 0) return null;
  return { dir, sources: movable };
}
