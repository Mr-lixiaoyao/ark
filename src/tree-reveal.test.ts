import { describe, expect, it } from "vitest";
import { isPathInProject, revealAncestorDirectories } from "./tree-reveal";

describe("tree reveal path calculation", () => {
  it("builds macOS ancestors without including the file", () => {
    expect(revealAncestorDirectories("/repo", "/repo/src/components/App.tsx")).toEqual([
      "/repo/src",
      "/repo/src/components",
    ]);
  });

  it("does not treat a sibling prefix as part of the project", () => {
    expect(isPathInProject("/repo", "/repo-other/file.ts")).toBe(false);
    expect(revealAncestorDirectories("/repo", "/repo-other/file.ts")).toEqual([]);
  });

  it("supports Windows separators and drive-letter casing", () => {
    expect(revealAncestorDirectories("C:\\Work\\Ark", "c:\\work\\ark\\src\\App.tsx")).toEqual([
      "C:\\Work\\Ark\\src",
    ]);
  });
});
