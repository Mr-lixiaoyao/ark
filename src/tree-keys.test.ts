import { describe, expect, it } from "vitest";
import { navTarget, typeAheadJump, type NavRow } from "./tree-keys";

/** 展开后的可见行（与 DOM 顺序一致） */
const rows: NavRow[] = [
  { path: "/r/a", name: "a", kind: "dir", depth: 0, expanded: true },
  { path: "/r/a/x.ts", name: "x.ts", kind: "file", depth: 1, expanded: false },
  { path: "/r/a/y", name: "y", kind: "dir", depth: 1, expanded: false },
  { path: "/r/b", name: "b", kind: "dir", depth: 0, expanded: false },
  { path: "/r/c.ts", name: "c.ts", kind: "file", depth: 0, expanded: false },
];

describe("navTarget", () => {
  it("↑↓ 在可见行里上下移动，到头返回 null", () => {
    expect(navTarget(rows, "/r/a", "ArrowDown")).toEqual({ type: "focus", path: "/r/a/x.ts" });
    expect(navTarget(rows, "/r/a/x.ts", "ArrowUp")).toEqual({ type: "focus", path: "/r/a" });
    expect(navTarget(rows, "/r/a", "ArrowUp")).toBeNull();
    expect(navTarget(rows, "/r/c.ts", "ArrowDown")).toBeNull();
  });

  it("← 收起的展开目录=折叠，其它情况回到父目录，顶层不动", () => {
    expect(navTarget(rows, "/r/a", "ArrowLeft")).toEqual({ type: "collapse", path: "/r/a" });
    expect(navTarget(rows, "/r/a/x.ts", "ArrowLeft")).toEqual({ type: "focus", path: "/r/a" });
    expect(navTarget(rows, "/r/b", "ArrowLeft")).toBeNull();
  });

  it("→ 折叠目录=展开，已展开目录=进入第一个子项，文件不动", () => {
    expect(navTarget(rows, "/r/b", "ArrowRight")).toEqual({ type: "expand", path: "/r/b" });
    expect(navTarget(rows, "/r/a", "ArrowRight")).toEqual({ type: "focus", path: "/r/a/x.ts" });
    expect(navTarget(rows, "/r/c.ts", "ArrowRight")).toBeNull();
  });

  it("Home/End 跳到首尾行", () => {
    expect(navTarget(rows, "/r/b", "Home")).toEqual({ type: "focus", path: "/r/a" });
    expect(navTarget(rows, "/r/b", "End")).toEqual({ type: "focus", path: "/r/c.ts" });
  });

  it("当前行不在列表里（刚被折叠/删除）时，↑↓ 从列表头开始", () => {
    expect(navTarget(rows, "/r/gone", "ArrowDown")).toEqual({ type: "focus", path: "/r/a" });
  });
});

describe("typeAheadJump", () => {
  it("从当前行往后找首字母匹配的行，找不到就绕回头部", () => {
    expect(typeAheadJump(rows, "/r/a", "y")).toBe("/r/a/y");
    expect(typeAheadJump(rows, "/r/c.ts", "a")).toBe("/r/a");
  });

  it("匹配不区分大小写；跳过当前行自身", () => {
    expect(typeAheadJump(rows, "/r/a", "A")).toBe("/r/a");
    expect(typeAheadJump(rows, "/r/a/x.ts", "x")).toBe("/r/a/x.ts");
  });

  it("空缓冲或无匹配返回 null", () => {
    expect(typeAheadJump(rows, "/r/a", "")).toBeNull();
    expect(typeAheadJump(rows, "/r/a", "zzz")).toBeNull();
  });
});
