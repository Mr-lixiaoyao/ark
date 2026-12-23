import { describe, expect, it } from "vitest";
import { canRefreshDiff } from "./diff-refresh";

const workingDiff = {
  kind: "diff",
  dirty: false,
  repoRoot: "/repo",
  relPath: "src/a.ts",
};

describe("canRefreshDiff（能否重读 HEAD vs 工作区）", () => {
  it("干净的工作区 diff 可以重读", () => {
    expect(canRefreshDiff(workingDiff)).toBe(true);
  });

  it("脏 diff 不重读：不能覆盖用户正在编辑的内容", () => {
    expect(canRefreshDiff({ ...workingDiff, dirty: true })).toBe(false);
  });

  it("提交历史 diff（rev）不重读", () => {
    expect(canRefreshDiff({ ...workingDiff, rev: "abc1234" })).toBe(false);
  });

  it("缺少仓库根或相对路径的旧式 diff 不重读", () => {
    expect(canRefreshDiff({ ...workingDiff, repoRoot: undefined })).toBe(false);
    expect(canRefreshDiff({ ...workingDiff, relPath: "" })).toBe(false);
  });

  it("非 diff 标签不重读", () => {
    expect(canRefreshDiff({ ...workingDiff, kind: "file" })).toBe(false);
  });
});
