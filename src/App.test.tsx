// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "./App";
import * as api from "./api";
import { RemoteFilesPane } from "./components/RemoteFilesPane";
import type { EditorArea } from "./components/EditorArea";

type IndexedModel = { getValue: () => string; setValue: (text: string) => void; isAttachedToEditor: () => boolean };
const { listeners, editor, models } = vi.hoisted(() => ({
  models: new Map<string, IndexedModel>(),
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
  editor: { current: null as Parameters<typeof EditorArea>[0] | null },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    listen: async (key: string, fn: (event: { payload: unknown }) => void) => {
      listeners.set(key, fn);
      return () => listeners.delete(key);
    },
    onFocusChanged: async () => () => {},
  }),
}));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("./tsProject", () => ({ indexProject: vi.fn() }));
vi.mock("./api", () => ({
  addProject: vi.fn(), listProjects: vi.fn(), getSetting: vi.fn(async () => null), secretGet: async () => null,
  sshHostsList: async () => ({ hosts: [], groups: [] }), hotExitLoad: vi.fn(async () => []), hotExitSave: vi.fn(), uiReady: vi.fn(), logAdd: vi.fn(),
  setAppIcon: async () => {}, touchProject: vi.fn(), watchProject: vi.fn(), setSetting: async () => {},
  pathType: async () => "file", allowAssetFile: vi.fn(), discoverRepos: vi.fn(), getGitInfo: vi.fn(),
  fileStamp: async () => ({ exists: true, stamp: "1" }),
  readFile: async () => ({ content: "disk", stamp: "1", binary: false }),
  checkRemotesNow: vi.fn(),
}));
vi.mock("./components/GitPanel", () => ({
  GitPanel: ({ project }: { project: api.ProjectInfo }) => <output>{project.path}</output>,
}));
vi.mock("./components/CommandPalette", () => ({
  CommandPalette: ({ commands }: { commands: { id: string; run: () => void }[] }) =>
    <button data-check onClick={commands.find((c) => c.id === "check-remotes")?.run} />,
}));
vi.mock("./components/ProjectOverview", () => ({ ProjectOverview: () => null }));
vi.mock("./components/FileTree", () => ({ FileTree: () => null }));
vi.mock("./components/RemoteFilesPane", () => ({ RemoteFilesPane: vi.fn(() => <div data-remote />) }));
vi.mock("./monaco-setup", () => ({}));
vi.mock("./editor-links", () => ({ configureEditorLinks: vi.fn() }));
vi.mock("./lsp-client", () => ({ registerLspClient: () => () => {} }));
vi.mock("./components/BinaryPreview", () => ({ previewKind: () => null }));
vi.mock("./components/MarkdownPreview", () => ({ MarkdownPreview: () => null }));
vi.mock("monaco-editor", () => ({ Uri: { file: (path: string) => path } }));
vi.mock("@monaco-editor/react", async () => {
  const { useState } = await import("react");
  const monaco = { editor: { getModel: (path: string) => models.get(path) }, Uri: { file: (p: string) => p } };
  return {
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
