# Ark（方舟）

本地多项目 Git 管理软件 —— 一条"方舟"装下你所有项目：集中管理本机多个 Git 仓库，提供文件编辑、Git 提交/推送/拉取、远程更新提醒。

> **M1–M5 已完成**：应用壳 + 项目列表 + 文件树（.gitignore 过滤 + git 状态着色）+ Monaco 编辑器（编辑/保存/多标签/外部修改检测/行内 Git 改动标记/项目级 TS 智能提示）+ Git 面板（变更/diff/暂存/提交/推送/拉取/分支/历史）+ 远程更新提醒（定时 fetch + 系统通知 + 圆点去重）+ 命令面板 ⌘⇧P + 全局搜索 ⌘⇧F。完整设计见 [DESIGN.md](DESIGN.md)。

## 运行

```bash
npm install
npm run tauri dev
```

提交前可运行统一质量检查（前端测试/构建、Rust 测试/Clippy、diff 格式检查）：

```bash
npm run check
```

## 功能速览

- **项目**：添加/移除 Git 项目文件夹，卡片显示分支、脏文件数、远程更新圆点，最近打开排序
- **文件**：.gitignore 过滤的文件树，git 状态着色，点击在 Monaco 中查看/编辑（多标签，行内 Git 改动标记，TS/JS 项目级跳转与补全，⌘P 快速打开、⌘⇧F 全局搜索、⌘⇧P 命令面板）
- **编辑手感**：括号着色/折叠/多光标（⌘D）/格式化（⇧⌥F）/跳行（Ctrl+G）/行注释（⌘/）/面包屑路径/状态栏光标行列（对齐 VS Code 常用快捷键）
- **Git**：底部面板 —— 变更列表、diff、暂存/取消暂存、提交、推送/拉取、分支切换、提交历史（网络操作复用 macOS keychain/SSH 凭据）
- **远程提醒**：启动 + 每 10 分钟自动 fetch，远程有新提交时系统通知 + 卡片橙色圆点（SQLite 去重不重复打扰）

## 技术栈

Tauri 2（Rust）· React + TypeScript + Vite · Monaco Editor · git2（本地读）+ git CLI（写与网络操作）· SQLite（rusqlite）· ignore crate · notify

## 里程碑

- M1 ✅ 骨架 + 项目列表 + 文件树 + 徽标 + 持久化
- M2 ✅ 编辑器（编辑/保存/多标签/外部修改检测）
- M3 ✅ Git 核心（status/diff/暂存/提交/推送/拉取/分支/历史）
- M4 ✅ 远程更新提醒（poller + 通知 + 去重）
- M5 🔄 打磨（图标/打包 ✅，Windows 真机验证待办）

## 正式安装包（macOS）

```bash
npm run tauri build   # 产出 src-tauri/target/release/bundle/
```

- `dmg/Ark_0.1.0_aarch64.dmg` — 安装镜像（双击挂载拖入 Applications）
- `macos/Ark.app` — 应用本体（注意与 `tauri dev` 单实例互斥，先退出 dev 版）
