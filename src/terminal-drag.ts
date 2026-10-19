/**
 * 终端会话拖拽的落点判定（纯逻辑，便于单测）。
 *
 * 为什么不用 HTML5 拖放（draggable + dragstart/dragover/drop）：
 * macOS 的 Tauri 壳里这条链路是**死的**。wry 覆写了 NSView 的
 * `draggingEntered:` / `draggingUpdated:` / `performDragOperation:`，而 Tauri 注册的
 * handler 恒返回 true（tauri-runtime-wry 里那个闭包末尾硬编码 `true`），wry 见
 * `listener(...) == true` 就不再调 `super`——WebKit 因此从不向 DOM 派发
 * dragover/drop。jsdom 直接派发合成事件，所以旧实现单测全绿、真机毫无反应。
 * 现在改用指针事件自己做拖拽，绕开原生拖放层；顺带也不会再触发 Tauri 的
 * 「松开以打开」原生拖入蒙层。
 */

/** 落点：中心 = 移入该格；四边 = 在那一侧拆出新格 */
export type DropEdge = "left" | "right" | "top" | "bottom" | "center";

/** 离某条边 22% 以内算「在那侧拆分」，其余算「移入该格」 */
export const EDGE_RATIO = 0.22;

/** 拖拽位移超过这个像素数才算「真的在拖」，否则按点击处理 */
export const DRAG_THRESHOLD_PX = 4;

export interface DragRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 按指针坐标算出落在格子的哪一块（比例坐标，与格子实际大小无关） */
export function dropEdgeAt(rect: DragRect, clientX: number, clientY: number): DropEdge {
  const x = (clientX - rect.left) / Math.max(1, rect.width);
  const y = (clientY - rect.top) / Math.max(1, rect.height);
  const edges: [DropEdge, number][] = [
    ["left", x],
    ["right", 1 - x],
    ["top", y],
    ["bottom", 1 - y],
  ];
  edges.sort((a, b) => a[1] - b[1]);
  return edges[0][1] < EDGE_RATIO ? edges[0][0] : "center";
}

/** 位移是否已超过拖拽阈值：没过就还当点击，别把「点一下切终端」变成拖拽 */
export function exceedsDragThreshold(startX: number, startY: number, x: number, y: number): boolean {
  return Math.abs(x - startX) > DRAG_THRESHOLD_PX || Math.abs(y - startY) > DRAG_THRESHOLD_PX;
}

/** 点是否落在矩形内（用 width/height 算，和 dropEdgeAt 同一套基准） */
export function pointInRect(rect: DragRect, x: number, y: number): boolean {
  return x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height;
}
