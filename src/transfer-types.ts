/** 传输中心的条目模型与纯格式化函数（无 React/IPC 依赖）。 */
export type TransferDirection = "upload" | "download";
export type TransferStatus = "running" | "done" | "failed" | "cancelled";

export interface TransferItem {
  id: number;
  direction: TransferDirection;
  hostId: number;
  hostLabel: string;
  name: string;
  localPath: string;
  remotePath: string;
  done: number;
  total: number;
  status: TransferStatus;
  reason?: string;
  /** 性能估算用；只在内存里，不持久化 */
  startedAt: number;
}

export function transferPercent(item: Pick<TransferItem, "done" | "total">): number {
  if (!Number.isFinite(item.total) || item.total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((item.done / item.total) * 100)));
}

export function formatTransferBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index++;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[index]}`;
}

/** 进行中的平均速度；样本不到 0.5s（或没有字节）时宁可不显示，避免显示一个跳动的假数字。 */
export function transferSpeed(item: Pick<TransferItem, "status" | "done" | "startedAt">, now: number): string | null {
  if (item.status !== "running" || item.done <= 0) return null;
  const seconds = (now - item.startedAt) / 1000;
  if (seconds < 0.5) return null;
  return `${formatTransferBytes(item.done / seconds)}/s`;
}
