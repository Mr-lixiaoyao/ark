import { memo, useEffect, useRef, useState } from "react";
import Editor, { DiffEditor } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import "../monaco-setup";
import { gitDiffFile } from "../api";
import { langForPath } from "../lang";
import { useT } from "../i18n";
import { MarkdownPreview } from "./MarkdownPreview";

export type Tab =
  | {
      kind: "file";
      /** 标签唯一标识：普通文件 = 文件路径 */
      tabId: string;
      name: string;
      path: string;
      content: string | null;
      binary: boolean;
      dirty: boolean;
      /** 外部重载信号：每次自动/手动重载自增，FilePane 监听它 setValue 新内容 */
      reloadToken: number;
      /** git gutter 刷新信号：每次保存成功自增，FilePane 重新拉 diff 刷新行内改动标记 */
      gitVersion: number;
    }
  | {
      kind: "diff";
      /** 标签唯一标识：diff = 路径 + @@diff（绝对路径，跨项目不串台） */
      tabId: string;
      name: string;
      path: string;
      head: string;
      worktree: string;
      dirty: boolean;
    };

interface Props {
  tabs: Tab[];
  activeTabId: string | null;
  externalModified: boolean;
  theme: "light" | "dark";
  fontSize: number;
  tabSize: number;
  minimap: boolean;
  wordWrap: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  /** 编辑脏标志同步（内容非受控：编辑只改编辑器实例内部状态，保存时才取值） */
  onDirty: (tabId: string, dirty: boolean) => void;
  /** 保存指定标签；content 由编辑器实例提供（非活动标签也能正确保存） */
  onSave: (tabId: string, content: string) => void;
  onSaveDiff: (tabId: string, content: string) => void;
  onDiffDirtyChange: (tabId: string, dirty: boolean) => void;
  onReloadExternal: () => void;
  /** 活动编辑器光标位置上报（行/列，1 基），供状态栏显示 */
  onCursor: (pos: { line: number; col: number } | null) => void;
  /** 当前项目根路径：用于面包屑显示相对路径；null 时隐藏面包屑 */
  projectRoot: string | null;
  /** 打开文件后定位到指定行（key 自增每次触发） */
  revealRequest: { path: string; line: number; key: number } | null;
  /** 预览中点击相对链接 → 打开本地文件（markdown 预览用） */
  onOpenPath?: (path: string) => void;
}

/** markdown 文件（支持预览切换） */
export function isMarkdown(path: string): boolean {
  return /\.(md|markdown|mdown|mkd|mkdn)$/i.test(path);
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
  fontLigatures: true,
  suggestOnTriggerCharacters: true,
  acceptSuggestionOnCommitCharacter: true,
};

type EditorInstance = monaco.editor.IStandaloneCodeEditor | monaco.editor.IStandaloneDiffEditor;

