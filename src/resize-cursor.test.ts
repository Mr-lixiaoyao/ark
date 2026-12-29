// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from "vitest";
import { installResizeCursor } from "./resize-cursor";

let uninstall: () => void;
const body = document.body;
const handle = document.createElement("span");
const editor = document.createElement("div");

beforeEach(() => {
  body.append(handle, editor);
  handle.dataset.resize = "x";
  uninstall = installResizeCursor();
});

afterEach(() => {
  uninstall();
  delete body.dataset.resize;
  body.replaceChildren();
});

const move = (target: HTMLElement, x: number, y: number) =>
  target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }));

it("微移只更新同一个指针的位置，拖过编辑器时保持原方向", () => {
  const cursor = body.querySelector<HTMLElement>(".resize-cursor")!;
  for (const x of [299, 300, 301, 300]) {
    move(handle, x, 120);
    expect(body.dataset.resizePointer).toBe("x");
    expect(cursor.style.transform).toBe(`translate3d(${x}px, 120px, 0)`);
    expect(body.querySelector(".resize-cursor")).toBe(cursor);
  }
  body.dataset.resize = "x";
  move(editor, 450, 240);
  expect(body.dataset.resizePointer).toBe("x");
  expect(cursor.style.transform).toBe("translate3d(450px, 240px, 0)");
  delete body.dataset.resize;
  editor.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(body.dataset.resizePointer).toBeUndefined();
});

it("离开窗口、失焦或卸载后不留下指针", () => {
  handle.dataset.resize = "y";
  move(handle, 120, 350);
  expect(body.dataset.resizePointer).toBe("y");
  handle.dispatchEvent(new MouseEvent("mouseout", { relatedTarget: null }));
  expect(body.dataset.resizePointer).toBeUndefined();
  move(handle, 121, 350);
  window.dispatchEvent(new Event("blur"));
  expect(body.dataset.resizePointer).toBeUndefined();
  uninstall();
  move(handle, 122, 350);
  expect(body.dataset.resizePointer).toBeUndefined();
  expect(body.querySelector(".resize-cursor")).toBeNull();
});
