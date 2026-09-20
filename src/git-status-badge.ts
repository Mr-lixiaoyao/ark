/**
 * 变更行上的状态字母与配色「语义」。
 *
 * 之前是按 staged / worktree 上色，于是未跟踪文件（worktree）的 `U` 被涂成"已修改"的橙色，
 * 和字母本身的含义对不上；VS Code 是按改动语义上色（U/A 绿、M 橙、D 红、R 蓝），这里对齐。
 * 已暂存 / 未暂存的区分由列表分组标题承担，不再靠颜色。
 */

export interface GitChangeLike {
  kind: string;
  staged: boolean;
}

/** 改动语义 → 字母（U=未跟踪 A=新增 M=修改 D=删除 R=重命名 C=冲突 T=类型改变） */
export const GIT_CHANGE_LETTER: Record<string, string> = {
  added: "A",
  modified: "M",
  deleted: "D",
  renamed: "R",
  conflict: "C",
  typechange: "T",
};

/** 配色用的语义名：未跟踪单独一档，其余就是 git 的 kind（与 styles.css 的 .git-letter-* 对应） */
export function changeTone(f: GitChangeLike): string {
  return f.kind === "added" && !f.staged ? "untracked" : f.kind;
}

export function changeLetter(f: GitChangeLike): string {
  return changeTone(f) === "untracked" ? "U" : (GIT_CHANGE_LETTER[f.kind] ?? "");
}
