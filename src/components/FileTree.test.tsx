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

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** 渲染并触发一次外部刷新信号（refresh.seq 变化才会被 FileTree 采纳） */
async function render(refresh: { seq: number; paths: string[] | null }) {
  await act(async () => {
    root.render(
      <LangProvider lang="zh">
        <FileTree
          projectPath={PROJECT}
          refresh={refresh}
          pasteSignal={0}
          selectAllSignal={0}
          highlightPath={null}
          revealRequest={null}
          externalFiles={[]}
          onCloseExternal={() => {}}
          onOpenFile={() => {}}
          onRefresh={() => {}}
          onNewFile={() => {}}
          onNewDir={() => {}}
          onRename={() => {}}
          onDelete={() => {}}
          onReveal={() => {}}
          onOpenTerminal={() => {}}
          onError={() => {}}
          onToast={() => {}}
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
