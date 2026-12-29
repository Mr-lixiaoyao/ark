// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LangProvider } from "../i18n";
import {
  clipboardFilePaths,
  clipboardGetFiles,
  clipboardSetFiles,
  copyInto,
  listDir,
  listDirs,
  pathType,
  searchFiles,
  type TreeNode,
} from "../api";
import type { SortKey } from "../tree-sort";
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
  searchFiles: vi.fn(),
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
  vi.mocked(listDirs).mockImplementation(async (paths) => paths.map((path) => ({ path, nodes: files[path] ?? null })));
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
// 拖动/编辑回调单独抽出：要断言参数（源、目标目录、移动/拷贝、新名字）
const onMove = vi.fn();
const onCreate = vi.fn();
const onRename = vi.fn();
const onTreeSettings = vi.fn();
const onMoveToMock = vi.fn();
const NO_EXTERNAL: never[] = [];
const onCloseAllExternal = vi.fn();
const PROPS = {
  pasteSignal: 0,
  selectAllSignal: 0,
  externalFiles: NO_EXTERNAL,
  onCloseExternal: noop,
  onCloseAllExternal,
  onOpenFile: noop,
  onRefresh: noop,
  onRename,
  onMoveTo: onMoveToMock,
  onCreate,
  sortKey: "name" as SortKey,
  showHidden: false,
  onTreeSettings,
  onDelete: noop,
  onReveal: noop,
  onOpenTerminal: noop,
  onError: noop,
  onToast: noop,
  onMove,
} as const;

