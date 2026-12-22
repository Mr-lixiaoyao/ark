import { describe, expect, it } from "vitest";
import { isMarkdown, MAX_AUTO_PREVIEW_CHARS, shouldPreviewMarkdown, shouldPreviewTab } from "./document-preview";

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

  it("does not auto-preview a markdown document above the size guard", () => {
    // 未表态 + 超过阈值 → 停在编辑模式（净化同步跑主线程，打开即冻）
    expect(shouldPreviewMarkdown("/repo/big.md", undefined, MAX_AUTO_PREVIEW_CHARS + 1)).toBe(false);
    // 阈值以内仍自动预览（边界取「不超过」）
    expect(shouldPreviewMarkdown("/repo/big.md", undefined, MAX_AUTO_PREVIEW_CHARS)).toBe(true);
    expect(shouldPreviewMarkdown("/repo/big.md", undefined, 1024)).toBe(true);
  });

  it("still previews a large document when the user explicitly asks", () => {
    // explicit=true 是用户自己点的，代价由他承担
    expect(shouldPreviewMarkdown("/repo/big.md", true, MAX_AUTO_PREVIEW_CHARS * 4)).toBe(true);
    // 非 markdown 就算显式要求也不进预览
    expect(shouldPreviewMarkdown("/repo/main.ts", true, 10)).toBe(false);
  });

  it("remote file tabs never enter markdown preview, even when explicit", () => {
    const remote = {
      kind: "file" as const,
      tabId: "remote:1:/srv/README.md",
      path: "/srv/README.md",
      content: "# remote",
      remote: { hostId: 1, hostLabel: "web-01" },
    };
    expect(shouldPreviewTab(remote, {})).toBe(false);
    expect(shouldPreviewTab(remote, { [remote.tabId]: true })).toBe(false);
    expect(shouldPreviewTab({ ...remote, remote: undefined }, {})).toBe(true);
  });
});
