# Changelog

Ark 的版本变更记录。版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

### 新增

- Git stash：保存当前改动（可选包含未跟踪文件）、查看列表、应用 / 弹出 / 删除。
- merge / rebase 冲突收尾：Git 面板常驻冲突横幅，显示未解决冲突数，支持「继续 / 中止」。
- hot exit：退出时保存未保存的本地文本缓冲，下次启动自动恢复（磁盘有变时提示外部修改）。
- diff 标签会随保存 / 外部改动 / 切回标签重读非脏内容。

### 改进

- 新应用图标「折光帆」：更深的蓝色渐变、折纸帆的折面与光影，水波带上 commit 节点；源文件在 `src-tauri/icons/icon-source.svg`，favicon 同步替换。
- 应用图标跟随主题切换：浅色「浅色纸帆」、深色「折光帆」（运行期替换 NSApplication 的 Dock 图标，主题设「跟随系统」时随系统明暗变化）；设置 → 外观里加「应用图标跟随主题」开关可关闭（关闭即用默认折光帆）。

### 修复

- 保存文件、状态栏切分支后 Git 面板不刷新。
- 保存写盘期间继续输入会被误标为已保存（再按 ⌘S 被忽略、关闭不确认）。
- 删除仍打开且有未保存改动的文件时没有拦截，未保存内容随标签一起丢失。
- diff 标签的脏态每输入一个字符都会重建 tabs、触发 App 全量重渲染。
- 文件名含 pathspec magic（如 `:(glob)**`）时单文件暂存 / 丢弃会展开到全仓。
- 仓库子目录作为项目根时绕过 status 缓存；watcher 快速切换项目时旧监听器可能覆盖新监听器；读取 secrets 配置出错会被误当空配置。

## [0.2.0] - 2026-12-23

首个打 tag 发布的版本：在原有本地多仓库 Git 工作台之上，加入 SSH / SFTP 远程主机。

### 新增

- **SSH / SFTP 远程主机**
  - 主机库：分组、搜索、拖拽排序、从 WindTerm 一键导入会话。
  - SSH 终端：复用底部终端面板、多格布局、IME 与主题；断线后原地重连，终端聚焦时按 Enter 直接重连，不再新开重复标签。
  - 右侧远程文件栏：SFTP 懒加载目录树、面包屑、刷新、新建文件/文件夹、重命名、删除，可与本地文件树同时打开。
  - 上传 / 下载：进度、取消、失败重试；支持把本地文件拖进远程文件栏上传。
  - 远程编辑：文本文件双击进 Monaco，⌘S 经 SFTP 写回；带版本戳冲突检查与主机徽标。
  - 终端目录同步：终端 `cd` 后右侧文件树跟随当前目录（OSC 7 / OSC 9;9 + `cd` 输入兜底）。
  - 终端语义高亮：URL、IP、路径、数字与状态词上色。
- **连接生命周期**：`ConnectionRegistry` 管理终端与远程标签 lease；有远程标签时用 keepalive 保住 ControlMaster，退出时清理控制目录。
- README 重写，补充 SSH / SFTP 功能与使用说明。
- 发版流程：重写 release workflow，新增 PR / main CI，补齐 CHANGELOG 与版本校验。

### 修复 / 改进

- 修复右栏手动导航（面包屑 / 上一级）被终端 cwd 同步立刻拉回的问题；同步请求改为一次性消费。
- 修复写操作后子目录缓存不失效的问题。
- 修复远程文件里 Ctrl+点击路径打开本地文件、远程 Markdown 仍跑预览同步、重载/保留修改误用本地文件的问题。
- 修复会话注册前到达的 SSH 输出未参与密码自动填充与 CWD 解析的问题。
- 修复 `sftp_rename` 可覆盖已有目标的问题；`app_close` 现在会清理 SSH 控制目录。
- 清理临时截图产物并补齐 `.gitignore` 规则。

### 构建与发布

- 版本统一升到 `0.2.0`（`package.json` / `Cargo.toml` / `tauri.conf.json`）。
- release workflow 在 tag 上先跑 `npm run check`，校验 tag 与版本一致，再在 `macos-15-intel` runner 上构建 universal（Apple Silicon + Intel）`.app` + `.dmg` 并生成 draft release。
- 无 Apple 证书时自动使用 ad-hoc 签名并标记 pre-release；配置证书后可走正式签名与公证。

[0.2.0]: https://github.com/Mr-lixiaoyao/ark/releases/tag/v0.2.0
