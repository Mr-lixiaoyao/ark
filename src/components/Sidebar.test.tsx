// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { SIDEBAR_MIN, Sidebar, sidebarMaxWidth } from "./Sidebar";

vi.mock("../api", () => ({ setSetting: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function render(props: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const onSidebarWidthChange = vi.fn();
  act(() => {
    root.render(
      <LangProvider lang="zh">
        <Sidebar
          view="explorer"
          hasProject
          collapsed={false}
          sidebarWidth={300}
          onSidebarWidthChange={onSidebarWidthChange}
          onViewChange={() => {}}
          onOpenSettings={() => {}}
          {...props}
        >
          <div>content</div>
        </Sidebar>
      </LangProvider>,
    );
  });
  return { onSidebarWidthChange };
}

const handle = () => container.querySelector(".drag-handle") as HTMLElement;

/** mousedown → mousemove* → 等一帧 rAF 落 DOM（不松手，松手交给用例自己发） */
async function dragTo(sidebarWidth: number, dx: number, props: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const { onSidebarWidthChange } = render({ sidebarWidth, ...props });
  await act(async () => {
    handle().dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 400 }));
  });
  for (let i = 1; i <= 3; i++) {
    await act(async () => {
      window.dispatchEvent(new MouseEvent("mousemove", { clientX: 400 + i * (dx / 3) }));
    });
  }
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  const wrap = container.querySelector(".sidebar-wrap") as HTMLElement;
  const mouseup = () =>
    act(async () => {
      window.dispatchEvent(new MouseEvent("mouseup"));
    });
  return { onSidebarWidthChange, wrap, mouseup };
}

describe("Sidebar 拖拽调宽", () => {
  it("拖拽过程只改 DOM，不动 state/IPC，松手才提交一次宽度", async () => {
    const { onSidebarWidthChange, wrap, mouseup } = await dragTo(300, 60);
    // 三帧 mousemove 期间一次都不该回调（否则每帧重渲染整棵树 + 写 SQLite）
    expect(onSidebarWidthChange).not.toHaveBeenCalled();
    expect(wrap.style.width).toBe("360px"); // rAF 已把最后一次 mousemove 落进 DOM
    expect(handle().dataset.resize).toBe("x");
    expect(document.body.dataset.resize).toBe("x");
    await mouseup();
    expect(document.body.dataset.resize).toBeUndefined();
    expect(onSidebarWidthChange.mock.calls).toEqual([[360]]);
    expect(wrap.style.width).toBe("360px");
  });

  it("不再有 480 的硬上限：宽屏能拖更宽", async () => {
    const { onSidebarWidthChange, wrap, mouseup } = await dragTo(600, 200);
    expect(sidebarMaxWidth()).toBeGreaterThan(480);
    expect(wrap.style.width).toBe("800px");
    await mouseup();
    expect(onSidebarWidthChange).toHaveBeenCalledWith(800);
  });

  it("仍受最小宽度与主区保留空间约束", async () => {
    const a = await dragTo(200, -500);
    await a.mouseup();
    expect(a.onSidebarWidthChange).toHaveBeenCalledWith(SIDEBAR_MIN);

    const b = await dragTo(600, 5000);
    await b.mouseup();
    expect(b.onSidebarWidthChange).toHaveBeenCalledWith(sidebarMaxWidth());
  });
});

describe("Sidebar VS Code 式活动栏", () => {
  it("展开态仍保留图标栏，不再渲染整行的视图导航和设置行", () => {
    render();
    expect(container.querySelector(".sidebar-wrap .rail")).not.toBeNull();
    expect(container.querySelector(".sidebar-content")?.textContent).toBe("content");
    expect(container.querySelector(".side-nav")).toBeNull();
    expect(container.querySelector(".sidebar-footer")).toBeNull();
    expect(container.querySelector(".rail")?.querySelectorAll(".rail-item")).toHaveLength(5);
    expect(container.querySelector(".rail-item[aria-label='SSH']")).not.toBeNull();
  });

  it("折叠态只留图标栏；视图与设置仍是图标按钮，重复的展开按钮已移除", () => {
    const onViewChange = vi.fn();
    const onOpenSettings = vi.fn();
    render({ collapsed: true, onViewChange, onOpenSettings });
    expect(container.querySelector(".sidebar-content")).toBeNull();
    expect(container.querySelectorAll(".rail-item")).toHaveLength(5);
    act(() => (container.querySelector(".rail-item[aria-label='文件浏览']") as HTMLButtonElement).click());
    expect(onViewChange).toHaveBeenCalledWith("explorer");
    act(() => (container.querySelector(".rail-item[aria-label='设置']") as HTMLButtonElement).click());
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".rail-item[aria-label='展开侧栏（⌘B）']")).toBeNull();
  });
});
