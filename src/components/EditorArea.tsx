import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Editor, { DiffEditor } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import "../monaco-setup";
import { ARK_DARK_THEME, ARK_LIGHT_THEME } from "../monaco-theme";
import { configureEditorLinks, setModelPath } from "../editor-links";
import { attachLspModel, notifyLspSaved, registerLspClient } from "../lsp-client";
import { gitDiffFile, listDir, type TreeNode } from "../api";
import { langForPath } from "../lang";
import { useT } from "../i18n";
import { MarkdownPreview } from "./MarkdownPreview";
import { BinaryFileView, previewKind } from "./BinaryPreview";
import { isMarkdown, MAX_AUTO_PREVIEW_CHARS, shouldPreviewTab } from "../document-preview";

export type Tab =
  | {
      kind: "file";
      /** 标签唯一标识：普通文件 = 文件路径 */
      tabId: string;
      name: string;
      path: string;
      content: string | null;
      /** 同一路径关闭又重开，旧请求不能回填或关掉新标签。 */
      loadingToken?: symbol;
      binary: boolean;
      dirty: boolean;
      /** 外部重载信号：每次自动/手动重载自增，FilePane 监听它 setValue 新内容 */
      reloadToken: number;
      /** git gutter 刷新信号：每次保存成功自增，FilePane 重新拉 diff 刷新行内改动标记 */
      gitVersion: number;
      /** 当前 content 对应的磁盘版本戳（后端 disk_stamp）；外部改动巡检的廉价判据 */
      diskStamp: string;
      /** 磁盘内容已变、但本标签有未保存改动（只标记不覆盖，等用户选重新加载） */
      externalModified: boolean;
      /**
       * 远端文件来源；缺省 = 本地磁盘标签。有值时本地专属功能不参与：
       * disk-sync、LSP、git gutter、相对链接、Finder reveal 都只对本地路径成立。
       * tabId 是 `remote:<hostId>:<path>`（不能拿 path 当 id，可能与本地标签撞）。
       */
      remote?: { hostId: number; hostLabel: string };
      /** hot exit 恢复的未保存草稿：仅作编辑器首次挂载的 defaultValue；content 仍是磁盘基准 */
      restoredDraft?: string;
    }
  | {
      kind: "diff";
      /** 标签唯一标识：diff = 路径 + @@diff（绝对路径，跨项目不串台） */
      tabId: string;
      name: string;
      path: string;
      head: string;
      worktree: string;
      /** 移动过程中产生的编辑必须跨过标签重挂载。 */
      restoredDraft?: string;
      dirty: boolean;
      /** 非 undefined 时为提交历史 diff（只读）：head=父版本 worktree=提交版本 */
      rev?: string;
      /** 工作区 diff 的来源：仓库根 + 仓库内相对路径（重读 HEAD 侧要用） */
      repoRoot?: string;
      relPath?: string;
      /** 非脏 diff 重读内容后自增，DiffPane 据此把新内容灌回两个模型 */
      refreshVersion?: number;
    };

/** 普通文件标签（磁盘巡检按这个视图读写，见 disk-sync.ts） */
export type FileTab = Extract<Tab, { kind: "file" }>;

interface Props {
  tabs: Tab[];
  activeTabId: string | null;
  hidden?: boolean;
  externalModified: boolean;
  theme: "light" | "dark";
  fontSize: number;
  tabSize: number;
  minimap: boolean;
  wordWrap: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  /** 批量关闭（右键菜单：关闭其他/右侧/全部）；脏标签由 App 统一弹一次确认 */
  onCloseTabs: (tabIds: string[]) => void;
  /** 编辑脏标志同步（内容非受控：编辑只改编辑器实例内部状态，保存时才取值） */
  onDirty: (tabId: string, dirty: boolean) => void;
  /** 保存指定标签；content 由编辑器实例提供（非活动标签也能正确保存） */
  onSave: (tabId: string, content: string) => void;
  onSaveDiff: (tabId: string, content: string) => void;
  onDiffDirtyChange: (tabId: string, dirty: boolean) => void;
  onReloadExternal: () => void;
  /** 冲突时选择「保留我的修改」：清掉外部修改标记并记住已看过磁盘当前版本，不再反复提示 */
  onKeepExternal: () => void;
  /** 活动编辑器光标位置上报（行/列，1 基），供状态栏显示 */
  onCursor: (pos: { line: number; col: number } | null) => void;
  /** 当前项目根路径：用于面包屑显示相对路径；null 时隐藏面包屑 */
  projectRoot: string | null;
  /** 打开文件后定位到指定行（key 自增每次触发） */
  revealRequest: { path: string; line: number; column?: number; key: number } | null;
  /** 预览中点击相对链接 → 打开本地文件（markdown 预览用） */
  onOpenPath?: (path: string) => void;
  /** 编辑器内 ⌘/Ctrl+点击路径 → 打开文件并定位行（monaco 链接跳转用） */
  onOpenFileAt?: (absPath: string, line: number, column?: number) => void;
  /** 轻提示（复制路径等操作的反馈） */
  onToast?: (msg: string, kind?: "info" | "success" | "warning" | "error", duration?: number) => void;
  /** 编辑器实时内容镜像：hot exit 退出前从这里读未保存缓冲（不参与渲染） */
  liveContents?: Map<string, string>;
}

function dirOf(path: string): string {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return i > 0 ? path.slice(0, i) : path;
}

