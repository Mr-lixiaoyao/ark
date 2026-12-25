import { describe, expect, it } from "vitest";
import {
  createDiskRevalidator,
  decideByContent,
  decideByStamp,
  staleCandidatePaths,
  type DiskContent,
  type SyncableTab,
} from "./disk-sync";

const tab = (patch: Partial<SyncableTab> = {}): SyncableTab => ({
  kind: "file",
  path: "/repo/src/a.ts",
  content: "old",
  dirty: false,
  diskStamp: "100-3",
  externalModified: false,
  reloadToken: 0,
  ...patch,
});

const disk = (patch: Partial<DiskContent> = {}): DiskContent => ({
  binary: false,
  content: "new",
  stamp: "200-3",
  ...patch,
});

describe("decideByStamp", () => {
  it("戳一致时不重读（省掉整文件读取）", () => {
    expect(decideByStamp(tab(), { exists: true, stamp: "100-3" })).toEqual({ kind: "skip" });
  });

  it("戳变化时重读", () => {
    expect(decideByStamp(tab(), { exists: true, stamp: "200-4" })).toEqual({ kind: "read" });
  });

  it("脏标签同样先按戳判断：戳没变就不打扰用户", () => {
    expect(decideByStamp(tab({ dirty: true }), { exists: true, stamp: "100-3" })).toEqual({ kind: "skip" });
  });

  it("文件被删/移走时保持现状（不做任何变更）", () => {
    expect(decideByStamp(tab(), { exists: false, stamp: "" })).toEqual({ kind: "skip" });
  });

  it("首次读取还没回来（content=null）不抢跑", () => {
    expect(decideByStamp(tab({ content: null }), { exists: true, stamp: "999-9" })).toEqual({ kind: "skip" });
  });

  it("旧标签没有记录戳（空串）时按需重读", () => {
    expect(decideByStamp(tab({ diskStamp: "" }), { exists: true, stamp: "100-3" })).toEqual({ kind: "read" });
  });
});

describe("decideByContent", () => {
  it("磁盘内容与标签一致：只回填戳", () => {
    expect(decideByContent(tab({ content: "same" }), disk({ content: "same" }))).toEqual({
      kind: "stamp-only",
      stamp: "200-3",
    });
  });

  it("干净标签静默重载", () => {
    expect(decideByContent(tab(), disk())).toEqual({ kind: "reload", content: "new", stamp: "200-3" });
  });

  it("脏标签只标记冲突，绝不覆盖用户内容", () => {
    // 注意：冲突分支不带新戳——调用方推进 diskStamp 会让下次巡检跳过，标记再也挂不上
    expect(decideByContent(tab({ dirty: true }), disk())).toEqual({ kind: "conflict" });
  });

  it("脏标签在读取期间变干净（用户已保存）时按干净处理", () => {
    // 调用方在 setState updater 里用最新 tab 调用，这里模拟"读取期间已保存"
    expect(decideByContent(tab({ dirty: false }), disk())).toEqual({
      kind: "reload",
      content: "new",
      stamp: "200-3",
    });
  });

  it("磁盘变成二进制：不覆盖文本标签", () => {
    expect(decideByContent(tab(), disk({ binary: true, content: "" }))).toEqual({ kind: "binary" });
  });
});

describe("staleCandidatePaths", () => {
  const tabs = [
    { kind: "file", path: "/repo/a.ts" },
    { kind: "file", path: "/repo/b.ts" },
    { kind: "file", path: "/repo/img.png" },
    { kind: "diff", path: "/repo/c.ts" },
  ];
  const isPreview = (p: string) => p.endsWith(".png");

  it("只挑出变更集合里已打开的文本标签", () => {
    expect(staleCandidatePaths(tabs, ["/repo/a.ts", "/repo/nope.ts"], isPreview)).toEqual(["/repo/a.ts"]);
  });

  it("二进制预览与 diff 标签不参与（各自按需拉取/用快照）", () => {
    expect(staleCandidatePaths(tabs, ["/repo/img.png", "/repo/c.ts"], isPreview)).toEqual([]);
  });

  it("没有变更时返回空", () => {
    expect(staleCandidatePaths(tabs, [], isPreview)).toEqual([]);
  });
});

// ===== 巡检器：并发/竞态 =====

