import { describe, expect, it } from "vitest";
import type { TreeNode } from "./api";
import {
  affectedDirs,
  applyDirListings,
  mergeDirListing,
  parentDirOf,
  pruneStaleDirs,
  removeSubtree,
  sameListing,
} from "./tree-refresh";

const file = (path: string, status?: string): TreeNode => ({
  name: path.split("/").pop() ?? path,
  path,
  kind: "file",
  ...(status ? { status } : {}),
});
const dir = (path: string): TreeNode => ({ name: path.split("/").pop() ?? path, path, kind: "dir" });

describe("affectedDirs", () => {
  const loaded = new Set(["/repo", "/repo/src", "/repo/src/components"]);

  it("只重读变更文件所在的目录", () => {
    expect(affectedDirs("/repo", ["/repo/src/a.ts"], (d) => loaded.has(d))).toEqual(["/repo/src"]);
  });

  it("同一目录的多个文件只读一次", () => {
    expect(
      affectedDirs("/repo", ["/repo/src/a.ts", "/repo/src/b.ts"], (d) => loaded.has(d)),
    ).toEqual(["/repo/src"]);
  });

  it("跳过未加载（未展开）的目录", () => {
    expect(affectedDirs("/repo", ["/repo/src/components/x/y.ts"], (d) => loaded.has(d))).toEqual([]);
  });

  it("变更路径本身是已展开目录时也重读它", () => {
    expect(affectedDirs("/repo", ["/repo/src"], (d) => loaded.has(d))).toEqual([
      "/repo",
      "/repo/src",
    ]);
  });

  it("丢弃项目外路径", () => {
    expect(affectedDirs("/repo", ["/repo-other/a.ts", "/tmp/a.ts"], (d) => loaded.has(d))).toEqual([]);
  });
});

describe("parentDirOf", () => {
  it("支持两种分隔符，顶层路径返回空串", () => {
    expect(parentDirOf("/repo/src/a.ts")).toBe("/repo/src");
    expect(parentDirOf("C:\\repo\\src\\a.ts")).toBe("C:\\repo\\src");
    expect(parentDirOf("/repo")).toBe("");
  });
});

describe("sameListing", () => {
  it("路径/名称/类型/git 状态全一致才算没变", () => {
    const a = [dir("/repo/src"), file("/repo/a.ts")];
    expect(sameListing(a, [dir("/repo/src"), file("/repo/a.ts")])).toBe(true);
    expect(sameListing(a, [dir("/repo/src"), file("/repo/a.ts", "M")])).toBe(false);
    expect(sameListing(a, [dir("/repo/src")])).toBe(false);
    expect(sameListing(undefined, a)).toBe(false);
    expect(sameListing(a, [dir("/repo/src"), { ...file("/repo/a.ts"), mtime: 123 }])).toBe(false);
  });
});

describe("mergeDirListing", () => {
  it("内容未变返回 null（调用方跳过 setState）", () => {
    const map = new Map([["/repo/src", [file("/repo/src/a.ts")]]]);
    expect(mergeDirListing(map, "/repo/src", [file("/repo/src/a.ts")])).toBeNull();
  });

  it("内容变化时替换该目录，不动其它目录", () => {
    const map = new Map([
      ["/repo/src", [file("/repo/src/a.ts")]],
      ["/repo/lib", [file("/repo/lib/b.ts")]],
    ]);
    const next = mergeDirListing(map, "/repo/src", [file("/repo/src/a.ts"), file("/repo/src/c.ts")]);
    expect(next?.get("/repo/src")?.map((n) => n.name)).toEqual(["a.ts", "c.ts"]);
    expect(next?.get("/repo/lib")).toBe(map.get("/repo/lib"));
    expect(map.get("/repo/src")?.map((n) => n.name)).toEqual(["a.ts"]); // 原 Map 不被改写
  });

  it("子目录被删除时连同其子树缓存一起清掉", () => {
    const map = new Map([
      ["/repo/src", [dir("/repo/src/gone"), dir("/repo/src/keep")]],
      ["/repo/src/gone", [file("/repo/src/gone/deep.ts")]],
      ["/repo/src/gone/deep", [file("/repo/src/gone/deep/x.ts")]],
      ["/repo/src/keep", []],
    ]);
    const next = mergeDirListing(map, "/repo/src", [dir("/repo/src/keep")]);
    expect(next?.has("/repo/src/gone")).toBe(false);
    expect(next?.has("/repo/src/gone/deep")).toBe(false);
    expect(next?.has("/repo/src/keep")).toBe(true);
  });
});