/** 与 VS Code 默认手感对齐的编辑器选项（静态部分；动态设置项走 updateOptions） */
const EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  scrollBeyondLastLine: false,
  automaticLayout: true,
  bracketPairColorization: { enabled: true },
  folding: true,
  foldingHighlight: true,
  showFoldingControls: "mouseover",
  smoothScrolling: true,
  cursorBlinking: "smooth",
  cursorSmoothCaretAnimation: "on",
  padding: { top: 10, bottom: 10 },
  renderLineHighlight: "all",
  occurrencesHighlight: "singleFile",
  selectionHighlight: true,
  links: true,
  inlineSuggest: { enabled: true },
  formatOnPaste: true,
  fontFamily: "SFMono-Regular, 'JetBrains Mono', Menlo, Monaco, Consolas, monospace",
  fontWeight: "400",
  fontLigatures: true,
  suggestOnTriggerCharacters: true,
  acceptSuggestionOnCommitCharacter: true,
};

type EditorInstance = monaco.editor.IStandaloneCodeEditor | monaco.editor.IStandaloneDiffEditor;

/** git gutter 概览标尺颜色：与 styles.css 的 --green/--orange/--red（.git-gutter-*）同色，
 *  分主题取——浅色主题下沿用深色那套绿会糊在白底 minimap 上 */
const GUTTER_COLORS: Record<"light" | "dark", Record<string, string>> = {
  dark: { added: "#98c379", modified: "#d19a66", deleted: "#e06c75" },
  light: { added: "#4c9a5b", modified: "#c97a1a", deleted: "#d64545" },
};

const CloseIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

/** diff 标签前缀图标（双向箭头） */
const DiffIcon = () => (
  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M8 3 4 7l4 4" />
    <path d="M4 7h16" />
    <path d="m16 21 4-4-4-4" />
    <path d="M20 17H4" />
  </svg>
);

const DiffNavIcon = ({ direction }: { direction: "previous" | "next" }) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {direction === "previous" ? <path d="m4 10 4-4 4 4" /> : <path d="m4 6 4 4 4-4" />}
  </svg>
);

const BreadcrumbChevron = () => (
  <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m4.5 2.5 3 3.5-3 3.5" />
  </svg>
);

const BreadcrumbFolder = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M1.5 3.5h4l1.5 2h7.5v7h-13z" opacity="0.88" />
  </svg>
);

type BreadcrumbPart = { label: string; path: string; isFile: boolean };

/** 生成可操作的路径层级；项目内优先显示相对路径，根目录项目保留绝对路径语义。 */
function breadcrumbParts(filePath: string, projectRoot: string): BreadcrumbPart[] {
  const inProject = projectRoot !== "/" && filePath.startsWith(projectRoot + "/");
  const shown = inProject ? filePath.slice(projectRoot.length + 1) : filePath.replace(/^\/+/, "");
  const labels = shown.split(/[\\/]/).filter(Boolean);
  const absolute = filePath.startsWith("/");
  let current = inProject ? projectRoot : absolute ? "" : "";
  return labels.map((label, index) => {
    current = absolute && !inProject && current === "" ? `/${label}` : `${current}${current ? "/" : ""}${label}`;
    return { label, path: current, isFile: index === labels.length - 1 };
  });
}

function isDiff(ed: EditorInstance): ed is monaco.editor.IStandaloneDiffEditor {
  return "getModifiedEditor" in ed;
}

/** 文件面板：内容非受控（大文件下受控 value 每键触发全树 setState 造成卡顿）。
 *  编辑只同步 dirty 标志，保存时从编辑器实例取值；外部重载靠 reloadToken 触发 setValue。
 *  props 全为原始值/稳定引用：dirty 切换、其他 tab 变化都不会重渲染本面板 */
