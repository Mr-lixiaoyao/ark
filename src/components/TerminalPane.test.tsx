// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { terminalInput, terminalOpen, terminalOpenSsh } from "../api";
import { TerminalPane, type TermToolbar } from "./TerminalPane";

vi.mock("../api", () => ({
  terminalOpen: vi.fn(),
  terminalOpenSsh: vi.fn(),
  terminalInput: vi.fn(),
  terminalResize: vi.fn(),
  terminalClose: vi.fn(),
  logAdd: vi.fn(),
}));

/**
 * 抓取 `terminal://output` 的监听回调，好模拟「PTY 输出比 xterm 实例先到」。
 * listen 的回调是组件自己注册的，所以这里必须留出口袋（vi.hoisted：mock 工厂会提升）。
 */
const { FakeTerminal, outputHandlers } = vi.hoisted(() => {
  /** xterm 假件：只保留 TerminalPane 用到的那几个方法 */
  class FakeTerminal {
    static instances: FakeTerminal[] = [];
    element: HTMLElement;
    rows = 24;
    cols = 80;
    focused = false;
    disposed = false;
    /** 收到过哪些字符串（用来断言挂载前的输出被回放） */
    writes: string[] = [];
    constructor(public options: unknown) {
      this.element = document.createElement("div");
      FakeTerminal.instances.push(this);
    }
    loadAddon() {}
    open(parent: HTMLElement) {
      parent.appendChild(this.element);
    }
    dataHandler: ((data: string) => void) | null = null;
    buffer: unknown = null;
    keyHandler: ((e: KeyboardEvent) => boolean) | null = null;
    onData(cb: (data: string) => void) {
      this.dataHandler = cb;
    }
    attachCustomKeyEventHandler(cb: (e: KeyboardEvent) => boolean) {
      this.keyHandler = cb;
    }
    onWriteParsed() {
      return { dispose() {} };
    }
    onScroll() {
      return { dispose() {} };
    }
    onResize() {
      return { dispose() {} };
    }
    selectAll() {}
    focus() {
      this.focused = true;
    }
    write(data: string) {
      this.writes.push(data);
    }
    dispose() {
      this.disposed = true;
    }
    get textarea() {
      return null;
    }
  }
  return { FakeTerminal, outputHandlers: new Map<string, (e: unknown) => void>() };
});

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    listen: async (event: string, cb: (e: unknown) => void) => {
      outputHandlers.set(event, cb);
      return () => outputHandlers.delete(event);
    },
  }),
}));

