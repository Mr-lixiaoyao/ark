import { describe, expect, it } from "vitest";
import { movePairs, remapTabsAfterMove, type MovableTab } from "./tab-move";

const fileTab = (path: string): MovableTab => ({
  kind: "file",
  tabId: path,
  path,
  name: path.split("/").pop()!,
});
const diffTab = (path: string): MovableTab => ({
  kind: "diff",
  tabId: `${path}@@diff`,
  path,
  name: path.split("/").pop()!,
});

describe("移动结果 → 源/目标配对", () => {
  it("后端按源顺序返回创建路径：逐个配对", () => {
    expect(movePairs(["/repo/a.ts", "/repo/src"], ["/repo/dst/a.ts", "/repo/dst/src"])).toEqual([
      { from: "/repo/a.ts", to: "/repo/dst/a.ts" },
      { from: "/repo/src", to: "/repo/dst/src" },
    ]);
  });

  it("数量对不上（部分失败）时宁可不配对，也不猜错标签的新路径", () => {
    expect(movePairs(["/repo/a.ts", "/repo/b.ts"], ["/repo/dst/a.ts"])).toBeNull();
  });
});

describe("移动后标签跟随", () => {
  it("被移动文件的标签改指新路径（tabId 同步，否则编辑器会重建丢改动）", () => {
    const result = remapTabsAfterMove([fileTab("/repo/a.ts")], [
      { from: "/repo/a.ts", to: "/repo/dst/a.ts" },
    ]);
    expect(result?.tabs).toEqual([
      { kind: "file", tabId: "/repo/dst/a.ts", path: "/repo/dst/a.ts", name: "a.ts" },
    ]);
    expect(result?.idMap.get("/repo/a.ts")).toBe("/repo/dst/a.ts");
  });

  it("整目录移动时，目录里打开的标签一起改路径", () => {
    const result = remapTabsAfterMove([fileTab("/repo/src/deep/x.ts")], [
      { from: "/repo/src", to: "/repo/lib/src" },
    ]);
    expect(result?.tabs[0].path).toBe("/repo/lib/src/deep/x.ts");
    expect(result?.tabs[0].name).toBe("x.ts");
  });

  it("同名前缀的兄弟目录不受牵连（搬 src 不该改 src-other 里的标签）", () => {
    expect(
      remapTabsAfterMove([fileTab("/repo/src-other/x.ts")], [
        { from: "/repo/src", to: "/repo/lib/src" },
      ]),
    ).toBeNull();
  });

  it("没受影响的标签原样返回同一引用（避免整块编辑器重渲染）", () => {
    const untouched = fileTab("/repo/other.ts");
    const result = remapTabsAfterMove([untouched, fileTab("/repo/a.ts")], [
      { from: "/repo/a.ts", to: "/repo/dst/a.ts" },
    ]);
    expect(result?.tabs[0]).toBe(untouched);
  });

  it("diff 标签随文件移动一起关掉：它的两侧内容都按旧路径取的", () => {
    const result = remapTabsAfterMove([diffTab("/repo/a.ts")], [
      { from: "/repo/a.ts", to: "/repo/dst/a.ts" },
    ]);
    expect(result?.tabs).toEqual([]);
    expect(result?.idMap.get("/repo/a.ts@@diff")).toBeNull();
  });

  it("没有任何标签受移动影响时返回 null（调用方据此跳过 setState）", () => {
    expect(remapTabsAfterMove([fileTab("/repo/a.ts")], [{ from: "/repo/b", to: "/repo/c" }])).toBeNull();
  });
});