/** 渲染并触发一次外部刷新信号（refresh.seq 变化才会被 FileTree 采纳） */
async function render(
  refresh: { seq: number; paths: string[] | null },
  revealRequest: { path: string; key: number } | null = null,
  overrides: Partial<ComponentProps<typeof FileTree>> = {},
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
          {...overrides}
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

const writeText = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  vi.clearAllMocks();
  // 展开状态存在 localStorage：用例之间必须隔离，否则「上次展开过」会污染下一次
  window.localStorage.clear();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("FileTree 刷新粒度", () => {
  it("同一目录的旧增量读取迟到，不覆盖较新的结果", async () => {
    serve({ [PROJECT]: [file("/repo/original")] });
    await render({ seq: 0, paths: null });
    const stale = hangListDir({ [PROJECT]: [file("/repo/stale")] }, [PROJECT]);
    await render({ seq: 1, paths: ["/repo/stale"] });
    serve({ [PROJECT]: [file("/repo/new")] });
    await render({ seq: 2, paths: ["/repo/new"] });
    const latest = nodeAt("/repo/new");
    expect(latest).not.toBeNull();
    await stale.release();
    expect(nodeAt("/repo/new")).toBe(latest);
    expect(nodeAt("/repo/stale")).toBeNull();
  });

  it.each([
    ["整树", null],
    ["增量", ["/repo/root", "/repo/src/old"]],
  ] as const)("%s批次迟到时只丢弃被后续请求覆盖的目录", async (_, paths) => {
    serve({ [PROJECT]: [dir("/repo/src")], "/repo/src": [] });
    await render({ seq: 0, paths: null });
    await expand("/repo/src");
    const slow = hangListDir({
      [PROJECT]: [dir("/repo/src"), file("/repo/root")],
      "/repo/src": [file("/repo/src/old")],
    }, [PROJECT, "/repo/src"]);
    await render({ seq: 1, paths: paths && [...paths] });
    expect(slow.pending()).toEqual([PROJECT, "/repo/src"]);
    serve({ "/repo/src": [file("/repo/src/new")] });
    await render({ seq: 2, paths: ["/repo/src/new"] });
    await slow.release();
    expect(nodeAt("/repo/root")).not.toBeNull();
    expect(nodeAt("/repo/src/new")).not.toBeNull();
    expect(nodeAt("/repo/src/old")).toBeNull();
  });

  it("首次展开时收到变更，增量结果优先且接管加载提示", async () => {
    serve({ [PROJECT]: [dir("/repo/src")] });
    await render({ seq: 0, paths: null });
    const slow = hangListDir({ "/repo/src": [file("/repo/src/old")] }, ["/repo/src"]);
    await expand("/repo/src");
    expect(treeInfoCount()).toBeGreaterThan(0);
    serve({ "/repo/src": [file("/repo/src/new")] });
    await render({ seq: 1, paths: ["/repo/src/new"] });
    expect(treeInfoCount()).toBe(0);
    expect(nodeAt("/repo/src/new")).not.toBeNull();
    await slow.release();
    expect(nodeAt("/repo/src/old")).toBeNull();
  });

  it("整树请求结束不清除之后手动展开的首载提示", async () => {
    const files = { [PROJECT]: [dir("/repo/src")], "/repo/src": [file("/repo/src/x")] };
    serve(files);
    await render({ seq: 0, paths: null });
    const full = hangListDir(files, [PROJECT]);
    await render({ seq: 1, paths: null });
    const single = hangListDir(files, ["/repo/src"]);
    await expand("/repo/src");
    await full.release();
    expect(treeInfoCount()).toBeGreaterThan(0);
    await single.release();
    expect(nodeAt("/repo/src/x")).not.toBeNull();
    expect(treeInfoCount()).toBe(0);
  });

  it("恢复展开目录的批量结果不能盖掉后来定位文件时的单目录读取", async () => {
    localStorage.setItem("ark.tree.expanded.v1:" + PROJECT, JSON.stringify(["/repo/src"]));
    const refresh = { seq: 0, paths: null };
    const slow = hangListDir({
      [PROJECT]: [dir("/repo/src")],
      "/repo/src": [file("/repo/src/old")],
    }, ["/repo/src"]);
    await render(refresh);
    expect(slow.pending()).toEqual(["/repo/src"]);
    serve({ [PROJECT]: [dir("/repo/src")], "/repo/src": [file("/repo/src/new")] });
    await render(refresh, { path: "/repo/src/new", key: 1 });
    await slow.release();
    expect(nodeAt("/repo/src/new")).not.toBeNull();
    expect(nodeAt("/repo/src/old")).toBeNull();
  });

  it("迟到的整树错误不会启动兜底读取覆盖新的根目录", async () => {
    const onError = vi.fn();
    serve({ [PROJECT]: [] });
    await render({ seq: 0, paths: null }, null, { onError });
    let reject!: (error: Error) => void;
    vi.mocked(listDirs).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; }));
    await render({ seq: 1, paths: null }, null, { onError });
    serve({ [PROJECT]: [file("/repo/new")] });
    await render({ seq: 2, paths: ["/repo/new"] }, null, { onError });
    await act(async () => reject(new Error("stale")));
    expect(onError).not.toHaveBeenCalled();
    expect(listDir).toHaveBeenCalledTimes(1);
    expect(nodeAt("/repo/new")).not.toBeNull();
  });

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

