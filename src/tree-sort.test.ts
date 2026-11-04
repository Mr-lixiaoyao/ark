import { describe, expect, it } from "vitest";
import { sortNodes } from "./tree-sort";
import type { TreeNode } from "./api";

const dir = (name: string, mtime = 0): TreeNode => ({ name, path: `/r/${name}`, kind: "dir", mtime });
const file = (name: string, mtime = 0): TreeNode => ({ name, path: `/r/${name}`, kind: "file", mtime });

describe("sortNodes", () => {
  it("name：目录恒在前，文件按名（不区分大小写、数字按数值）排", () => {
    const out = sortNodes([file("b.ts"), dir("z"), file("a.ts"), dir("A"), file("f10.ts"), file("f9.ts")], "name");
    expect(out.map((n) => n.name)).toEqual(["A", "z", "a.ts", "b.ts", "f9.ts", "f10.ts"]);
  });

  it("name：保留原数组，不改动入参", () => {
    const input = [file("b"), file("a")];
    const out = sortNodes(input, "name");
    expect(out).not.toBe(input);
    expect(input.map((n) => n.name)).toEqual(["b", "a"]);
  });

  it("modified：新的在前，目录仍在前且按名排", () => {
    const out = sortNodes(
      [file("old.ts", 100), dir("b"), file("new.ts", 300), dir("a"), file("mid.ts", 200)],
      "modified",
    );
    expect(out.map((n) => n.name)).toEqual(["a", "b", "new.ts", "mid.ts", "old.ts"]);
  });

  it("modified：缺 mtime（0）视为最旧", () => {
    const out = sortNodes([file("known.ts", 5), file("unknown.ts")], "modified");
    expect(out.map((n) => n.name)).toEqual(["known.ts", "unknown.ts"]);
  });

  it("type：按扩展名分组，同名扩展名再按名排，无扩展名排最前", () => {
    const out = sortNodes([file("b.ts"), file("a.md"), file("Makefile"), file("a.ts")], "type");
    expect(out.map((n) => n.name)).toEqual(["Makefile", "a.md", "a.ts", "b.ts"]);
  });

  it("type：扩展名不区分大小写（PNG 与 png 同组）", () => {
    const out = sortNodes([file("b.PNG"), file("a.png")], "type");
    expect(out.map((n) => n.name)).toEqual(["a.png", "b.PNG"]);
  });
});
