import { useEffect, useRef, useState } from "react";
import Editor, { DiffEditor } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import "../monaco-setup";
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
  externalModified: boolean;
  theme: "light" | "dark";
  fontSize: number;
  tabSize: number;
  minimap: boolean;
  wordWrap: boolean;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onEdit: (tabId: string, content: string) => void;
  /** 保存指定标签（编辑器实例各自绑定自己的 tabId，非活动标签也能正确保存） */
  onSave: (tabId: string) => void;
  onSaveDiff: (tabId: string, content: string) => void;
  onDiffDirtyChange: (tabId: string, dirty: boolean) => void;
  onReloadExternal: () => void;
}

type EditorInstance = monaco.editor.IStandaloneCodeEditor | monaco.editor.IStandaloneDiffEditor;

function isDiff(ed: EditorInstance): ed is monaco.editor.IStandaloneDiffEditor {
  return "getModifiedEditor" in ed;
}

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
        ed.getModifiedEditor().addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          onSaveDiff(tab.tabId, ed.getModifiedEditor().getValue());
        });
        ed.getModifiedEditor().onDidChangeModelContent(() => {
          const v = ed.getModifiedEditor().getValue();
          cache.set(tab.tabId, v);
          onDiffDirtyChange(tab.tabId, v !== tab.worktree);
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
  onEdit,
  onSave,
  onSaveDiff,
  onDiffDirtyChange,
  onReloadExternal,
}: Props) {
  const t = useT();
  const active = tabs.find((t) => t.tabId === activeTabId) ?? null;
  // 每个 tab 一个编辑器实例：常驻挂载（非活动 display:none），保留光标/滚动/撤销栈
  const editors = useRef<Map<string, EditorInstance>>(new Map());
  const diffCache = useRef<Map<string, string>>(new Map());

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

  // 关闭的标签：清理编辑器引用与 diff 内容缓存（避免重新打开读到旧内容）
  useEffect(() => {
    const ids = new Set(tabs.map((t) => t.tabId));
    for (const id of [...editors.current.keys()]) {
      if (!ids.has(id)) editors.current.delete(id);
    }
    for (const id of [...diffCache.current.keys()]) {
      if (!ids.has(id)) diffCache.current.delete(id);
    }
  }, [tabs]);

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
                <Editor
                  height="100%"
                  theme={theme === "dark" ? "vs-dark" : "light"}
                  language={langForPath(tab.path)}
                  value={tab.content}
                  onChange={(v) => onEdit(tab.tabId, v ?? "")}
                  onMount={(editor) => {
                    editors.current.set(tab.tabId, editor);
                    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => onSave(tab.tabId));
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
