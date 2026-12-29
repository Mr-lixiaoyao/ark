import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
import { installImeCommitNormalizer } from "./ime-commit";
import { installResizeCursor } from "./resize-cursor";

// macOS overlay 标题栏下给红绿灯留出左侧空间（对应 styles.css 的 body[data-platform="macos"] 规则）
if (/mac/i.test(navigator.platform) || navigator.userAgent.includes("Macintosh")) {
  document.body.dataset.platform = "macos";
  const uninstall = installResizeCursor();
  import.meta.hot?.dispose(uninstall);
}

// 输入法在 WKWebView 里切中英文时会原样提交带分隔空格的原始拼音（详见 ime-commit.ts），
// 装在渲染之前，保证终端与编辑器两处都吃到
installImeCommitNormalizer();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
