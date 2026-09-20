import { useMemo } from "react";
import { marked } from "marked";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { sanitizePreviewHtml } from "../html-safety";

marked.setOptions({ gfm: true, breaks: true });

/** 解析 markdown 中相对路径的图片/链接，转换为可加载的绝对地址 */
function resolveSrc(href: string, baseDir: string): string {
  if (!href) return href;
  if (/^(https?:|mailto:|tel:|data:|#)/i.test(href)) return href;
  const p = href.startsWith("/") ? href : `${baseDir.replace(/\\/g, "/")}/${href}`;
  return convertFileSrc(p);
}

/** asset://localhost/<编码路径> → 绝对路径（Windows 为 http://asset.localhost/） */
function assetToPath(url: string): string {
  const m = url.match(/^(?:asset|http):\/\/[^/]+\/(.*)$/i);
  let abs = decodeURIComponent(m?.[1] ?? url);
  return abs.replace(/^\/([A-Za-z]:)/, "$1");
}

export function renderMarkdown(src: string, fileDir: string): string {
  const html = marked.parse(src, { async: false }) as string;
  const clean = sanitizePreviewHtml(html);
  return clean.replace(
    /(src|href)="([^"]+)"/g,
    (_m, attr: string, url: string) => `${attr}="${resolveSrc(url, fileDir)}"`,
  );
}

export function MarkdownPreview({
  content,
  fileDir,
  onOpenPath,
}: {
  content: string;
  fileDir: string;
  /** 相对链接点击 → 打开本地文件（传 null 则不响应本地链接） */
  onOpenPath: ((path: string) => void) | null;
}) {
  const html = useMemo(() => renderMarkdown(content, fileDir), [content, fileDir]);

  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    if (!a) return;
    const href = a.getAttribute("href") ?? "";
    if (/^https?:/i.test(href)) {
      e.preventDefault();
      void openUrl(href);
    } else if (onOpenPath && /^(?:asset|http):\/\//i.test(href)) {
      e.preventDefault();
      onOpenPath(assetToPath(href));
    }
  };

  return (
    <div
      className="md-preview"
      onClick={onClick}
      // 克隆仓库内容同样不受信任；HTML 已经过统一白名单清理。
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
