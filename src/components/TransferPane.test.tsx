// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TransferItem } from "../transfer-types";
import { LangProvider } from "../i18n";
import { TransferPane } from "./TransferPane";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const item = (over: Partial<TransferItem>): TransferItem => ({
  id: 1,
  direction: "download",
  hostId: 1,
  name: "a.txt",
  localPath: `/tmp/${over.name}`,
  remotePath: `/home/deploy/${over.name}`,
  done: 10,
  total: 100,
  status: "running",
  startedAt: 0,
  ...over,
});

const items = [
  item({ id: 1, name: "running.bin", status: "running", done: 50, total: 100 }),
  item({ id: 2, name: "bad.bin", status: "failed", reason: "No space left on device" }),
  item({ id: 3, name: "ok.bin", status: "done", direction: "upload", done: 100, total: 100 }),
];

function render(p: { onCancel?: (id: number) => void; onRetry?: (item: TransferItem) => void; onClearFinished?: () => void } = {}) {
  const onCancel = vi.fn();
  const onRetry = vi.fn();
  const onClearFinished = vi.fn();
  act(() => {
    root.render(
      <LangProvider lang="zh">
        <TransferPane items={items} onCancel={p.onCancel ?? onCancel} onRetry={p.onRetry ?? onRetry} onClearFinished={p.onClearFinished ?? onClearFinished} />
      </LangProvider>,
    );
  });
  return { onCancel, onRetry, onClearFinished };
}

describe("TransferPane", () => {
  it("任务只显示方向、文件名和状态，悬停可区分上传和下载的完整路径", () => {
    render();
    expect(container.textContent).not.toContain("进行中");
    expect(container.textContent).not.toContain("/tmp");
    expect(container.textContent).not.toContain("/home");
    const done = container.querySelector(".transfer-row.done")!;
    expect(done.textContent).toBe("↑ok.bin已完成");
    expect(done.querySelector(".transfer-name")?.getAttribute("title")).toBe("/tmp/ok.bin → /home/deploy/ok.bin");
    expect(container.querySelector(".running .transfer-name")?.getAttribute("title")).toBe("/home/deploy/running.bin → /tmp/running.bin");
    expect(container.querySelector(".remote-transfer-head .transfer-clear")?.textContent).toBe("清除已完成");
  });
  it("保留进度、错误详情、取消、重试和清除操作", () => {
    const cbs = render();
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("50");
    expect(container.querySelector(".transfer-progress-row")?.textContent).toContain("100 B");
    expect(container.textContent).toContain("No space left on device");
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".transfer-action")];
    act(() => buttons.find((b) => b.textContent === "取消")!.click());
    expect(cbs.onCancel).toHaveBeenCalledWith(1);
    act(() => buttons.find((b) => b.textContent === "重试")!.click());
    expect(cbs.onRetry.mock.calls[0][0]).toMatchObject({ id: 2 });
    act(() => (container.querySelector(".transfer-clear") as HTMLButtonElement).click());
    expect(cbs.onClearFinished).toHaveBeenCalledTimes(1);
  });
  it("empty state shows when there are no items", () => {
    act(() => root.render(<LangProvider lang="zh"><TransferPane items={[]} onCancel={vi.fn()} onRetry={vi.fn()} onClearFinished={vi.fn()} /></LangProvider>));
    expect(container.textContent).toContain("还没有传输任务");
    expect(container.querySelector(".transfer-clear")).toBeNull();
  });
});
