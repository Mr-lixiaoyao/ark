// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { open } from "@tauri-apps/plugin-dialog";
import App from "./App";
import * as api from "./api";
import { RemoteFilesPane } from "./components/RemoteFilesPane";
import type { EditorArea } from "./components/EditorArea";
import type { FileTree } from "./components/FileTree";
import type { GitPanel } from "./components/GitPanel";

type IndexedModel = { getValue: () => string; setValue: (text: string) => void; isAttachedToEditor: () => boolean };
const { listeners, editor, models, panels } = vi.hoisted(() => ({
  panels: {} as { tree: ComponentProps<typeof FileTree>; git: ComponentProps<typeof GitPanel> },
  models: new Map<string, IndexedModel>(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  editor: { current: null as Parameters<typeof EditorArea>[0] | null },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    label: "main",
    listen: async (key: string, fn: (event: { payload: unknown }) => void) => {
      listeners.set(key, fn);
      return () => listeners.delete(key);
    },
    onFocusChanged: async () => () => {},
  }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (fn: (event: { payload: unknown }) => void) => {
      listeners.set("drag", fn);
      return () => listeners.delete("drag");
    },
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (key: string, fn: (event: { payload: unknown }) => void) => {
    listeners.set(key, fn);
    return () => listeners.delete(key);
  },
}));
vi.mock("./tsProject", () => ({ indexProject: vi.fn() }));
vi.mock("./api", () => ({
  addProject: vi.fn(), listProjects: vi.fn(), getSetting: vi.fn(async () => null), secretGet: async () => null,
  sshHostsList: vi.fn(async () => ({ hosts: [], groups: [] })), sftpUpload: vi.fn(), hotExitLoad: vi.fn(async () => []), hotExitSave: vi.fn(), uiReady: vi.fn(), logAdd: vi.fn(),
  setAppIcon: async () => {}, touchProject: vi.fn(), watchProject: vi.fn(), setSetting: async () => {},
  pathType: vi.fn(async () => "file"), allowAssetFile: vi.fn(), discoverRepos: vi.fn(), getGitInfo: vi.fn(),
  fileStamp: async () => ({ exists: true, stamp: "1" }),
  readFile: vi.fn(async () => ({ content: "disk", stamp: "1", binary: false })),
  renamePath: vi.fn(), moveInto: vi.fn(), deletePath: vi.fn(), gitStatus: vi.fn(),
  gitFileAtHead: vi.fn(async () => "HEAD"), gitFileAtRev: vi.fn(async () => ({ kind: "text", text: "rev" })),
  sftpReadText: async () => ({ content: "remote", stamp: "1" }), sftpHold: async () => {}, sftpRelease: async () => {},
  checkRemotesNow: vi.fn(),
}));
vi.mock("./components/GitPanel", () => ({
  GitPanel: (props: ComponentProps<typeof GitPanel>) => {
    panels.git = props;
    return <output>{props.project?.path}</output>;
  },
}));
vi.mock("./components/CommandPalette", () => ({
  CommandPalette: ({ commands }: { commands: { id: string; run: () => void }[] }) =>
    <button data-check onClick={commands.find((c) => c.id === "check-remotes")?.run} />,
}));
vi.mock("./components/ProjectOverview", () => ({ ProjectOverview: () => null }));
vi.mock("./components/FileTree", () => ({ FileTree: (props: ComponentProps<typeof FileTree>) => { panels.tree = props; return null; } }));
vi.mock("./components/RemoteFilesPane", () => ({
  RemoteFilesPane: vi.fn(({ transferPane }: ComponentProps<typeof RemoteFilesPane>) => <div data-remote>{transferPane}</div>),
}));
vi.mock("./monaco-setup", () => ({}));
vi.mock("./editor-links", () => ({ configureEditorLinks: vi.fn() }));
vi.mock("./lsp-client", () => ({ registerLspClient: () => () => {} }));
vi.mock("./components/BinaryPreview", () => ({ previewKind: () => null }));
vi.mock("./components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("monaco-editor", () => ({ Uri: { file: (path: string) => path, from: () => "remote" } }));
vi.mock("@monaco-editor/react", async () => {
  const { useState } = await import("react");
  const monaco = { editor: { getModel: (path: string) => models.get(path) }, Uri: { file: (p: string) => p } };
  return {
    DiffEditor: () => <div data-diff />,
    default: ({ path, defaultValue, beforeMount }: {
      path: string; defaultValue: string; beforeMount: (api: typeof monaco) => void;
    }) => {
      const [initial] = useState(() => {
        beforeMount(monaco);
        return models.get(path)?.getValue() ?? defaultValue;
      });
      return <textarea data-editor={path} defaultValue={initial} />;
    },
  };
});
vi.mock("./components/EditorArea", async (importOriginal) => {
  const { EditorArea: RealEditor } = await importOriginal<typeof import("./components/EditorArea")>();
  return {
    EditorArea: (props: Parameters<typeof EditorArea>[0]) => {
      editor.current = props;
      return <RealEditor {...props} />;
    },
  };
});

const projects = ["A", "B"].map((name, id) => ({
  name, id: id + 1, path: "/" + name, exists: true, added_at: "", last_opened: null,
  is_git: true, branch: "main", dirty_count: 0,
}));
let root: Root;
const render = async () => {
  await act(async () => root.render(<App />));
  await act(async () => vi.dynamicImportSettled());
};
const click = (selector: string) => act(async () => document.querySelector<HTMLElement>(selector)!.click());
const enter = (name: string) => act(async () => {
  document.querySelector('[title^="/' + name + '"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
});

beforeEach(async () => {
  await import("./components/EditorArea");
  editor.current = null;
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  localStorage.clear();
  vi.mocked(api.listProjects).mockResolvedValue(projects);
  vi.mocked(api.discoverRepos).mockImplementation(async (path) => [{ root: path, name: path.slice(1) }]);
  vi.mocked(api.getSetting).mockResolvedValue(null);
  vi.mocked(api.getGitInfo).mockResolvedValue({ branch: "main", is_git: true, dirty_count: 0 });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  listeners.clear();
  models.clear();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("旧仓库发现迟到时，Git 操作仍绑定当前项目", async () => {
  let release!: () => void;
  vi.mocked(api.discoverRepos).mockImplementationOnce(() => new Promise((resolve) => {
    release = () => resolve([{ root: "/A", name: "A" }]);
  }));
  await render();
  await enter("A");
  await click('[data-view="projects"]');
  await enter("B");
  await act(async () => release());
  expect(document.querySelector("output")?.textContent).toBe("/B");
});

it("冷启动文件不会被恢复现场覆盖，切换总览保留编辑器，关闭才清除缓冲", async () => {
  let release!: () => void;
  vi.mocked(api.listProjects).mockImplementationOnce(() => new Promise((resolve) => {
    release = () => resolve(projects);
  }));
  localStorage.setItem("ark.workspace.v1", JSON.stringify({ projectPath: "/A", view: "explorer", filePaths: ["/A/old"] }));
  vi.mocked(api.uiReady).mockImplementationOnce(async () => {
    listeners.get("open://paths")!({ payload: ["/A/new"] });
  });
  await render();
  await act(async () => release());
  await act(async () => vi.dynamicImportSettled());
  const field = () => document.querySelector<HTMLTextAreaElement>('[data-editor="/A/new"]')!;
  expect(editor.current?.tabs.map((t) => t.path)).toEqual(["/A/old", "/A/new"]);
  const before = field();
  before.value = "unsaved";
  editor.current!.liveContents!.set("/A/new", "unsaved");
  await act(async () => editor.current!.onDirty("/A/new", true));
  await click('[data-view="projects"]');
  expect(field().closest(".editor-wrap")?.hasAttribute("hidden")).toBe(true);
  await click('[data-view="explorer"]');
  expect(field()).toBe(before);
  expect(field().value).toBe("unsaved");
  await act(async () => editor.current!.onDirty("/A/new", false));
  await act(async () => editor.current!.onCloseTab("/A/new"));
  expect(editor.current!.liveContents!.has("/A/new")).toBe(false);
});

it("远程检查只统计落后项目，没有检查结果时不报已同步", async () => {
  await render();
  const synced = { project_id: 1, name: "A", branch: "main", behind: 0 };
  vi.mocked(api.checkRemotesNow).mockResolvedValueOnce([synced, { ...synced, project_id: 2, name: "B", behind: 2 }])
    .mockResolvedValueOnce([synced]).mockResolvedValueOnce([]);
  await click("[data-check]");
  expect(document.body.textContent).toContain("1 个项目有远程更新（B ↓2）");
  await click("[data-check]");
  expect(document.body.textContent).toContain("已检查 1 个项目，均无远程更新");
  await click("[data-check]");
  expect(document.body.textContent).toContain("未取得远程检查结果");
});

it("窗口变窄时右栏让位，折叠左栏释放空间后恢复", async () => {
  vi.stubGlobal("innerWidth", 1100);
  vi.mocked(api.getSetting).mockImplementation(async (key) => key === "sidebar_width" ? "400" : null);
  await render();
  await click(".tb-side.right button:last-child");
  expect(document.querySelector("[data-remote]")).toBeTruthy();
  const resize = async (width: number) => {
    vi.stubGlobal("innerWidth", width);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await new Promise(requestAnimationFrame);
    });
  };
  vi.mocked(RemoteFilesPane).mockClear();
  await resize(1080);
  expect(RemoteFilesPane).not.toHaveBeenCalled();
  await resize(940);
  expect(document.querySelector("[data-remote]")).toBeNull();
  await click(".tb-side.right button:first-child");
  expect(document.querySelector("[data-remote]")).toBeTruthy();
});

it("旧索引不能盖住退出草稿，且只确认实际恢复的草稿", async () => {
  const path = "/A/a.ts";
  const draft = { path, name: "a.ts", content: "unsaved", disk_stamp: "1" };
  vi.mocked(api.hotExitLoad).mockResolvedValueOnce([draft, { ...draft, path: "/B/b.ts" }]);
  localStorage.setItem("ark.workspace.v1", JSON.stringify({ projectPath: "/A", view: "explorer", filePaths: [path] }));
  let text = "old index";
  models.set(path, { getValue: () => text, setValue: (v) => { text = v; }, isAttachedToEditor: () => false });
  await render();
  expect(document.querySelector<HTMLTextAreaElement>("[data-editor]")?.value).toBe("unsaved");
  expect(api.hotExitSave).toHaveBeenCalledWith([], [draft]);
});

const file = (name = "foo"): api.TreeNode => ({ name, path: "/A/" + name, kind: "file" });
const diffId = "/A/foo@@diff";
const tabs = () => editor.current!.tabs;
async function startExplorer() {
  await render();
  await enter("A");
}

const cleanStatus: api.GitStatus = {
  is_git: true, branch: "main", upstream: null, upstream_configured: false,
  ahead: 0, behind: 0, conflicts: 0, files: [],
};
const changedStatus = {
  ...cleanStatus, files: [{ path: "foo", kind: "modified", staged: false, worktree: true }],
};

it("短时间内多次写入只触发一次 Git 刷新，徽标和树使用面板返回的新状态", async () => {
  await startExplorer();
  const notify = (path: string) => listeners.get("fs://changed")!({ payload: [path] });
  await act(async () => panels.git.onStatusLoaded!("/A", cleanStatus));
  const signal = panels.git.worktreeSignal!;
  vi.mocked(api.getGitInfo).mockClear();
  vi.useFakeTimers();
  try {
    await act(async () => {
      notify("/A/foo");
      notify("/A/bar");
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(panels.tree.refresh.paths).toEqual(["/A/foo", "/A/bar"]);
    expect(panels.git.worktreeSignal).toBe(signal);
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(panels.git.worktreeSignal).toBe(signal + 1);
    await act(async () => panels.git.onStatusLoaded!("/A", changedStatus));
    expect(panels.git.project?.dirty_count).toBe(1);
    expect(panels.tree.refresh.paths).toEqual(["/A/foo"]);
    expect(api.getGitInfo).not.toHaveBeenCalled();
    await act(async () => panels.git.onStatusLoaded!("/A", cleanStatus));
    expect(panels.git.project?.dirty_count).toBe(0);
    expect(panels.tree.refresh.paths).toEqual(["/A/foo"]);
  } finally {
    vi.useRealTimers();
  }
});

it("折叠侧栏时文件变化仍能更新仓库状态，重新展开不会丢掉结果", async () => {
  await startExplorer();
  await click('[data-view="explorer"]');
  expect(document.querySelector("output")).toBeNull();
  vi.mocked(api.gitStatus).mockResolvedValueOnce(changedStatus);
  vi.useFakeTimers();
  try {
    await act(async () => {
      listeners.get("fs://changed")!({ payload: ["/A/foo"] });
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(api.gitStatus).toHaveBeenCalledWith("/A", true);
  } finally {
    vi.useRealTimers();
  }
  await click(".tb-side.right button:first-child");
  expect(panels.git.project?.dirty_count).toBe(1);
});

it("文件监听溢出时即使没有挂载文件树也刷新 Git 面板", async () => {
  await startExplorer();
  await click('[data-view="git"]');
  const signal = panels.git.worktreeSignal!;
  await act(async () => listeners.get("fs://overflow")!({ payload: null }));
  expect(panels.git.worktreeSignal).toBe(signal + 1);
});

it("仓库子目录作为项目时，不把仓库相对路径重复拼到子目录下", async () => {
  vi.mocked(api.discoverRepos).mockResolvedValue([]);
  await startExplorer();
  await act(async () => panels.git.onStatusLoaded!("/A", cleanStatus));
  const seq = panels.tree.refresh.seq;
  await act(async () => panels.git.onStatusLoaded!("/A", {
    ...changedStatus, files: [{ ...changedStatus.files[0], path: "A/foo" }],
  }));
  expect(panels.tree.refresh).toEqual({ seq: seq + 1, paths: null, force: false });
});

it("未保存的工作区 diff 阻止文件改名和父目录移动", async () => {
  await startExplorer();
  await act(async () => panels.git.onOpenDiff("foo", "modified"));
  await act(async () => editor.current!.onDiffDirtyChange(diffId, true));
  await act(async () => { await expect(panels.tree.onRename(file(), "bar")).rejects.toThrow(); });
  await act(async () => { expect(await panels.tree.onMove(["/A"], "/B", "move")).toEqual([]); });
  expect(api.renamePath).not.toHaveBeenCalled();
  expect(api.moveInto).not.toHaveBeenCalled();
  expect(tabs()[0]).toMatchObject({ tabId: diffId, dirty: true });
});

it("历史与工作区 diff 各自打开，已删除文件用空工作区侧", async () => {
  await startExplorer();
  await act(async () => panels.git.onOpenCommitFile("foo", "123abcd"));
  vi.mocked(api.readFile).mockResolvedValue({ content: "", stamp: "", binary: false });
  try {
    await act(async () => panels.git.onOpenDiff("foo", "deleted"));
    expect(editor.current!.activeTabId).toBe(diffId);
    expect(api.readFile).toHaveBeenCalledWith("/A/foo", true);
    expect(tabs().map((t) => t.tabId)).toEqual(["/A/foo@@cdiff@@123abcd", diffId]);
    expect(tabs()[1]).toMatchObject({ worktree: "" });
  } finally {
    vi.mocked(api.readFile).mockReset();
  }
});

it("删除部分失败仅关闭成功项，删除等待期间出现的编辑仍保留", async () => {
  await startExplorer();
  for (const name of ["ok", "fail", "editing"]) {
    await act(async () => panels.tree.onOpenFile(file(name)));
  }
  let release!: () => void;
  vi.mocked(api.deletePath).mockResolvedValueOnce("/trash/ok").mockRejectedValueOnce("failed")
    .mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve("/trash/editing"); }));
  await act(async () => { panels.tree.onDelete([file("ok"), file("fail"), file("editing")]); });
  await act(async () => editor.current!.onDirty("/A/editing", true));
  await act(async () => release());
  expect(tabs().map((t) => t.tabId)).toEqual(["/A/fail", "/A/editing"]);
});

it("本地改名不会移动或关闭同路径远程标签", async () => {
  await startExplorer();
  await click(".tb-side.right button:last-child");
  const calls = vi.mocked(RemoteFilesPane).mock.calls;
  const props = calls[calls.length - 1][0];
  const host = { id: 9, label: "host", target: "test", port: null, identity_file: null, group_name: null,
    last_used: null, sort_order: 0, created_at: "" };
  await act(async () => props.onOpenRemote(host, "/A/foo"));
  const prev = tabs()[0].tabId;
  await act(async () => editor.current!.onDirty(prev, true));
  await act(async () => panels.tree.onRename(file(), "bar"));
  vi.mocked(api.deletePath).mockResolvedValueOnce("/trash/foo");
  await act(async () => panels.tree.onDelete([file()]));
  expect(api.deletePath).toHaveBeenCalledWith("/A/foo");
  expect(tabs()[0]).toMatchObject({ tabId: prev, path: "/A/foo", dirty: true });
});

it.each(["success", "failure"])("第一次读取迟到时保护重开的脏标签 %s", async (result) => {
  await startExplorer();
  let finish!: () => void;
  vi.mocked(api.readFile).mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => result === "failure" ? reject("failed") : resolve({ content: "stale", binary: false, stamp: "0" });
  }));
  await act(async () => { panels.tree.onOpenFile(file()); });
  await act(async () => editor.current!.onCloseTab("/A/foo"));
  await act(async () => panels.tree.onOpenFile(file()));
  await act(async () => editor.current!.onDirty("/A/foo", true));
  await act(async () => finish());
  expect(tabs()[0]).toMatchObject({ tabId: "/A/foo", dirty: true, content: "disk" });
  expect(editor.current!.activeTabId).toBe("/A/foo");
});

