// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { sanitizePreviewHtml } from "./html-safety";

describe("sanitizePreviewHtml", () => {
  it("removes executable and embedded content", () => {
    const html = sanitizePreviewHtml(
      '<script>alert(1)</script><img src="x" onerror="alert(1)"><iframe src="https://example.com"></iframe>',
    );
    expect(html).toContain('<img src="x">');
    expect(html).not.toMatch(/script|onerror|iframe/i);
  });

  it("keeps static document structure but removes inline styles and forms", () => {
    const html = sanitizePreviewHtml(
      '<table style="position:fixed"><tbody><tr><td>safe</td></tr></tbody></table><form><input value="secret"></form>',
    );
    expect(html).toContain("<table>");
    expect(html).toContain("safe");
    expect(html).not.toMatch(/style=|form|input/i);
  });
});
