# Ark（方舟）

本地多项目 Git 工作台 —— 一条"方舟"装下你所有仓库：项目总览、文件浏览、Monaco 编辑、完整 Git 变更流程、可拆分终端、全局搜索，全在一个原生窗口里。

同时管着本机十几个仓库时，不用再开一排编辑器窗口：把项目目录加进 Ark，它会记住每个仓库的分支、改动数、远程领先/落后，远程有新提交时用系统通知提醒你。

- 桌面壳 Tauri 2（Rust），界面 React + TypeScript，macOS 优先（架构对 Windows 无特殊假设，但未做真机验证）
- 中 / 英双语，浅色 / 深色 / 跟随系统三套外观
- 所有网络与写操作复用系统 git 与 keychain/SSH 凭据，**不需要在应用里存 GitHub token**

## 功能

### 项目

- **项目总览**：欢迎页 + 最近项目；卡片显示当前分支、改动文件数、远程领先/落后、未跟踪/冲突数量
- 添加本地目录、**克隆远程仓库**（克隆完直接进项目）
- 每个项目独立的工作区：文件浏览 / 变更视图 / 打开的标签 / 终端会话
- 项目内可切换 Git 仓库（一个目录里嵌套多个仓库时按需选择）

### 文件浏览

- 遵循 `.gitignore` 的文件树，git 状态着色（新增 / 修改 / 删除 / 重命名 / 冲突各自的颜色），可选显示隐藏文件
- 排序：名称 / 修改时间 / 类型；过滤框按名字筛节点；一键折叠全部、刷新
- 新建文件 / 新建文件夹、**内联重命名**、删除（移入废纸篓，⌘Z 撤销）
- 复制 / 剪切 / 粘贴、拖拽移动到目录（按住 ⌥ 为复制）、在访达中显示、复制路径 / 相对路径
- 键盘导航：上下移动、左右展开收起、回车打开，配合过滤框可纯键盘走树
- "外部文件"区：从项目外拖进来的文件不会被塞进项目，单独列出
- 文件变化由 watcher 驱动**增量刷新**：保存文件不会让整棵树塌掉重来

### 编辑

- Monaco：语法高亮、多光标、代码折叠、括号着色、缩进参考线、行内 **Git 改动标记**（左侧 gutter）
- 多标签、脏标记、外部修改检测（文件被别的工具改过时横幅提示：重新加载 / 保留我的修改）
- 面包屑路径、状态栏行列与缩进、⌘P 快速打开、跳行（Ctrl+G）、格式化（⇧⌥F）
- **Markdown 预览**（渲染 + 净化），大文档不自动进预览，避免"打开即卡"
- **二进制预览**：图片、PDF、音频、视频、Word / Excel / PowerPoint（Office 文档本地解析，不上传）
- **LSP**：按项目语言自动起 `rust-analyzer` / `clangd` / `gopls` / `basedpyright`，提供跳转与补全（设置里可调 LSP 模式）

### Git

- 变更列表按"已暂存 / 未暂存"分组，单文件 diff，暂存 / 取消暂存 / 全部暂存
- **丢弃更改**（单文件或全部，带二次确认）
- 提交：手写或 **AI 生成提交信息**（OpenAI 兼容接口，可配 base URL / 模型 / key），提交 / 提交并推送 / 提交并同步
- 推送、拉取、fetch、同步、设置上游、发布新分支
- 分支：新建、切换、重命名、删除、合并（merge / rebase 策略可选）
- 历史：提交列表 + 展开查看该提交的文件与增删统计，复制 hash，**撤销最近一次提交**（改动留在暂存区，不丢东西）
- 远程：添加 / 移除 / 修改 URL；鉴权复用系统 git 凭据，需要 token 时弹窗填写并可记住
- 忽略文件（右键写入 `.gitignore`）

### 终端

- 真实 PTY（`portable-pty`），支持多格布局：单格 / 左右 / 上下 / 网格
- 每格可开多个会话，会话可拖到别的格里；⌘D 向右拆、⌘⇧D 向下拆
- 中文输入法做了专门处理（确认候选词时不会把拼音发给 PTY）

### 搜索与命令

- **⌘P 快速打开**：按文件名模糊找（带取消的热路径，输入再快也不堆任务）
- **⌘⇧F 全局搜索**：全仓 grep，结果按文件分组、命中行居中裁切并高亮
- **⌘⇧P 命令面板**：切换视图、刷新、检查远程等常用动作

