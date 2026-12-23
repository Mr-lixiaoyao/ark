/**
 * 编辑世代：编辑器内容每变化一次就 +1。
 *
 * 保存是异步的（写盘 / SFTP）。发起保存时记下快照，写回后只有快照仍然相等
 * 才能把标签清成 dirty:false——否则保存期间继续输入的新内容会被误标成已保存，
 * 下一次 ⌘S 被 `if (!tab.dirty) return` 吞掉，关标签也不再确认。
 */
export interface EditEpochs {
  bump(tabId: string): void;
  snapshot(tabId: string): number;
  unchanged(tabId: string, snapshot: number): boolean;
}

export function createEditEpochs(): EditEpochs {
  const epochs = new Map<string, number>();
  return {
    bump(tabId) {
      epochs.set(tabId, (epochs.get(tabId) ?? 0) + 1);
    },
    snapshot(tabId) {
      return epochs.get(tabId) ?? 0;
    },
    unchanged(tabId, snapshot) {
      return (epochs.get(tabId) ?? 0) === snapshot;
    },
  };
}