const FilePane = memo(function FilePane({
  tabId,
  path,
  content,
  restoredDraft,
  reloadToken,
  projectRoot,
  gitVersion,
  theme,
  fontSize,
  tabSize,
  minimap,
  wordWrap,
  editors,
  onDirty,
  onSave,
  liveContents,
  remote = false,
  modelUri,
}: {
  tabId: string;
  path: string;
  content: string;
  /** hot exit 恢复的未保存草稿（首次挂载的初始内容） */
  restoredDraft?: string;
  reloadToken: number;
  /** 项目根：算文件相对路径拉 git gutter；null 时不绘制 */
  projectRoot: string | null;
  gitVersion: number;
  theme: "light" | "dark";
  fontSize: number;
  tabSize: number;
  minimap: boolean;
  wordWrap: boolean;
  editors: Map<string, EditorInstance>;
  onDirty: (tabId: string, dirty: boolean) => void;
  onSave: (tabId: string, content: string) => void;
  /** 编辑器实时内容镜像（hot exit 用） */
  liveContents?: Map<string, string>;
  /** 远端文件：跳过 git gutter、LSP、本地路径跳转等本地专属行为 */
  remote?: boolean;
  /** 远端 Monaco 的 model URI（用远端 scheme，避免和本地同名路径共用 model） */
  modelUri?: string;
}) {
  // hot exit：草稿只作为初始值，savedRef 仍从磁盘基准 content 起步（dirty 才是 true）
  const [initial] = useState(restoredDraft ?? content);
  // 编辑器实例就绪信号：就绪前 editors map 里还没有实例，拉回 diff 也没处画
  const [ready, setReady] = useState(false);
  // git gutter 装饰集合（createDecorationsCollection 可整体 set 替换）
  const gutterRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  // dirty 比较基准 = 最近一次落盘/重载的内容（保存成功后 App 会更新 content，
  // 编辑回退到保存点时 dirty 才能正确变回 false）
  const savedRef = useRef(content);
  // content 变化只推进「已保存基准」并重新判定 dirty——绝不 setValue：
  // 保存是异步的，写盘期间用户还能继续输入；此时 content 只是「刚写盘的那一版」，
  // 编辑器的实时内容（较新）不能被它盖掉。旧实现同一个 effect 兼任 setValue，
  // 保存回来会把多打的字回滚、并把 dirty 误清成 false（再按 ⌘S 直接被吞）。
  useEffect(() => {
    savedRef.current = content;
    const ed = editors.get(tabId);
    if (ed && !isDiff(ed)) onDirty(tabId, ed.getValue() !== content);
  }, [content]); // eslint-disable-line react-hooks/exhaustive-deps
  // 外部重载：token 自增时把新内容写进编辑器（会清 undo 栈，外部覆盖属可接受语义）
  useEffect(() => {
    if (reloadToken === 0) return; // 0 = 首次挂载，defaultValue 已带内容
    const ed = editors.get(tabId);
    if (ed && !isDiff(ed) && ed.getValue() !== content) ed.setValue(content);
  }, [reloadToken]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (gitVersion === 0) return;
    const ed = editors.get(tabId);
    if (ed && !isDiff(ed)) {
      const model = ed.getModel();
      if (model) notifyLspSaved(model);
    }
  }, [gitVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  // 行内 git 改动标记（左侧改动条 + 概览标尺）：编辑器就绪后立即画，保存与外部重载后重画。
  // 注意这里**不能**用 `gitVersion === 0 → return` 当守卫：新标签的 gitVersion 正是 0，
  // 历史 bug 就是普通文件打开时一条改动标记都没有，保存过一次才冒出来（用户："普通的 git
  // 文件也应该显示有改动的地方"）。因此改为等 onMount 里的 ready 信号。
  useEffect(() => {
    if (!ready || remote) return;
    let cancelled = false;
    (async () => {
      try {
        const lines = await gitDiffFile(path);
        if (cancelled) return;
        const ed = editors.get(tabId);
        if (!ed || isDiff(ed)) return;
        const model = ed.getModel();
        if (!model) return;
        if (!gutterRef.current) gutterRef.current = ed.createDecorationsCollection();
        gutterRef.current.set(
          lines
            .filter((l) => l.start <= model.getLineCount())
            .map((l) => ({
              range: new monaco.Range(l.start, 1, l.end, 1),
              options: {
                isWholeLine: true,
                linesDecorationsClassName: `git-gutter-${l.kind}`,
                overviewRuler: {
                  color: GUTTER_COLORS[theme][l.kind],
                  position: monaco.editor.OverviewRulerLane.Left,
                },
              },
            })),
        );
      } catch {
        // 非 git 仓库/无 HEAD 等场景静默（没有改动标记即可）
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, tabId, path, gitVersion, reloadToken, theme]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Editor
      height="100%"
      path={modelUri ?? monaco.Uri.file(path).toString()}
      theme={theme === "dark" ? ARK_DARK_THEME : ARK_LIGHT_THEME}
      language={langForPath(path)}
      defaultValue={initial}
      beforeMount={(api) => {
        if (remote) return;
        // Monaco 复用同 URI 的索引模型时会忽略 defaultValue，不能让旧索引盖住磁盘内容或退出草稿。
        const model = api.editor.getModel(api.Uri.file(path));
        if (model && !model.isAttachedToEditor() && model.getValue() !== initial) model.setValue(initial);
      }}
      onChange={(v) => {
        liveContents?.set(tabId, v ?? "");
        onDirty(tabId, (v ?? "") !== savedRef.current);
      }}
      onMount={(editor) => {
        editors.set(tabId, editor);
        liveContents?.set(tabId, editor.getValue());
        setReady(true); // 触发首次 git 改动标记（见上面 gutter effect 的注释）
        // 路径跳转：model → 文件路径（相对路径以当前文件目录为首选解析基址）
        if (!remote) setModelPath(editor.getModel(), path);
        const lsp = !remote && editor.getModel()
          ? attachLspModel(editor.getModel()!, projectRoot, langForPath(path))
          : null;
        if (lsp) {
          const current = (editor as unknown as { __disposables?: monaco.IDisposable[] }).__disposables ?? [];
          (editor as unknown as { __disposables?: monaco.IDisposable[] }).__disposables = [...current, lsp];
        }
        // addCommand 返回命令 id（string），命令随编辑器实例销毁，无需手动释放
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          onSave(tabId, editor.getValue());
        });
        // ⇧⌥F 格式化（Monaco 内置 TS/JSON/CSS/HTML formatter）
        editor.addCommand(monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, () => {
          void editor.getAction("editor.action.formatDocument")?.run();
        });
        // ⌘D 选中下一个相同词（多光标）
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyD, () => {
          void editor.getAction("editor.action.addSelectionToNextFindMatch")?.run();
        });
        // Ctrl+G 跳转行（VS Code 同款；WinCtrl 在 mac 上=Ctrl，避免与 ⌘G“下一个匹配”冲突）
        editor.addCommand(monaco.KeyMod.WinCtrl | monaco.KeyCode.KeyG, () => {
          void editor.getAction("editor.action.gotoLine")?.run();
        });
        // ⌘/ 行注释切换
        editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Slash, () => {
          void editor.getAction("editor.action.commentLine")?.run();
        });
      }}
      options={{
        ...EDITOR_OPTIONS,
        readOnly: false,
        fontSize,
        lineHeight: Math.round(fontSize * 1.6),
        tabSize,
        minimap: { enabled: minimap },
        wordWrap: wordWrap ? "on" : "off",
      }}
    />
  );
});