/** 往组件注册的真实监听回调里塞一条 PTY 输出 */
function emitOutput(id: number, data: string) {
  outputHandlers.get("terminal://output")?.({ payload: { id, data } });
}
function emitExit(id: number) {
  outputHandlers.get("terminal://exit")?.({ payload: { id } });
}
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
  vi.mocked(terminalOpenSsh).mockReset();
  vi.mocked(terminalOpenSsh).mockImplementation(async () => ++nextId);
  vi.mocked(terminalInput).mockReset();
  vi.mocked(terminalInput).mockResolvedValue(undefined);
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

  it("单会话格也有唯一的 per-pane 标签栏，不再需要顶部重复的会话 chips", async () => {
    await mount();
    expect(document.querySelectorAll(".term-pane-tabs")).toHaveLength(1);
    expect(document.querySelectorAll(".term-pane-tab")).toHaveLength(2); // 会话标签 + 加号
    expect(document.querySelector(".term-pane-tab svg")).not.toBeNull();
  });

  it("单格不画聚焦描边，拆出第二格才画（单格时那圈框是噪声）", async () => {
    const tb = await mount();
    // 单格：.focused 照旧在（聚焦语义不变），但布局不带 multi，CSS 据此不画描边
    expect(panes()).toHaveLength(1);
    expect(document.querySelectorAll(".term-pane.focused")).toHaveLength(1);
    expect(document.querySelector(".term-layout")!.className).not.toContain("multi");

    await act(async () => {
      void tb.current!.split("col");
    });
    await flush();
    expect(panes()).toHaveLength(2);
    expect(document.querySelector(".term-layout")!.className).toContain("multi");
    expect(document.querySelectorAll(".term-pane.focused")).toHaveLength(1);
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

  /**
   * 拖会话走的是指针事件（不是 HTML5 拖放——macOS 的 Tauri 壳里 dragover/drop
   * 到不了 DOM，见 src/terminal-drag.ts 顶部）。落点判定用 getBoundingClientRect
   * 自己算，所以这里给每个格一个互不重叠的矩形，按真实几何来。
   */
  const PANE_W = 200;
  const PANE_H = 100;
  const stubPaneRects = () => {
    panes().forEach((el, i) => {
      const rect = {
        left: i * PANE_W,
        top: 0,
        width: PANE_W,
        height: PANE_H,
        right: (i + 1) * PANE_W,
        bottom: PANE_H,
        x: i * PANE_W,
        y: 0,
        toJSON: () => {},
      };
      el.getBoundingClientRect = () => rect as DOMRect;
    });
  };

  /** 在 tab 上按下并拖到第 targetIndex 个格的 (fx, fy)（比例坐标）：不松手，可断言中途落点 */
  const dragFrom = async (tab: Element, targetIndex: number, fx: number, fy: number) => {
    await act(async () => {
      tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 0, clientY: 0 }));
    });
    await act(async () => {
      window.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: targetIndex * PANE_W + PANE_W * fx,
          clientY: PANE_H * fy,
        }),
      );
    });
  };

  const releaseDrag = async (index = 0) => {
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: index * PANE_W + PANE_W / 2, clientY: PANE_H / 2 }));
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
    stubPaneRects();

    const target = panes()[1];
    await dragFrom(document.querySelectorAll(".term-pane-tab")[0], 1, 0.5, 0.5);
    expect(target.className).toContain("drop-center");
    await releaseDrag(1);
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
    stubPaneRects();

    await dragFrom(document.querySelectorAll(".term-pane-tab")[0], 0, 0.95, 0.5);
    expect(source.className).toContain("drop-right");
    await releaseDrag(0);
    await flush();

    // 右边多出一格，且被拖的终端在新格里（有焦点）
    expect(panes()).toHaveLength(2);
    const focused = document.querySelector(".term-pane.focused")!;
    expect(focused).not.toBe(source);
    expect(tb.current!.sessions.map((s) => s.id)).toContain(dragged);
    expect(focused.querySelectorAll(".term-host.active")).toHaveLength(1);
  });

  it("只是点一下 tab（没拖过阈值）：不出现落点提示，也不改布局", async () => {
    const tb = await mount();
    await act(async () => {
      tb.current!.newTerminal();
    });
    await flush();
    stubPaneRects();
    const before = panes().length;

    const tab = document.querySelectorAll(".term-pane-tab")[0] as HTMLElement;
    await act(async () => {
      tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    });
    // 指头动了 2px：没到阈值，仍算点击
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 12, clientY: 10 }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 12, clientY: 10 }));
    });
    await flush();

    expect(document.querySelectorAll(".term-pane[class*='drop-']")).toHaveLength(0);
    expect(panes()).toHaveLength(before);
  });

  it("拖出去又没落在任何格上：松手后那一下 click 不再切终端（拖拽的尾巴）", async () => {
    const tb = await mount();
    await act(async () => {
      tb.current!.newTerminal();
    });
    await flush();
    stubPaneRects();
    const second = tb.current!.sessions[1].id;
    // 先让第二个成为活动会话：拖拽若没生效，activeId 就该还是它
    await act(async () => {
      tb.current!.select(second);
    });
    await flush();
    expect(tb.current!.activeId).toBe(second);

    // 把第一个会话拖到所有格之外（超出矩形范围）松手：算"拖过"，但没有落点
    const tab = document.querySelectorAll(".term-pane-tab")[0] as HTMLElement;
    await act(async () => {
      tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: -100, clientY: -100 }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: -100, clientY: -100 }));
    });
    await flush();
    expect(tb.current!.activeId).toBe(second); // 没落点 = 布局不动

    // 浏览器在 mouseup 后会补一次 click：不能把它当成"点一下切终端"
    await act(async () => {
      tab.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(tb.current!.activeId).toBe(second);
  });

  it("对照：没有拖拽的普通点击照旧切终端（别把点击一起挡掉）", async () => {
    const tb = await mount();
    await act(async () => {
      tb.current!.newTerminal();
    });
    await flush();
    stubPaneRects();
    const [first, second] = tb.current!.sessions.map((s) => s.id);
    await act(async () => {
      tb.current!.select(second);
    });
    await flush();

    const tab = document.querySelectorAll(".term-pane-tab")[0] as HTMLElement;
    await act(async () => {
      tab.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
    });
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 5, clientY: 5 }));
    });
    await act(async () => {
      tab.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(tb.current!.activeId).toBe(first);
  });

  it("PTY 输出比 xterm 实例先到：先缓存，挂载后回放（新终端首屏不能空白）", async () => {
    // 第一个会话先正常建好
    const tb = await mount();
    expect(FakeTerminal.instances).toHaveLength(1);
    // 第二个会话的 terminalOpen 先挂起，好在「已返回 id 但还没 commit」的窗口里塞输出
    let resolveOpen: ((id: number) => void) | null = null;
    vi.mocked(terminalOpen).mockImplementationOnce(
      () => new Promise<number>((res) => { resolveOpen = res; }),
    );
    await act(async () => {
      tb.current!.newTerminal();
    });
    await flush();
    expect(FakeTerminal.instances).toHaveLength(1); // 还没挂上

    // shell 已经把这句推过来了：此时 handlesRef 里没有该 id
    await act(async () => {
      emitOutput(2, "last login: today\r\n");
      emitOutput(2, "$ ");
    });
    await act(async () => {
      resolveOpen!(2);
    });
    await flush();

    expect(FakeTerminal.instances).toHaveLength(2);
    // 挂载前的输出按序回放（拼成一次写入：内容与分块无关，顺序必须保住）
    expect(FakeTerminal.instances[1].writes.join("")).toBe("last login: today\r\n$ ");
    // 已挂上的会话照旧直写
    await act(async () => {
      emitOutput(2, "ls\r\n");
    });
    expect(FakeTerminal.instances[1].writes[FakeTerminal.instances[1].writes.length - 1]).toBe("ls\r\n");
  });

  it("关掉会话后缓存一并清掉（别把死会话的输出回放到复用的 id 上）", async () => {
    const tb = await mount();
    const id = tb.current!.sessions[0].id;
    await act(async () => {
      tb.current!.kill(id);
    });
    await flush();
    // 关闭后到达的残包只进缓存、不炸；再开新会话（id 递增）不会吃到旧数据
    await act(async () => {
      emitOutput(id, "stale");
      tb.current!.newTerminal();
    });
    await flush();
    const inst = FakeTerminal.instances[FakeTerminal.instances.length - 1];
    expect(inst.writes).toEqual([]);
  });
});

