/** LSP `textDocument/foldingRange` 结果（行号 0-based，endLine 含该行） */
type LspFoldingRange = {
  startLine?: unknown;
  endLine?: unknown;
  kind?: unknown;
};

/** Monaco folding range（行号 1-based，end 含该行） */
export type FoldingRange = {
  start: number;
  end: number;
  /** 只保留 Monaco 认识的标准 kind，其余归 undefined */
  kind?: "comment" | "imports" | "region";
};

/**
 * 把 LSP 折叠范围转成 Monaco 格式。
 *
 * 为什么空结果返回 null 而不是 []：Monaco 的 SyntaxRangeProvider 只在 provider
 * 返回 null 时才回退到缩进策略（syntaxRangeProvider.js:39），返回 [] 会覆盖缩进
 * 结果——LSP 刚启动没分析完、或服务器说"暂无可折叠范围"时，[] 会让所有折叠箭头
 * 消失。null = 没有语法信息，请用缩进兜底。
 */
export function toFoldingRanges(raw: unknown, lineCount: number): FoldingRange[] | null {
  if (!Array.isArray(raw)) return null;
  const ranges = raw.flatMap((item): FoldingRange[] => {
    if (!item || typeof item !== "object") return [];
    const range = item as LspFoldingRange;
    const { startLine, endLine, kind } = range;
    if (typeof startLine !== "number" || !Number.isInteger(startLine)) return [];
    if (typeof endLine !== "number" || !Number.isInteger(endLine)) return [];
    const start = startLine + 1;
    const end = endLine + 1;
    // start<=0：LSP 侧混入负数；end<=start：折不动；end>lineCount：越界（Monaco sanitize 同样会丢弃）
    if (start < 1 || end <= start || end > lineCount) return [];
    return [{
      start,
      end,
      kind: kind === "comment" || kind === "imports" || kind === "region" ? kind : undefined,
    }];
  });
  return ranges.length ? ranges : null;
}
