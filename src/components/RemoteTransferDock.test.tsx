// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { RemoteTransferDock } from "./RemoteTransferDock";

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

describe("RemoteTransferDock", () => {
  it("renders the transfer title, separator and empty state at the persisted height", () => {
    const onHeightChange = vi.fn();
    act(() => {
      root.render(
        <LangProvider lang="zh">
          <RemoteTransferDock
            items={[]}
            height={220}
            onHeightChange={onHeightChange}
            onCancel={vi.fn()}
            onRetry={vi.fn()}
            onClearFinished={vi.fn()}
          />
        </LangProvider>,
      );
    });
    const dock = container.querySelector(".remote-transfer-dock") as HTMLElement;
    expect(dock.style.height).toBe("220px");
    expect(container.querySelector(".remote-transfer-head")?.textContent).toContain("传输");
    expect(container.querySelector(".remote-transfer-resizer")?.getAttribute("aria-orientation")).toBe("horizontal");
    expect(container.querySelector(".transfer-pane")).not.toBeNull();
    expect(container.textContent).toContain("还没有传输任务");
  });

  it("drags the splitter upward and commits the clamped height on mouseup", async () => {
    const onHeightChange = vi.fn();
    act(() => {
      root.render(
        <LangProvider lang="zh">
          <RemoteTransferDock
            items={[]}
            height={220}
            onHeightChange={onHeightChange}
            onCancel={vi.fn()}
            onRetry={vi.fn()}
            onClearFinished={vi.fn()}
          />
        </LangProvider>,
      );
    });
    const resizer = container.querySelector(".remote-transfer-resizer") as HTMLElement;
    await act(async () => {
      resizer.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientY: 400 }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientY: 300 }));
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mouseup", { clientY: 300 }));
    });
    expect(onHeightChange).toHaveBeenCalledWith(320);
  });
});

