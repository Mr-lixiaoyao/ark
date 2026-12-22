import { describe, expect, it } from "vitest";
import {
  allHostGroupKeys,
  buildHostGroups,
  findHostGroup,
  groupPath,
  reorderKeys,
  replaceGroupOrder,
  sortHostGroups,
} from "./host-groups";

type H = { label: string; group_name: string | null };

describe("host group hierarchy", () => {
  it("splits WindTerm > group paths and builds nested folders", () => {
    const hosts: H[] = [
      { label: "vm1", group_name: "本地虚拟机" },
      { label: "k8s1", group_name: "本地虚拟机>k8s" },
      { label: "k8s2", group_name: "本地虚拟机 > k8s" },
      { label: "dev", group_name: "本地虚拟机>k8s>dev" },
      { label: "flat", group_name: null },
    ];
    expect(groupPath("本地虚拟机>k8s")).toEqual(["本地虚拟机", "k8s"]);
    const { groups, ungrouped } = buildHostGroups(hosts);
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe("本地虚拟机");
    expect(groups[0].items.map((h) => h.label)).toEqual(["vm1"]);
    expect(groups[0].children).toHaveLength(1);
    expect(groups[0].children[0].label).toBe("k8s");
    expect(groups[0].children[0].items.map((h) => h.label)).toEqual(["k8s1", "k8s2"]);
    expect(groups[0].children[0].children[0].label).toBe("dev");
    expect(groups[0].count).toBe(4);
    expect(groups[0].children[0].count).toBe(3);
    expect(ungrouped.map((h) => h.label)).toEqual(["flat"]);
  });
  it("lists ancestor and child group keys for default collapse", () => {
    expect(allHostGroupKeys([{ group_name: "本地虚拟机>k8s" }, { group_name: "本地虚拟机" }, { group_name: null }]))
      .toEqual(["本地虚拟机", "本地虚拟机>k8s"]);
  });
});

describe("host group sorting helpers", () => {
  it("sorts top-level and nested groups by persisted order, appending unknown groups", () => {
    const { groups } = buildHostGroups([
      { label: "a", group_name: "A" },
      { label: "b", group_name: "B" },
      { label: "c", group_name: "B>b2" },
      { label: "d", group_name: "B>b1" },
    ]);
    const sorted = sortHostGroups(groups, ["B", "B>b1", "B>b2"]);
    expect(sorted.map((g) => g.key)).toEqual(["B", "A"]);
    expect(sorted[0].children.map((g) => g.key)).toEqual(["B>b1", "B>b2"]);
    expect(findHostGroup(sorted, "B>b2")?.items[0].label).toBe("c");
  });
  it("reorders sibling keys and writes only that sibling order back to global group order", () => {
    expect(reorderKeys(["a", "b", "c"], "c", "a", false)).toEqual(["c", "a", "b"]);
    expect(reorderKeys(["a", "b", "c"], "a", "c", true)).toEqual(["b", "c", "a"]);
    expect(reorderKeys(["a", "b"], "a", "a", false)).toBeNull();
    expect(replaceGroupOrder(["x", "a", "y", "b", "z"], ["a", "b"], ["b", "a"]))
      .toEqual(["x", "b", "a", "y", "z"]);
  });
});