/** diff 面板：常驻挂载。初始内容只取一次（mount 时），避免编辑期间受控化触发 setValue 光标跳回 */
function DiffPane({
  tab,
  cache,
  editors,
  theme,
  fontSize,
  minimap,
  wordWrap,
  onSaveDiff,
  onDiffDirtyChange,
  liveContents,
}: {
  tab: Extract<Tab, { kind: "diff" }>;
  cache: Map<string, string>;
  editors: Map<string, EditorInstance>;
  theme: "light" | "dark";
  fontSize: number;
  minimap: boolean;
  wordWrap: boolean;
  onSaveDiff: (tabId: string, content: string) => void;
  onDiffDirtyChange: (tabId: string, dirty: boolean) => void;
  liveContents?: Map<string, string>;
}) {
  const [initial] = useState(() => tab.restoredDraft ?? cache.get(tab.tabId) ?? tab.worktree);
  // 提交历史 diff（tab.rev）：两侧均为历史版本，只读、无脏标记、无 ⌘S
  const isCommitDiff = tab.rev !== undefined;
  const refreshVersion = tab.refreshVersion ?? 0;
  // onDidChangeModelContent 的闭包在挂载时定下：基线会随刷新/保存推进，必须读 ref 而不是初始 prop
  const worktreeRef = useRef(tab.worktree);
  worktreeRef.current = tab.worktree;
  // 非脏 diff 被重读（refreshVersion 自增）：把新内容灌进两个模型，并刷新缓存。
  // 不能直接依赖 modified prop：写盘期间又有输入时「基准推进」也会改 worktree，
  // 那时不能 setValue，否则会把用户新打的字回滚。
  useEffect(() => {
    if (refreshVersion === 0) return;
    const ed = editors.get(tab.tabId);
    if (!ed || !isDiff(ed)) return;
    const orig = ed.getOriginalEditor();
    const mod = ed.getModifiedEditor();
    if (orig.getValue() !== tab.head) orig.setValue(tab.head);
    if (mod.getValue() !== tab.worktree) mod.setValue(tab.worktree);
    cache.set(tab.tabId, tab.worktree);
  }, [refreshVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  // 基线（worktree）变化后按编辑器实时内容重判 dirty：保存落盘期间如果又打字，
  // handleSaveDiff 会把基准推进到刚写盘的内容，此时新增的字仍是未保存状态。
  useEffect(() => {
    const ed = editors.get(tab.tabId);
    if (!ed || !isDiff(ed)) return;
    onDiffDirtyChange(tab.tabId, ed.getModifiedEditor().getValue() !== tab.worktree);
  }, [tab.worktree]); // eslint-disable-line react-hooks/exhaustive-deps
  // options 必须是稳定引用：@monaco-editor/react 按引用判等，每次渲染新对象就会
  // 对每个已挂载的 diff 编辑器重跑一次 updateOptions（上千项校验）
  const options = useMemo(
    () => ({
      ...EDITOR_OPTIONS,
      fontSize,
      lineHeight: Math.round(fontSize * 1.6),
      minimap: { enabled: minimap },
      wordWrap: (wordWrap ? "on" : "off") as "on" | "off",
      renderSideBySide: true,
      originalEditable: false,
      readOnly: isCommitDiff,
    }),
    [fontSize, minimap, wordWrap, isCommitDiff],
  );
  return (
    <DiffEditor
      original={tab.head}
      modified={initial}
      language={langForPath(tab.path)}
      theme={theme === "dark" ? ARK_DARK_THEME : ARK_LIGHT_THEME}
      onMount={(ed) => {
        editors.set(tab.tabId, ed);
        const me = ed.getModifiedEditor();
        liveContents?.set(tab.tabId, me.getValue());
        if (isCommitDiff) return;
        // 收集 disposable（onDidChangeModelContent 才是真 IDisposable；
        // addCommand 返回命令 id，随实例销毁，不收集）
        const disposables: monaco.IDisposable[] = [
          me.onDidChangeModelContent(() => {
            const v = me.getValue();
            cache.set(tab.tabId, v);
            liveContents?.set(tab.tabId, v);
            onDiffDirtyChange(tab.tabId, v !== worktreeRef.current);
          }),
        ];
        (ed as unknown as { __disposables?: monaco.IDisposable[] }).__disposables = disposables;
        me.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          onSaveDiff(tab.tabId, me.getValue());
        });
      }}
      options={options}
    />
  );
}