describe("文件树拖动", () => {
  const TREE: Record<string, TreeNode[]> = {
    [PROJECT]: [dir("/repo/src"), dir("/repo/docs"), file("/repo/a.ts")],
    "/repo/src": [file("/repo/src/x.ts")],
  };

  /** 指针拖动：按下 from 行 → 移到 to 行上方 → 松手。位移不够阈值时不算拖。 */
  async function pointerDrag(
    fromPath: string,
    toPath: string,
    opts: { dy?: number; alt?: boolean; release?: boolean } = {},
  ) {
    const from = nodeAt(fromPath)!;
    const to = nodeAt(toPath)!;
    const y = 100 + (opts.dy ?? 40);
    await act(async () => {
      from.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0, clientX: 100, clientY: 100 }));
    });
    await act(async () => {
      to.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 100, clientY: y, altKey: !!opts.alt }));
    });
    if (opts.release === false) return;
    await act(async () => {
      to.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: 100, clientY: y, altKey: !!opts.alt }));
    });
  }

  /** ⌘ 点击追加进多选区 */
  async function metaClick(path: string) {
    const row = nodeAt(path)!;
    await act(async () => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
    });
  }

  beforeEach(() => {
    serve(TREE);
  });

  it("子目录的文件拖出树只交给命中的外部区域，绝不移动到项目根", async () => {
    const accept = vi.fn();
    const outsideDropTarget = (element: Element) => element.matches(".remote-stack") ? { label: "upload", accept } : null;
    await render({ seq: 0, paths: null }, null, { outsideDropTarget });
    await expand("/repo/src");
    const zone = container.appendChild(document.createElement("div"));
    for (const className of ["remote-stack", "other"]) {
      zone.className = className;
      await pointerDrag("/repo/src/x.ts", "/repo/docs", { release: false });
      await act(async () => { zone.dispatchEvent(new MouseEvent("mousemove", { bubbles: true })); });
      await act(async () => { zone.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); });
    }
    expect(accept.mock.calls).toEqual([[["/repo/src/x.ts"]]]);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("把文件拖到目录行上：搬进该目录", async () => {
    await render({ seq: 0, paths: null });
    await pointerDrag("/repo/a.ts", "/repo/src");
    expect(onMove).toHaveBeenCalledWith(["/repo/a.ts"], "/repo/src", "move");
  });

  it("落在文件行上：搬进它所在的目录（Finder 同语义）", async () => {
    await render({ seq: 0, paths: null });
    await expand("/repo/src");
    await pointerDrag("/repo/src/x.ts", "/repo/a.ts");
    expect(onMove).toHaveBeenCalledWith(["/repo/src/x.ts"], "/repo", "move");
  });

  it("按住 ⌥ 拖动是拷贝", async () => {
    await render({ seq: 0, paths: null });
    await pointerDrag("/repo/a.ts", "/repo/docs", { alt: true });
    expect(onMove).toHaveBeenCalledWith(["/repo/a.ts"], "/repo/docs", "copy");
  });

  it("拖动经过的目录行会高亮为落点", async () => {
    await render({ seq: 0, paths: null });
    await pointerDrag("/repo/a.ts", "/repo/docs", { release: false });
    expect(nodeAt("/repo/docs")!.classList.contains("tree-drop-target")).toBe(true);
    expect(nodeAt("/repo/src")!.classList.contains("tree-drop-target")).toBe(false);
  });

  it("拖完补发的那次 click 被忽略：不会顺手清掉选区", async () => {
    await render({ seq: 0, paths: null });
    await act(async () => {
      nodeAt("/repo/a.ts")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(nodeAt("/repo/a.ts")!.classList.contains("tree-selected")).toBe(true);
    await pointerDrag("/repo/a.ts", "/repo/docs");
    // 浏览器在 mouseup 之后一定会补发一次 click（落点常是行的公共祖先 .sidebar-body）
    await act(async () => {
      container.querySelector(".sidebar-body")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(nodeAt("/repo/a.ts")!.classList.contains("tree-selected")).toBe(true);
  });

  it("位移不到阈值不算拖动（点一下仍然只是选中/打开）", async () => {
    await render({ seq: 0, paths: null });
    await pointerDrag("/repo/a.ts", "/repo/src", { dy: 2 });
    expect(onMove).not.toHaveBeenCalled();
  });

  it("拖进自己的子目录不动作（后端会报「不能复制到自身内部」）", async () => {
    await render({ seq: 0, paths: null });
    await expand("/repo/src");
    await pointerDrag("/repo/src", "/repo/src/x.ts");
    expect(onMove).not.toHaveBeenCalled();
  });

  it("多选区整体拖动（按下已选中项时带上整个选区）", async () => {
    await render({ seq: 0, paths: null });
    await metaClick("/repo/a.ts");
    await metaClick("/repo/src");
    await pointerDrag("/repo/a.ts", "/repo/docs");
    expect(onMove).toHaveBeenCalledWith(["/repo/a.ts", "/repo/src"], "/repo/docs", "move");
  });
});

/** 派发一次真实键盘事件（React 的 onKeyDown 走冒泡，合成事件不会带 isComposing） */
async function press(el: Element, key: string) {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    await Promise.resolve();
  });
  await flush();
}

/** 受控输入框：必须走原型上的 value setter，否则 React 的 value tracker 认为没变、onChange 不触发 */
async function typeInto(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
}

async function clickEl(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
    await Promise.resolve();
  });
  await flush();
}

