function normalized(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

/** target 是否位于项目根目录内；Windows 路径按不区分大小写处理。 */
export function isPathInProject(projectPath: string, target: string): boolean {
  const root = normalized(projectPath);
  const candidate = normalized(target);
  const windowsPath = /^[A-Za-z]:\//.test(root);
  const comparableRoot = windowsPath ? root.toLowerCase() : root;
  const comparableCandidate = windowsPath ? candidate.toLowerCase() : candidate;
  return comparableCandidate === comparableRoot || comparableCandidate.startsWith(`${comparableRoot}/`);
}

/** 返回目标文件从项目根开始的全部祖先目录，不包含文件本身。 */
export function revealAncestorDirectories(projectPath: string, target: string): string[] {
  if (!isPathInProject(projectPath, target)) return [];
  const root = normalized(projectPath);
  const candidate = normalized(target);
  const relative = candidate.slice(root.length).replace(/^\/+/, "");
  const parts = relative.split("/").filter(Boolean);
  const separator = projectPath.includes("\\") ? "\\" : "/";
  const base = projectPath.replace(/[\\/]+$/, "");
  const directories: string[] = [];
  let current = base;
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = `${current}${separator}${parts[index]}`;
    directories.push(current);
  }
  return directories;
}

/**
 * 「激活标签」的兜底是否该补发一次 reveal。
 *
 * activateEditorLocation 已经为这次切换发过请求（点文件树、点标签、⌘⇧[ 等），
 * 再补发一次会让同一次操作产生两个请求、祖先目录被重读两遍——那是点文件树时
 * 整树闪一下的放大器。只有当 pending 正是「这个路径、且是最后一次发出的」时才跳过；
 * 关标签 / 恢复现场 / ⌘W 这类只改 activeTabId 的切换必须由调用方补发，
 * 否则文件树不会跟着定位。
 */
export function needsRevealFallback(
  pending: { path: string; key: number } | null,
  currentSeq: number,
  activePath: string | null,
): boolean {
  if (!activePath) return false;
  return !(pending && pending.path === activePath && pending.key === currentSeq);
}
