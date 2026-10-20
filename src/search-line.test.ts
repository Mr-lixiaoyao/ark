import { describe, expect, it } from "vitest";
import { MATCH_WINDOW_PAD, findMatchIndex, splitMatchLine } from "./search-line";

describe("search-line", () => {
  it("命中在行首：第一段就是命中词，无前导省略号", () => {
    const v = splitMatchLine("adapter is here", "adapter");
    expect(v.segments[0]).toEqual({ text: "adapter", match: true });
    expect(v.leadingEllipsis).toBe(false);
    expect(v.segments.map((s) => s.text).join("")).toBe("adapter is here");
  });

  it("大小写不敏感，但切出来的是原文大小写", () => {
    const v = splitMatchLine("const Adapter = 1", "adapter");
    const hit = v.segments.find((s) => s.match)!;
    expect(hit.text).toBe("Adapter");
    expect(v.segments.map((s) => s.text).join("")).toBe("const Adapter = 1");
  });

  it("命中在行尾长前缀里：窗口收敛到命中处并加前导省略号", () => {
    const text = `${"x".repeat(300)}NEEDLE`;
    const v = splitMatchLine(text, "NEEDLE");
    expect(v.leadingEllipsis).toBe(true);
    const hit = v.segments.find((s) => s.match)!;
    expect(hit.text).toBe("NEEDLE");
    // 命中词必须真的出现在渲染文本里（后端 240 字符截断后命中可能被切掉）
    expect(v.segments.map((s) => s.text).join("")).toContain("NEEDLE");
    // 前导段只保留命中词前 PAD 个字符
    const before = v.segments[1];
    expect(before.text).toBe("x".repeat(MATCH_WINDOW_PAD));
  });

  it("命中在行中间：两侧各留 PAD 个字符，两侧都加省略号", () => {
    const text = `${"a".repeat(100)}HIT${"b".repeat(100)}`;
    const v = splitMatchLine(text, "HIT");
    expect(v.leadingEllipsis).toBe(true);
    expect(v.trailingEllipsis).toBe(true);
    expect(v.segments.map((s) => s.text).join("")).toBe(`…${"a".repeat(MATCH_WINDOW_PAD)}HIT${"b".repeat(MATCH_WINDOW_PAD)}…`);
  });

  it("行很短：不截断、不加省略号，三段完整保留", () => {
    const v = splitMatchLine("foo bar baz", "bar");
    expect(v.leadingEllipsis).toBe(false);
    expect(v.trailingEllipsis).toBe(false);
    expect(v.segments).toEqual([
      { text: "foo ", match: false },
      { text: "bar", match: true },
      { text: " baz", match: false },
    ]);
  });

  it("查不到命中词（后端截断等边缘情况）：整行原样返回，不丢内容", () => {
    const v = splitMatchLine("没有这个词的行", "NEEDLE");
    expect(v.segments).toEqual([{ text: "没有这个词的行", match: false }]);
    expect(v.leadingEllipsis).toBe(false);
    expect(v.trailingEllipsis).toBe(false);
  });

  it("中文查询：按字符切分，不把多字节字符切坏", () => {
    const text = `${"中".repeat(50)}标注工具${"文".repeat(50)}`;
    const v = splitMatchLine(text, "标注");
    const hit = v.segments.find((s) => s.match)!;
    expect(hit.text).toBe("标注");
    // 用原串的切片当期望值：任何按字节切都会把中文切坏、对不上
    const expected = `…${text.slice(50 - MATCH_WINDOW_PAD, 50)}标注${text.slice(52, 52 + MATCH_WINDOW_PAD)}…`;
    expect(v.segments.map((s) => s.text).join("")).toBe(expected);
  });

  it("findMatchIndex：空查询返回 -1，大小写不敏感", () => {
    expect(findMatchIndex("abc", "")).toBe(-1);
    expect(findMatchIndex("aBcDe", "bcd")).toBe(1);
  });
});