it("搬运期间继续编辑，成功项带着实时缓冲重建，失败项保持原路径", async () => {
  await startExplorer();
  await act(async () => panels.tree.onOpenFile(file("fail")));
  await act(async () => panels.tree.onOpenFile(file()));
  let release!: () => void;
  vi.mocked(api.moveInto).mockImplementationOnce(() => new Promise((resolve) => {
    release = () => resolve([
      { from: "/A/fail", to: null, error: "denied" },
      { from: "/A/foo", to: "/A/sub/foo", error: null },
    ]);
  }));
  let pending!: Promise<string[]>;
  await act(async () => { pending = panels.tree.onMove(["/A/fail", "/A/foo"], "/A/sub", "move"); });
  await act(async () => {
    editor.current!.liveContents!.set("/A/foo", "new text");
    editor.current!.onDirty("/A/foo", true);
  });
  await act(async () => { release(); await pending; });
  expect(tabs().map((t) => t.tabId)).toEqual(["/A/fail", "/A/sub/foo"]);
  expect(document.querySelector<HTMLTextAreaElement>('[data-editor="/A/sub/foo"]')?.value).toBe("new text");
  expect(tabs()[1].dirty).toBe(true);
});

it("跨窗口剪切粘贴，原窗口同步标签路径，发起窗口不重复处理事件", async () => {
  await startExplorer();
  await act(async () => panels.tree.onOpenFile(file()));
  const pairs = [{ from: "/A/foo", to: "/B/foo" }];
  const moved = (origin: string) => listeners.get("fs://moved")!({ payload: { origin, pairs } });
  await act(async () => moved("main"));
  expect(tabs()[0].path).toBe("/A/foo");
  await act(async () => moved("other"));
  expect(tabs()[0].path).toBe("/B/foo");
});

