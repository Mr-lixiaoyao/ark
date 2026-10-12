import { describe, expect, it } from "vitest";
import {
  buildPreset,
  clampAdjacentDelta,
  closePane,
  containsPane,
  MIN_PANE_FRAC,
  paneIdsOf,
  presetSlotCount,
  resizeSplit,
  splitPane,
  type LayoutNode,
} from "./terminal-layout";

const leaf = (p: string): LayoutNode => ({ kind: "leaf", pane: p });
const split = (dir: "row" | "col", sizes: number[], children: LayoutNode[]): LayoutNode => ({
  kind: "split",
  dir,
  sizes,
  children,
});

describe("splitPane", () => {
  it("单格拆成两半", () => {
    const next = splitPane(leaf("a"), "a", "col", "b");
    expect(next).toEqual(split("col", [0.5, 0.5], [leaf("a"), leaf("b")]));
  });

  it("同向拆分时新格作为兄弟插入，且不加深层级", () => {
    const tree = split("col", [0.5, 0.5], [leaf("a"), leaf("b")]);
    const next = splitPane(tree, "a", "col", "c");
    // a 与 c 对半共享原来 a 的 0.5
    expect(next).toEqual(split("col", [0.25, 0.25, 0.5], [leaf("a"), leaf("c"), leaf("b")]));
    expect(paneIdsOf(next)).toEqual(["a", "c", "b"]);
  });

  it("异向拆分时在目标格内部嵌套", () => {
    const tree = split("col", [0.4, 0.6], [leaf("a"), leaf("b")]);
    const next = splitPane(tree, "b", "row", "c");
    expect(next).toEqual(split("col", [0.4, 0.6], [leaf("a"), split("row", [0.5, 0.5], [leaf("b"), leaf("c")])]));
  });

  it("目标不在树里时原样返回（同一个引用，避免无意义重渲染）", () => {
    const tree = split("col", [0.5, 0.5], [leaf("a"), leaf("b")]);
    expect(splitPane(tree, "zzz", "col", "c")).toBe(tree);
  });
});

describe("closePane", () => {
  it("关掉一格后剩余格按原占比重新填满", () => {
    const tree = split("col", [0.2, 0.3, 0.5], [leaf("a"), leaf("b"), leaf("c")]);
    const next = closePane(tree, "b");
    expect(paneIdsOf(next)).toEqual(["a", "c"]);
    if (next.kind === "split") {
      expect(next.sizes[0]).toBeCloseTo(2 / 7);
      expect(next.sizes[1]).toBeCloseTo(5 / 7);
    }
  });

  it("只剩一格时把整层拆分拆掉", () => {
    const tree = split("col", [0.5, 0.5], [leaf("a"), leaf("b")]);
    expect(closePane(tree, "b")).toEqual(leaf("a"));
  });

  it("嵌套里关到只剩一格也会一路收拢", () => {
    const tree = split("col", [0.5, 0.5], [leaf("a"), split("row", [0.5, 0.5], [leaf("b"), leaf("c")])]);
    expect(closePane(tree, "b")).toEqual(split("col", [0.5, 0.5], [leaf("a"), leaf("c")]));
    expect(closePane(closePane(tree, "b"), "c")).toEqual(leaf("a"));
  });

  it("树里没有这一格时原样返回", () => {
    const tree = split("col", [0.5, 0.5], [leaf("a"), leaf("b")]);
    expect(closePane(tree, "zzz")).toBe(tree);
  });
});

describe("clampAdjacentDelta / resizeSplit", () => {
  it("按最小占比夹紧，不会把格拖没", () => {
    expect(clampAdjacentDelta([0.5, 0.5], 0, -1)).toBeCloseTo(-(0.5 - MIN_PANE_FRAC));
    expect(clampAdjacentDelta([0.5, 0.5], 0, 1)).toBeCloseTo(0.5 - MIN_PANE_FRAC);
  });

  it("多个兄弟时留出其它格的空间", () => {
    // 0.2/0.3/0.5：第一格最多涨到 1 - min - 0.5
    const max = 1 - MIN_PANE_FRAC - 0.5;
    expect(clampAdjacentDelta([0.2, 0.3, 0.5], 0, 1)).toBeCloseTo(max - 0.2);
  });

  it("resizeSplit 只动相邻两格，按 path 定位到嵌套容器", () => {
    const tree = split("col", [0.5, 0.5], [leaf("a"), split("row", [0.5, 0.5], [leaf("b"), leaf("c")])]);
    const next = resizeSplit(tree, [1], 0, 0.2);
    expect(paneIdsOf(next)).toEqual(["a", "b", "c"]);
    if (next.kind === "split" && next.children[1].kind === "split") {
      expect(next.children[1].sizes[0]).toBeCloseTo(0.7);
      expect(next.children[1].sizes[1]).toBeCloseTo(0.3);
      // 外层两格占比没被顺手改掉
      expect(next.sizes).toEqual([0.5, 0.5]);
    }
  });

  it("resizeSplit 找不到容器时原样返回", () => {
    const tree = split("col", [0.5, 0.5], [leaf("a"), leaf("b")]);
    expect(resizeSplit(tree, [3], 0, 0.2)).toBe(tree);
    expect(resizeSplit(tree, [], 5, 0.2)).toBe(tree);
  });
});

describe("buildPreset", () => {
  it("single 永远是一格", () => {
    expect(buildPreset("single", ["a"])).toEqual(leaf("a"));
    expect(presetSlotCount("single")).toBe(1);
  });

  it("两列：每格一列", () => {
    const next = buildPreset("twoCol", ["a", "b", "c"]);
    expect(next.kind).toBe("split");
    expect(paneIdsOf(next)).toEqual(["a", "b", "c"]);
    if (next.kind === "split") {
      expect(next.dir).toBe("col");
      expect(next.sizes[0]).toBeCloseTo(1 / 3);
    }
  });

  it("两行：每格一行", () => {
    const next = buildPreset("twoRow", ["a", "b"]);
    expect(next).toEqual(split("row", [0.5, 0.5], [leaf("a"), leaf("b")]));
  });

  it("四格是 2x2，视觉顺序为左上/右上/左下/右下", () => {
    const next = buildPreset("grid", ["a", "b", "c", "d"]);
    expect(paneIdsOf(next)).toEqual(["a", "b", "c", "d"]);
    if (next.kind === "split") {
      expect(next.dir).toBe("row");
      const [top, bottom] = next.children;
      if (top.kind === "split" && bottom.kind === "split") {
        expect(top.dir).toBe("col");
        expect(paneIdsOf(top)).toEqual(["a", "b"]);
        expect(paneIdsOf(bottom)).toEqual(["c", "d"]);
      }
    }
    expect(presetSlotCount("grid")).toBe(4);
  });

  it("格子多于预设槽位时不丢格（叠进四格里）", () => {
    const next = buildPreset("grid", ["a", "b", "c", "d", "e", "f"]);
    expect(paneIdsOf(next).sort()).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("只有一格时任何预设都退回叶子", () => {
    expect(buildPreset("grid", ["a"])).toEqual(leaf("a"));
    expect(buildPreset("twoRow", ["a"])).toEqual(leaf("a"));
  });
});

describe("containsPane", () => {
  it("递归命中", () => {
    const tree = split("col", [0.5, 0.5], [leaf("a"), split("row", [0.5, 0.5], [leaf("b"), leaf("c")])]);
    expect(containsPane(tree, "c")).toBe(true);
    expect(containsPane(tree, "zzz")).toBe(false);
  });
});