describe("TerminalPane SSH 会话", () => {
  it("从主机连接时直接开 SSH 会话，不会被自动本地终端抢走", async () => {
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 } });
    expect(tb.current!.sessions).toHaveLength(1);
    expect(tb.current!.sessions[0]).toMatchObject({ kind: "ssh", hostId: 7, label: "web-01" });
    expect(vi.mocked(terminalOpenSsh)).toHaveBeenCalledWith(7, 24, 80);
    expect(vi.mocked(terminalOpen)).not.toHaveBeenCalled();
    expect(tb.current!.activeId).toBe(tb.current!.sessions[0].id);
  });

  it("terminal://exit 保留屏幕并显示重连；重连复用当前格子的标签而不是新开一个", async () => {
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 } });
    const first = tb.current!.sessions[0];
    await act(async () => {
      emitExit(first.id);
    });
    await flush();
    expect(tb.current!.sessions[0].disconnected).toBe(true);
    const bar = container.querySelector(".term-disconnected");
    expect(bar?.textContent).toContain("web-01");
    const reconnect = [...container.querySelectorAll(".term-disconnected-btn")].find((b) =>
      b.textContent?.includes("重连"),
    ) as HTMLButtonElement | undefined;
    expect(reconnect).toBeTruthy();
    await act(async () => {
      reconnect!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(vi.mocked(terminalOpenSsh)).toHaveBeenCalledTimes(2);
    expect(tb.current!.sessions).toHaveLength(1);
    const second = tb.current!.sessions[0];
    expect(second.id).not.toBe(first.id);
    expect(second.disconnected).toBeFalsy();
    expect(tb.current!.activeId).toBe(second.id);
    expect(document.querySelectorAll(".term-pane-tab")).toHaveLength(2); // 会话标签 + 加号
  });

  it("断开的 SSH 终端按 Enter 直接重连，并复用当前会话", async () => {
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 } });
    const first = tb.current!.sessions[0];
    await act(async () => {
      emitExit(first.id);
    });
    await flush();
    const handler = FakeTerminal.instances[0].keyHandler;
    expect(handler).not.toBeNull();
    const preventDefault = vi.fn();
    let allowed = true;
    await act(async () => {
      allowed = handler!({
        type: "keydown",
        key: "Enter",
        code: "Enter",
        keyCode: 13,
        isComposing: false,
        preventDefault,
      } as unknown as KeyboardEvent);
    });
    await flush();
    expect(preventDefault).toHaveBeenCalled();
    expect(allowed).toBe(false);
    expect(vi.mocked(terminalOpenSsh)).toHaveBeenCalledTimes(2);
    expect(tb.current!.sessions).toHaveLength(1);
    expect(tb.current!.sessions[0].id).not.toBe(first.id);
  });
});