const headerBtn = (title: string) => container.querySelector(`.sidebar-actions .icon-btn[title="${title}"]`);

/** 右键某一行的上下文菜单（菜单项点击不经过 mousedown，所以不会被 window 关闭器吃掉） */
async function openNodeMenu(path: string) {
  await act(async () => {
    nodeAt(path)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 120, clientY: 40 }));
    await Promise.resolve();
  });
  await flush();
}

const menuItem = (label: string) =>
  [...container.querySelectorAll('.ctx-menu [role="menuitem"]')].find((el) => el.textContent?.trim() === label) ?? null;

const rowPaths = () =>
  [...container.querySelectorAll(".sidebar-body [data-path]")].map((el) => el.getAttribute("data-path"));

describe("行内新建/重命名", () => {
  it("标题栏新建文件：项目根出现行内输入框，回车交给 onCreate", async () => {
    serve({ [PROJECT]: [file("/repo/a.ts")] });
    await render({ seq: 0, paths: null });
    await clickEl(headerBtn("新建文件"));
    const input = container.querySelector<HTMLInputElement>(".tree-creating .tree-rename-input");
    expect(input).not.toBeNull();
    await typeInto(input!, "b.ts");
    await press(input!, "Enter");
    expect(onCreate).toHaveBeenCalledWith(PROJECT, "b.ts", "file");
    // 回车之后输入框卸载会补一次 blur，不能因此又建一个同名文件
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it("行内新建按 Esc 取消，不调用 onCreate", async () => {
    serve({ [PROJECT]: [file("/repo/a.ts")] });
    await render({ seq: 0, paths: null });
    await clickEl(headerBtn("新建文件夹"));
    const input = container.querySelector<HTMLInputElement>(".tree-rename-input")!;
    await typeInto(input, "docs");
    await press(input, "Escape");
    expect(onCreate).not.toHaveBeenCalled();
    expect(container.querySelector(".tree-rename-input")).toBeNull();
  });

  it("右键重命名：输入框里只选中主文件名（扩展名不选中）", async () => {
    serve({ [PROJECT]: [file("/repo/a.ts")] });
    await render({ seq: 0, paths: null });
    await openNodeMenu("/repo/a.ts");
    await clickEl(menuItem("重命名"));
    const input = container.querySelector<HTMLInputElement>(".tree-rename-input")!;
    expect(input.value).toBe("a.ts");
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 1]);
    await typeInto(input, "z.ts");
    await press(input, "Enter");
    expect(onRename).toHaveBeenCalledWith(expect.objectContaining({ path: "/repo/a.ts" }), "z.ts");
    expect(onRename).toHaveBeenCalledTimes(1);
  });

  it("名字里带路径分隔符时留在输入框里报错，不提交", async () => {
    serve({ [PROJECT]: [file("/repo/a.ts")] });
    await render({ seq: 0, paths: null });
    await openNodeMenu("/repo/a.ts");
    await clickEl(menuItem("重命名"));
    const input = container.querySelector<HTMLInputElement>(".tree-rename-input")!;
    await typeInto(input, "a/b.ts");
    await press(input, "Enter");
    expect(onRename).not.toHaveBeenCalled();
    expect(container.querySelector(".tree-rename-input")).not.toBeNull();
  });
});

