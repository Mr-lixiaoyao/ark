// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { QuickInput, type AskConfig } from "./QuickInput";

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

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("QuickInput 分组联想", () => {
  it("输入时过滤已有分组，点选后回填；仍可手填新分组提交", () => {
    const onResolve = vi.fn();
    const config: AskConfig = {
      title: "新建主机",
      fields: [
        { label: "显示名", initial: "web" },
        { label: "分组（可空）", initial: "生产", suggestions: ["生产", "南京", "昆山"] },
      ],
    };
    act(() => {
      root.render(<LangProvider lang="zh"><QuickInput config={config} onResolve={onResolve} /></LangProvider>);
    });
    const inputs = [...container.querySelectorAll<HTMLInputElement>(".qi-input")];
    const group = inputs[1];
    act(() => group.focus());
    expect([...container.querySelectorAll(".qi-suggest-option")].map((o) => o.textContent)).toEqual(["生产"]);

    act(() => (container.querySelector(".qi-combo-toggle") as HTMLButtonElement).click());
    expect([...container.querySelectorAll(".qi-suggest-option")].map((o) => o.textContent)).toEqual(["生产", "南京", "昆山"]);

    setInputValue(group, "南");
    expect([...container.querySelectorAll(".qi-suggest-option")].map((o) => o.textContent)).toEqual(["南京"]);
    act(() => (container.querySelector(".qi-suggest-option") as HTMLButtonElement).click());
    expect(group.value).toBe("南京");
    expect(container.querySelector(".qi-suggest-list")).toBeNull();

    setInputValue(group, "新分组");
    act(() => (container.querySelector("button[type=submit]") as HTMLButtonElement).click());
    expect(onResolve).toHaveBeenCalledWith(["web", "新分组"]);
  });
});

describe("QuickInput 密码与勾选字段", () => {
  it("多选默认全选，清空后禁止导入，支持只选部分和取消", () => {
    const onResolve = vi.fn();
    const config = { title: "导入", choices: ["web", "db"] };
    act(() => {
      root.render(<LangProvider lang="zh"><QuickInput config={config} onResolve={onResolve} /></LangProvider>);
    });
    const [all, web, db] = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const submit = container.querySelector<HTMLButtonElement>("button[type=submit]")!;
    expect(all.checked && web.checked && db.checked).toBe(true);
    act(() => submit.click());
    expect(onResolve).toHaveBeenLastCalledWith(["web", "db"]);
    act(() => all.click());
    expect(submit.disabled).toBe(true);
    act(() => db.click());
    expect(all.indeterminate).toBe(true);
    expect(container.textContent).toContain("已选 1 / 2");
    act(() => submit.click());
    expect(onResolve).toHaveBeenLastCalledWith(["db"]);
    act(() => { db.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(onResolve).toHaveBeenLastCalledWith(null);
  });
  it("密码字段不明文显示，勾选结果以 1/空串提交", () => {
    const onResolve = vi.fn();
    const config: AskConfig = {
      title: "连接 web-01",
      fields: [
        { label: "SSH 密码", password: true, initial: "" },
        { label: "永久保存密码", checkbox: { initial: true } },
      ],
    };
    act(() => {
      root.render(<LangProvider lang="zh"><QuickInput config={config} onResolve={onResolve} /></LangProvider>);
    });
    const pw = container.querySelector<HTMLInputElement>("input[type=password]")!;
    expect(pw).not.toBeNull();
    setInputValue(pw, "s3cret");
    const cb = container.querySelector<HTMLInputElement>("input[type=checkbox]")!;
    expect(cb.checked).toBe(true);
    act(() => (container.querySelector("button[type=submit]") as HTMLButtonElement).click());
    expect(onResolve).toHaveBeenLastCalledWith(["s3cret", "1"]);
    act(() => cb.click());
    act(() => (container.querySelector("button[type=submit]") as HTMLButtonElement).click());
    expect(onResolve).toHaveBeenLastCalledWith(["s3cret", ""]);
  });
});
