// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

import { renderMarkdown } from "./MarkdownPreview";

describe("renderMarkdown", () => {
  it("resolves project-relative assets after sanitizing the document", () => {
    const html = renderMarkdown("![logo](images/logo.png)", "/repo/docs");
    expect(html).toContain("asset://localhost/%2Frepo%2Fdocs%2Fimages%2Flogo.png");
  });

  it("does not preserve script URLs or event handlers", () => {
    const html = renderMarkdown(
      '[bad](javascript:alert(1))\n\n<img src="x" onerror="alert(1)">',
      "/repo",
    );
    expect(html).not.toMatch(/javascript:|onerror/i);
  });
});