/// 用 memo 包一层：App 有三十多个顶层 state（切换侧栏、弹层、终端面板……），
/// 任何一个变了都会重渲染整棵子树。EditorArea 里每个标签是一个 Monaco 实例，
/// 虽然实例本身被复用，但标签栏 map、面包屑、每个 .editor-slot 的 diff 计算
/// 全部要重跑一遍——这是文件树之外第二个「一动就卡」的来源
export const EditorArea = memo(function EditorArea({
  tabs,
  activeTabId,
  hidden = false,
  externalModified,
  onKeepExternal,
  theme,
  fontSize,
  tabSize,
  minimap,
  wordWrap,
  onSelectTab,
  onCloseTab,
  onCloseTabs,
  onDirty,
  onSave,
  onSaveDiff,
  onDiffDirtyChange,
  onReloadExternal,
  onCursor,
  projectRoot,
  revealRequest,
  onOpenPath,
  onOpenFileAt,
  onToast,
  liveContents,
}: Props) {
  const t = useT();
  useEffect(() => registerLspClient(), []);
  const active = tabs.find((t) => t.tabId === activeTabId) ?? null;
  // 每个 tab 一个编辑器实例：常驻挂载（非活动 display:none），保留光标/滚动/撤销栈
  const editors = useRef<Map<string, EditorInstance>>(new Map());
  const diffCache = useRef<Map<string, string>>(new Map());
  const tabBarRef = useRef<HTMLDivElement | null>(null);
  // markdown 预览：tabId → 是否预览模式；预览源（markdown 原文）单独存，
  // 编辑模式下不重渲染，切到预览时由编辑器实例的实时内容填充
  const [previewMode, setPreviewMode] = useState<Record<string, boolean>>({});
  const [previewSrc, setPreviewSrc] = useState<Record<string, string>>({});
  const contextBarRef = useRef<HTMLDivElement | null>(null);
  const breadcrumbRequest = useRef(0);
  const [breadcrumbMenu, setBreadcrumbMenu] = useState<{
    path: string;
    left: number;
    items: TreeNode[];
    loading: boolean;
  } | null>(null);
  // 源字符数决定「要不要自动进预览」：大文档的 marked+DOMPurify 净化同步跑在主线程，
  // 默认预览等于打开即冻 UI（见 document-preview 的 MAX_AUTO_PREVIEW_CHARS）
  const previewChars = active?.kind === "file" && !active.remote ? (active.content?.length ?? 0) : 0;
  const inPreview = active?.kind === "file" ? shouldPreviewTab(active, previewMode) : false;
  const previewActive = active && active.kind === "file" && !active.remote && isMarkdown(active.path) && active.content !== null;
  const parts = active?.kind === "file" && !active.remote && projectRoot ? breadcrumbParts(active.path, projectRoot) : [];

  // 路径跳转（IDEA 风格）：注入回调并注册全局 LinkProvider/EditorOpener（幂等）
  useEffect(() => {
    configureEditorLinks({
      openFileAt: onOpenFileAt,
      projectRoot: () => projectRoot,
      onMissing: (p) => onToast?.(t("ed.linkMissing", { path: p }), "error"),
    });
  }, [onOpenFileAt, onToast, projectRoot, t]);

  // ===== 标签右键菜单（关闭/其他/右侧/全部 + 复制路径/Finder 显示） =====
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; tabId: string } | null>(null);
  const tabMenuRef = useRef<HTMLDivElement | null>(null);
  const menuTab = tabMenu ? tabs.find((t) => t.tabId === tabMenu.tabId) ?? null : null;
  const menuTabIndex = tabMenu ? tabs.findIndex((t) => t.tabId === tabMenu.tabId) : -1;

  // 点击别处/窗口缩放/Esc 关闭
  useEffect(() => {
    if (!tabMenu) return;
    const close = () => setTabMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTabMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [tabMenu]);

  // 按实际尺寸钳制到视口内（与 FileTree 右键菜单同款策略）
  useLayoutEffect(() => {
    if (!tabMenu || !tabMenuRef.current) return;
    const margin = 8;
    const rect = tabMenuRef.current.getBoundingClientRect();
    const x = Math.max(margin, Math.min(tabMenu.x, window.innerWidth - rect.width - margin));
    const y = Math.max(margin, Math.min(tabMenu.y, window.innerHeight - rect.height - margin));
    if (x !== tabMenu.x || y !== tabMenu.y) setTabMenu((prev) => (prev ? { ...prev, x, y } : prev));
  }, [tabMenu]);

  const copyTabPath = useCallback(async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      onToast?.(t("tab.pathCopied"), "success", 2000);
    } catch {
      onToast?.(t("tab.copyFailed"), "error");
    }
  }, [onToast, t]);

  const openBreadcrumbMenu = async (path: string, anchor: HTMLElement) => {
    const seq = ++breadcrumbRequest.current;
    const bar = contextBarRef.current;
    const barRect = bar?.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const rawLeft = anchorRect.left - (barRect?.left ?? 0);
    const left = Math.max(8, Math.min(rawLeft, Math.max(8, (barRect?.width ?? 316) - 308)));
    setBreadcrumbMenu({ path, left, items: [], loading: true });
    try {
      const items = (await listDir(path)).filter((item) => item.kind !== "info");
      if (seq !== breadcrumbRequest.current) return;
      setBreadcrumbMenu({ path, left, items, loading: false });
    } catch {
      if (seq === breadcrumbRequest.current) setBreadcrumbMenu(null);
    }
  };

  useEffect(() => {
    const close = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      if (!target.closest(".breadcrumb-menu") && !target.closest(".bc-seg")) setBreadcrumbMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, []);

  useEffect(() => {
    breadcrumbRequest.current += 1;
    setBreadcrumbMenu(null);
  }, [activeTabId]);

  // 预览模式：从编辑器实例读取实时内容，并订阅后续内容变化（外部重载也能同步）。
  // 每次改动都 setState 会把整篇 markdown 拷进 state 再让 MarkdownPreview 重新
  // marked.parse + DOMPurify——大文档里逐键输入就是「打一个字母卡一下」。这里合并
  // 到一帧结束后再同步一次，输入法连打/连续粘贴只付出一次解析代价。
  useEffect(() => {
    if (!active || active.kind !== "file" || !shouldPreviewTab(active, previewMode)) return;
    const ed = editors.current.get(active.tabId);
    if (!ed || isDiff(ed)) return;
    const model = ed.getModel();
    if (!model) return;
    const tabId = active.tabId;
    let frame = 0;
    const sync = () => {
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        setPreviewSrc((prev) => (prev[tabId] === model.getValue() ? prev : { ...prev, [tabId]: model.getValue() }));
      });
    };
    const d = model.onDidChangeContent(sync);
    // 切换进预览时先同步一次（此时内容已稳定，不必等帧）
    const initial = model.getValue();
    setPreviewSrc((prev) => (prev[tabId] === initial ? prev : { ...prev, [tabId]: initial }));
    return () => {
      d.dispose();
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [active?.tabId, previewMode[active?.tabId ?? ""]]); // eslint-disable-line react-hooks/exhaustive-deps

  // 设置变更时同步到所有已挂载编辑器（仅改 props 不一定生效）
  useEffect(() => {
    const opts = {
      fontSize,
      lineHeight: Math.round(fontSize * 1.6),
      tabSize,
      minimap: { enabled: minimap },
      wordWrap: (wordWrap ? "on" : "off") as "on" | "off",
    };
    for (const ed of editors.current.values()) {
      if (isDiff(ed)) {
        ed.getModifiedEditor().updateOptions(opts);
        ed.getOriginalEditor().updateOptions(opts);
      } else {
        ed.updateOptions(opts);
      }
    }
  }, [fontSize, tabSize, minimap, wordWrap]);

  // 切到活动标签时触发一次 layout（display:none 期间尺寸为 0，恢复显示需重排）
  useEffect(() => {
    if (hidden || !activeTabId) return;
    const id = requestAnimationFrame(() => {
      tabBarRef.current
        ?.querySelector(`[data-tab-id="${CSS.escape(activeTabId)}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
      const ed = editors.current.get(activeTabId);
      if (!ed) return;
      if (isDiff(ed)) ed.getModifiedEditor().layout();
      else ed.layout();
    });
    return () => cancelAnimationFrame(id);
  }, [activeTabId, hidden]);

  // 活动编辑器光标位置上报（切换标签/移动光标时更新；diff 用右侧 modified 编辑器）
  useEffect(() => {
    if (!activeTabId) return;
    const ed = editors.current.get(activeTabId);
    if (!ed) return;
    const target = isDiff(ed) ? ed.getModifiedEditor() : ed;
    const fire = () => {
      const pos = target.getPosition();
      onCursor(pos ? { line: pos.lineNumber, col: pos.column } : null);
    };
    fire();
    const d = target.onDidChangeCursorPosition(fire);
    return () => d.dispose();
  }, [activeTabId, onCursor]);

  // 原生菜单的 ⌘S 在 AppKit 层消费，通过窗口事件把“保存活动编辑器”
  // 精确送回 Monaco；无论焦点在文件树、标签栏还是编辑器内都能保存。
  useEffect(() => {
    const run = (event: Event) => {
      const command = (event as CustomEvent<string>).detail;
      if (hidden || !activeTabId || (command !== "save" && command !== "select-all")) return;
      const ed = editors.current.get(activeTabId);
      if (!ed) return;
      const target = isDiff(ed) ? ed.getModifiedEditor() : ed;
      if (command === "select-all") {
        const model = target.getModel();
        if (model) target.setSelection(model.getFullModelRange());
        target.focus();
      } else if (isDiff(ed)) {
        onSaveDiff(activeTabId, target.getValue());
      } else {
        onSave(activeTabId, target.getValue());
      }
    };
    window.addEventListener("ark://editor-command", run);
    return () => window.removeEventListener("ark://editor-command", run);
  }, [activeTabId, hidden, onSave, onSaveDiff]);

  // 搜索结果/大纲跳行：定位到指定行并居中（key 变化触发；文件标签 tabId 即路径）
  useEffect(() => {
    if (!revealRequest) return;
    // 跨文件跳转时目标编辑器上一帧仍可能处于 display:none，尺寸为 0；
    // 新文件的 Monaco 还可能尚未挂载，短暂逐帧等待后再 layout 并居中。
    let frame = 0;
    let cancelled = false;
    const revealWhenReady = (attempt: number) => {
      if (cancelled || tabBarRef.current?.parentElement?.hidden) return;
      const ed = editors.current.get(revealRequest.path);
      if (!ed) {
        if (attempt < 120) frame = requestAnimationFrame(() => revealWhenReady(attempt + 1));
        return;
      }
      const target = isDiff(ed) ? ed.getModifiedEditor() : ed;
      const model = target.getModel();
      if (!model) {
        if (attempt < 120) frame = requestAnimationFrame(() => revealWhenReady(attempt + 1));
        return;
      }
      target.layout();
      const line = Math.max(1, Math.min(revealRequest.line, model.getLineCount()));
      const column = Math.max(1, Math.min(revealRequest.column ?? 1, model.getLineMaxColumn(line)));
      target.setPosition({ lineNumber: line, column });
      target.revealLineInCenter(line);
      target.focus();
    };
    frame = requestAnimationFrame(() => revealWhenReady(0));
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
    };
  }, [revealRequest]);

  // 关闭的标签：dispose 编辑器实例（重量级对象，不释放会内存泄漏）并清理 diff 缓存。
  // 依赖用 tabId 集合的字符串指纹：只关心标签集合变化，编辑内容变化无需重跑
  const tabIdFingerprint = tabs.map((t) => t.tabId).join("\0");
  useEffect(() => {
    const ids = new Set(tabIdFingerprint.split("\0"));
    for (const id of [...editors.current.keys()]) {
      if (!ids.has(id)) {
        const ed = editors.current.get(id);
        // 先释放手动挂的命令/监听（dispose 编辑器不会自动清 addCommand）
        const ds = (ed as unknown as { __disposables?: monaco.IDisposable[] }).__disposables;
        ds?.forEach((d) => d.dispose());
        ed?.dispose();
        editors.current.delete(id);
      }
    }
    for (const id of [...diffCache.current.keys()]) {
      if (!ids.has(id)) diffCache.current.delete(id);
    }
    // 清理已关闭标签的预览状态
    setPreviewMode((prev) => {
      const drop = Object.keys(prev).filter((k) => !ids.has(k));
      return drop.length === 0 ? prev : Object.fromEntries(Object.entries(prev).filter(([k]) => !drop.includes(k)));
    });
    setPreviewSrc((prev) => {
      const drop = Object.keys(prev).filter((k) => !ids.has(k));
      return drop.length === 0 ? prev : Object.fromEntries(Object.entries(prev).filter(([k]) => !drop.includes(k)));
    });
  }, [tabIdFingerprint]);

  const navigateDiff = (direction: "previous" | "next") => {
    if (!active || active.kind !== "diff") return;
    const ed = editors.current.get(active.tabId);
    if (!ed || !isDiff(ed)) return;
    ed.goToDiff(direction);
    ed.getModifiedEditor().focus();
  };

  if (tabs.length === 0 || !active) {
    return (
      <div className="editor-empty" style={hidden ? { display: "none" } : undefined}>
        <div className="editor-empty-title">Ark</div>
        <p>{t("ed.empty")}</p>
        <p className="dim">{t("ed.emptyHint")}</p>
      </div>
    );
  }

  return (
    <div className="editor-wrap" hidden={hidden} style={hidden ? { display: "none" } : undefined}>
      <div ref={tabBarRef} className="tab-bar" role="tablist">
        {tabs.map((tab) => (
          <button
            key={tab.tabId}
            type="button"
            role="tab"
            data-tab-id={tab.tabId}
            aria-selected={tab.tabId === activeTabId}
            className={`tab ${tab.tabId === activeTabId ? "active" : ""} ${tab.dirty ? "dirty" : ""}`}
            onClick={() => onSelectTab(tab.tabId)}
            onContextMenu={(e) => {
              e.preventDefault();
              setTabMenu({ x: e.clientX, y: e.clientY, tabId: tab.tabId });
            }}
          >
            <span className="tab-name">
              {tab.kind === "diff" && <DiffIcon />}
              {tab.name}
            </span>
            {tab.kind === "file" && tab.remote && (
              <span className="tab-remote-badge" title={`${tab.remote.hostLabel}:${tab.path}`}>{tab.remote.hostLabel}</span>
            )}
            {tab.kind === "file" && tab.externalModified && (
              // 后台标签也会有这个标记：磁盘上那份已经更新，切过去才看得到提示
              <span className="tab-stale" aria-label={t("ed.externalBar")} title={t("ed.externalBar")}>●</span>
            )}
            {tab.dirty && <span className="tab-dirty" aria-label={t("ed.dirty")} title={t("ed.dirty")}>●</span>}
            <span
              className="tab-close"
              role="button"
              aria-label={t("ed.close")}
              title={t("ed.close")}
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(tab.tabId);
              }}
            >
              <CloseIcon />
            </span>
          </button>
        ))}
      </div>
      {tabMenu && menuTab && (
        <div
          ref={tabMenuRef}
          className="ctx-menu"
          role="menu"
          style={{ left: tabMenu.x, top: tabMenu.y }}
          // 阻断 mousedown 冒泡：window 关闭器会在 click 之前卸载菜单导致点击落空
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              setTabMenu(null);
              onCloseTab(menuTab.tabId);
            }}
          >
            {t("tab.close")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            disabled={tabs.length <= 1}
            onClick={() => {
              setTabMenu(null);
              onCloseTabs(tabs.filter((x) => x.tabId !== menuTab.tabId).map((x) => x.tabId));
            }}
          >
            {t("tab.closeOthers")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            disabled={menuTabIndex >= tabs.length - 1}
            onClick={() => {
              setTabMenu(null);
              onCloseTabs(tabs.slice(menuTabIndex + 1).map((x) => x.tabId));
            }}
          >
            {t("tab.closeRight")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              setTabMenu(null);
              onCloseTabs(tabs.map((x) => x.tabId));
            }}
          >
            {t("tab.closeAll")}
          </button>
          <div className="ctx-sep" />
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              setTabMenu(null);
              void copyTabPath(menuTab.path);
            }}
          >
            {t("tab.copyPath")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            disabled={menuTab.kind === "file" && !!menuTab.remote}
            onClick={() => {
              setTabMenu(null);
              void revealItemInDir(menuTab.path);
            }}
          >
            {t("tree.reveal")}
          </button>
        </div>
      )}
      {externalModified && active.kind === "file" && (
        <div className="external-bar">
          {t("ed.externalBar")}
          <button className="btn small" onClick={onReloadExternal}>
            {t("ed.reload")}
          </button>
          <button className="btn small" onClick={onKeepExternal}>
            {t("ed.keepMine")}
          </button>
        </div>
      )}
      {(parts.length > 0 || previewActive) && (
        <div className="editor-context-bar" ref={contextBarRef}>
          {parts.length > 0 && (
            <nav className="breadcrumb-bar" aria-label="File path" title={active.path}>
              {parts.map((part, index) => {
                const menuPath = part.isFile ? dirOf(part.path) : part.path;
                return (
                  <span key={part.path} className="bc-part">
                    {index > 0 && <span className="bc-sep"><BreadcrumbChevron /></span>}
                    <button
                      type="button"
                      className={`bc-seg ${part.isFile ? "bc-file" : ""} ${breadcrumbMenu?.path === menuPath ? "active" : ""}`}
                      title={part.path}
                      onClick={(event) => void openBreadcrumbMenu(menuPath, event.currentTarget)}
                    >
                      {part.label}
                    </button>
                  </span>
                );
              })}
            </nav>
          )}
          {previewActive && (
            <div className="md-toggle" aria-label="Markdown view mode">
              <button
                type="button"
                className={!inPreview ? "active" : ""}
                onClick={() => {
                  setBreadcrumbMenu(null);
                  setPreviewMode((prev) => ({ ...prev, [active!.tabId]: false }));
                }}
              >
                {t("md.edit")}
              </button>
              <button
                type="button"
                className={inPreview ? "active" : ""}
                // 大文档默认不自动预览（净化会冻 UI）；按钮上说明原因，
                // 让「为什么这次没直接看到预览」有个可见的解释
                title={previewChars > MAX_AUTO_PREVIEW_CHARS ? t("md.previewLarge") : undefined}
                onClick={() => {
                  setBreadcrumbMenu(null);
                  setPreviewMode((prev) => ({ ...prev, [active!.tabId]: true }));
                }}
              >
                {t("md.preview")}
              </button>
            </div>
          )}
          {breadcrumbMenu && (
            <div className="breadcrumb-menu" style={{ left: breadcrumbMenu.left }} role="menu">
              <div className="breadcrumb-menu-title" title={breadcrumbMenu.path}>{breadcrumbMenu.path}</div>
              {breadcrumbMenu.loading ? (
                <div className="breadcrumb-menu-empty">…</div>
              ) : breadcrumbMenu.items.length === 0 ? (
                <div className="breadcrumb-menu-empty">—</div>
              ) : (
                breadcrumbMenu.items.map((item) => (
                  <button
                    type="button"
                    key={item.path}
                    className="breadcrumb-menu-item"
                    role="menuitem"
                    onClick={(event) => {
                      if (item.kind === "dir") {
                        void openBreadcrumbMenu(item.path, event.currentTarget);
                      } else {
                        setBreadcrumbMenu(null);
                        onOpenPath?.(item.path);
                      }
                    }}
                    title={item.path}
                  >
                    <span className={`breadcrumb-item-icon ${item.kind === "dir" ? "folder" : "file"}`}>
                      {item.kind === "dir" ? <BreadcrumbFolder /> : <span>·</span>}
                    </span>
                    <span>{item.name}</span>
                    {item.kind === "dir" && <span className="breadcrumb-item-next"><BreadcrumbChevron /></span>}
                  </button>
                ))
              )}
            </div>
          )}
        </div>
      )}
      {active.kind === "diff" && (
        <div className="diff-hint">
          <span className="diff-hint-text">
            {active.rev ? t("ed.commitDiffHint", { id: active.rev }) : t("ed.diffHint")}
          </span>
          <div className="diff-nav" aria-label={t("ed.diffNav")}>
            <button type="button" onClick={() => navigateDiff("previous")} title={`${t("ed.diffPrevious")} (⇧F7)`} aria-label={t("ed.diffPrevious")}>
              <DiffNavIcon direction="previous" />
            </button>
            <button type="button" onClick={() => navigateDiff("next")} title={`${t("ed.diffNext")} (F7)`} aria-label={t("ed.diffNext")}>
              <DiffNavIcon direction="next" />
            </button>
          </div>
        </div>
      )}
      <div className="editor-host">
        {tabs.map((tab) => (
          <div
            key={tab.tabId}
            className="editor-slot"
            style={{ display: tab.tabId === activeTabId ? "block" : "none" }}
          >
            {tab.kind === "file" ? (
              !tab.remote && previewKind(tab.path) ? (
                <BinaryFileView path={tab.path} name={tab.name} />
              ) : tab.binary ? (
                <div className="editor-empty">
                  <p>{t("ed.binary")}</p>
                  <p className="dim">{tab.path}</p>
                </div>
              ) : tab.content === null ? (
                <div className="editor-empty">{t("ed.loading")}</div>
              ) : (
                <>
                  <div style={{ display: shouldPreviewTab(tab, previewMode) ? "none" : "block", height: "100%" }}>
                    <FilePane
                      tabId={tab.tabId}
                      path={tab.path}
                      content={tab.content}
                      restoredDraft={tab.restoredDraft}
                      reloadToken={tab.reloadToken}
                      projectRoot={projectRoot}
                      gitVersion={tab.gitVersion}
                      theme={theme}
                      fontSize={fontSize}
                      tabSize={tabSize}
                      minimap={minimap}
                      wordWrap={wordWrap}
                      editors={editors.current}
                      onDirty={onDirty}
                      onSave={onSave}
                      liveContents={liveContents}
                      remote={!!tab.remote}
                      modelUri={tab.remote ? monaco.Uri.from({ scheme: "ark-remote", authority: String(tab.remote.hostId), path: tab.path }).toString() : undefined}
                    />
                  </div>
                  {shouldPreviewTab(tab, previewMode) && (
                    <MarkdownPreview
                      content={previewSrc[tab.tabId] ?? tab.restoredDraft ?? tab.content}
                      fileDir={dirOf(tab.path)}
                      onOpenPath={onOpenPath ?? null}
                    />
                  )}
                </>
              )
            ) : (
              <DiffPane
                tab={tab}
                cache={diffCache.current}
                editors={editors.current}
                theme={theme}
                fontSize={fontSize}
                minimap={minimap}
                wordWrap={wordWrap}
                onSaveDiff={onSaveDiff}
                onDiffDirtyChange={onDiffDirtyChange}
                liveContents={liveContents}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
});
