import { describe, expect, it } from "vitest";
import { mergeQuickSearchResults } from "./quick-search";

describe("quick search result merging", () => {
  it("keeps filename results first and preserves content line locations", () => {
    const results = mergeQuickSearchResults(
      [{ name: "RecordService.java", path: "/repo/RecordService.java", kind: "file" }],
      [{ path: "src/TaskService.java", abs_path: "/repo/src/TaskService.java", line: 42, text: "  reconcile(task);  " }],
    );
    expect(results[0]).toMatchObject({ kind: "file", node: { name: "RecordService.java" } });
    expect(results[1]).toMatchObject({
      kind: "content",
      line: 42,
      text: "reconcile(task);",
      relativePath: "src/TaskService.java",
    });
  });

  it("deduplicates repeated content locations and applies the total limit", () => {
    const match = { path: "a.ts", abs_path: "/repo/a.ts", line: 3, text: "needle" };
    expect(mergeQuickSearchResults([], [match, match], 1)).toHaveLength(1);
  });
});