describe("TerminalPane SSH 目录同步", () => {
  it("SSH 输出里的 OSC 7 以 hostId 上报（可跨输出块），本地会话不触发", async () => {
    const onHostCwd = vi.fn();
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 }, onHostCwd });
    const id = tb.current!.sessions[0].id;
    await act(async () => {
      emitOutput(id, "\x1b]7;file://web-01/home/de");
      emitOutput(id, "ploy\x07 $");
    });
    expect(onHostCwd).toHaveBeenCalledWith(id, 7, "/home/deploy");
    expect(onHostCwd).toHaveBeenCalledTimes(1);
  });
});

describe("TerminalPane cd 输入跟踪", () => {
  it("SSH 会话输入的纯 cd 命令会带 sessionId/hostId/参数上报（随后由 App 解析成绝对路径）", async () => {
    const onHostCdArg = vi.fn();
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 }, onHostCdArg });
    const id = tb.current!.sessions[0].id;
    await act(async () => {
      FakeTerminal.instances[0].dataHandler?.("cd /var/log\r");
    });
    expect(onHostCdArg).toHaveBeenCalledWith(id, 7, "/var/log");
  });
});

describe("TerminalPane Tab 补全后的 cd 兜底", () => {
  it("输入 tracker 被 Tab 清掉时，读取 xterm 当前行识别 cd", async () => {
    const onHostCdArg = vi.fn();
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 }, onHostCdArg });
    const id = tb.current!.sessions[0].id;
    const line = "[root@Centos02 ~]# cd /var/log";
    FakeTerminal.instances[0].buffer = {
      active: {
        baseY: 0,
        cursorY: 0,
        cursorX: line.length,
        getLine: () => ({ translateToString: () => line }),
      },
    };
    await act(async () => {
      FakeTerminal.instances[0].dataHandler?.("cd /var\t\r");
    });
    expect(onHostCdArg).toHaveBeenCalledWith(id, 7, "/var/log");
  });
});

describe("TerminalPane 拖入上传落点", () => {
  it("活动终端格带 data-active-session-id，供 App 按落点找到该 SSH 会话 cwd", async () => {
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 } });
    const id = tb.current!.sessions[0].id;
    const pane = container.querySelector(".term-pane")!;
    expect(pane.getAttribute("data-active-session-id")).toBe(String(id));
  });
});

