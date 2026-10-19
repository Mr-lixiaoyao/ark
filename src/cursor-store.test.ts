import { describe, expect, it } from "vitest";
import { getCursorSnapshot, setCursorStore, subscribeCursor } from "./cursor-store";

describe("cursor-store", () => {
  it("notifies subscribers only when the position actually changes", () => {
    let calls = 0;
    const off = subscribeCursor(() => {
      calls += 1;
    });

    setCursorStore({ line: 3, col: 7 });
    expect(getCursorSnapshot()).toEqual({ line: 3, col: 7 });
    expect(calls).toBe(1);

    // 同一位置的新对象（Monaco 每次都会给新对象）不该惊动订阅者
    setCursorStore({ line: 3, col: 7 });
    expect(calls).toBe(1);

    setCursorStore({ line: 4, col: 7 });
    expect(calls).toBe(2);

    off();
    setCursorStore({ line: 5, col: 1 });
    expect(calls).toBe(2);
  });

  it("treats null as a real state (no active tab)", () => {
    const seen: ({ line: number; col: number } | null)[] = [];
    const off = subscribeCursor(() => seen.push(getCursorSnapshot()));

    setCursorStore({ line: 1, col: 1 });
    setCursorStore(null);
    expect(seen).toEqual([{ line: 1, col: 1 }, null]);

    // null -> null 不该再通知
    setCursorStore(null);
    expect(seen).toHaveLength(2);
    off();
  });
});