describe("键盘导航", () => {
  const NAV = () => ({
    [PROJECT]: [dir("/repo/src"), dir("/repo/docs"), file("/repo/a.ts")],
    "/repo/src": [file("/repo/src/x.ts")],
    "/repo/docs": [file("/repo/docs/y.md")],
  });

  it("↑↓ 移动焦点，→ 展开，← 收起", async () => {
    serve(NAV());
    await render({ seq: 0, paths: null });
    // 目录在前、组内按名排序：docs 在 src 之前
    (nodeAt("/repo/docs") as HTMLElement).focus();
    await press(nodeAt("/repo/docs")!, "ArrowDown");
    expect(document.activeElement?.getAttribute("data-path")).toBe("/repo/src");

    await press(nodeAt("/repo/src")!, "ArrowRight");
    expect(nodeAt("/repo/src/x.ts")).not.toBeNull();
    await press(nodeAt("/repo/src")!, "ArrowLeft");
    expect(nodeAt("/repo/src/x.ts")).toBeNull();
  });

  it("首字母跳转跳到最后一行之后要绕回开头", async () => {
    serve(NAV());
    await render({ seq: 0, paths: null });
    (nodeAt("/repo/a.ts") as HTMLElement).focus();
    await press(nodeAt("/repo/a.ts")!, "s");
    expect(document.activeElement?.getAttribute("data-path")).toBe("/repo/src");
  });

  it("F2 进入行内重命名", async () => {
    serve(NAV());
    await render({ seq: 0, paths: null });
    (nodeAt("/repo/a.ts") as HTMLElement).focus();
    await press(nodeAt("/repo/a.ts")!, "F2");
    const input = container.querySelector<HTMLInputElement>(".tree-rename-input")!;
    expect(input.value).toBe("a.ts");
  });
});

describe("树内过滤", () => {
  it("按名字搜出深层文件，点击后跳回树中位置并关闭过滤条", async () => {
    serve({ [PROJECT]: [dir("/repo/src")], "/repo/src": [file("/repo/src/x.ts")] });
    vi.mocked(searchFiles).mockResolvedValue([file("/repo/src/x.ts")]);
    await render({ seq: 0, paths: null });
    await clickEl(headerBtn("按名称过滤"));
    const input = container.querySelector<HTMLInputElement>(".tree-filter-input")!;
    await typeInto(input, "x");
    // 输入防抖 200ms
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 260));
    });
    expect(searchFiles).toHaveBeenCalledWith(PROJECT, "x", 200, expect.objectContaining({ scope: "tree-filter" }));
    const results = [...container.querySelectorAll(".tree-filter-result")];
    expect(results).toHaveLength(1);
    expect(results[0].textContent).toContain("x.ts");
    expect(results[0].textContent).toContain("src");

    await clickEl(results[0]);
    expect(container.querySelector(".tree-filter")).toBeNull();
    expect(nodeAt("/repo/src/x.ts")?.classList.contains("tree-selected")).toBe(true);
  });
});

describe("右键菜单：复制路径 / 移动到", () => {
  it("复制路径与复制相对路径", async () => {
    serve({ [PROJECT]: [file("/repo/a.ts")] });
    await render({ seq: 0, paths: null });
    await openNodeMenu("/repo/a.ts");
    await clickEl(menuItem("复制路径"));
    expect(writeText).toHaveBeenCalledWith("/repo/a.ts");

    await openNodeMenu("/repo/a.ts");
    await clickEl(menuItem("复制相对路径"));
    expect(writeText).toHaveBeenLastCalledWith("a.ts");
  });

  it("「移动到…」把节点交给 App 去选目标目录", async () => {
    serve({ [PROJECT]: [file("/repo/a.ts")] });
    await render({ seq: 0, paths: null });
    await openNodeMenu("/repo/a.ts");
    await clickEl(menuItem("移动到…"));
    expect(onMoveToMock).toHaveBeenCalledWith(["/repo/a.ts"], "move");
  });
});

