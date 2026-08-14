import React from "react";
import ReactDOM from "react-dom/client";
import "./monaco-setup";
import App from "./App";
import "./styles.css";

// macOS overlay 标题栏下给红绿灯留出左侧空间（对应 styles.css 的 body[data-platform="macos"] 规则）
if (/mac/i.test(navigator.platform) || navigator.userAgent.includes("Macintosh")) {
  document.body.dataset.platform = "macos";
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
