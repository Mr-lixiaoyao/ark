// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Collapse } from "./Collapse";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("Collapse 折叠容器", () => {
  it("收起时内容仍挂载（动画结束后才隐藏，不是卸载）", () => {
    act(() => root.render(<Collapse open={false}><span id="baby">内容</span></Collapse>));
    expect(host.querySelector(".gv-collapse")?.className).toContain("gv-collapse");
    expect(host.querySelector(".gv-collapse.open")).toBeNull();
    expect(host.querySelector("#baby")?.textContent).toBe("内容"); // ← 常驻，才能过渡
    expect(host.querySelector(".gv-collapse")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("展开时加上 open 类（CSS 里 0fr → 1fr 就靠它）", () => {
    act(() => root.render(<Collapse open><span>内容</span></Collapse>));
    expect(host.querySelector(".gv-collapse.open")).not.toBeNull();
    expect(host.querySelector(".gv-collapse")?.getAttribute("aria-hidden")).toBe("false");
  });

  it("内层样式能透传（提交详情按轨道宽度缩进用）", () => {
    act(() => root.render(<Collapse open innerStyle={{ marginLeft: 42 }}><span>内容</span></Collapse>));
    const inner = host.querySelector<HTMLElement>(".gv-collapse-inner");
    expect(inner?.style.marginLeft).toBe("42px");
  });
});
