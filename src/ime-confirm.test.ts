import { describe, expect, it } from "vitest";
import { isImeConfirm } from "./ime-confirm";

/** 只需要 nativeEvent 两个字段，不必造完整的 React 合成事件 */
const ev = (nativeEvent: { isComposing?: boolean; keyCode?: number }) => ({ nativeEvent });

describe("isImeConfirm", () => {
  it("输入法组词中按回车（isComposing=true）判为确认候选，不是业务回车", () => {
    expect(isImeConfirm(ev({ isComposing: true, keyCode: 13 }))).toBe(true);
  });

  it("普通回车（isComposing=false、keyCode=13）不是输入法确认", () => {
    expect(isImeConfirm(ev({ isComposing: false, keyCode: 13 }))).toBe(false);
  });

  it("keyCode 229 兜底：部分输入法不置 isComposing", () => {
    expect(isImeConfirm(ev({ isComposing: false, keyCode: 229 }))).toBe(true);
  });

  it("字段缺失（isComposing 为 undefined）时不误判为输入法回车", () => {
    expect(isImeConfirm(ev({ keyCode: 13 }))).toBe(false);
    expect(isImeConfirm(ev({}))).toBe(false);
  });
});
