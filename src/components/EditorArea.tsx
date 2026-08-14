import { useCallback, useEffect, useRef } from "react";
import Editor, { DiffEditor } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import { langForPath } from "../lang";
import { useT } from "../i18n";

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
    }
  | {
      kind: "diff";
      /** 标签唯一标识：diff = 路径 + @@diff（允许与文件标签共存） */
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
  loading: boolean;
  externalModified: boolean;
  theme: "light" | "dark";
  fontSize: number;
  tabSize: number;
  minimap: boolean;
  wordWrap: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onEdit: (tabId: string, content: string) => void;
  onSave: () => void;
  /** diff tab 保存：内容直接从编辑器实例读取（diff 非受控） */
  onSaveDiff: (tabId: string, content: string) => void;
  /** diff tab 内容变化时同步 dirty 状态（与初始快照对比，避免库初始 setValue 误判） */
  onDiffDirtyChange: (tabId: string, dirty: boolean) => void;
  onReloadExternal: () => void;
}

export function EditorArea({
  tabs,
  activeTabId,
  loading,
  externalModified,
  theme,
  fontSize,
  tabSize,
  minimap,
  wordWrap,
  onSelectTab,
  onCloseTab,
  onEdit,
  onSave,
  onSaveDiff,
  onDiffDirtyChange,
  onReloadExternal,
}: Props) {
  const t = useT();
  const active = tabs.find((t) => t.tabId === activeTabId) ?? null;
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);

  // 设置变更时显式同步到 Monaco 实例（仅改 props 不一定生效）
  useEffect(() => {
    const opts = {
      fontSize,
      tabSize,
      minimap: { enabled: minimap },
      wordWrap: (wordWrap ? "on" : "off") as "on" | "off",
    };
    editorRef.current?.updateOptions(opts);
    diffRef.current?.updateOptions(opts);
  }, [fontSize, tabSize, minimap, wordWrap]);

  /// 保存：diff tab 从编辑器读最新内容，普通文件走 onSave
  const saveActive = useCallback(() => {
    if (active?.kind === "diff" && diffRef.current) {
      onSaveDiff(active.tabId, diffRef.current.getModifiedEditor().getValue());
    } else {
      onSave();
    }
  }, [active, onSave, onSaveDiff]);

  if (tabs.length === 0 || !active) {
    return (
      <div className="editor-empty">
        <div className="editor-empty-title">Ark</div>
        <p>{t("ed.empty")}</p>
        <p className="dim">{t("ed.emptyHint")}</p>
      </div>
    );
  }

  if (active.kind === "file" && active.binary) {
    return (
      <div className="editor-empty">
        <p>{t("ed.binary")}</p>
        <p className="dim">{active.path}</p>
      </div>
    );
  }

  return (
    <div className="editor-wrap">
      <div className="tab-bar">
        {tabs.map((tab) => (
          <span
            key={tab.tabId}
            className={`tab ${tab.tabId === activeTabId ? "active" : ""}`}
            onClick={() => onSelectTab(tab.tabId)}
          >
            <span className="tab-name">{tab.kind === "diff" ? "⇋ " : ""}{tab.name}</span>
            {tab.dirty && <span className="tab-dirty" title={t("ed.dirty")}>●</span>}
            <span
              className="tab-close"
              title={t("ed.close")}
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(tab.tabId);
              }}
            >
              ×
            </span>
          </span>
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
      {active.kind === "diff" && (
        <div className="diff-hint">
          {t("ed.diffHint")}
        </div>
      )}
      <div className="editor-host">
        {active.kind === "diff" ? (
          <DiffEditor
            key={active.tabId}
            original={active.head}
            modified={active.worktree}
            language={langForPath(active.path)}
            theme={theme === "dark" ? "vs-dark" : "light"}
            onMount={(ed) => {
              diffRef.current = ed;
              ed.getModifiedEditor().addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveActive());
              ed.getModifiedEditor().onDidChangeModelContent(() => {
                const v = ed.getModifiedEditor().getValue();
                onDiffDirtyChange(active.tabId, v !== active.worktree);
              });
            }}
            options={{
              automaticLayout: true,
              fontSize,
              minimap: { enabled: minimap },
              wordWrap: wordWrap ? "on" : "off",
              renderSideBySide: true,
              originalEditable: false,
            }}
          />
        ) : loading || active.content === null ? (
          <div className="editor-empty">{t("ed.loading")}</div>
        ) : (
          <Editor
            key={active.tabId}
            height="100%"
            theme={theme === "dark" ? "vs-dark" : "light"}
            language={langForPath(active.path)}
            value={active.content}
            onChange={(v) => onEdit(active.tabId, v ?? "")}
            onMount={(editor) => {
              editorRef.current = editor;
              editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveActive());
            }}
            options={{
              readOnly: false,
              fontSize,
              tabSize,
              minimap: { enabled: minimap },
              wordWrap: wordWrap ? "on" : "off",
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        )}
      </div>
    </div>
  );
}