const dropHost: api.SshHost = {
  id: 17, label: "test", target: "test", port: null, identity_file: null,
  group_name: null, last_used: null, sort_order: 0, created_at: "",
};
const original = "/微信/文件 (2).zip";

it("传输跟随当前主机，同名主机后台完成时不刷新当前目录，清除记录也互不影响", async () => {
  const other = { ...dropHost, id: 18, target: "other" };
  vi.stubGlobal("innerWidth", 1512);
  vi.mocked(api.sshHostsList).mockResolvedValueOnce({ hosts: [dropHost, other], groups: [] });
  await render();
  await click(".tb-side.right button:last-child");
  const pane = () => vi.mocked(RemoteFilesPane).mock.lastCall![0];
  const upload = async (host: api.SshHost, name: string) => {
    vi.mocked(open).mockResolvedValueOnce(`/tmp/${name}`);
    vi.mocked(api.sftpUpload).mockResolvedValueOnce("started");
    await act(async () => pane().onUpload(host, "/site"));
    expect(pane().host?.id).toBe(host.id);
    pane().onRootPathChange!(host.id, "/site");
  };
  const finish = (transferId: number) => act(async () => listeners.get("sftp://done")!({ payload: { transferId, ok: true } }));
  const names = () => [...document.querySelectorAll(".transfer-name")].map((node) => node.textContent);
  await upload(dropHost, "first.zip");
  await upload(other, "second.zip");
  expect(names()).toEqual(["second.zip"]);
  expect(document.querySelector(".transfer-pane")!.textContent).not.toContain(other.label);
  const before = pane().refreshSignal;
  await finish(1);
  expect(pane().refreshSignal).toBe(before);
  expect(document.querySelector(".transfer-clear")).toBeNull();
  await finish(2);
  expect(pane().refreshSignal).toBe(before + 1);
  await click(".transfer-clear");
  expect(names()).toEqual([]);
  await upload(dropHost, "third.zip");
  expect(names()).toEqual(["first.zip", "third.zip"]);
  expect(document.querySelector(".done .transfer-name")?.textContent).toBe("first.zip");
  await click(".transfer-clear");
  expect(names()).toEqual(["third.zip"]);
});

