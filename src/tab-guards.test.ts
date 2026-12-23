import { describe, expect, it } from "vitest";
import { blockingDirtyTab } from "./tab-guards";

describe("blockingDirtyTab（删除前的脏标签保护）", () => {
  it("待删除目录下有带未保存改动的打开标签 → 拦截", () => {
    const tabs = [{ path: "/repo/src/a.ts", dirty: true, name: "a.ts" }];
    expect(blockingDirtyTab(tabs, ["/repo/src"])?.name).toBe("a.ts");
  });

  it("精确路径命中", () => {
    const tabs = [{ path: "/repo/a.ts", dirty: true, name: "a.ts" }];
    expect(blockingDirtyTab(tabs, ["/repo/a.ts"])?.name).toBe("a.ts");
  });

  it("干净的标签不拦", () => {
    const tabs = [{ path: "/repo/a.ts", dirty: false, name: "a.ts" }];
    expect(blockingDirtyTab(tabs, ["/repo/a.ts"])).toBeUndefined();
  });

  it("同名前缀的兄弟目录不算（不能只看 startsWith）", () => {
    const tabs = [{ path: "/repo-extra/a.ts", dirty: true, name: "a.ts" }];
    expect(blockingDirtyTab(tabs, ["/repo"])).toBeUndefined();
  });

  it("别的目录的脏标签不拦", () => {
    const tabs = [{ path: "/repo/other/a.ts", dirty: true, name: "a.ts" }];
    expect(blockingDirtyTab(tabs, ["/repo/src"])).toBeUndefined();
  });
});
