import { describe, expect, it } from "vitest";
import type { Tab } from "./components/EditorArea";
import { applyHotExitDrafts, type HotExitDraft } from "./hot-exit";

function fileTab(patch: Record<string, unknown> = {}): Tab {
  return {
    kind: "file",
    tabId: "/repo/a.ts",
    name: "a.ts",
    path: "/repo/a.ts",
    content: "disk",
    binary: false,
    dirty: false,
    reloadToken: 0,
    gitVersion: 0,
    diskStamp: "10:1",
    externalModified: false,
    ...patch,
  } as Tab;
}

const draft = (patch: Partial<HotExitDraft> = {}): HotExitDraft => ({
  path: "/repo/a.ts",
  name: "a.ts",
  content: "my draft",
  disk_stamp: "10:1",
  ...patch,
});

describe("applyHotExitDrafts（退出草稿套回启动标签）", () => {
  it("草稿成为编辑器初始内容，content 仍是磁盘基准，dirty 为 true", () => {
    const { tabs: [tab] } = applyHotExitDrafts([fileTab()], [draft()]);
    expect(tab.kind).toBe("file");
    if (tab.kind !== "file") return;
    expect(tab.content).toBe("disk");
    expect(tab.restoredDraft).toBe("my draft");
    expect(tab.dirty).toBe(true);
    expect(tab.externalModified).toBe(false);
  });

  it("磁盘戳变了 → 标 externalModified（离线期间被改过，保存前提示）", () => {
    const { tabs: [tab] } = applyHotExitDrafts([fileTab({ diskStamp: "20:2" })], [draft()]);
    if (tab.kind !== "file") return;
    expect(tab.externalModified).toBe(true);
  });

  it("磁盘文件已变为二进制时保留文本草稿", () => {
    const tabs = [fileTab({ binary: true })];
    const out = applyHotExitDrafts(tabs, [draft()]);
    expect(out.tabs).toBe(tabs);
    expect(out.skipped).toEqual([draft()]);
  });

  it("草稿和磁盘内容相同 → 不标脏", () => {
    const tabs = [fileTab({ content: "my draft" })];
    expect(applyHotExitDrafts(tabs, [draft()]).tabs).toBe(tabs);
  });

  it("没有对应恢复标签的草稿不凭空开标签，远端同名标签也跳过", () => {
    const remote = fileTab({ tabId: "remote:1:/repo/a.ts", remote: { hostId: 1, hostLabel: "h" } });
    const out = applyHotExitDrafts([remote], [draft({ path: "/repo/other.ts" })]);
    expect(out.tabs).toEqual([remote]);
    const r2 = applyHotExitDrafts([remote], [draft()]);
    expect(r2.tabs).toEqual([remote]);
    expect(r2.skipped).toHaveLength(1);
  });
  it("没匹配到恢复标签的草稿计入 skipped，不能被当作已套用清除", () => {
    const r = applyHotExitDrafts([fileTab()], [draft({ path: "/repo/b.ts" })]);
    expect(r.tabs.length).toBe(1);
    expect(r.skipped.map((d) => d.path)).toEqual(["/repo/b.ts"]);
  });
});