/** 可手动放行的 Promise：用来把"读到一半"这个瞬间卡住，制造竞态 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** 假磁盘 + 假标签表：直接模拟 App 里 setTabs 的 updater 语义 */
function harness(initial: SyncableTab[]) {
  let tabs = initial;
  let disk: DiskContent = { binary: false, content: "v1", stamp: "s1" };
  const readCalls: string[] = [];
  const stampCalls: string[] = [];
  // 下一次 readContent 卡住不返回（模拟"读取期间又来了事件/用户开始编辑"）
  let gate: ReturnType<typeof deferred<DiskContent>> | null = null;
  const revalidator = createDiskRevalidator<SyncableTab, SyncableTab>({
    getTabs: () => tabs,
    updateTabs: (updater) => {
      tabs = updater(tabs);
    },
    asFile: (t) => (t.kind === "file" ? t : null),
    readStamp: async (path) => {
      stampCalls.push(path);
      return { exists: true, stamp: disk.stamp };
    },
    readContent: async (path) => {
      readCalls.push(path);
      if (gate) {
        const g = gate;
        gate = null;
        return g.promise;
      }
      return disk;
    },
    isPreview: (path) => path.endsWith(".png"),
  });
  return {
    revalidator,
    get tabs() {
      return tabs;
    },
    readCalls,
    stampCalls,
    setDisk(next: Partial<DiskContent>) {
      disk = { ...disk, ...next };
    },
    /** 下一次读内容时挂起，返回放行函数 */
    holdNextRead() {
      const d = deferred<DiskContent>();
      gate = d;
      return (value: DiskContent) => d.resolve(value);
    },
    editTab(target: string, patch: Partial<SyncableTab>) {
      tabs = tabs.map((t) => (t.path === target ? { ...t, ...patch } : t));
    },
  };
}

