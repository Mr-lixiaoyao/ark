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
