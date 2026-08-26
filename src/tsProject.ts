import * as monaco from "monaco-editor";
import "./monaco-setup";
import { indexSourceFiles } from "./api";
import { clearProjectNavigationIndex, setProjectNavigationIndex } from "./project-navigation";

/** 用 file:// URI 注册的索引 model 的 URI scheme（与标签页 inmemory:// URI 区分） */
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

/** 清理上一个项目未被编辑器占用的索引 model；已打开标签保留自己的 model。 */
export function clearIndex(): void {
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
  try {
    const files = await indexSourceFiles(root, 800);
    setProjectNavigationIndex(root, files);
    for (const f of files) {
      if (!/\.(?:tsx?|jsx?|mjs|cjs)$/i.test(f.abs_path)) continue;
      const uri = monaco.Uri.file(f.abs_path);
      if (monaco.editor.getModel(uri)) continue; // 用户已打开：标签 model 的 inmemory URI 不同，但保险起见
      const lang = /\.tsx?$/i.test(f.abs_path)
        ? "typescript"
        : /\.(jsx?|mjs|cjs)$/i.test(f.abs_path)
          ? "javascript"
          : "plaintext";
      monaco.editor.createModel(f.content, lang, uri);
    }
  } catch {
    // 索引失败不影响编辑器本身（退化为单文件提示）
    lastRoot = null;
  }
}

/** 当前是否已索引到指定项目（供调试/状态显示） */
export function isIndexed(root: string): boolean {
  return lastRoot === root;
}
