/// 编辑器文件路径跳转（IDEA 风格）：⌘/Ctrl+点击文本中的路径字符串 → 打开文件并定位行。
/// 实现链路：registerLinkProvider('*') 提供 hover 下划线与点击手势 → resolveLink
/// 在点击时才解析基址并校验存在性（懒校验，编辑期间零后端开销）→ file:// URI 经
/// Monaco 内置 OpenerService 走到 registerEditorOpener → 回调 App 的 onOpenFileAt。
import * as monaco from "monaco-editor";
import { homeDir } from "@tauri-apps/api/path";
import { pathType } from "./api";

/** EditorArea 注入的回调上下文（避免 provider 依赖 React 生命周期） */
interface LinkNavCtx {
  /** 解析成功后打开文件（绝对路径 + 1 基行号） */
  openFileAt?: (absPath: string, line: number, column?: number) => void;
  /** 当前项目根：相对路径解析的兜底基址 */
  projectRoot?: () => string | null;
  /** 目标不存在时的反馈（EditorArea 注入已翻译文案） */
  onMissing?: (rawPath: string) => void;
}

let ctx: LinkNavCtx = {};

/** 编辑器 model → 文件绝对路径（相对路径以"当前文件所在目录"为首选基址） */
const modelPaths = new WeakMap<monaco.editor.ITextModel, string>();

export function setModelPath(model: monaco.editor.ITextModel | null, path: string): void {
  if (model) modelPaths.set(model, path);
}

/**
 * 路径 token 正则（组 1 = 纯路径，组 2/3 = :行[:列] 后缀）：
 * - 分支 A（强制相对前缀，允许单段文件名）：./a.ts、./.env、../x/y.rs、~/docs/g.md
 * - 分支 B（至少一个内部 "/"）：src/git.rs、/Users/x/p.rs、@scope/pkg/index.js
 * - 末段必须以扩展名结尾（\p{L}\p{N} 支持 Unicode 文件名），
 *   且不能以点/连字符收尾（不吞并句尾句号与 "->"）；
 *   避免 and/or、2026/08/25、版本号这类误报（无斜杠单文件名一律不匹配）
 */
const PATH_RE =
  /((?:\.{1,2}\/|~\/)(?:[\w@.\-\p{L}\p{N}]+\/)*[\w@.\-\p{L}\p{N}]*\.[\p{L}\p{N}][\w@.\-\p{L}\p{N}]*[\w@\p{L}\p{N}]|(?:\.{1,2}\/|~\/|\/)?[\w@\p{L}\p{N}][\w@.\-\p{L}\p{N}]*(?:\/[\w@.\-\p{L}\p{N}]+)*\/[\w@.\-\p{L}\p{N}]*\.[\p{L}\p{N}][\w@.\-\p{L}\p{N}]*[\w@\p{L}\p{N}])(?::(\d+)(?::(\d+))?)?/gu;

/** 单个模型的链接数上限（防大文件装饰风暴） */
const MAX_LINKS = 500;

/** 带解析上下文的链接（自定义字段随原对象透传给 resolveLink） */
interface PathLink extends monaco.languages.ILink {
  path: string;
  line?: number;
  model: monaco.editor.ITextModel;
}

/** 只有本地 file model 能走本地路径解析；远端 model 的 scheme 是 ark-remote。 */
export function isLocalEditorModel(model: { uri: { scheme: string } }): boolean {
  return model.uri.scheme === "file";
}

export function provideLinks(model: monaco.editor.ITextModel): monaco.languages.ILinksList {
  if (!isLocalEditorModel(model)) return { links: [] };
  const out: PathLink[] = [];
  const lines = model.getLinesContent();
  for (let i = 0; i < lines.length && out.length < MAX_LINKS; i++) {
    const line = lines[i];
    PATH_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = PATH_RE.exec(line)) !== null && out.length < MAX_LINKS) {
      const start = m.index;
      const end = start + m[0].length;
      // 前边界：紧邻 '/'（URL 的 //、路径中段）或 'scheme:'（https:、git@host:）→ 跳过
      const before = line.slice(Math.max(0, start - 16), start);
      if (before.endsWith("/") || /[A-Za-z][\w+.\-]*:$/.test(before)) continue;
      // 后边界：紧跟路径字符（":42x" 这类未消费完的 token）→ 视为误报跳过；
      // 句尾句号等标点不算（正则回溯天然不吞并）
      if (end < line.length && /[\w@\p{L}\p{N}\/]/u.test(line[end])) continue;
      out.push({
        range: { startLineNumber: i + 1, startColumn: start + 1, endLineNumber: i + 1, endColumn: end + 1 },
        tooltip: m[1],
        path: m[1],
        line: m[2] ? Number.parseInt(m[2], 10) : undefined,
        model,
      });
    }
  }
  return { links: out };
}

function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i > 0 ? path.slice(0, i) : path;
}

async function fileExists(p: string): Promise<boolean> {
  try {
    return (await pathType(p)) === "file";
  } catch {
    return false;
  }
}

/** 点击时解析：相对路径依次尝试「当前文件目录」「项目根」，绝对/~/ 直接用；都不存在则报缺 */
async function resolveLink(link: monaco.languages.ILink): Promise<monaco.languages.ILink | null> {
  const raw = link as PathLink;
  if (!isLocalEditorModel(raw.model)) return null;
  let candidates: string[] = [];
  if (raw.path.startsWith("/")) {
    candidates = [raw.path];
  } else if (raw.path.startsWith("~/")) {
    try {
      candidates = [await homeDir() + raw.path.slice(1)];
    } catch {
      candidates = [];
    }
  } else {
    const cur = modelPaths.get(raw.model);
    if (cur) candidates.push(dirOf(cur) + "/" + raw.path);
    const root = ctx.projectRoot?.();
    if (root && (cur === undefined || dirOf(cur) !== root)) candidates.push(root + "/" + raw.path);
  }
  for (const p of candidates) {
    if (await fileExists(p)) {
      const line = raw.line && raw.line > 0 ? raw.line : 1;
      return { range: raw.range, tooltip: raw.tooltip, url: monaco.Uri.file(p).toString() + `#L${line}` };
    }
  }
  ctx.onMissing?.(raw.path);
  return null;
}

let registered = false;

/** 注入回调并注册全局 provider/opener（幂等，EditorArea 挂载时调用） */
export function configureEditorLinks(next: LinkNavCtx): void {
  ctx = { ...ctx, ...next };
  if (registered) return;
  registered = true;

  monaco.languages.registerLinkProvider("*", { provideLinks, resolveLink });

  monaco.editor.registerEditorOpener({
    openCodeEditor(_source, resource, selectionOrPosition) {
      if (resource.scheme !== "file" || !ctx.openFileAt) return false;
      let line = 1;
      let column = 1;
      if (selectionOrPosition) {
        line = "lineNumber" in selectionOrPosition ? selectionOrPosition.lineNumber : selectionOrPosition.startLineNumber;
        column = "column" in selectionOrPosition ? selectionOrPosition.column : selectionOrPosition.startColumn;
      }
      ctx.openFileAt(resource.fsPath, Math.max(1, line || 1), Math.max(1, column || 1));
      return true;
    },
  });
}
