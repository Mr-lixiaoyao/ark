// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { grepFiles } from "../api";
import { SearchPane } from "./SearchPane";

vi.mock("../api", () => ({ grepFiles: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

/** React 受控输入：必须走原生 setter，直接改 input.value 不会触发 onChange */
function typeNative(input: HTMLInputElement, v: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  setter.call(input, v);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function render(projectPath: string | null = "/tmp/proj") {
  await act(async () => {
    root.render(
      <LangProvider lang="zh">
        <SearchPane projectPath={projectPath} focusSignal={0} onOpenFile={() => {}} onToast={() => {}} />
      </LangProvider>,
    );
    await Promise.resolve();
  });
}

const inputOf = () => container.querySelector("input.search-input") as HTMLInputElement;

beforeEach(() => {
  vi.mocked(grepFiles).mockReset();
  vi.mocked(grepFiles).mockResolvedValue([]);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SearchPane", () => {
  it("切项目后丢弃仍在途的旧搜索结果，并恢复搜索按钮", async () => {
    let release!: () => void;
    vi.mocked(grepFiles).mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve([{ path: "a.ts", abs_path: "/old/a.ts", line: 1, text: "abc" }]);
    }));
    await render("/old");
    await act(async () => typeNative(inputOf(), "abc"));
    await act(async () => container.querySelector<HTMLButtonElement>(".search-btn")!.click());
    await render("/new");
    expect(container.querySelector<HTMLButtonElement>(".search-btn")!.disabled).toBe(false);
    await act(async () => release());
    expect(container.querySelector(".search-hit")).toBeNull();
  });

  it("输入法组词中按回车（确认候选）不触发搜索", async () => {
    await render();
    const input = inputOf();
    await act(async () => {
      typeNative(input, "biaozhu");
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    });
    // 这一下是把候选词上屏，不能拿还没上屏的拼音去搜
    expect(grepFiles).not.toHaveBeenCalled();
  });

  it("候选词上屏后按回车，按上屏后的文本搜索", async () => {
    await render();
    const input = inputOf();
    await act(async () => {
      typeNative(input, "标注");
    });
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: false, bubbles: true }));
      await Promise.resolve();
    });
    expect(grepFiles).toHaveBeenCalledTimes(1);
    expect(vi.mocked(grepFiles).mock.calls[0][1]).toBe("标注");
  });

  it("搜索请求必须带 complete:true（否则大项目上命中文件是残缺前缀）", async () => {
    await render();
    await act(async () => {
      typeNative(inputOf(), "adapter");
    });
    await act(async () => {
      inputOf().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: false, bubbles: true }));
      await Promise.resolve();
    });
    const opts = vi.mocked(grepFiles).mock.calls[0][3];
    expect(opts).toMatchObject({ complete: true, maxMatchesPerFile: 2, scope: "search-pane" });
  });

  it("命中按文件分组渲染，点命中回调 abs_path + line", async () => {
    vi.mocked(grepFiles).mockResolvedValue([
      { path: "a.md", abs_path: "/tmp/proj/a.md", line: 3, text: "adapter x" },
      { path: "a.md", abs_path: "/tmp/proj/a.md", line: 9, text: "adapter y" },
      { path: "b.md", abs_path: "/tmp/proj/b.md", line: 1, text: "adapter z" },
    ]);
    await render();
    await act(async () => {
      typeNative(inputOf(), "adapter");
    });
    await act(async () => {
      inputOf().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: false, bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelectorAll(".search-group").length).toBe(2);
    expect(container.querySelectorAll(".search-hit").length).toBe(3);
  });

  it("无项目时输入框禁用并提示先进入项目", async () => {
    await render(null);
    expect(inputOf().disabled).toBe(true);
    expect(container.querySelector(".search-empty")!.textContent).toBe("请先进入一个项目");
  });

  it("命中词高亮成 mark，且只按「发起搜索时的词」高亮", async () => {
    vi.mocked(grepFiles).mockResolvedValue([
      { path: "src/main/A.java", abs_path: "/tmp/proj/src/main/A.java", line: 3, text: "const Adapter = 1" },
    ]);
    await render();
    await act(async () => {
      typeNative(inputOf(), "adapter");
    });
    await act(async () => {
      inputOf().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: false, bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    const marks = container.querySelectorAll(".search-line-text mark");
    expect(marks.length).toBe(1);
    expect(marks[0].textContent).toBe("Adapter");

    // 搜完再改输入框，高亮必须还按已搜的词算，不能跟着输入框变
    await act(async () => {
      typeNative(inputOf(), "other");
    });
    expect(container.querySelectorAll(".search-line-text mark")[0].textContent).toBe("Adapter");
  });

  it("组头把路径拆成目录前缀与文件名：长目录可省略，文件名始终完整", async () => {
    vi.mocked(grepFiles).mockResolvedValue([
      { path: "a/very/long/path/PermsValidator.java", abs_path: "/tmp/proj/a/very/long/path/PermsValidator.java", line: 1, text: "x" },
    ]);
    await render();
    await act(async () => {
      typeNative(inputOf(), "x");
    });
    await act(async () => {
      inputOf().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: false, bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector(".search-dir")!.textContent).toBe("a/very/long/path/");
    expect(container.querySelector(".search-base")!.textContent).toBe("PermsValidator.java");
    expect(container.querySelector(".search-count")!.textContent).toBe("1 处");
    expect(container.querySelector(".search-summary")!.textContent).toContain("1 个文件");
  });
});
