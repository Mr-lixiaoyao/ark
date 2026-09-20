// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { installImeCommitNormalizer, looksLikeRawRomanization, shouldNormalizeCommit, stripImeSeparators } from "./ime-commit";

describe("输入法提交内容规范化", () => {
  it("去掉夹在字母之间的音节分隔空格", () => {
    expect(stripImeSeparators("s d f fa")).toBe("sdffa");
    expect(stripImeSeparators("s d f fa s d f")).toBe("sdffasdf");
  });

  it("不碰真正的空格与中文", () => {
    expect(stripImeSeparators("hello world")).toBe("helloworld"); // 纯 ASCII 多词：这是已知取舍，见 shouldNormalizeCommit
    expect(stripImeSeparators("你好 世界")).toBe("你好 世界");
    expect(stripImeSeparators("a  b")).toBe("a  b"); // 连续空格不是音节分隔
    expect(stripImeSeparators("  ")).toBe("  ");
  });

  it("识别「原始拼音」形态", () => {
    expect(looksLikeRawRomanization("s d f")).toBe(true);
    expect(looksLikeRawRomanization("sdf")).toBe(false);
    expect(looksLikeRawRomanization("你好 world")).toBe(false);
    expect(looksLikeRawRomanization("ni hao!")).toBe(false);
  });

  it("只有切换中英文、或内容像原始拼音时才规范化", () => {
    expect(shouldNormalizeCommit("s d f", true)).toBe(true);
    expect(shouldNormalizeCommit("s d f", false)).toBe(true);
    expect(shouldNormalizeCommit("你好", false)).toBe(false);
    expect(shouldNormalizeCommit("你好", true)).toBe(true); // 切输入法时提交的候选也顺手清一遍（无空格→原样）
    expect(shouldNormalizeCommit("", true)).toBe(false);
  });
});

/** 造一个 textarea，装到指定宿主里 */
function mountTextArea(host: HTMLDivElement, value = "") {
  const el = document.createElement("textarea");
  el.value = value;
  host.appendChild(el);
  return el;
}

const compositionEvent = (type: string, data: string, target: EventTarget) => {
  const e = new CompositionEvent(type, { data, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  return e;
};

describe("全局钩子：compositionend 时改写输入框内容", () => {
  it("终端里切中英文（CapsLock）提交原始拼音 → 空格被清掉", () => {
    const host = document.createElement("div");
    host.className = "xterm";
    document.body.appendChild(host);
    const ta = mountTextArea(host);
    const off = installImeCommitNormalizer(document);
    try {
      compositionEvent("compositionstart", "", ta);
      ta.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 20, bubbles: true })); // CapsLock
      // 输入法把预编辑写进输入框（带分隔空格）
      ta.value = "s d f fa";
      compositionEvent("compositionend", "s d f fa", ta);
      expect(ta.value).toBe("sdffa");
    } finally {
      off();
      host.remove();
    }
  });

  it("编辑器（Monaco 的 inputarea）：事件里的 data 也要规范化（Monaco 读的是 e.data）", () => {
    const host = document.createElement("div");
    host.className = "monaco-editor";
    document.body.appendChild(host);
    const ta = mountTextArea(host);
    ta.className = "inputarea";
    const off = installImeCommitNormalizer(document);
    try {
      compositionEvent("compositionstart", "", ta);
      ta.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 20, bubbles: true }));
      ta.value = "const a = n i h a o";
      const e = compositionEvent("compositionend", "n i h a o", ta);
      expect(e.data).toBe("nihao"); // ← Monaco 实际消费的就是它
      expect(ta.value).toBe("const a = nihao");
    } finally {
      off();
      host.remove();
    }
  });

  it("原始拼音（没按切换键，按空格直接提交）也规范化", () => {
    const host = document.createElement("div");
    host.className = "xterm";
    document.body.appendChild(host);
    const ta = mountTextArea(host);
    const off = installImeCommitNormalizer(document);
    try {
      compositionEvent("compositionstart", "", ta);
      ta.value = "n i h a o";
      const e = compositionEvent("compositionend", "n i h a o", ta);
      expect(e.data).toBe("nihao");
      expect(ta.value).toBe("nihao");
    } finally {
      off();
      host.remove();
    }
  });

  it("正常选词提交中文不动", () => {
    const host = document.createElement("div");
    host.className = "xterm";
    document.body.appendChild(host);
    const ta = mountTextArea(host);
    const off = installImeCommitNormalizer(document);
    try {
      compositionEvent("compositionstart", "", ta);
      ta.value = "是对方身份";
      compositionEvent("compositionend", "是对方身份", ta);
      expect(ta.value).toBe("是对方身份");
    } finally {
      off();
      host.remove();
    }
  });

  it("别的 textarea（受控输入框）不碰", () => {
    const ta = document.createElement("textarea");
    ta.className = "qi-input";
    document.body.appendChild(ta);
    const off = installImeCommitNormalizer(document);
    try {
      compositionEvent("compositionstart", "", ta);
      ta.dispatchEvent(new KeyboardEvent("keydown", { keyCode: 20, bubbles: true }));
      ta.value = "s d f";
      compositionEvent("compositionend", "s d f", ta);
      expect(ta.value).toBe("s d f");
    } finally {
      off();
      ta.remove();
    }
  });

  it("卸载后不再改写", () => {
    const host = document.createElement("div");
    host.className = "xterm";
    document.body.appendChild(host);
    const ta = mountTextArea(host);
    installImeCommitNormalizer(document)();
    compositionEvent("compositionstart", "", ta);
    ta.value = "s d f";
    compositionEvent("compositionend", "s d f", ta);
    expect(ta.value).toBe("s d f");
    host.remove();
  });
});