### 远程提醒

- 启动后与固定间隔（可配）自动 fetch，远程有新提交时：系统通知 + 项目卡片圆点
- SQLite 去重，同一条提交不会反复打扰

### 外观与设置

- 三套外观：浅色 / 深色 / 跟随系统；界面用"纸栈"式材质（桌面 + 浮起面板），底部面板固定深色、不随主题翻转
- 可拖拽的侧栏宽度与底部面板高度（拖动期间不写状态、不写库，松手才提交一次）
- 设置项：主题、语言、字号、缩进、自动换行、小地图、侧栏折叠、LSP 模式、远程轮询间隔、AI 服务

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 快速打开文件 | ⌘P |
| 全局搜索 | ⌘⇧F |
| 命令面板 | ⌘⇧P |
| 文件浏览视图 | ⌘⇧E |
| 变更视图 | ⌃⇧G |
| 显示 / 隐藏侧栏 | ⌘B |
| 显示 / 隐藏底部面板 | ⌘J |
| 切换标签页 | ⌃Tab |
| 切换终端面板 | ⌃ + &#96;（反引号） |
| 拆分终端（焦点在终端时） | ⌘D / ⌘⇧D |
| 设置 | ⌘, |
| 保存 | ⌘S |

编辑器内沿用 VS Code 习惯：⌘D 多光标选下一个、⌘/ 行注释、⇧⌥F 格式化、Ctrl+G 跳行。

## 运行

```bash
npm install
npm run tauri dev        # 开发运行（会与已安装的 Ark.app 抢单实例锁，先退出后者）
```

提交前的统一检查（前端测试 / 构建、Rust 测试 / Clippy、diff 格式检查）：

```bash
npm run check
```

> 从 launchd 启动的 GUI 看不到终端 PATH；`cargo` 不在 PATH 时用
> `PATH="$HOME/.cargo/bin:$PATH" npm run check`。

## 打包与安装（macOS）

```bash
npm run tauri build      # 产出 src-tauri/target/release/bundle/
./scripts/install-app.sh # 构建 release、装到 /Applications 并重新注册 LaunchServices
```

- `dmg/Ark_0.1.0_aarch64.dmg` —— 安装镜像（双击挂载拖入 Applications）
- `macos/Ark.app` —— 应用本体

要让 Finder 的"打开方式"认到 Ark，必须走 `scripts/install-app.sh`（它会跑 `lsregister`）；手动拷贝 `.app` 会污染 LaunchServices 记录。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面壳 | Tauri 2（Rust 承担核心逻辑，前端只做界面） |
| 前端 | React 19 + TypeScript + Vite |
| 编辑器 | Monaco（worker 本地打包，不走 CDN） |
| 终端 | xterm.js + portable-pty |
| Git 读 | git2（libgit2，关闭 ssh/https 特性，纯本地只读） |
| Git 写 / 网络 | 系统 git CLI（复用 keychain、SSH 配置，GitHub / GitLab / Gitee 通吃） |
| 文件树 | `ignore` crate（原生遵循 .gitignore / 全局 exclude） |
| 文件监听 | `notify` |
| 存储 | SQLite（rusqlite bundled，WAL） |
| 文档预览 | marked + DOMPurify（Markdown）、mammoth / SheetJS（Office） |

设计取舍与接口约定见 [DESIGN.md](DESIGN.md)。

## 目录结构

```
ark/
├── src/                    # 前端
│   ├── App.tsx             # 布局与状态编排
│   ├── api.ts              # 唯一 IPC 通道（所有 invoke 封装在这）
│   ├── styles.css          # 全部样式与主题 token
│   └── components/         # 文件树 / 编辑器 / Git 面板 / 终端 / 设置…
├── src-tauri/
│   └── src/                # Rust：git / files / projects / watcher / lsp / terminal / ai …
└── scripts/                # 安装与打包脚本
```

## 已知限制

- **单实例**：同一时间只允许一个 Ark 进程，`tauri dev` 与安装版互斥
- 未保存的编辑缓冲在应用退出时不会持久化（重启后需要重新打开文件）
- 文本文件打开上限 16 MB，Office 文档 64 MB；超过 512 KB 的 Markdown 不自动进预览
- LSP 依赖本机已安装对应语言服务器，未安装时降级为基础高亮，不影响编辑
- AI 提交信息需要自备 OpenAI 兼容服务的 key，不配置也不影响其它功能
- Windows 侧未做真机验证