describe("TerminalPane SSH 密码自动填充", () => {
  it("会话注册前到达的首次密码提示，在注册后仍会自动填充一次", async () => {
    let resolveOpen!: (id: number) => void;
    vi.mocked(terminalOpenSsh).mockImplementation(
      () => new Promise<number>((resolve) => {
        resolveOpen = resolve;
      }),
    );
    const getSshPassword = vi.fn(() => "s3cret");
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 }, getSshPassword });
    expect(tb.current!.sessions).toHaveLength(0);
    await act(async () => {
      emitOutput(1, "root@10.0.0.7's password: ");
    });
    await act(async () => {
      resolveOpen(1);
      await Promise.resolve();
    });
    await flush();
    expect(tb.current!.sessions).toHaveLength(1);
    expect(vi.mocked(terminalInput).mock.calls.filter(([id, data]) => id === 1 && data === "s3cret\n")).toHaveLength(1);
  });

  it("首次密码提示自动发送一次；用户输入后不再把 sudo 提示当认证失败", async () => {
    const getSshPassword = vi.fn(() => "s3cret");
    const onSshAuthFailed = vi.fn();
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 }, getSshPassword, onSshAuthFailed });
    const id = tb.current!.sessions[0].id;
    vi.mocked(terminalInput).mockClear();
    await act(async () => { emitOutput(id, "root@10.0.0.7's password: "); });
    expect(terminalInput).toHaveBeenCalledWith(id, "s3cret\n");
    expect(onSshAuthFailed).not.toHaveBeenCalled();
    await act(async () => { emitOutput(id, "\r\nLast login: now\r\n# "); });
    await act(async () => { FakeTerminal.instances[0].dataHandler?.("ls\r"); });
    vi.mocked(terminalInput).mockClear();
    await act(async () => { emitOutput(id, "[sudo] password for root: "); });
    expect(vi.mocked(terminalInput)).not.toHaveBeenCalledWith(id, "s3cret\n");
    expect(onSshAuthFailed).not.toHaveBeenCalled();
  });

  it("SSH key 登录后第一次 sudo 提示不会被当成认证提示自动灌密码", async () => {
    const getSshPassword = vi.fn(() => "s3cret");
    const onSshAuthFailed = vi.fn();
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 }, getSshPassword, onSshAuthFailed });
    const id = tb.current!.sessions[0].id;
    vi.mocked(terminalInput).mockClear();
    await act(async () => { emitOutput(id, "Last login: now\r\n# "); });
    await act(async () => { emitOutput(id, "[sudo] password for root: "); });
    expect(vi.mocked(terminalInput)).not.toHaveBeenCalledWith(id, "s3cret\n");
    expect(onSshAuthFailed).not.toHaveBeenCalled();
  });

  it("自动发送后被拒绝并再次出现密码提示，会通知 App 清掉保存的密码且不重试", async () => {
    const onSshAuthFailed = vi.fn();
    const tb = await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 }, getSshPassword: () => "wrong", onSshAuthFailed });
    const id = tb.current!.sessions[0].id;
    vi.mocked(terminalInput).mockClear();
    await act(async () => { emitOutput(id, "root@host's password: "); });
    expect(terminalInput).toHaveBeenCalledWith(id, "wrong\n");
    await act(async () => { emitOutput(id, "Permission denied, please try again.\r\nroot@host's password: "); });
    expect(onSshAuthFailed).toHaveBeenCalledWith(7);
    expect(vi.mocked(terminalInput).mock.calls.filter(([, data]) => data === "wrong\n")).toHaveLength(1);
  });
});

describe("TerminalPane 语义高亮选项", () => {
  it("xterm 开启 allowProposedApi 以允许 foreground decoration", async () => {
    await mount({ openSshSignal: { hostId: 7, label: "web-01", n: 1 } });
    expect(FakeTerminal.instances[0].options).toMatchObject({ allowProposedApi: true });
  });
});
