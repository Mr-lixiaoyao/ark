import { describe, expect, it } from "vitest";
import { normalizeEntryName, stemRange } from "./tree-inline";

describe("stemRange", () => {
  it("选中主文件名，不含扩展名", () => {
    expect(stemRange("a.ts")).toEqual([0, 1]);
    // 多个点按最后一个拆：index.d.ts 选中 index.d（与 VS Code 一致）
    expect(stemRange("index.d.ts")).toEqual([0, 7]);
  });

  it("无扩展名时全选", () => {
    expect(stemRange("README")).toEqual([0, 6]);
  });

  it("点文件不拆扩展名（.env / .gitignore 全选）", () => {
    expect(stemRange(".env")).toEqual([0, 4]);
    expect(stemRange(".env.local")).toEqual([0, 10]);
  });

  it("末尾是点（无主名）时全选", () => {
    expect(stemRange("Makefile.")).toEqual([0, 9]);
  });
});

describe("normalizeEntryName", () => {
  it("去掉首尾空白", () => {
    expect(normalizeEntryName("  a.ts  ")).toBe("a.ts");
  });

  it("空名、点、点点、含斜杠、含 NUL 一律拒绝（后端校验前的快速失败）", () => {
    for (const bad of ["", "   ", ".", "..", "a/b", "a\\b", "a\0b"]) {
      expect(normalizeEntryName(bad)).toBeNull();
    }
  });
});
