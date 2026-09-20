/** 支持编辑/预览切换的 Markdown 文档。 */
export function isMarkdown(path: string): boolean {
  return /\.(md|markdown|mdown|mkd|mkdn)$/i.test(path);
}

/** Markdown 首次打开默认预览；用户显式切到编辑后，当前标签保持编辑模式。 */
export function shouldPreviewMarkdown(path: string, explicit?: boolean): boolean {
  return isMarkdown(path) && explicit !== false;
}
