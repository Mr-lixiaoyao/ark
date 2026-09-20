import DOMPurify from "dompurify";

/**
 * 仓库、Markdown 和 Office 文件都应视为不受信任内容。预览只保留静态文档结构，
 * 禁止能发起导航、提交或嵌入新浏览上下文的元素。
 */
export function sanitizePreviewHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["base", "embed", "form", "iframe", "input", "object", "select", "style", "textarea"],
    FORBID_ATTR: ["style"],
  });
}
