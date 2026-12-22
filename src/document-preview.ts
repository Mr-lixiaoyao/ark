/** 支持编辑/预览切换的 Markdown 文档。 */
export function isMarkdown(path: string): boolean {
  return /\.(md|markdown|mdown|mkd|mkdn)$/i.test(path);
}

/**
 * 未显式表态时，自动进入 Markdown 预览的源文件上限（字符数）。
 *
 * 预览链路是「marked.parse + DOMPurify 净化」，两者都同步跑在主线程上，
 * 实测 DOMPurify 约 550ms/MB：打开一篇 1MB 的 markdown 会当场冻住 UI 一秒多，
 * 而它还是"默认行为"——用户只是想看一眼文件就被卡住。所以超过这个量不再自动
 * 预览，停在编辑模式；想预览就点工具栏的「预览」（explicit=true 时照做，
 * 那是用户自己选的代价）。
 */
export const MAX_AUTO_PREVIEW_CHARS = 512 * 1024;

/**
 * Markdown 首次打开默认预览；用户显式切到编辑后，当前标签保持编辑模式。
 *
 * `sourceChars` 传源文件字符数（调用方从 content.length 拿，不用额外 stat）：
 * 大文档不再自动进预览，避免打开即冻（见 MAX_AUTO_PREVIEW_CHARS）。
 * 不传则按"小文档"处理，保持旧行为。
 */
export function shouldPreviewMarkdown(path: string, explicit?: boolean, sourceChars?: number): boolean {
  if (!isMarkdown(path)) return false;
  if (explicit === false) return false;
  // 用户显式点过「预览」：照做，净化开销由他自己触发
  if (explicit === true) return true;
  if (sourceChars !== undefined && sourceChars > MAX_AUTO_PREVIEW_CHARS) return false;
  return true;
}

/** 可预览的 file 标签形状（不依赖 EditorArea 的 Tab 类型）。 */
export interface PreviewTabLike {
  kind: string;
  tabId: string;
  path: string;
  content: string | null;
  remote?: unknown;
}

/** 远端标签没有本地文件语义，也不参与 Markdown 预览（含显式预览）。 */
export function shouldPreviewTab(tab: PreviewTabLike, previewMode: Record<string, boolean>): boolean {
  if (tab.kind !== "file" || tab.remote) return false;
  return shouldPreviewMarkdown(tab.path, previewMode[tab.tabId], tab.content?.length ?? 0);
}
