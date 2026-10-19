import { describe, expect, it } from "vitest";
import { isPathInProject, needsRevealFallback, revealAncestorDirectories } from "./tree-reveal";

describe("tree reveal path calculation", () => {
  it("builds macOS ancestors without including the file", () => {
    expect(revealAncestorDirectories("/repo", "/repo/src/components/App.tsx")).toEqual([
      "/repo/src",
      "/repo/src/components",
    ]);
  });

  it("does not treat a sibling prefix as part of the project", () => {
    expect(isPathInProject("/repo", "/repo-other/file.ts")).toBe(false);
    expect(revealAncestorDirectories("/repo", "/repo-other/file.ts")).toEqual([]);
  });

  it("supports Windows separators and drive-letter casing", () => {
    expect(revealAncestorDirectories("C:\\Work\\Ark", "c:\\work\\ark\\src\\App.tsx")).toEqual([
      "C:\\Work\\Ark\\src",
    ]);
  });
});

describe("激活标签的 reveal 兜底判据", () => {
  it("activateEditorLocation 刚发过同一路径的请求时不补发（否则一次点击读两遍）", () => {
    // 点文件树 / 点标签：请求已由 activateEditorLocation 发出，key 就是最新序号
    expect(needsRevealFallback({ path: "/repo/a.ts", key: 7 }, 7, "/repo/a.ts")).toBe(false);
  });

  it("只改 activeTabId 的切换仍要补发（关标签、恢复现场、⌘W）", () => {
    // 关掉当前标签后落到另一个文件：pending 是别的路径
    expect(needsRevealFallback({ path: "/repo/a.ts", key: 7 }, 7, "/repo/b.ts")).toBe(true);
    // 恢复现场：还没有任何 pending 请求
    expect(needsRevealFallback(null, 0, "/repo/a.ts")).toBe(true);
    // pending 是同一路径但已被更晚的操作顶掉（key 不等）→ 属于新的一次切换
    expect(needsRevealFallback({ path: "/repo/a.ts", key: 5 }, 7, "/repo/a.ts")).toBe(true);
  });

  it("没有可定位的路径时不补发", () => {
    expect(needsRevealFallback(null, 0, null)).toBe(false);
  });
});
