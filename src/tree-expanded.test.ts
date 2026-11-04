import { describe, expect, it } from "vitest";
import { expandedKey, loadExpanded, saveExpanded, type ExpandedStore } from "./tree-expanded";

function memoryStore(): ExpandedStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

describe("展开状态持久化", () => {
  it("存进去的目录能原样读回来", () => {
    const store = memoryStore();
    saveExpanded(store, "/repo", ["/repo/src", "/repo/src/app"]);
    expect([...loadExpanded(store, "/repo")].sort()).toEqual(["/repo/src", "/repo/src/app"]);
  });

  it("不同项目互不串台", () => {
    const store = memoryStore();
    saveExpanded(store, "/repo", ["/repo/src"]);
    saveExpanded(store, "/other", ["/other/lib"]);
    expect([...loadExpanded(store, "/repo")]).toEqual(["/repo/src"]);
    expect([...loadExpanded(store, "/other")]).toEqual(["/other/lib"]);
  });

  it("项目外的路径（目录被改名/移动后残留）读的时候丢掉", () => {
    const store = memoryStore();
    store.setItem(expandedKey("/repo"), JSON.stringify(["/repo/src", "/elsewhere/x", "/repose/evil"]));
    expect([...loadExpanded(store, "/repo")]).toEqual(["/repo/src"]);
  });

  it("坏数据（非 JSON / 非数组 / 数组里混非字符串）退化为空，不抛异常", () => {
    const store = memoryStore();
    for (const bad of ["{", "null", '{"a":1}', '["/repo/a", 3, null]']) {
      store.setItem(expandedKey("/repo"), bad);
      expect(loadExpanded(store, "/repo")).toEqual(new Set(bad === '["/repo/a", 3, null]' ? ["/repo/a"] : []));
    }
  });

  it("存的时候也过滤项目外路径，并去重", () => {
    const store = memoryStore();
    saveExpanded(store, "/repo", ["/repo/a", "/repo/a", "/nope/b"]);
    expect(JSON.parse(store.getItem(expandedKey("/repo"))!)).toEqual(["/repo/a"]);
  });
});
