import { describe, expect, it } from "vitest";
import {
  REMOTE_PANE_DEFAULT_WIDTH,
  REMOTE_PANE_MAX_WIDTH,
  REMOTE_PANE_MIN_WIDTH,
  clampRemotePaneWidth,
  remotePaneHasRoom,
  remotePaneMaxWidth,
  REMOTE_TRANSFER_DEFAULT_HEIGHT,
  REMOTE_TRANSFER_MIN_HEIGHT,
  clampRemoteTransferHeight,
} from "./remote-layout";

describe("右侧远程文件栏宽度", () => {
  it("默认 280，在合法区间内保持用户的值", () => {
    expect(REMOTE_PANE_DEFAULT_WIDTH).toBe(280);
    expect(clampRemotePaneWidth(260, 1200, 300)).toBe(260);
    expect(clampRemotePaneWidth(280, 1200, 300)).toBe(280);
  });

  it("超过 420 夹回上限，低于 220 夹回下限", () => {
    expect(clampRemotePaneWidth(999, 1200, 300)).toBe(REMOTE_PANE_MAX_WIDTH);
    expect(clampRemotePaneWidth(1, 1200, 300)).toBe(REMOTE_PANE_MIN_WIDTH);
  });

  it("窗口最小 940、左栏 300 时右栏最大 280，主区仍留 360", () => {
    expect(remotePaneMaxWidth(940, 300)).toBe(280);
    expect(clampRemotePaneWidth(350, 940, 300)).toBe(280);
    expect(remotePaneHasRoom(940, 300)).toBe(true);
    expect(940 - 300 - 280).toBe(360);
  });

  it("左栏拖太宽时认为放不下，右栏让位", () => {
    expect(remotePaneHasRoom(940, 400)).toBe(false);
  });
});

describe("右侧传输区高度", () => {
  it("默认 220，在合法区间内保持用户的值", () => {
    expect(REMOTE_TRANSFER_DEFAULT_HEIGHT).toBe(220);
    expect(clampRemoteTransferHeight(220, 900)).toBe(220);
    expect(clampRemoteTransferHeight(300, 900)).toBe(300);
  });
  it("过高夹到 480，过低夹到 120，小窗口给文件树留空间", () => {
    expect(clampRemoteTransferHeight(999, 900)).toBe(480);
    expect(clampRemoteTransferHeight(1, 900)).toBe(REMOTE_TRANSFER_MIN_HEIGHT);
    expect(clampRemoteTransferHeight(300, 500)).toBe(240);
    expect(clampRemoteTransferHeight(300, 300)).toBe(REMOTE_TRANSFER_MIN_HEIGHT);
  });
});
