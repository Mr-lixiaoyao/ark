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
  it("失败、原地跳过与成功混排时只处理成功项", () => {
    expect(movePairs([
      { from: "/repo/a", to: null, error: "denied" },
      { from: "/repo/b", to: "/dst/b 2", error: null },
      { from: "/dst/c", to: null, error: null },
    ])).toEqual([{ from: "/repo/b", to: "/dst/b 2" }]);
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

  it("草稿已撤销到磁盘版本后，改名不能重新带回草稿", () => {
    const tab = { ...fileTab("/repo/a.ts"), content: "disk", restoredDraft: "old", dirty: false };
    const result = remapTabsAfterMove([tab], [{ from: tab.path, to: "/repo/b.ts" }], new Map([[tab.tabId, "disk"]]));
    expect(result?.tabs[0].restoredDraft).toBeUndefined();
    expect(result?.tabs[0].dirty).toBe(false);
  });
});


it("跨窗口移动时保留未保存的 diff 和普通标签，远端同路径标签原样保留", () => {
  const path = "/repo/a.ts";
  const local = { ...fileTab(path), content: "disk", dirty: true, reloadToken: 2 };
  const diff = { ...diffTab(path), worktree: "disk", dirty: true, refreshVersion: 3, repoRoot: "/repo" };
  const remote = { ...local, tabId: "remote:4:" + path, remote: { hostId: 4 } };
  const result = remapTabsAfterMove([local, diff, remote], [{ from: "/repo", to: "/moved" }],
    new Map([[path, "live"], [diff.tabId, "diff edit"]]));
  expect(result?.tabs[0]).toMatchObject({ tabId: "/moved/a.ts", restoredDraft: "live", reloadToken: 0, content: "disk" });
  expect(result?.tabs[1]).toMatchObject({
    tabId: "/moved/a.ts@@diff", restoredDraft: "diff edit", refreshVersion: 0, repoRoot: undefined,
  });
  expect(result?.tabs[2]).toBe(remote);
  expect(result?.idMap.has(remote.tabId)).toBe(false);
});