describe("pruneStaleDirs / removeSubtree", () => {
  it("目录变文件（不再是目录项）也算失效", () => {
    const map = new Map([["/repo/src", [dir("/repo/src/now-a-file")]]]);
    // 新列表里 /repo/src 是文件，调用方只把目录项传进来 → 它的缓存应被清掉
    expect(pruneStaleDirs(map, "/repo", [])?.has("/repo/src")).toBe(false);
  });

  it("无失效项返回 null", () => {
    const map = new Map([["/repo/src", []]]);
    expect(pruneStaleDirs(map, "/repo", ["/repo/src"])).toBeNull();
    expect(removeSubtree(map, "/repo/none")).toBeNull();
  });
});

describe("applyDirListings", () => {
  it("根目录结果写入 projectPath 键，并清理被删的顶层目录缓存", () => {
    const map = new Map([["/repo/gone", [file("/repo/gone/a.ts")]]]);
    const result = applyDirListings("/repo", map, [{ path: "/repo", nodes: [dir("/repo/src")] }]);
    expect(result.changed).toBe(true);
    expect(result.map.get("/repo")?.map((n) => n.path)).toEqual(["/repo/src"]);
    expect(result.map.has("/repo/gone")).toBe(false);
  });

  it("目录已不存在（nodes=null）时移除其缓存与子树", () => {
    const map = new Map([
      ["/repo/src", [dir("/repo/src/sub")]],
      ["/repo/src/sub", [file("/repo/src/sub/a.ts")]],
    ]);
    const result = applyDirListings("/repo", map, [{ path: "/repo/src", nodes: null }]);
    expect(result.changed).toBe(true);
    expect(result.map.size).toBe(0);
  });

  it("项目根读不到时保留现状，不清空整棵树", () => {
    const map = new Map([["/repo", [dir("/repo/src")]]]);
    const result = applyDirListings("/repo", map, [{ path: "/repo", nodes: null }]);
    expect(result.changed).toBe(false);
    expect(result.map).toBe(map);
  });

  it("整批无变化时保持引用不变", () => {
    const map = new Map([
      ["/repo", [dir("/repo/src")]],
      ["/repo/src", [file("/repo/src/a.ts")]],
    ]);
    const result = applyDirListings("/repo", map, [
      { path: "/repo/src", nodes: [file("/repo/src/a.ts")] },
      { path: "/repo", nodes: [dir("/repo/src")] },
    ]);
    expect(result.changed).toBe(false);
    expect(result.map).toBe(map);
  });

  it("同批迟到的子目录不能复活父目录已删除的子树", () => {
    const before = new Map([["/repo", [dir("/repo/sub")]], ["/repo/sub", []]]);
    const result = applyDirListings("/repo", before, [
      { path: "/repo", nodes: [] },
      { path: "/repo/sub", nodes: [file("/repo/sub/old")] },
    ]);
    expect([...result.map.keys()]).toEqual(["/repo"]);
    expect(before.has("/repo/sub")).toBe(true);
  });

  it("一个目录消失不影响同批其它目录的更新", () => {
    const map = new Map([["/repo/src", [file("/repo/src/a.ts")]]]);
    const result = applyDirListings("/repo", map, [
      { path: "/repo/src", nodes: null },
      { path: "/repo/lib", nodes: [file("/repo/lib/b.ts")] },
    ]);
    expect(result.map.has("/repo/src")).toBe(false);
    expect(result.map.get("/repo/lib")?.map((n) => n.name)).toEqual(["b.ts"]);
  });
});
