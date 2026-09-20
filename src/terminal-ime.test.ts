import { describe, expect, it } from "vitest";
import { createImeKeyFilter } from "./terminal-ime";

/** 造一个键盘事件（只用到 type / isComposing / keyCode） */
const ev = (type: string, extra: { isComposing?: boolean; keyCode?: number } = {}) => ({ type, ...extra });

describe("终端输入法按键过滤", () => {
  it("合成期间（拼音预编辑）的按键不发给 PTY", () => {
    const ime = createImeKeyFilter();
    ime.onCompositionStart();
    // 打拼音：WebKit/Chromium 都是 keyCode 229，isComposing 也是 true
    expect(ime.shouldHandle(ev("keydown", { keyCode: 229, isComposing: true }))).toBe(false);
    expect(ime.shouldHandle(ev("keydown", { keyCode: 78, isComposing: true }))).toBe(false);
  });

  it("合成中用空格确认候选词：keydown 与随后的 keypress 都丢掉（否则终端里多一个空格）", () => {
    const ime = createImeKeyFilter();
    ime.onCompositionStart();
    // 确认候选：keydown 还是合成态
    expect(ime.shouldHandle(ev("keydown", { keyCode: 32, isComposing: true }))).toBe(false);
    // compositionend 之后，同一个空格还会来一次 keypress，此时 isComposing 已经是 false
    ime.onCompositionEnd();
    expect(ime.shouldHandle(ev("keypress", { keyCode: 32, isComposing: false }))).toBe(false);
  });

  it("合成中用回车确认候选词：keypress 丢掉，不会凭空执行命令", () => {
    const ime = createImeKeyFilter();
    ime.onCompositionStart();
    ime.onCompositionEnd(); // 有的输入法先 end 再补 keypress
    expect(ime.shouldHandle(ev("keypress", { keyCode: 13 }))).toBe(false);
  });

  it("确认候选词之后（切到英文）的正常输入必须放行", () => {
    const ime = createImeKeyFilter();
    ime.onCompositionStart();
    ime.onCompositionEnd();
    ime.shouldHandle(ev("keypress", { keyCode: 32 })); // 被丢掉的尾巴
    // 下一个真实按键：keydown 结束尾巴，keypress 正常通过
    expect(ime.shouldHandle(ev("keydown", { keyCode: 65 }))).toBe(true);
    expect(ime.shouldHandle(ev("keypress", { keyCode: 97 }))).toBe(true);
  });

  it("已经结束的合成不影响后续空格（用户真的想打空格）", () => {
    const ime = createImeKeyFilter();
    ime.onCompositionStart();
    ime.onCompositionEnd();
    ime.shouldHandle(ev("keydown", { keyCode: 65 }));
    ime.shouldHandle(ev("keypress", { keyCode: 97 }));
    expect(ime.shouldHandle(ev("keydown", { keyCode: 32 }))).toBe(true);
    expect(ime.shouldHandle(ev("keypress", { keyCode: 32 }))).toBe(true);
  });

  it("keyCode 229（输入法处理中）即使 isComposing 为 false 也不放行", () => {
    const ime = createImeKeyFilter();
    expect(ime.shouldHandle(ev("keydown", { keyCode: 229, isComposing: false }))).toBe(false);
  });

  it("keyup 永远放行：xterm 靠它把焦点还给 textarea", () => {
    const ime = createImeKeyFilter();
    ime.onCompositionStart();
    ime.onCompositionEnd();
    expect(ime.shouldHandle(ev("keyup", { keyCode: 32 }))).toBe(true);
  });

  it("没碰过输入法时普通按键照旧放行", () => {
    const ime = createImeKeyFilter();
    expect(ime.shouldHandle(ev("keydown", { keyCode: 65 }))).toBe(true);
    expect(ime.shouldHandle(ev("keypress", { keyCode: 97 }))).toBe(true);
    expect(ime.shouldHandle(ev("keyup", { keyCode: 65 }))).toBe(true);
  });
});