async function dropOnRemote(paths: string[]) {
  vi.stubGlobal("innerWidth", 1512);
  vi.stubGlobal("devicePixelRatio", 2);
  vi.mocked(api.sshHostsList).mockResolvedValueOnce({ hosts: [dropHost], groups: [] });
  await render();
  await click(".tb-side.right button:last-child");
  const pane = vi.mocked(RemoteFilesPane).mock.lastCall![0];
  pane.onRootPathChange!(dropHost.id, "/site");
  document.body.dataset.platform = "macos";
  const target = document.querySelector("[data-remote]")!;
  target.classList.add("remote-sidebar");
  document.elementFromPoint = vi.fn((x, y) => x === 1330 && y === 300 ? target : null);
  try {
    await act(async () => listeners.get("drag")!({ payload: { type: "drop", paths, position: { x: 1330, y: 300 } } }));
  } finally {
    Reflect.deleteProperty(document, "elementFromPoint");
    delete document.body.dataset.platform;
  }
  expect(api.allowAssetFile).not.toHaveBeenCalled();
}

it("Retina 上拖到远程栏时只为被拒的原文件补授权，不重传同批可读文件", async () => {
  vi.mocked(api.sftpUpload).mockResolvedValueOnce("started").mockResolvedValueOnce("permissionDenied")
    .mockResolvedValueOnce("started");
  vi.mocked(open).mockResolvedValueOnce(original);
  await dropOnRemote(["/a.txt", original]);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: original, multiple: false }));
  expect(vi.mocked(api.sftpUpload).mock.calls).toEqual([
    [1, 17, "/a.txt", "/site/a.txt", true],
    [2, 17, original, "/site/文件 (2).zip", true],
    [3, 17, original, "/site/文件 (2).zip", false],
  ]);
});

