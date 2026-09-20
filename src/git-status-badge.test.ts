import { describe, expect, it } from "vitest";
import { changeLetter, changeTone } from "./git-status-badge";

describe("变更状态字母/配色语义", () => {
  it("未跟踪的新增显示 U，且配色语义是 untracked（不再当成 worktree 涂橙）", () => {
    const f = { kind: "added", staged: false };
    expect(changeLetter(f)).toBe("U");
    expect(changeTone(f)).toBe("untracked");
  });

  it("已暂存的新增显示 A（绿色语义）", () => {
    const f = { kind: "added", staged: true };
    expect(changeLetter(f)).toBe("A");
    expect(changeTone(f)).toBe("added");
  });

  it("其余种类按 git kind 出字母与语义", () => {
    const cases: Array<[string, string, string]> = [
      ["modified", "M", "modified"],
      ["deleted", "D", "deleted"],
      ["renamed", "R", "renamed"],
      ["conflict", "C", "conflict"],
      ["typechange", "T", "typechange"],
    ];
    for (const [kind, letter, tone] of cases) {
      expect(changeLetter({ kind, staged: false })).toBe(letter);
      expect(changeTone({ kind, staged: false })).toBe(tone);
    }
  });

  it("未知种类不出字母（调用方自己兜底）", () => {
    expect(changeLetter({ kind: "weird", staged: false })).toBe("");
  });
});
