/**
 * 一个 diff 标签能否用「HEAD vs 工作区」重新读取来刷新。
 * · 脏 diff：用户右侧有未保存编辑，重读会覆盖，跳过；
 * · rev：提交历史 diff 两侧都是历史版本，不可变，不需要刷新；
 * · 缺 repoRoot / relPath：旧式标签无法定位 HEAD 侧，跳过。
 */
export interface DiffRefreshable {
  kind: string;
  dirty: boolean;
  rev?: string;
  repoRoot?: string;
  relPath?: string;
}

export function canRefreshDiff(tab: DiffRefreshable): boolean {
  return (
    tab.kind === "diff" &&
    !tab.dirty &&
    tab.rev === undefined &&
    !!tab.repoRoot &&
    !!tab.relPath
  );
}
