// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { terminalOpen } from "../api";
import { TerminalPane, type TermToolbar } from "./TerminalPane";

vi.mock("../api", () => ({
  terminalOpen: vi.fn(),
  terminalInput: vi.fn(),
  terminalResize: vi.fn(),
  terminalClose: vi.fn(),
  logAdd: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

/** xterm 假件：只保留 TerminalPane 用到的那几个方法（vi.hoisted：mock 工厂会提升） */
const { FakeTerminal } = vi.hoisted(() => {
  class FakeTerminal {
    static instances: FakeTerminal[] = [];
    element: HTMLElement;
    rows = 24;
    cols = 80;
    focused = false;
    disposed = false;
    constructor(public options: unknown) {
      this.element = document.createElement("div");
      FakeTerminal.instances.push(this);
    }
    loadAddon() {}
    open(parent: HTMLElement) {
      parent.appendChild(this.element);
    }
    onData() {}
    attachCustomKeyEventHandler() {}
    selectAll() {}
    focus() {
      this.focused = true;
    }
    dispose() {
      this.disposed = true;
    }
    get textarea() {
      return null;
    }
  }
  return { FakeTerminal };
});
vi.mock("@xterm/xterm", () => ({ Terminal: FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", FakeResizeObserver);

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const panes = () => [...document.querySelectorAll(".term-pane")];

let container: HTMLDivElement;
let root: Root;
let nextId = 0;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  nextId = 0;
  FakeTerminal.instances = [];
  vi.mocked(terminalOpen).mockReset();
  vi.mocked(terminalOpen).mockImplementation(async () => ++nextId);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

/** 渲染终端面板，返回面板栏拿到的那份工具条 */
async function mount(props: Partial<Parameters<typeof TerminalPane>[0]> = {}) {
  const tb: { current: TermToolbar | null } = { current: null };
  await act(async () => {
    root.render(
      <LangProvider lang="zh">
        <TerminalPane
          defaultDir="/repo"
          openSignal={null}
          visible
          onToolbar={(t) => (tb.current = t)}
          {...props}
        />
      </LangProvider>,
    );
  });
  await flush();
  return tb;
}

describe("TerminalPane 多格布局", () => {
  it("可见且无会话时自动建一个终端，落在聚焦格里", async () => {
    const tb = await mount();
    expect(tb.current!.sessions).toHaveLength(1);
    expect(panes()).toHaveLength(1);
    expect(document.querySelectorAll(".term-host.active")).toHaveLength(1);
  });

  it("四格一键布局：补出空白格并把终端开进去", async () => {
    const tb = await mount();
    await act(async () => {
      tb.current!.applyPreset("grid");
    });
    await flush();
    expect(panes()).toHaveLength(4);
    expect(tb.current!.sessions).toHaveLength(4);
    // 聚焦格还是原来那个（用户正在用的终端不该被抢走焦点）
    expect(document.querySelectorAll(".term-pane.focused")).toHaveLength(1);
    expect(document.querySelector(".term-pane.focused")!.querySelectorAll(".term-host.active")).toHaveLength(1);
    expect(vi.mocked(terminalOpen)).toHaveBeenCalledTimes(4);
  });

  it("拆分的是聚焦格：点哪个格就拆哪个", async () => {
    const tb = await mount();
    await act(async () => {
      tb.current!.applyPreset("grid");
    });
    await flush();
    const all = panes();
    // 点右下角那一格（不要默认的聚焦格）
    const target = all[all.length - 1];
    await act(async () => {
      target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    expect(document.querySelector(".term-pane.focused")).toBe(target);
    const before = panes().length;
    const sashesBefore = document.querySelectorAll(".term-sash").length;
    await act(async () => {
      void tb.current!.split("col");
    });
    await flush();
    expect(panes()).toHaveLength(before + 1);
    expect(document.querySelectorAll(".term-sash")).toHaveLength(sashesBefore + 1);
    // 新格紧挨着被拆的那一格（同一个 split 容器里），并且接管焦点
    const focused = document.querySelector(".term-pane.focused")!;
    expect(focused).not.toBe(target);
    expect(focused.closest(".term-split")!.querySelectorAll(".term-pane")).toHaveLength(3);
  });

  it("关掉某格最后一个会话时，这一格从布局里收拢", async () => {
    const tb = await mount();
    await act(async () => {
      tb.current!.applyPreset("grid");
    });
    await flush();
    expect(panes()).toHaveLength(4);
    const victim = tb.current!.sessions[1].id;
    await act(async () => {
      tb.current!.kill(victim);
    });
    await flush();
    expect(panes()).toHaveLength(3);
    expect(tb.current!.sessions).toHaveLength(3);
  });

  it("单格一键布局：其余格的会话合并进来，进程不杀", async () => {
    const tb = await mount();
    await act(async () => {
      tb.current!.applyPreset("grid");
    });
    await flush();
    const ids = tb.current!.sessions.map((s) => s.id);
    await act(async () => {
      tb.current!.applyPreset("single");
    });
    await flush();
    expect(panes()).toHaveLength(1);
    // 会话只是不再各占一格，一个都没关
    expect(tb.current!.sessions.map((s) => s.id).sort()).toEqual([...ids].sort());
    expect(vi.mocked(terminalOpen)).toHaveBeenCalledTimes(4);
    // 合并后的格内 tab 条出现（4 个会话 + 「＋」）
    expect(document.querySelectorAll(".term-pane-tab")).toHaveLength(5);
  });

  /** 借格内 tab 条起拖（面板栏 chips 由 App 渲染，这里没有 DOM 挂点） */
  const dragTab = (el: Element) => {
    const ev = new Event("dragstart", { bubbles: true }) as Event & { dataTransfer: unknown };
    (ev as unknown as { dataTransfer: unknown }).dataTransfer = { effectAllowed: "", setData: () => {} };
    el.dispatchEvent(ev);
  };

  /** 在指定 pane 上抛一个 dragover / drop，落点用比例坐标给定 */
  const dropOn = async (pane: Element, fx: number, fy: number, kind: "dragover" | "drop") => {
    const rect = { left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0, toJSON: () => {} };
    pane.getBoundingClientRect = () => rect as DOMRect;
    const ev = new Event(kind, { bubbles: true }) as Event & { dataTransfer: unknown; clientX: number; clientY: number };
    Object.assign(ev, { dataTransfer: { dropEffect: "" }, clientX: rect.width * fx, clientY: rect.height * fy });
    await act(async () => {
      pane.dispatchEvent(ev);
    });
  };

  it("把终端标签拖到另一个格：中间落点=移入该格", async () => {
    const tb = await mount();
    // 同一格再开一个终端 → 格内出现 tab 条（可拖的起点）
    await act(async () => {
      tb.current!.newTerminal();
    });
    await flush();
    const tabs = document.querySelectorAll(".term-pane-tab");
    expect(tabs).toHaveLength(3); // 2 个会话 + 「＋」
    // 向右拆分 → 两格各一个会话
    await act(async () => {
      void tb.current!.split("col");
    });
    await flush();
    const moved = tb.current!.sessions[0].id;

    dragTab(document.querySelectorAll(".term-pane-tab")[0]);
    const target = panes()[1];
    await dropOn(target, 0.5, 0.5, "dragover");
    expect(target.className).toContain("drop-center");
    await dropOn(target, 0.5, 0.5, "drop");
    await flush();

    // 会话搬进了目标格，两格都还在（源格还剩一个会话）
    expect(target.querySelectorAll(".term-host")).toHaveLength(2);
    expect(panes()).toHaveLength(2);
    expect(tb.current!.sessions.map((s) => s.id)).toContain(moved);
  });

  it("拖到格子边缘：在那一侧拆出新格（选一个终端再拆分）", async () => {
    const tb = await mount();
    await act(async () => {
      tb.current!.newTerminal();
    });
    await flush();
    const source = panes()[0];
    const dragged = tb.current!.sessions[0].id;

    dragTab(document.querySelectorAll(".term-pane-tab")[0]);
    await dropOn(source, 0.95, 0.5, "dragover");
    expect(source.className).toContain("drop-right");
    await dropOn(source, 0.95, 0.5, "drop");
    await flush();

    // 右边多出一格，且被拖的终端在新格里（有焦点）
    expect(panes()).toHaveLength(2);
    const focused = document.querySelector(".term-pane.focused")!;
    expect(focused).not.toBe(source);
    expect(tb.current!.sessions.map((s) => s.id)).toContain(dragged);
    expect(focused.querySelectorAll(".term-host.active")).toHaveLength(1);
  });
});
