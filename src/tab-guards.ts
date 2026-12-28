/**
 * 删除 / 拖拽这类会让标签失效的批量操作前，找出被波及的脏标签。
 * 路径围栏必须按目录边界比：`/repo-extra/a.ts` 不属于 `/repo`（不能只看 startsWith）。
 */
export function blockingDirtyTab<T extends { path: string; dirty: boolean; remote?: unknown }>(
  tabs: readonly T[],
  targets: readonly string[],
): T | undefined {
  return tabs.find(
    (t) => !t.remote && t.dirty && targets.some((p) => t.path === p || t.path.startsWith(`${p}/`)),
  );
}