describe("排序与隐藏文件", () => {
  it("按修改时间排序（新的在前），目录仍在最前", async () => {
    const older = { ...file("/repo/old.ts"), mtime: 100 };
    const newer = { ...file("/repo/new.ts"), mtime: 300 };
    const middle = { ...file("/repo/mid.ts"), mtime: 200 };
    serve({ [PROJECT]: [older, dir("/repo/src"), newer, middle] });
    await render({ seq: 0, paths: null }, null, { sortKey: "modified" });
    expect(rowPaths()).toEqual(["/repo/src", "/repo/new.ts", "/repo/mid.ts", "/repo/old.ts"]);
  });

  it("隐藏文件默认不显示", async () => {
    serve({ [PROJECT]: [file("/repo/.env"), file("/repo/a.ts")] });
    await render({ seq: 0, paths: null });
    expect(nodeAt("/repo/.env")).toBeNull();
    expect(nodeAt("/repo/a.ts")).not.toBeNull();
  });

  it("打开「显示隐藏文件」后点开头的文件出现", async () => {
    serve({ [PROJECT]: [file("/repo/.env"), file("/repo/a.ts")] });
    await render({ seq: 0, paths: null }, null, { showHidden: true });
    expect(nodeAt("/repo/.env")).not.toBeNull();
  });

  it("标题栏「更多」菜单切换排序与隐藏文件", async () => {
    serve({ [PROJECT]: [file("/repo/a.ts")] });
    await render({ seq: 0, paths: null });
    await clickEl(headerBtn("更多操作"));
    const radio = [...container.querySelectorAll('.ctx-menu [role="menuitemradio"]')].find(
      (el) => el.textContent?.trim() === "修改时间",
    );
    await clickEl(radio ?? null);
    expect(onTreeSettings).toHaveBeenCalledWith({ sortKey: "modified" });

    await clickEl(headerBtn("更多操作"));
    const check = [...container.querySelectorAll('.ctx-menu [role="menuitemcheckbox"]')].find(
      (el) => el.textContent?.trim() === "显示隐藏文件",
    );
    await clickEl(check ?? null);
    expect(onTreeSettings).toHaveBeenCalledWith({ showHidden: true });
  });
});

describe("展开状态记忆", () => {
  it("重新挂载后仍保持上次展开的目录", async () => {
    serve({ [PROJECT]: [dir("/repo/src")], "/repo/src": [file("/repo/src/x.ts")] });
    await render({ seq: 0, paths: null });
    await expand("/repo/src");
    expect(nodeAt("/repo/src/x.ts")).not.toBeNull();

    // 模拟重启：整棵树卸载重挂（localStorage 保留）
    await act(async () => {
      root.unmount();
    });
    container.innerHTML = "";
    root = createRoot(container);
    await render({ seq: 0, paths: null });
    expect(listDirs).toHaveBeenCalledWith(["/repo/src"]);
    expect(nodeAt("/repo/src/x.ts")).not.toBeNull();
  });
});

describe("项目外文件分组", () => {
  // 稳定引用：FileTree 是 memo，字面量每次渲染都换身份会让 useMemo 里的计算全部作废
  const EXTERNAL_FILES = [{ name: "demo.md", path: "/tmp/demo.md" }];

  it("标题不带数量，右侧 × 一键全关", async () => {
    serve({ [PROJECT]: [file("/repo/a.ts")] });
    await render({ seq: 0, paths: null }, null, { externalFiles: EXTERNAL_FILES });

    // 数量已经从标题上拿掉（之前是「外部文件（1）」，读起来像待办计数）
    expect(container.querySelector(".tree-external-title")?.textContent?.trim()).toBe("项目外文件");

    const closeAll = container.querySelector(".tree-external-close-all");
    expect(closeAll).not.toBeNull();
    await clickEl(closeAll);
    expect(onCloseAllExternal).toHaveBeenCalledTimes(1);
  });
});

