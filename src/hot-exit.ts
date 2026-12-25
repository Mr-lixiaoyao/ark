import type { Tab } from "./components/EditorArea";

/** hot exit 保存在磁盘上的未保存缓冲（字段名与 Rust HotExitDraft 对齐，用 snake_case） */
export interface HotExitDraft {
  path: string;
  name: string;
  content: string;
  disk_stamp: string;
}

/**
 * 把退出时保存的草稿套回启动恢复的文件标签：
 * · content 仍是磁盘基准（别改！dirty 是拿编辑器值 vs content 算的）；
 * · restoredDraft 是编辑器首次挂载的初始内容；
 * · 磁盘戳和保存草稿时不同 → externalModified，保存前会看到外部修改横幅。
 * 只处理启动时就存在的本地文本标签：不凭空开标签，也不碰远端标签。
 */
export interface HotExitApplyResult {
  tabs: Tab[];
  /** 没被套用的草稿（标签不在恢复列表 / 文件读失败 / 已变成二进制）——不能删，留到下次 */
  skipped: HotExitDraft[];
}

export function applyHotExitDrafts(tabs: Tab[], drafts: HotExitDraft[]): HotExitApplyResult {
  if (drafts.length === 0) return { tabs, skipped: [] };
  let out = tabs;
  const seen = new Set<string>();
  const skipped: HotExitDraft[] = [];
  for (const d of drafts) {
    if (seen.has(d.path)) continue;
    seen.add(d.path);
    const i = out.findIndex((t) => t.kind === "file" && !t.remote && t.path === d.path);
    if (i < 0) { skipped.push(d); continue; }
    const t = out[i];
    if (t.kind !== "file" || t.binary || t.content === null) { skipped.push(d); continue; }
    if (t.content === d.content) continue; // 草稿和磁盘一致：没必要标脏
    if (out === tabs) out = tabs.slice();
    out[i] = { ...t, restoredDraft: d.content, dirty: true, externalModified: t.diskStamp !== d.disk_stamp };
  }
  return { tabs: out, skipped };
}
