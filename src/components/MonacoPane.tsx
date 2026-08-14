import Editor from "@monaco-editor/react";
import { langForPath } from "../lang";

export interface OpenFile {
  name: string;
  path: string;
  content: string | null;
  binary: boolean;
}

export function MonacoPane({ file, loading }: { file: OpenFile | null; loading: boolean }) {
  if (!file) {
    return (
      <div className="editor-empty">
        <div className="editor-empty-title">Ark</div>
        <p>从左侧选择一个文件以预览</p>
        <p className="dim">M1：只读预览 · 编辑与保存将在 M2 开放</p>
      </div>
    );
  }
  if (file.binary) {
    return (
      <div className="editor-empty">
        <p>二进制文件，暂不支持预览</p>
        <p className="dim">{file.path}</p>
      </div>
    );
  }
  if (loading || file.content === null) {
    return <div className="editor-empty">加载中…</div>;
  }
  return (
    <div className="editor-wrap">
      <div className="tab-bar">
        <span className="tab active">
          {file.name}
          <span className="tab-readonly">只读</span>
        </span>
      </div>
      <div className="editor-host">
        <Editor
          key={file.path}
          height="100%"
          theme="vs-dark"
          language={langForPath(file.path)}
          value={file.content}
          options={{
            readOnly: true,
            fontSize: 13,
            tabSize: 2,
            minimap: { enabled: true },
            scrollBeyondLastLine: false,
            automaticLayout: true,
          }}
        />
      </div>
    </div>
  );
}