// 切项目时 App 用 key={selected.id} 重建 FileTree，而 pasteSignal/selectAllSignal 这类
// 「一次性命令号」的 state 留在 App 里：旧实现只判 >0，重建时会把上一条命令再跑一遍。
// 粘贴会拿系统剪贴板里残留的文件真的再复制一份，用户看到的就是
// 「删掉的文件切个项目又回来了，而且每切一次多一个『xxx 2.md』」。
describe("一次性命令号在重建后不重放", () => {
  const SOURCE = "/tmp/from-wechat.md";

  beforeEach(() => {
    vi.mocked(clipboardGetFiles).mockResolvedValue(null); // 走系统剪贴板分支
    vi.mocked(clipboardFilePaths).mockResolvedValue([SOURCE]);
    vi.mocked(pathType).mockResolvedValue("dir");
    vi.mocked(copyInto).mockResolvedValue([`${PROJECT}/from-wechat 2.md`]);
    // 整树刷新在测试里也会被触发（refresh 传的是新对象），批量接口必须有实现，
    // 否则 applyDirListings 收到 undefined 直接抛错——那是测试缺桩，不是产品行为
    vi.mocked(listDirs).mockImplementation(async (paths: string[]) =>
      paths.map((path) => ({ path, nodes: path === PROJECT ? [file("/repo/a.md")] : [] })),
    );
  });

  it("以非零 pasteSignal 挂载（= 切项目）时不重放上一次 ⌘V", async () => {
    serve({ [PROJECT]: [file("/repo/a.md")] });
    await render({ seq: 0, paths: null }, null, { pasteSignal: 1 });
    expect(copyInto).not.toHaveBeenCalled();
  });

  it("挂载之后新的 ⌘V 仍然粘贴一次，落点是项目根", async () => {
    serve({ [PROJECT]: [file("/repo/a.md")] });
    await render({ seq: 0, paths: null }, null, { pasteSignal: 0 });
    expect(copyInto).not.toHaveBeenCalled();

    await render({ seq: 0, paths: null }, null, { pasteSignal: 1 });
    expect(copyInto).toHaveBeenCalledTimes(1);
    expect(vi.mocked(copyInto).mock.calls[0][0]).toBe(PROJECT);
  });
});


describe("剪切粘贴与拖动共用移动处理", () => {
  const paths = ["/outside/a", "/outside/b"];
  beforeEach(() => {
    serve({ [PROJECT]: [] });
    vi.mocked(clipboardGetFiles).mockResolvedValue({ paths, cut: true });
    vi.mocked(pathType).mockResolvedValue("dir");
  });

  it("只移除真正移动成功的源，失败部分可继续粘贴", async () => {
    onMove.mockResolvedValueOnce([paths[1]]);
    await render({ seq: 0, paths: null });
    await render({ seq: 0, paths: null }, null, { pasteSignal: 1 });
    expect(onMove).toHaveBeenCalledWith(paths, PROJECT, "move");
    expect(clipboardSetFiles).toHaveBeenCalledWith([paths[0]], true);
  });

  it("移动被拦截时不消费剪贴板", async () => {
    onMove.mockResolvedValueOnce([]);
    await render({ seq: 0, paths: null });
    await render({ seq: 0, paths: null }, null, { pasteSignal: 1 });
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(clipboardSetFiles).not.toHaveBeenCalled();
  });

  it("等待期间复制了其他文件时保留新剪贴板", async () => {
    onMove.mockImplementationOnce(async () => {
      vi.mocked(clipboardGetFiles).mockResolvedValue({ paths: ["/new"], cut: false });
      return paths;
    });
    await render({ seq: 0, paths: null });
    await render({ seq: 0, paths: null }, null, { pasteSignal: 1 });
    expect(clipboardSetFiles).not.toHaveBeenCalled();
  });
});
