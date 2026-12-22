/** 右侧「远程文件」栏的宽度规则（纯函数，便于回归测试）。 */
export const REMOTE_PANE_DEFAULT_WIDTH = 280;
export const REMOTE_PANE_MIN_WIDTH = 220;
export const REMOTE_PANE_MAX_WIDTH = 420;
/** 右栏打开时中间编辑区至少还要留这么多 */
export const MAIN_AREA_MIN_WIDTH = 360;

export function remotePaneMaxWidth(viewportWidth: number, sidebarWidth: number): number {
  const room = viewportWidth - sidebarWidth - MAIN_AREA_MIN_WIDTH;
  return Math.max(REMOTE_PANE_MIN_WIDTH, Math.min(REMOTE_PANE_MAX_WIDTH, room));
}

export function clampRemotePaneWidth(width: number, viewportWidth: number, sidebarWidth: number): number {
  const wanted = Number.isFinite(width) ? width : REMOTE_PANE_DEFAULT_WIDTH;
  return Math.round(Math.min(remotePaneMaxWidth(viewportWidth, sidebarWidth), Math.max(REMOTE_PANE_MIN_WIDTH, wanted)));
}

/** 左栏拖大到把中间挤没时，右栏该让位（收起）；不要让两个侧栏把编辑区压成一条缝。 */
export function remotePaneHasRoom(viewportWidth: number, sidebarWidth: number): boolean {
  return viewportWidth - sidebarWidth - REMOTE_PANE_MIN_WIDTH >= MAIN_AREA_MIN_WIDTH;
}

/** 右侧「远程文件」栏下方传输区的默认/最小高度与夹取规则（纯函数，便于回归测试）。 */
export const REMOTE_TRANSFER_DEFAULT_HEIGHT = 220;
export const REMOTE_TRANSFER_MIN_HEIGHT = 120;
export const REMOTE_TRANSFER_MAX_HEIGHT = 480;

export function remoteTransferMaxHeight(viewportHeight: number): number {
  // 上方至少给 SFTP 文件树留 260px（标题/路径/若干行）；窗口很矮时优先保底高度
  return Math.max(REMOTE_TRANSFER_MIN_HEIGHT, Math.min(REMOTE_TRANSFER_MAX_HEIGHT, viewportHeight - 260));
}

export function clampRemoteTransferHeight(height: number, viewportHeight: number): number {
  const wanted = Number.isFinite(height) ? height : REMOTE_TRANSFER_DEFAULT_HEIGHT;
  return Math.round(Math.min(remoteTransferMaxHeight(viewportHeight), Math.max(REMOTE_TRANSFER_MIN_HEIGHT, wanted)));
}
