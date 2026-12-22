/** 远程路径永远是 POSIX 语义（不受 Windows 本机路径影响）：只做展示/导航用的纯函数。 */

/** 远端 POSIX 路径拼接（上传默认目标用）；父路径末尾的斜杠先去掉。 */
export function remoteJoin(dir: string, name: string): string {
  const base = dir.replace(/\/+$/, "");
  return `${base}/${name.replace(/^\/+/, "")}` || "/";
}

export function remoteTabId(hostId: number, path: string): string {
  // 有意不是 path：本地同一绝对路径（例如 /etc/hosts）不能和远端标签共用 tabId。
  return `remote:${hostId}:${path}`;
}

export interface RemoteCrumb {
  label: string;
  path: string;
}

function withoutTrailingSlash(path: string): string {
  let p = path.trim();
  while (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  return p || "/";
}

/** 目录的父级；到根 `/` 后返回 null（上一级按钮禁用）。 */
export function remoteParent(path: string): string | null {
  const p = withoutTrailingSlash(path);
  if (p === "/") return null;
  const idx = p.lastIndexOf("/");
  if (idx <= 0) return "/";
  return p.slice(0, idx);
}

/** `/home/deploy` → `/`、`home`、`deploy`，每段可点回该目录。 */
export function remoteBreadcrumbs(path: string): RemoteCrumb[] {
  const p = withoutTrailingSlash(path);
  if (p === "/") return [{ label: "/", path: "/" }];
  const parts = p.split("/").filter(Boolean);
  const crumbs: RemoteCrumb[] = [{ label: "/", path: "/" }];
  let acc = "";
  for (const part of parts) {
    acc += `/${part}`;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

/** 路径末段名（无则 `/`）；给 aria-label 或行内标题用。 */
export function remoteBaseName(path: string): string {
  const p = withoutTrailingSlash(path);
  if (p === "/") return "/";
  return p.slice(p.lastIndexOf("/") + 1);
}