it.each([null, "/其他/文件 (2).zip"])("取消或误选同名文件时不重试上传（%s）", async (picked) => {
  vi.mocked(api.sftpUpload).mockResolvedValueOnce("permissionDenied");
  vi.mocked(open).mockResolvedValueOnce(picked);
  await dropOnRemote([original]);
  expect(open).toHaveBeenCalledTimes(1);
  expect(api.sftpUpload).toHaveBeenCalledTimes(1);
  const pane = vi.mocked(RemoteFilesPane).mock.lastCall![0];
  expect((pane.transferPane as React.ReactElement<{ items: unknown[] }>).props.items).toEqual([]);
});

it("选择原文件后仍无权限会提示另存，不循环打开对话框", async () => {
  vi.mocked(api.sftpUpload).mockResolvedValueOnce("permissionDenied").mockResolvedValueOnce("permissionDenied");
  vi.mocked(open).mockResolvedValueOnce(original);
  await dropOnRemote([original]);
  expect(open).toHaveBeenCalledTimes(1);
  expect(api.sftpUpload).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("另存到下载文件夹");
});

it("外部文件拖到编辑器按原路径打开，拖入目录不注册项目，其他位置不上传", async () => {
  await startExplorer();
  const path = "/外部/资料.txt";
  vi.mocked(api.readFile).mockResolvedValueOnce({ content: "text", stamp: "1", binary: false });
  const drop = async (selector: string, file: string) => {
    const element = document.querySelector(selector)!;
    expect(element).not.toBeNull();
    document.elementFromPoint = () => element;
    try {
      await act(async () => listeners.get("drag")!({ payload: { type: "drop", paths: [file], position: { x: 500, y: 120 } } }));
    } finally {
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  };
  await drop(".main-area", path);
  expect(tabs().map(tab => tab.path)).toContain(path);
  expect(panels.tree.externalFiles).toEqual([{ name: "资料.txt", path }]);
  vi.mocked(api.pathType).mockResolvedValueOnce("dir");
  await drop(".main-area", "/外部/目录");
  await drop(".rail", "/other.txt");
  expect(api.addProject).not.toHaveBeenCalled();
  expect(api.sftpUpload).not.toHaveBeenCalled();
  expect(api.pathType).not.toHaveBeenCalledWith("/other.txt");
});

it("拖入可读文件夹无需打开授权框，拒绝后只补选原目录", async () => {
  vi.mocked(api.sftpUpload).mockResolvedValueOnce("started").mockResolvedValueOnce("directoryDenied")
    .mockResolvedValueOnce("started");
  vi.mocked(open).mockResolvedValueOnce("/资料/目录");
  await dropOnRemote(["/data/assets", "/资料/目录"]);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: "/资料/目录", directory: true }));
  expect(vi.mocked(api.sftpUpload).mock.calls).toEqual([
    [1, 17, "/data/assets", "/site/assets", true],
    [2, 17, "/资料/目录", "/site/目录", true],
    [3, 17, "/资料/目录", "/site/目录", false],
  ]);
});
