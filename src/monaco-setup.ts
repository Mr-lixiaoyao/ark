import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import { defineArkMonacoThemes } from "./monaco-theme";
// monaco-editor 0.53+ 的 exports 映射要求省略 esm/vs/ 前缀（"./*.js" -> "esm/vs/*.js"）
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker.js?worker";
import JsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import CssWorker from "monaco-editor/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker.js?worker";

// 本地打包 Monaco worker（不走 CDN，离线可用），Vite `?worker` 导入
(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === "typescript" || label === "javascript") return new TsWorker();
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    return new EditorWorker();
  },
};

loader.config({ monaco });

// 自定义主题要在任何 <Editor> 挂载前注册（组件里只传主题名）
defineArkMonacoThemes(monaco);
