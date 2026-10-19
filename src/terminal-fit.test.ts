// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fitTerminal } from "./terminal-fit";

/// 造一个够真的宿主：jsdom 没有布局，clientHeight/offsetHeight 一律 0，
/// 所以这两个尺寸得手工种上去，其余（getComputedStyle 读 inline padding）jsdom 是准的。
function makeHost(opts: { clientHeight: number; rows: number; cellHeight: number; padding?: string }) {
  const host = document.createElement("div");
  if (opts.padding) host.style.padding = opts.padding;
  Object.defineProperty(host, "clientHeight", { value: opts.clientHeight, configurable: true });
  const screen = document.createElement("div");
  screen.className = "xterm-screen";
  Object.defineProperty(screen, "offsetHeight", { value: opts.rows * opts.cellHeight, configurable: true });
  host.appendChild(screen);
  return host;
}

function makeTerm(rows: number) {
  return { rows, cols: 200, resize: vi.fn() } as unknown as Parameters<typeof fitTerminal>[0];
}

describe("fitTerminal", () => {
  it("内容高度正好装得下时不动行数", () => {
    const term = makeTerm(74);
    const fit = { fit: vi.fn() };
    fitTerminal(term, fit as never, makeHost({ clientHeight: 1258, rows: 74, cellHeight: 17 }));
    expect(fit.fit).toHaveBeenCalled();
    expect((term as unknown as { resize: ReturnType<typeof vi.fn> }).resize).not.toHaveBeenCalled();
  });

  // 全屏面板 1275px 高的实况：FitAddon 读父元素 border-box 高度算出 75 行，
  // 末行（用户正在输入那行）被面板底边切掉一半 —— 这里必须收敛回 74 行。
  it("按 content-box 复算：padding 12px 时把多算的一行收回来", () => {
    const term = makeTerm(75);
    const host = makeHost({ clientHeight: 1275, rows: 75, cellHeight: 17, padding: "6px 0" });
    fitTerminal(term, { fit: vi.fn() } as never, host);
    expect((term as unknown as { resize: ReturnType<typeof vi.fn> }).resize).toHaveBeenCalledWith(200, 74);
  });

  it("容器太小（隐藏时 clientHeight=0）不硬缩成 0 行", () => {
    const term = makeTerm(10);
    fitTerminal(term, { fit: vi.fn() } as never, makeHost({ clientHeight: 0, rows: 10, cellHeight: 17 }));
    expect((term as unknown as { resize: ReturnType<typeof vi.fn> }).resize).not.toHaveBeenCalled();
  });

  it("没挂上 .xterm-screen（还没渲染完）直接返回，不抛", () => {
    const term = makeTerm(10);
    const host = document.createElement("div");
    Object.defineProperty(host, "clientHeight", { value: 500, configurable: true });
    expect(() => fitTerminal(term, { fit: vi.fn() } as never, host)).not.toThrow();
    expect((term as unknown as { resize: ReturnType<typeof vi.fn> }).resize).not.toHaveBeenCalled();
  });
});
