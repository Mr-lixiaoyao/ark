/** 平台无关路径拼接：Windows 反斜杠路径用 \，其余用 / */
export function joinPath(dir: string, file: string): string {
  if (dir.endsWith("/") || dir.endsWith("\\")) return dir + file;
  return dir.includes("\\") ? `${dir}\\${file}` : `${dir}/${file}`;
}