describe("createDiskRevalidator", () => {
  const path = "/repo/src/a.ts";

  it("后台标签被外部改动：静默重载并推进戳（本次 bug 的核心回归）", async () => {
    const h = harness([tab()]);
    h.setDisk({ content: "v1", stamp: "s1" });
    await h.revalidator.revalidate(path);
    expect(h.tabs[0].content).toBe("v1");
    expect(h.tabs[0].diskStamp).toBe("s1");
    expect(h.tabs[0].reloadToken).toBe(1); // bump 后编辑器才会 setValue
    expect(h.tabs[0].dirty).toBe(false);
  });

  it("戳一致时连内容都不读（切标签不能每次都整文件读一遍）", async () => {
    const h = harness([tab({ content: "v1", diskStamp: "s1" })]);
    await h.revalidator.revalidate(path);
    expect(h.readCalls).toEqual([]);
    expect(h.tabs[0].reloadToken).toBe(0);
  });

  it("watcher 事件强制重读：戳没变也读一次，内容没变则不动编辑器", async () => {
    // 网络盘/秒级 mtime 上「同秒同长度改写」会骗过版本戳，事件路径不能只信戳
    const h = harness([tab({ content: "v1", diskStamp: "s1" })]);
    await h.revalidator.revalidate(path, true);
    expect(h.readCalls).toEqual([path]);
    expect(h.stampCalls).toEqual([]); // 免掉一次多余 stat
    expect(h.tabs[0].reloadToken).toBe(0); // 内容一致：不 setValue、不丢光标
    h.setDisk({ content: "v2", stamp: "s1" }); // 戳故意不变
    await h.revalidator.revalidate(path, true);
    expect(h.tabs[0].content).toBe("v2");
    expect(h.tabs[0].reloadToken).toBe(1);
  });

  it("首次读取还没回来时不抢跑（强制重读也一样）", async () => {
    const h = harness([tab({ content: null, diskStamp: "" })]);
    h.setDisk({ content: "v1", stamp: "s1" });
    await h.revalidator.revalidate(path, true);
    expect(h.readCalls).toEqual([]);
    expect(h.tabs[0].content).toBeNull();
  });

  it("脏标签只挂 externalModified，内容与戳都不动（再巡检一次仍会冲突）", async () => {
    const h = harness([tab({ content: "mine", dirty: true })]);
    h.setDisk({ content: "v1", stamp: "s1" });
    await h.revalidator.revalidate(path);
    expect(h.tabs[0].content).toBe("mine");
    expect(h.tabs[0].diskStamp).toBe("100-3");
    expect(h.tabs[0].externalModified).toBe(true);
    // 标记被用户编辑清掉后再改一次：因为戳没被推进，还能再次发现
    h.editTab(path, { externalModified: false });
    h.setDisk({ content: "v2", stamp: "s2" });
    await h.revalidator.revalidate(path);
    expect(h.tabs[0].externalModified).toBe(true);
  });

  it("巡检期间又来事件：排队重跑，最终收敛到最新版本", async () => {
    const h = harness([tab()]);
    h.setDisk({ content: "v1", stamp: "s1" });
    const release = h.holdNextRead();
    const first = h.revalidator.revalidate(path); // 卡在 readContent
    h.setDisk({ content: "v2", stamp: "s2" });
    const second = h.revalidator.revalidate(path); // 应被排队而不是丢弃
    release({ binary: false, content: "v1", stamp: "s1" });
    await Promise.all([first, second]);
    expect(h.readCalls.length).toBe(2);
    expect(h.tabs[0].content).toBe("v2");
    expect(h.tabs[0].diskStamp).toBe("s2");
  });

  it("读取期间用户开始编辑：改用最新 dirty 判定，不覆盖用户内容", async () => {
    const h = harness([tab()]);
    h.setDisk({ content: "v1", stamp: "s1" });
    const release = h.holdNextRead();
    const p = h.revalidator.revalidate(path);
    h.editTab(path, { dirty: true }); // 读取还没回来，用户敲了字
    release({ binary: false, content: "v1", stamp: "s1" });
    await p;
    expect(h.tabs[0].content).toBe("old");
    expect(h.tabs[0].externalModified).toBe(true);
  });

  it("保存前开始的旧读取即使在保存结束后才返回也不能回滚内容", async () => {
    const h = harness([tab({ dirty: true })]);
    const release = h.holdNextRead();
    const pending = h.revalidator.revalidate(path, true);
    h.revalidator.beginSave(path);
    h.editTab(path, { dirty: false, content: "saved", diskStamp: "new" });
    h.revalidator.endSave(path);
    release({ binary: false, content: "old", stamp: "old" });
    await pending;
    expect(h.tabs[0]).toMatchObject({ content: "saved", diskStamp: "new", reloadToken: 0 });
  });

  it("保存期间不巡检：自己的写盘事件不算外部修改", async () => {
    const h = harness([tab()]);
    h.setDisk({ content: "v1", stamp: "s1" });
    h.revalidator.beginSave(path);
    await h.revalidator.revalidate(path);
    expect(h.readCalls).toEqual([]);
    expect(h.tabs[0].content).toBe("old");
    // 保存结束、戳被 handleSave 回填后，巡检自然跳过
    h.revalidator.endSave(path);
    h.editTab(path, { content: "v1", diskStamp: "s1" });
    await h.revalidator.revalidate(path);
    expect(h.readCalls).toEqual([]);
  });

  it("预览标签与已关闭的标签都不巡检", async () => {
    const h = harness([tab({ path: "/repo/img.png" })]);
    await h.revalidator.revalidate("/repo/img.png");
    await h.revalidator.revalidate("/repo/gone.ts");
    expect(h.readCalls).toEqual([]);
    expect(h.stampCalls).toEqual([]);
  });

  it("读到二进制内容不覆盖文本标签", async () => {
    const h = harness([tab()]);
    h.setDisk({ binary: true, content: "", stamp: "s9" });
    await h.revalidator.revalidate(path);
    expect(h.tabs[0].content).toBe("old");
    expect(h.tabs[0].diskStamp).toBe("100-3");
  });

  it("巡检中到达的 force 请求不会被降级成普通巡检（同秒同长度改写必须被发现）", async () => {
    // 场景：窗口聚焦触发了一次普通巡检，它按版本戳判定「没变化」正在收尾；
    // watcher 紧接着报来变更。若排队的请求丢了 force，下一轮会再读一次戳——
    // 而同秒同长度的改写戳不变，于是又被判成「跳过」，外部改动永远看不到。
    const h = harness([tab({ content: "v1", diskStamp: "s1" })]);
    const release = h.holdNextRead();
    const first = h.revalidator.revalidate(path); // 普通巡检：本轮要按戳跳过
    h.setDisk({ content: "v2", stamp: "s1" }); // 内容变了，戳没变
    const second = h.revalidator.revalidate(path, true); // watcher：force
    release({ binary: false, content: "v2", stamp: "s1" });
    await Promise.all([first, second]);
    expect(h.tabs[0].content).toBe("v2");
    expect(h.tabs[0].reloadToken).toBe(1);
    expect(h.tabs[0].diskStamp).toBe("s1");
    // 第二轮直接读内容，不再用戳做前置判断
    expect(h.stampCalls).toEqual([path]);
  });
});
