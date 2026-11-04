/**
 * 行内重命名/新建的输入框细节。
 *
 * 选中「主文件名」而不是整名：重命名 a.ts 时用户九成只改 a，
 * 全选的话第一次敲键就把 .ts 一起吃掉了（VS Code 也是这样选的）。
 */
export function stemRange(name: string): [number, number] {
  // 点文件（.env / .gitignore）没有扩展名可拆，整体选中
  if (name.startsWith(".")) return [0, name.length];
  const i = name.lastIndexOf(".");
  if (i <= 0 || i === name.length - 1) return [0, name.length];
  return [0, i];
}

/**
 * 名字的本地快速校验：返回 trim 后的合法名字，非法返回 null。
 * 后端 valid_name 才是最终判据（macOS 上 ':' 之类也会被系统改写），
 * 这里只挡掉必然失败的空名/路径分隔符，免得为一条错误多跑一次 IPC。
 */
export function normalizeEntryName(raw: string): string | null {
  const name = raw.trim();
  if (!name) return null;
  if (name === "." || name === "..") return null;
  if (name.includes("/") || name.includes("\\") || name.includes("\0")) return null;
  return name;
}
