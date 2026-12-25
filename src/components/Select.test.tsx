// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { LangProvider } from "../i18n";
import { Select, pickDirection } from "./Select";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.innerHTML = "";
});

const OPTIONS = [
  { value: "a", label: "deepseek-ai/DeepSeek-V3" },
  { value: "b", label: "LoRA/Qwen/Qwen2.5-72B" },
  { value: "c", label: "LoRA/Qwen/Qwen3-32B" },
];

describe("pickDirection", () => {
  it("keeps the popup below the trigger when there is room", () => {
    expect(pickDirection({ top: 100, bottom: 128 }, { top: 0, bottom: 768 }, 3)).toBe("down");
  });

  it("flips up when the container's bottom edge leaves no room below", () => {
    // 设置弹窗：Model 是最后一行，下面只剩提示文字的高度
    expect(pickDirection({ top: 355, bottom: 380 }, { top: 100, bottom: 400 }, 20)).toBe("up");
  });

  it("falls back to the roomier side when neither side fits", () => {
    // 下方 68px / 上方 96px → 上方更宽裕
    expect(pickDirection({ top: 100, bottom: 128 }, { top: 0, bottom: 200 }, 20)).toBe("up");
    // 下方 328px / 上方 36px → 下方更宽裕
    expect(pickDirection({ top: 40, bottom: 68 }, { top: 0, bottom: 400 }, 20)).toBe("down");
  });

  it("does not flip when the list itself is short enough to fit below", () => {
    // 两个选项约 66px，下方剩 70px 够放，不该上翻
    expect(pickDirection({ top: 355, bottom: 380 }, { top: 100, bottom: 450 }, 2)).toBe("down");
  });
});

describe("Select keyboard interaction", () => {
  it("opens with ArrowDown and commits the highlighted option with Enter", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const picked: string[] = [];
    await act(async () =>
      root.render(
        <LangProvider lang="zh">
          <Select value="a" options={OPTIONS} onChange={(v) => picked.push(v)} />
        </LangProvider>,
      ),
    );

    const btn = host.querySelector<HTMLButtonElement>(".select-btn")!;
    // 关闭状态按 ↓ 打开（并把高亮对准当前值 a），再按一次移到 b
    await act(async () => btn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    expect(host.querySelector(".select-popup")).not.toBeNull();
    await act(async () => btn.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })));
    const highlighted = host.querySelector(".select-option.keyboard-active");
    expect(highlighted?.textContent).toContain("LoRA/Qwen/Qwen2.5-72B");

    await act(async () => btn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(picked).toEqual(["b"]);
    expect(host.querySelector(".select-popup")).toBeNull();
  });

  it("closes on Escape without changing the value", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const picked: string[] = [];
    await act(async () =>
      root.render(
        <LangProvider lang="zh">
          <Select value="a" options={OPTIONS} onChange={(v) => picked.push(v)} />
        </LangProvider>,
      ),
    );

    const btn = host.querySelector<HTMLButtonElement>(".select-btn")!;
    await act(async () => btn.click());
    await act(async () => btn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(host.querySelector(".select-popup")).toBeNull();
    expect(picked).toEqual([]);
  });

  it("exposes listbox semantics for screen readers", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <LangProvider lang="zh">
          <Select value="b" options={OPTIONS} onChange={() => {}} />
        </LangProvider>,
      ),
    );
    const btn = host.querySelector<HTMLButtonElement>(".select-btn")!;
    expect(btn.getAttribute("aria-haspopup")).toBe("listbox");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    await act(async () => btn.click());
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    const options = host.querySelectorAll(".select-option");
    expect(options).toHaveLength(3);
    expect(options[1].getAttribute("aria-selected")).toBe("true");
  });
});

describe("Select popup placement", () => {
  it("opens upward when the scrolling ancestor has no space below", async () => {
    const rects = new Map<Element, DOMRect>();
    const makeRect = (top: number, bottom: number) =>
      ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return rects.get(this) ?? makeRect(0, 0);
    };

    try {
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () =>
        root.render(
          <LangProvider lang="zh">
            <div id="scroller" style={{ overflowY: "auto" }}>
              <Select value="a" options={OPTIONS} onChange={() => {}} />
            </div>
          </LangProvider>,
        ),
      );

      const scroller = host.querySelector<HTMLElement>("#scroller");
      const select = host.querySelector<HTMLElement>(".select");
      expect(scroller).not.toBeNull();
      expect(select).not.toBeNull();
      rects.set(scroller!, makeRect(100, 400));
      rects.set(select!, makeRect(355, 380));

      const btn = host.querySelector<HTMLButtonElement>(".select-btn")!;
      await act(async () => btn.click());

      const popup = host.querySelector<HTMLElement>(".select-popup");
      expect(popup).not.toBeNull();
      // 被 modal-body 这类容器裁掉正是「获取模型后列表显示不全」的表现
      expect(popup!.classList.contains("up")).toBe(true);

      rects.set(scroller!, makeRect(280, 400));
      await act(async () => { window.dispatchEvent(new Event("resize")); });
      expect(popup!.style.maxHeight).toBe("71px");
      await act(async () => root.unmount());
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  });

  it("stays downward when the container has room", async () => {
    const rects = new Map<Element, DOMRect>();
    const makeRect = (top: number, bottom: number) =>
      ({ top, bottom, left: 0, right: 100, width: 100, height: bottom - top, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      return rects.get(this) ?? makeRect(0, 0);
    };

    try {
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () =>
        root.render(
          <LangProvider lang="zh">
            <div id="roomy" style={{ overflowY: "auto" }}>
              <Select value="a" options={OPTIONS} onChange={() => {}} />
            </div>
          </LangProvider>,
        ),
      );

      const roomy = host.querySelector<HTMLElement>("#roomy")!;
      const select = host.querySelector<HTMLElement>(".select")!;
      rects.set(roomy, makeRect(100, 700));
      rects.set(select, makeRect(200, 228));

      await act(async () => host.querySelector<HTMLButtonElement>(".select-btn")!.click());
      expect(host.querySelector<HTMLElement>(".select-popup")!.classList.contains("up")).toBe(false);
    } finally {
      Element.prototype.getBoundingClientRect = original;
    }
  });
});
