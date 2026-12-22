export type DropUploadTarget = {
  kind: "remote" | "terminal";
  hostId: number;
  path: string;
  sessionId?: number;
};

/**
 * 拖入 Finder 文件时的落点判定（纯函数，DOM 由调用方传入）：
 * - 右侧远程文件区 → 上传到当前根目录；
 * - SSH 终端格 → 上传到该格活动会话的 cwd；
 * - 本地终端格/其它区域 → null（沿用原来的打开文件/加项目）。
 */
export function resolveDropUploadTarget(
  element: Element | null,
  opts: {
    remoteRoot: { hostId: number; path: string } | null;
    terminalCwd: (sessionId: number) => { hostId: number; path: string } | null;
  },
): DropUploadTarget | null {
  if (!element) return null;
  if (element.closest(".remote-sidebar")) {
    const root = opts.remoteRoot;
    return root ? { kind: "remote", hostId: root.hostId, path: root.path } : null;
  }
  const pane = element.closest(".term-pane");
  const raw = pane?.getAttribute("data-active-session-id") ?? null;
  if (raw == null) return null;
  const sessionId = Number(raw);
  if (!Number.isFinite(sessionId)) return null;
  const cwd = opts.terminalCwd(sessionId);
  return cwd ? { kind: "terminal", hostId: cwd.hostId, path: cwd.path, sessionId } : null;
}
