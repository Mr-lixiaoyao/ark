import { describe, expect, it } from "vitest";
import { toFoldingRanges } from "./folding-ranges";

describe("toFoldingRanges", () => {
  it("LSP 0-based 行号转成 Monaco 1-based，endLine 含该行", () => {
    // LSP: 第 2~4 行（0-based）= 文档第 3~5 行
    expect(toFoldingRanges([{ startLine: 2, endLine: 4 }], 100)).toEqual([
      { start: 3, end: 5, kind: undefined },
    ]);
  });

  it("空数组返回 null（让 Monaco 回退缩进策略），不返回 []", () => {
    // 关键语义：[] 会覆盖缩进折叠结果，导致 LSP 启动慢时折叠箭头整体消失
    expect(toFoldingRanges([], 100)).toBeNull();
    // 全部非法项过滤后同理
    expect(toFoldingRanges([{ startLine: 5, endLine: 5 }], 100)).toBeNull();
  });

  it("非数组结果返回 null", () => {
    expect(toFoldingRanges(null, 100)).toBeNull();
    expect(toFoldingRanges(undefined, 100)).toBeNull();
    expect(toFoldingRanges({ error: "boom" }, 100)).toBeNull();
  });

  it("只保留 comment/imports/region 三种标准 kind", () => {
    expect(toFoldingRanges([
      { startLine: 0, endLine: 3, kind: "comment" },
      { startLine: 4, endLine: 7, kind: "imports" },
      { startLine: 8, endLine: 9, kind: "region" },
      { startLine: 10, endLine: 12, kind: "weird" },
      { startLine: 13, endLine: 15 },
    ], 100)).toEqual([
      { start: 1, end: 4, kind: "comment" },
      { start: 5, end: 8, kind: "imports" },
      { start: 9, end: 10, kind: "region" },
      { start: 11, end: 13, kind: undefined },
      { start: 14, end: 16, kind: undefined },
    ]);
  });

  it("过滤越界与畸形项，保留同批合法项", () => {
    expect(toFoldingRanges([
      { startLine: -1, endLine: 3 },      // 负行号
      { startLine: 5, endLine: 3 },       // end <= start
      { startLine: 6, endLine: 6 },       // 单行折叠隐藏空集，Monaco 同样过滤（end > start）
      { startLine: 8, endLine: 99 },      // endLine 超出文档
      { startLine: 1.5, endLine: 3 },     // 非整数
      { startLine: "2", endLine: "4" },   // 字符串行号
      null,                               // 畸形项
      { startLine: 20, endLine: 22 },     // 合法项仍在
    ], 50)).toEqual([{ start: 21, end: 23, kind: undefined }]);
  });

  it("endLine 恰好等于文档最后一行时保留（折到 EOF）", () => {
    expect(toFoldingRanges([{ startLine: 8, endLine: 9 }], 10)).toEqual([
      { start: 9, end: 10, kind: undefined },
    ]);
  });
});
