import { describe, expect, it } from "vitest";
import { DRAG_THRESHOLD_PX, dropEdgeAt, exceedsDragThreshold, pointInRect, type DragRect } from "./terminal-drag";

const rect: DragRect = { left: 100, top: 50, width: 200, height: 100 };

describe("dropEdgeAt", () => {
  it("格子正中算 center", () => {
    expect(dropEdgeAt(rect, 200, 100)).toBe("center");
  });

  it("靠左边 22% 以内算 left，右边同理", () => {
    // 宽 200 → 22% = 44px
    expect(dropEdgeAt(rect, 110, 100)).toBe("left");
    expect(dropEdgeAt(rect, 290, 100)).toBe("right");
  });

  it("刚过 22% 就退回 center（边界不吃掉整格）", () => {
    expect(dropEdgeAt(rect, 100 + 45, 100)).toBe("center");
    expect(dropEdgeAt(rect, 100 + 200 - 45, 100)).toBe("center");
  });

  it("上下边同理", () => {
    // 高 100 → 22% = 22px
    expect(dropEdgeAt(rect, 200, 55)).toBe("top");
    expect(dropEdgeAt(rect, 200, 145)).toBe("bottom");
  });

  it("四角取「更靠近的那条边」而不是固定优先级", () => {
    // 左上角 x 差 2、y 差 3 → 更靠左边
    expect(dropEdgeAt(rect, 102, 53)).toBe("left");
    // 左上角 x 差 5、y 差 1 → 更靠上边
    expect(dropEdgeAt(rect, 105, 51)).toBe("top");
  });

  it("尺寸为 0 的格子不炸（除零保护）", () => {
    const flat: DragRect = { left: 0, top: 0, width: 0, height: 0 };
    expect(["left", "right", "top", "bottom"]).toContain(dropEdgeAt(flat, 10, 10));
  });
});

describe("exceedsDragThreshold", () => {
  it("不动 / 微动都不算拖（否则点一下切换终端会闪出落点提示）", () => {
    expect(exceedsDragThreshold(10, 10, 10, 10)).toBe(false);
    expect(exceedsDragThreshold(10, 10, 10 + DRAG_THRESHOLD_PX, 10)).toBe(false);
  });

  it("任一轴超过阈值就算拖", () => {
    expect(exceedsDragThreshold(10, 10, 10 + DRAG_THRESHOLD_PX + 1, 10)).toBe(true);
    expect(exceedsDragThreshold(10, 10, 10, 10 - DRAG_THRESHOLD_PX - 1)).toBe(true);
  });
});

describe("pointInRect", () => {
  it("矩形内外的判定含边界", () => {
    expect(pointInRect(rect, 200, 100)).toBe(true);
    expect(pointInRect(rect, 100, 50)).toBe(true);
    expect(pointInRect(rect, 300, 150)).toBe(true);
    expect(pointInRect(rect, 99, 100)).toBe(false);
    expect(pointInRect(rect, 200, 151)).toBe(false);
    expect(pointInRect(rect, -100, -100)).toBe(false);
  });
});
