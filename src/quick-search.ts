import type { GrepMatch, TreeNode } from "./api";

export type QuickSearchResult =
  | { kind: "file"; node: TreeNode }
  | { kind: "content"; node: TreeNode; line: number; text: string; relativePath: string };

/** 文件名命中优先，内容命中随后；同一文件同一行只保留一项。 */
export function mergeQuickSearchResults(
  files: TreeNode[],
  matches: GrepMatch[],
  limit = 20,
): QuickSearchResult[] {
  const results: QuickSearchResult[] = files
    .filter((node) => node.kind === "file")
    .map((node) => ({ kind: "file" as const, node }));
  const seen = new Set<string>();
  for (const match of matches) {
    const key = `${match.abs_path}\0${match.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      kind: "content",
      node: {
        name: match.path.split("/").pop() ?? match.path,
        path: match.abs_path,
        kind: "file",
      },
      line: match.line,
      text: match.text.trim(),
      relativePath: match.path,
    });
    if (results.length >= limit) break;
  }
  return results.slice(0, limit);
}
