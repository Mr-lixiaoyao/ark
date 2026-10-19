// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import { listDir, listDirs, type TreeNode } from "../api";
import { FileTree } from "./FileTree";

vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: vi.fn() }));
vi.mock("../api", () => ({
  listDir: vi.fn(),
  listDirs: vi.fn(),
  clipboardFilePaths: vi.fn(),
  clipboardGetFiles: vi.fn(),
  clipboardSetFiles: vi.fn(),
  copyInto: vi.fn(),
  moveInto: vi.fn(),
  pathType: vi.fn(),
  logAdd: vi.fn(),
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const dir = (path: string): TreeNode => ({ name: path.split("/").pop()!, path, kind: "dir" });
const file = (path: string, status?: string): TreeNode => ({
  name: path.split("/").pop()!,
  path,
  kind: "file",
  ...(status ? { status } : {}),
});

const PROJECT = "/repo";
let container: HTMLDivElement;
let root: Root;

/** 模拟后端：按目录路径返回子项列表（未列出的目录视为读取失败） */
function serve(files: Record<string, TreeNode[]>) {
  vi.mocked(listDir).mockImplementation(async (path: string) => {
    const nodes = files[path];
    if (!nodes) throw new Error("目录不存在");
    return nodes;
  });
}

// jsdom 缺这两样，reveal 的滚动定位会直接抛错（CSS.escape 为 undefined）
if (typeof (globalThis as { CSS?: unknown }).CSS === "undefined") {
  (globalThis as { CSS: unknown }).CSS = {
    escape: (value: string) => value.replace(/[^a-zA-Z0-9_\u00a0-\uffff-]/g, (c) => `\\${c}`),
  };
}
if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

/**
 * 悬挂指定目录的读取（模拟慢后端），用于观察「请求进行中」那一刻的 DOM。
 * 同时接管单个与批量接口：reveal 定位现在一次 listDirs 读回根 + 祖先目录，
 * 只挡 listDir 会让挂起效果失效、测试变成「什么都没发生」。
 */
function hangListDir(files: Record<string, TreeNode[]>, hangPaths: string[]) {
  const waiting: Array<{ path: string; resolve: (nodes: TreeNode[]) => void }> = [];
  vi.mocked(listDir).mockImplementation((path: string) => {
    if (!hangPaths.includes(path)) return Promise.resolve(files[path] ?? []);
    return new Promise<TreeNode[]>((resolve) => {
      waiting.push({ path, resolve });
    });
  });
  vi.mocked(listDirs).mockImplementation((paths: string[]) => {
    const listings = paths.map((path) => {
      if (!hangPaths.includes(path)) return Promise.resolve({ path, nodes: files[path] ?? [] });
      return new Promise<{ path: string; nodes: TreeNode[] | null }>((done) => {
        waiting.push({ path, resolve: (nodes) => done({ path, nodes }) });
      });
    });
    return Promise.all(listings);
  });
  return {
    pending: () => waiting.map((w) => w.path),
    release: async () => {
      await act(async () => {
        waiting.splice(0).forEach((w) => w.resolve(files[w.path] ?? []));
        await Promise.resolve();
      });
      await flush();
    },
  };
}

/** 「加载中…」提示行的数量——它的插入/拔除就是用户看到的那次闪动 */
const treeInfoCount = () => container.querySelectorAll(".tree-info").length;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

// 回调与 externalFiles 必须是稳定引用：真实 App 传的是 useCallback/常量，
// 测试里每次渲染新建字面量会让 loadDir 身份变化 → reveal effect 重跑，
// 于是同一批目录被读两遍（那是测试的假象，不是产品行为）
const noop = () => {};
const NO_EXTERNAL: never[] = [];
const PROPS = {
  pasteSignal: 0,
  selectAllSignal: 0,
  externalFiles: NO_EXTERNAL,
  onCloseExternal: noop,
  onOpenFile: noop,
  onRefresh: noop,
  onNewFile: noop,
  onNewDir: noop,
  onRename: noop,
  onDelete: noop,
  onReveal: noop,
  onOpenTerminal: noop,
  onError: noop,
  onToast: noop,
} as const;

/** 渲染并触发一次外部刷新信号（refresh.seq 变化才会被 FileTree 采纳） */
async function render(
  refresh: { seq: number; paths: string[] | null },
  revealRequest: { path: string; key: number } | null = null,
) {
  await act(async () => {
    root.render(
      <LangProvider lang="zh">
        <FileTree
          projectPath={PROJECT}
          refresh={refresh}
          highlightPath={null}
          revealRequest={revealRequest}
          {...PROPS}
        />
      </LangProvider>,
    );
    await Promise.resolve();
  });
  await flush();
}

/** 展开一个目录（点击行 = toggle） */
async function expand(path: string) {
  const row = container.querySelector(`[data-path="${path}"]`)! as HTMLElement;
  await act(async () => {
    row.click();
    await Promise.resolve();
  });
  await flush();
}

const nodeAt = (path: string) => container.querySelector(`[data-path="${path}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("FileTree 刷新粒度", () => {
  it("增量刷新只重读变更所在的已展开目录，不重读整棵树", async () => {
    serve({
      [PROJECT]: [dir("/repo/src"), file("/repo/a.ts")],
      "/repo/src": [file("/repo/src/x.ts")],
    });
    await render({ seq: 0, paths: null });
    await expand("/repo/src");
    expect(nodeAt("/repo/src/x.ts")).not.toBeNull();
    const listDirCalls = vi.mocked(listDir).mock.calls.length; // 根 + src

    // 只改了 src/x.ts：应只重读 /repo/src，根目录不该再被读一次
    vi.mocked(listDirs).mockResolvedValue([
      { path: "/repo/src", nodes: [file("/repo/src/x.ts", "M"), file("/repo/src/y.ts")] },
    ]);
    await render({ seq: 1, paths: ["/repo/src/x.ts"] });

    expect(vi.mocked(listDirs)).toHaveBeenCalledWith(["/repo/src"]);
    expect(vi.mocked(listDir).mock.calls.length).toBe(listDirCalls); // 没有走整树重读
    expect(nodeAt("/repo/src/y.ts")).not.toBeNull(); // 新文件出现
    expect(nodeAt("/repo/src/x.ts")?.textContent).toContain("M"); // git 状态更新
  });

  it("刷新时保留已有节点，不卸载重建（滚动位置不被顶回顶部）", async () => {
    serve({
      [PROJECT]: [dir("/repo/src"), file("/repo/a.ts")],
      "/repo/src": [file("/repo/src/x.ts")],
    });
    await render({ seq: 0, paths: null });
    await expand("/repo/src");

    const untouched = nodeAt("/repo/a.ts");
    const expandedChild = nodeAt("/repo/src/x.ts");
    expect(untouched).not.toBeNull();

    // 整树刷新（paths=null）：旧实现会 setChildrenMap(new Map())，把这两行当场卸载，
    // 于是这里拿到的会是重建后的新 DOM 节点——回归点就在这个引用相等
    serve({
      [PROJECT]: [dir("/repo/src"), file("/repo/a.ts")],
      "/repo/src": [file("/repo/src/x.ts")],
    });
    await render({ seq: 1, paths: null });
    expect(nodeAt("/repo/a.ts")).toBe(untouched);
    expect(nodeAt("/repo/src/x.ts")).toBe(expandedChild);

    // 增量刷新同样保留
    vi.mocked(listDirs).mockResolvedValue([
      { path: "/repo/src", nodes: [file("/repo/src/x.ts")] },
    ]);
    await render({ seq: 2, paths: ["/repo/src/x.ts"] });
    expect(nodeAt("/repo/a.ts")).toBe(untouched);
    expect(nodeAt("/repo/src/x.ts")).toBe(expandedChild);
  });

  it("整树刷新走一次批量接口，不是每个已展开目录各发一次", async () => {
    serve({
      [PROJECT]: [dir("/repo/src"), dir("/repo/lib")],
      "/repo/src": [file("/repo/src/x.ts")],
      "/repo/lib": [file("/repo/lib/y.ts")],
    });
    await render({ seq: 0, paths: null });
    await expand("/repo/src");
    await expand("/repo/lib");
    const before = vi.mocked(listDir).mock.calls.length;

    // 一次 git 操作 = 整树刷新：必须一次 listDirs 覆盖根与所有已展开目录，
    // 且带 force（git 操作后不能吃 30s 状态缓存）
    vi.mocked(listDirs).mockResolvedValue([
      { path: PROJECT, nodes: [dir("/repo/src"), dir("/repo/lib"), file("/repo/new.ts")] },
      { path: "/repo/src", nodes: [file("/repo/src/x.ts", "M")] },
      { path: "/repo/lib", nodes: [file("/repo/lib/y.ts")] },
    ]);
    await render({ seq: 1, paths: null });

    expect(vi.mocked(listDirs)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(listDirs)).toHaveBeenCalledWith(
      [PROJECT, "/repo/src", "/repo/lib"],
      true,
    );
    expect(vi.mocked(listDir).mock.calls.length).toBe(before); // 没有退回逐个重读
    expect(nodeAt("/repo/new.ts")).not.toBeNull();
    expect(nodeAt("/repo/src/x.ts")?.textContent).toContain("M");
  });

  it("目录被删除时连它的缓存一起剪掉，不再出现在树上", async () => {
    serve({
      [PROJECT]: [dir("/repo/src"), dir("/repo/gone")],
      "/repo/src": [file("/repo/src/x.ts")],
      "/repo/gone": [file("/repo/gone/a.ts")],
    });
    await render({ seq: 0, paths: null });
    await expand("/repo/gone");
    expect(nodeAt("/repo/gone/a.ts")).not.toBeNull();

    // 删除目录：watcher 会同时报目录自身与其中的文件
    vi.mocked(listDirs).mockResolvedValue([
      { path: "/repo", nodes: [dir("/repo/src")] },
      { path: "/repo/gone", nodes: null },
    ]);
    await render({ seq: 1, paths: ["/repo/gone", "/repo/gone/a.ts"] });

    expect(vi.mocked(listDirs)).toHaveBeenCalledWith(["/repo", "/repo/gone"]);
    expect(nodeAt("/repo/gone")).toBeNull();
    expect(nodeAt("/repo/src/x.ts")).toBeNull(); // src 未展开，本来就不渲染
    expect(nodeAt("/repo/src")).not.toBeNull();
  });
});

describe("reveal 定位不闪动", () => {
  it("已缓存目录的 reveal 重读不挂「加载中」行", async () => {
    // 展开 src（手动展开，允许有一次首载提示），此时根与 src 都已有缓存
    const files: Record<string, TreeNode[]> = {
      [PROJECT]: [dir("/repo/src"), file("/repo/a.ts")],
      "/repo/src": [dir("/repo/src/deep"), file("/repo/src/x.ts")],
      "/repo/src/deep": [file("/repo/src/deep/y.ts")],
    };
    serve(files);
    // refresh 对象必须保持同一引用：FileTree 的刷新 effect 以它做依赖，
    // 每次渲染都新建一个字面量会额外触发 refreshAll（那是测试的假象，不是产品行为）
    const refresh = { seq: 0, paths: null };
    await render(refresh);
    await expand("/repo/src");
    expect(nodeAt("/repo/src/x.ts")).not.toBeNull();
    expect(treeInfoCount()).toBe(0); // 稳态：没有加载提示

    // 换成悬挂后端，模拟慢 IPC
    const backend = hangListDir(files, [PROJECT, "/repo/src"]);
    await render(refresh, { path: "/repo/src/deep/y.ts", key: 1 });
    // 请求还挂着：这一刻不许出现「加载中」行（修复前 src 下会挂 1 行——
    // 项目根不是 FileNode，它的加载提示不渲染成 .tree-info）
    expect(backend.pending().sort()).toEqual([PROJECT, "/repo/src"].sort());
    expect(treeInfoCount()).toBe(0);

    await backend.release();
    // 提示行从未出现过，稳态依旧是 0（旧实现是 0 → N → 0，那一下就是闪动）
    expect(treeInfoCount()).toBe(0);
    expect(nodeAt("/repo/src/deep")).not.toBeNull(); // reveal 的展开效果保留
  });

  it("未缓存目录的 reveal 仍保留首载提示（不误伤空目录反馈）", async () => {
    const files: Record<string, TreeNode[]> = {
      [PROJECT]: [dir("/repo/src"), dir("/repo/other")],
      "/repo/src": [dir("/repo/src/deep")],
      "/repo/src/deep": [file("/repo/src/deep/y.ts")],
    };
    serve(files);
    // 同上：refresh 保持同一引用，避免测试自己触发整树刷新
    const refresh = { seq: 0, paths: null };
    await render(refresh);

    // 目标在未展开的 src 里：src 与 deep 都还没有缓存 → 允许出现提示行，
    // 否则深层未加载路径的 reveal 看起来像"什么都没发生"
    const backend = hangListDir(files, ["/repo/src", "/repo/src/deep"]);
    await render(refresh, { path: "/repo/src/deep/y.ts", key: 1 });
    expect(backend.pending().sort()).toEqual(["/repo/src", "/repo/src/deep"].sort());
    expect(treeInfoCount()).toBeGreaterThan(0); // 未缓存 → 首载反馈有效

    await backend.release();
    expect(nodeAt("/repo/src/deep/y.ts")).not.toBeNull();
    expect(treeInfoCount()).toBe(0);
  });
});
