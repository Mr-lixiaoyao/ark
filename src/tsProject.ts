import * as monaco from "monaco-editor";
import "./monaco-setup";
import { indexSourceFiles } from "./api";
import { clearProjectNavigationIndex, setProjectNavigationIndex } from "./project-navigation";
import { langForPath } from "./lang";

/** 用 file:// URI 注册的索引 model 的 URI scheme（与本地标签共用） */
const INDEX_SCHEME = "file";

/** 全局 TS/JS compilerOptions：让 worker 能解析跨文件 import（moduleResolution: node） */
export function setupTsDefaults() {
  const ts = monaco.typescript;
  ts.typescriptDefaults.setCompilerOptions({
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    jsx: ts.JsxEmit.ReactJSX,
    allowNonTsExtensions: true,
    resolveJsonModule: true,
    esModuleInterop: true,
    allowJs: true,
    checkJs: false,
    noEmit: true,
    strict: false,
  });
  ts.javascriptDefaults.setCompilerOptions({
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    allowNonTsExtensions: true,
    checkJs: false,
    noEmit: true,
  });
}

let lastRoot: string | null = null;
let generation = 0;

/** 清理上一个项目未被编辑器占用的索引 model；已打开标签保留自己的 model。 */
export function clearIndex(): void {
  generation++;
  clearProjectNavigationIndex();
  if (!lastRoot) return;
  const root = lastRoot;
  lastRoot = null;
  for (const m of monaco.editor.getModels()) {
    if (m.uri.scheme === INDEX_SCHEME && m.uri.path.startsWith(root + "/") && !m.isAttachedToEditor()) {
      m.dispose();
    }
  }
}

/**
 * 项目级代码导航：TS/JS 文件注册为 Monaco model 供 worker 解析 import；
 * Java/Kotlin 文件构建轻量类与成员方法索引。项目切换先 clearIndex。
 */
export async function indexProject(root: string): Promise<void> {
  if (!lastRoot) {
    setupTsDefaults();
  }
  if (lastRoot === root) return; // 同项目只索引一次
  clearIndex();
  lastRoot = root;
  const seq = generation;
  try {
    const files = await indexSourceFiles(root, 800);
    if (generation !== seq) return;
    setProjectNavigationIndex(root, files);
    for (const f of files) {
      if (!/\.(?:tsx?|jsx?|mjs|cjs|java|kts?)$/i.test(f.abs_path)) continue;
      const uri = monaco.Uri.file(f.abs_path);
      if (monaco.editor.getModel(uri)) continue;
      monaco.editor.createModel(f.content, langForPath(f.abs_path), uri);
    }
  } catch {
    // 索引失败不影响编辑器本身（退化为单文件提示）
    if (generation === seq) lastRoot = null;
  }
}

/** 当前是否已索引到指定项目（供调试/状态显示） */
export function isIndexed(root: string): boolean {
  return lastRoot === root;
}
