import { expect, it, vi } from "vitest";
import { indexSourceFiles, type IndexedFile } from "./api";
import { setProjectNavigationIndex } from "./project-navigation";
import { clearIndex, indexProject, isIndexed } from "./tsProject";

vi.mock("./api", () => ({ indexSourceFiles: vi.fn() }));
vi.mock("./monaco-setup", () => ({}));
vi.mock("./project-navigation", () => ({
  clearProjectNavigationIndex: vi.fn(), setProjectNavigationIndex: vi.fn(),
}));
vi.mock("monaco-editor", () => ({
  typescript: {
    typescriptDefaults: { setCompilerOptions: vi.fn() },
    javascriptDefaults: { setCompilerOptions: vi.fn() },
    ScriptTarget: {}, ModuleKind: {}, ModuleResolutionKind: {}, JsxEmit: {},
  },
  editor: { getModels: () => [], getModel: () => null, createModel: vi.fn() },
  Uri: { file: (path: string) => path },
}));

it("快速切换 A → B → A 时旧索引成功或失败都不能影响新一轮 A", async () => {
  let complete!: (files: IndexedFile[]) => void;
  let fail!: (error: Error) => void;
  const latest = [{ abs_path: "/A/file.ts", content: "new" }];
  vi.mocked(indexSourceFiles)
    .mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }))
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValueOnce(latest);
  const a = indexProject("/A");
  const b = indexProject("/B");
  await indexProject("/A");
  complete([{ abs_path: "/A/file.ts", content: "old" }]);
  fail(new Error("offline"));
  await Promise.all([a, b]);
  expect(setProjectNavigationIndex).toHaveBeenCalledTimes(1);
  expect(setProjectNavigationIndex).toHaveBeenCalledWith("/A", latest);
  expect(isIndexed("/A")).toBe(true);
  clearIndex();
});
