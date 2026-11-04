import { describe, expect, it } from "vitest";
import { dragJustEnded, dragPathsFor, planDrop, type DropTarget } from "./tree-drag";

const ROOT = "/repo";
const dir = (path: string): DropTarget => ({ path, kind: "dir" });
const file = (path: string): DropTarget => ({ path, kind: "file" });

/** 拖动计划里真正会被搬走的路径（顺序即后端收到的顺序） */
const moved = (sources: string[], target: DropTarget, mode: "move" | "copy" = "move") =>
  planDrop(ROOT, sources, target, mode)?.sources ?? null;

describe("拖动载荷", () => {
  it("按下的节点在多选里时，拖动整个选区", () => {
    const selection = ["/repo/a.ts", "/repo/b.ts", "/repo/src"];
    expect(dragPathsFor("/repo/b.ts", selection)).toEqual(selection);
  });

  it("按下的节点不在多选里时只拖它自己（与右键同语义）", () => {
    expect(dragPathsFor("/repo/c.ts", ["/repo/a.ts", "/repo/b.ts"])).toEqual(["/repo/c.ts"]);
  });

  it("选区里被祖先覆盖的子路径不再单独搬（搬 src 已经带上了 src/a.ts）", () => {
    expect(dragPathsFor("/repo/src", ["/repo/src", "/repo/src/a.ts"])).toEqual(["/repo/src"]);
  });
});

describe("落点判定", () => {
  it("落在目录行：搬进该目录", () => {
    expect(planDrop(ROOT, ["/repo/a.ts"], dir("/repo/src"), "move")).toEqual({
      dir: "/repo/src",
      sources: ["/repo/a.ts"],
    });
  });

  it("落在文件行：搬进它所在的目录", () => {
    expect(planDrop(ROOT, ["/repo/a.ts"], file("/repo/src/b.ts"), "move")).toEqual({
      dir: "/repo/src",
      sources: ["/repo/a.ts"],
    });
  });

  it("落在空白处：搬到项目根", () => {
    expect(planDrop(ROOT, ["/repo/src/a.ts"], null, "move")).toEqual({
      dir: ROOT,
      sources: ["/repo/src/a.ts"],
    });
  });

  it("拖进自己的子目录：不允许（会把目录搬进自己里面）", () => {
    expect(planDrop(ROOT, ["/repo/src"], dir("/repo/src/deep"), "move")).toBeNull();
  });

  it("拖到自己身上：不允许", () => {
    expect(planDrop(ROOT, ["/repo/src"], dir("/repo/src"), "move")).toBeNull();
  });

  it("所有源都已在目标目录：不算一次移动（否则会凭空多出「xxx 2」）", () => {
    expect(planDrop(ROOT, ["/repo/a.ts"], dir(ROOT), "move")).toBeNull();
  });

  it("混合选区只搬还不在目标目录的那些", () => {
    expect(moved(["/repo/a.ts", "/repo/src/b.ts"], dir(ROOT))).toEqual(["/repo/src/b.ts"]);
  });

  it("目标在项目外：不允许（外部文件分组、symlink 指出去的行）", () => {
    expect(planDrop(ROOT, ["/repo/a.ts"], dir("/elsewhere"), "move")).toBeNull();
  });

  it("按住 ⌥ 是拷贝：拷到同一目录是合法的（Finder 的原地复制）", () => {
    expect(planDrop(ROOT, ["/repo/a.ts"], dir(ROOT), "copy")).toEqual({
      dir: ROOT,
      sources: ["/repo/a.ts"],
    });
  });
});

describe("松手后补发的 click 守卫", () => {
  it("刚松手的那一下 click 不算数（否则拖完就把选区清了/把文件打开了）", () => {
    expect(dragJustEnded(1000, 950)).toBe(true);
  });

  it("过了窗口就恢复正常：靠时间判据而不是 flag，事件丢了也能自愈", () => {
    expect(dragJustEnded(1200, 950)).toBe(false);
  });
});