/** git gutter 概览标尺颜色（与 VS Code 一致：新增绿 / 修改琥珀 / 删除红） */
const GUTTER_COLORS: Record<string, string> = {
  added: "#2ea043",
  modified: "#b7950b",
  deleted: "#f85149",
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
}: {
  tabId: string;
  path: string;
  content: string;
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
}) {
  const [initial] = useState(content);
  // git gutter 装饰集合（createDecorationsCollection 可整体 set 替换）
  const gutterRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);
  // dirty 比较基准 = 最近一次落盘/重载的内容（保存成功后 App 会更新 content，
  // 编辑回退到保存点时 dirty 才能正确变回 false）
  const savedRef = useRef(content);
  // 外部重载：token 自增时把新内容写进编辑器（会清 undo 栈，外部覆盖属可接受语义）
  useEffect(() => {
    savedRef.current = content;
    if (reloadToken === 0) return; // 0 = 首次挂载，defaultValue 已带内容
    const ed = editors.get(tabId);
    if (ed && !isDiff(ed) && ed.getValue() !== content) ed.setValue(content);
  }, [content, reloadToken]); // eslint-disable-line react-hooks/exhaustive-deps

  // 行内 git 改动标记：mount 与保存（gitVersion 自增）后重新拉 diff 刷新左侧 gutter
  useEffect(() => {
    if (!projectRoot || gitVersion === 0) return;
    const rel = tabId.startsWith(projectRoot + "/") ? tabId.slice(projectRoot.length + 1) : tabId;
    if (!rel) return;
    let cancelled = false;
    (async () => {
      try {
        const lines = await gitDiffFile(projectRoot, rel);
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
                  color: GUTTER_COLORS[l.kind],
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
  }, [tabId, projectRoot, gitVersion]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Editor
      height="100%"
      theme={theme === "dark" ? "vs-dark" : "light"}
      language={langForPath(path)}
      defaultValue={initial}
      onChange={(v) => onDirty(tabId, (v ?? "") !== savedRef.current)}
      onMount={(editor) => {
        editors.set(tabId, editor);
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
}) {
  const [initial] = useState(() => cache.get(tab.tabId) ?? tab.worktree);
  return (
    <DiffEditor
      original={tab.head}
      modified={initial}
      language={langForPath(tab.path)}
      theme={theme === "dark" ? "vs-dark" : "light"}
      onMount={(ed) => {
        editors.set(tab.tabId, ed);
        const me = ed.getModifiedEditor();
        // 收集 disposable（onDidChangeModelContent 才是真 IDisposable；
        // addCommand 返回命令 id，随实例销毁，不收集）
        const disposables: monaco.IDisposable[] = [
          me.onDidChangeModelContent(() => {
            const v = me.getValue();
            cache.set(tab.tabId, v);
            onDiffDirtyChange(tab.tabId, v !== tab.worktree);
          }),
        ];
        (ed as unknown as { __disposables?: monaco.IDisposable[] }).__disposables = disposables;
        me.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          onSaveDiff(tab.tabId, me.getValue());
        });
      }}
      options={{
        ...EDITOR_OPTIONS,
        fontSize,
        minimap: { enabled: minimap },
        wordWrap: wordWrap ? "on" : "off",
        renderSideBySide: true,
        originalEditable: false,
      }}
    />
  );
}

export function EditorArea({
  tabs,
  activeTabId,
  externalModified,
  theme,
  fontSize,
  tabSize,
  minimap,
  wordWrap,
  onSelectTab,
  onCloseTab,
  onDirty,
  onSave,
  onSaveDiff,
  onDiffDirtyChange,
  onReloadExternal,
  onCursor,
  projectRoot,
  revealRequest,
  onOpenPath,
}: Props) {
  const t = useT();
  const active = tabs.find((t) => t.tabId === activeTabId) ?? null;
  // 每个 tab 一个编辑器实例：常驻挂载（非活动 display:none），保留光标/滚动/撤销栈
  const editors = useRef<Map<string, EditorInstance>>(new Map());
  const diffCache = useRef<Map<string, string>>(new Map());
  // markdown 预览：tabId → 是否预览模式；预览源（markdown 原文）单独存，
  // 编辑模式下不重渲染，切到预览时由编辑器实例的实时内容填充
  const [previewMode, setPreviewMode] = useState<Record<string, boolean>>({});
  const [previewSrc, setPreviewSrc] = useState<Record<string, string>>({});
  const inPreview = active ? previewMode[active.tabId] === true : false;
  const previewActive = active && active.kind === "file" && isMarkdown(active.path) && active.content !== null;

  // 预览模式：从编辑器实例读取实时内容，并订阅后续内容变化（外部重载也能同步）
  useEffect(() => {
    if (!active || active.kind !== "file" || previewMode[active.tabId] !== true) return;
    const ed = editors.current.get(active.tabId);
    if (!ed || isDiff(ed)) return;
    const model = ed.getModel();
    if (!model) return;
    const sync = () => setPreviewSrc((prev) => ({ ...prev, [active!.tabId]: model.getValue() }));
    sync();
    const d = model.onDidChangeContent(sync);
    return () => d.dispose();
  }, [active?.tabId, previewMode[active?.tabId ?? ""]]); // eslint-disable-line react-hooks/exhaustive-deps

  // 设置变更时同步到所有已挂载编辑器（仅改 props 不一定生效）
  useEffect(() => {
    const opts = {
      fontSize,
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
    if (!activeTabId) return;
    const id = requestAnimationFrame(() => {
      const ed = editors.current.get(activeTabId);
      if (!ed) return;
      if (isDiff(ed)) ed.getModifiedEditor().layout();
      else ed.layout();
    });
    return () => cancelAnimationFrame(id);
  }, [activeTabId]);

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

  // 搜索结果/大纲跳行：定位到指定行并居中（key 变化触发；文件标签 tabId 即路径）
  useEffect(() => {
    if (!revealRequest) return;
    const ed = editors.current.get(revealRequest.path);
    if (!ed) return;
    const target = isDiff(ed) ? ed.getModifiedEditor() : ed;
    const model = target.getModel();
    if (!model) return;
    const line = Math.max(1, Math.min(revealRequest.line, model.getLineCount()));
    target.setPosition({ lineNumber: line, column: 1 });
    target.revealLineInCenter(line);
    target.focus();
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

  if (tabs.length === 0 || !active) {
    return (
      <div className="editor-empty">
        <div className="editor-empty-title">Ark</div>
        <p>{t("ed.empty")}</p>
        <p className="dim">{t("ed.emptyHint")}</p>
      </div>
    );
  }

  return (
    <div className="editor-wrap">
      <div className="tab-bar" role="tablist">
        {tabs.map((tab) => (
          <button
            key={tab.tabId}
            type="button"
            role="tab"
            aria-selected={tab.tabId === activeTabId}
            className={`tab ${tab.tabId === activeTabId ? "active" : ""} ${tab.dirty ? "dirty" : ""}`}
            onClick={() => onSelectTab(tab.tabId)}
          >
            <span className="tab-name">
              {tab.kind === "diff" && <DiffIcon />}
              {tab.name}
            </span>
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
      {externalModified && active.kind === "file" && (
        <div className="external-bar">
          {t("ed.externalBar")}
          <button className="btn small" onClick={onReloadExternal}>
            {t("ed.reload")}
          </button>
        </div>
      )}
      {active.kind === "file" && projectRoot && (
        <div className="breadcrumb-bar" title={active.path}>
          {(() => {
            const rel = active.path.startsWith(projectRoot + "/")
              ? active.path.slice(projectRoot.length + 1)
              : active.path;
            const segs = rel.split("/");
            return segs.map((seg, i) => (
              <span key={i} className={`bc-seg ${i === segs.length - 1 ? "bc-file" : ""}`}>
                {i > 0 && <span className="bc-sep">/</span>}
                {seg}
              </span>
            ));
          })()}
        </div>
      )}
      {active.kind === "diff" && (
        <div className="diff-hint">
          {t("ed.diffHint")}
        </div>
      )}
      {previewActive && (
        <div className="md-toolbar">
          <div className="md-toggle">
            <button
              type="button"
              className={!inPreview ? "active" : ""}
              onClick={() => setPreviewMode((prev) => ({ ...prev, [active!.tabId]: false }))}
            >
              {t("md.edit")}
            </button>
            <button
              type="button"
              className={inPreview ? "active" : ""}
              onClick={() => setPreviewMode((prev) => ({ ...prev, [active!.tabId]: true }))}
            >
              {t("md.preview")}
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
              tab.binary ? (
                <div className="editor-empty">
                  <p>{t("ed.binary")}</p>
                  <p className="dim">{tab.path}</p>
                </div>
              ) : tab.content === null ? (
                <div className="editor-empty">{t("ed.loading")}</div>
              ) : (
                <>
                  <div style={{ display: previewMode[tab.tabId] ? "none" : "block", height: "100%" }}>
                    <FilePane
                      tabId={tab.tabId}
                      path={tab.path}
                      content={tab.content}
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
                    />
                  </div>
                  {previewMode[tab.tabId] && (
                    <MarkdownPreview
                      content={previewSrc[tab.tabId] ?? tab.content}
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
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
