import { describe, expect, it } from "vitest";
import { isMarkdown, shouldPreviewMarkdown } from "./document-preview";

describe("document preview mode", () => {
  it("opens markdown documents in preview by default", () => {
    expect(shouldPreviewMarkdown("/repo/README.md")).toBe(true);
    expect(shouldPreviewMarkdown("/repo/guide.markdown")).toBe(true);
  });

  it("keeps an explicit edit choice for the current tab", () => {
    expect(shouldPreviewMarkdown("/repo/README.md", false)).toBe(false);
    expect(shouldPreviewMarkdown("/repo/README.md", true)).toBe(true);
    expect(isMarkdown("/repo/main.ts")).toBe(false);
  });
});
