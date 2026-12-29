<div align="center">

# Ark · 方舟

**一个窗口，装下你的所有 Git 仓库、终端和远程主机。**

![macOS](https://img.shields.io/badge/macOS-first-111111?style=for-the-badge&logo=apple&logoColor=white)
![Tauri 2](https://img.shields.io/badge/Tauri-2-24C8DB?style=for-the-badge&logo=tauri&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-core-DEA584?style=for-the-badge&logo=rust&logoColor=black)
![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)

[为什么用 Ark](#为什么用-ark) · [功能](#功能) · [快捷键](#快捷键) · [运行](#运行) · [打包与安装](#打包与安装)

</div>

Ark（方舟）是为「本机十几个仓库 + 好几台 SSH 主机」准备的本地多项目 Git 工作台。项目、Git、编辑器、终端、远程文件都在一个原生 macOS 窗口里，不用再开一排编辑器窗口。

> **新：SSH / SFTP 远程主机**
> 左侧主机库 → 底部 SSH 终端 → 右侧 SFTP 文件栏。终端 `cd`，文件树跟着走；远程文本文件双击进 Monaco，`⌘S` 写回；断线后回车原地重连。

## 为什么用 Ark

| 你现在的日常 | 在 Ark 里 |
| --- | --- |
| 一排编辑器窗口，翻哪个仓库有改动 | 一个项目总览：分支、脏文件数、远程落后数一眼看完 |
| 终端 / Git GUI / 文件管理器来回切 | 文件树、diff、暂存、提交、push / pull、分支与历史同窗完成 |
| 另开 SFTP 工具才能看服务器文件 | 左侧主机库 + 底部 SSH 终端 + 右侧远程文件栏；改远程文本仍是同一个 Monaco |
| 每加一个功能就多一个 Electron 窗口 | Tauri 2 + Rust 核心，原生窗口、本地优先 |

- **不登录，不用另配 GitHub Token**：push / pull 走系统 `git`，直接复用 keychain、SSH 配置和已有凭据。
- **本地优先**：项目、设置、会话都在本机 SQLite。没有账号体系，没有云端依赖；除了你自己配置的 AI 提交信息接口，数据不出本机。
- **一个窗口**：左侧活动栏切换项目 / 文件 / 变更 / 主机，中间编辑器，右侧远程文件栏，底部终端 / 日志 / 搜索。

## 功能

### 项目

- **项目总览**：最近项目卡片显示当前分支、改动文件数、远程领先 / 落后、未跟踪 / 冲突数量
- 添加本地目录、**克隆远程仓库**（克隆完直接进项目）
- 每个项目独立的工作区：文件浏览 / 变更视图 / 打开的标签 / 终端会话；上次的工作现场会恢复
- 项目内可切换 Git 仓库（目录里嵌套多个仓库时按需选择）

### 文件浏览

- 遵循 `.gitignore` 的文件树，git 状态着色（新增 / 修改 / 删除 / 重命名 / 冲突），可选显示隐藏文件
- 排序：名称 / 修改时间 / 类型；过滤框按名字筛节点；一键折叠全部、刷新
- 新建文件 / 新建文件夹、**内联重命名**、删除（移入废纸篓，⌘Z 撤销）
- 复制 / 剪切 / 粘贴、拖拽移动到目录（按住 ⌥ 为复制）、在访达中显示、复制路径 / 相对路径
- 键盘导航：上下移动、左右展开收起、回车打开，配合过滤框可纯键盘走树
- 「项目外文件」区：从项目外拖进来的文件不会被塞进项目，单独列出
- 文件变化由 watcher 驱动**增量刷新**：保存文件不会让整棵树塌掉重来

### 编辑与预览

- Monaco：语法高亮、多光标、代码折叠、括号着色、缩进参考线、行内 **Git 改动标记**（左侧 gutter）
- 多标签、脏标记、外部修改检测（文件被别的工具改过时横幅提示：重新加载 / 保留我的修改）
- 面包屑路径、状态栏行列与缩进、⌘P 快速打开、跳行（Ctrl+G）、格式化（⇧⌥F）
- **Markdown 预览**（渲染 + 净化）；大文档不自动进预览，避免「打开即卡」
- **二进制预览**：图片、PDF、音频、视频、Word / Excel / PowerPoint（Office 文档本地解析，不上传）
- **LSP**：按项目语言自动起 `rust-analyzer` / `clangd` / `gopls` / `basedpyright`，提供跳转与补全（设置里可调 LSP 模式）

### Git 工作台

- 变更列表按「已暂存 / 未暂存」分组，单文件 diff，暂存 / 取消暂存 / 全部暂存
- **丢弃更改**（单文件或全部，带二次确认）
- 提交：手写或 **AI 生成提交信息**（OpenAI 兼容接口，可配 base URL / 模型 / key）；提交 / 提交并推送 / 提交并同步
- 推送、拉取、fetch、同步、设置上游、发布新分支
- 分支：新建、切换、重命名、删除、合并（merge / rebase 策略可选）
- 历史：提交列表 + 展开查看该提交的文件与增删统计，复制 hash，**撤销最近一次提交**（改动留在暂存区，不丢东西）
- 远程：添加 / 移除 / 修改 URL；鉴权复用系统 git 凭据，需要 token 时弹窗填写并可记住
- 忽略文件（右键写入 `.gitignore`）

### 终端

- 真实 PTY（`portable-pty`），支持多格布局：单格 / 左右 / 上下 / 网格；一键四格
- 每格有自己的会话标签，可在同格开多个会话；会话可拖到别的格；⌘D 向右拆、⌘⇧D 向下拆
- 中文输入法专门处理（确认候选词时不会把拼音发给 PTY）
- 终端语义高亮：URL、IP、路径、数字和状态词上色；只处理当前 viewport，不改写 PTY 输出

### SSH / SFTP 远程主机

- **主机库**：分组、搜索、拖拽排序、显示名；支持从 WindTerm 一键导入会话
- **分组管理**：新建或编辑主机时，选择已有分组或输入新名称，保存后自动创建缺少的分组。输入 `研发>测试` 可创建多级分组。右键分组可添加主机、重命名、移动、复制或导入。移动时保留原名。复制不包含已保存的密码。确认删除分组会同时删除子分组、其中的主机和 Ark 保存的对应密码，不影响远程文件或系统 SSH 配置。
- **导入系统 SSH 配置**：点击 SSH 标题栏的「＋」或右键列表空白处，选择「导入」→「系统 SSH 配置…」。空列表可直接点击「导入系统 SSH 配置」。新别名默认全选，可取消勾选。读取用户目录下的 `.ssh/config` 和常用 `Include` 路径，跳过通配规则和已有别名。Ark 只保存别名，连接时仍需保留原配置。
- 目标可以直接填 `user@host`、端口和私钥，也可以用 `~/.ssh/config` 里的别名；系统 OpenSSH 的 ProxyJump、ssh-agent、FIDO、known_hosts 原样生效
- **SSH 终端**：复用底部终端面板、多格布局、IME、主题；连接成功一次，认证交给 OpenSSH；断开后**原地重连**（回车即可），旧会话不会再多占一个标签
- **右侧远程文件栏**：SFTP 懒加载目录树、面包屑、上一级、刷新、失败重试；和左侧本地文件树可以同时开着、互相对照
- 新建文件 / 文件夹、重命名、删除、复制远程路径；**上传 / 下载**、进度、取消、失败重试、从访达或左侧文件树拖入文件和文件夹到远程栏或已连接的 SSH 终端上传。拖到中间编辑区按原路径打开文件，不导入项目
- **远程编辑**：双击文本文件进 Monaco，⌘S 走 SFTP 写回；保存前比较版本戳，远端被改过会拒绝覆盖；标签上带主机徽标
- **终端目录同步**：终端 `cd` 后右侧文件树跟随当前 cwd（支持 OSC 7 / OSC 9;9，带 `cd` 输入兜底）；切换 SSH 会话也会切到该会话的目录
- WindTerm 风格语义高亮、密码输入自动填充、主机密码可选择保存在本机 0600 配置文件中

### 搜索与命令

- **⌘P 快速打开**：按文件名模糊找（带取消的热路径，输入再快也不堆任务）
- **⌘⇧F 全局搜索**：全仓 grep，结果按文件分组、命中行居中裁切并高亮
- **⌘⇧P 命令面板**：切换视图、刷新、检查远程等常用动作

### 远程提醒

- 启动后与固定间隔（可配）自动 fetch，远程有新提交时：系统通知 + 项目卡片圆点
- SQLite 去重，同一条提交不会反复打扰

### 外观与设置

- 三套外观：浅色 / 深色 / 跟随系统；界面用「纸栈」式材质，底部面板固定深色、不随主题翻转
- 可拖拽的侧栏宽度、底部面板高度、右侧远程栏宽度与传输区高度（拖动期间不写状态，松手才提交一次）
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
| 重连断开的 SSH 终端（终端有焦点） | Enter |
| 设置 | ⌘, |
| 保存 | ⌘S |

编辑器内沿用 VS Code 习惯：⌘D 多光标选下一个、⌘/ 行注释、⇧⌥F 格式化、Ctrl+G 跳行。

## 运行

需要 macOS、Node.js 20.19+（20.x）或 22.12+，以及 Rust stable（锁定依赖至少要求 1.89）。macOS 自带 OpenSSH，没有额外依赖。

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

## 打包与安装

v0.2.4 之后，GitHub Releases 暂时只提供 **Apple Silicon（ARM64）** 安装包。

Intel Mac 用户可下载对应版本的源码，安装上文列出的依赖、Xcode 命令行工具和 CMake，然后在项目根目录运行以下命令。安装脚本会使用本机架构，在 Intel Mac 上生成 x86_64 版本。

```bash
npm ci
./scripts/install-app.sh
```

如果只需要安装包，运行 `npm ci` 后执行以下命令即可跳过本机安装。

```bash
npm run tauri build -- --bundles app,dmg
```

产物位于 `src-tauri/target/release/bundle/` 下的 `macos/Ark.app` 和 `dmg/Ark_*.dmg`。

要让 Finder 的「打开方式」认到 Ark，必须走 `scripts/install-app.sh`（它会跑 `lsregister`）；手动拷贝 `.app` 会污染 LaunchServices 记录。

安装脚本会把最近两份备份保存在 `~/Library/Application Support/com.ark.manager/Backups.noindex/`，并只刷新 Ark 的 Spotlight 索引。已有进程需要正常退出再打开，才能加载新版本的 Dock 主题图标。

修改桌面图标时，替换 `src-tauri/icons/theme/` 下的 `dark-source.png` 和 `light-source.png`（正方形原图，底板铺满画布，外沿约 1.7% 会被裁掉），运行 `npm run icons`，并一起提交生成的资源。桌面默认用白底深帆。macOS 用 `ArkTwinSailLight.icns` 和深浅两套 Dock PNG，主体占 824/1024。Windows 用 `icon.ico`，按 [Win32 图标尺寸表](https://learn.microsoft.com/windows/apps/design/style/iconography/app-icon-construction) 适配标题栏、任务栏和开始菜单。不要直接用 `tauri icon` 覆盖整个资源目录。

版本号规则、Apple 签名 secrets 与 GitHub Actions 自动发版步骤见 [docs/releasing.md](docs/releasing.md)。

## 技术栈

| 层 | 选型 |
| --- | --- |
| 桌面壳 | Tauri 2（Rust 承担核心逻辑，前端只做界面） |
| 前端 | React 19 + TypeScript + Vite |
| 编辑器 | Monaco（worker 本地打包，不走 CDN） |
| 终端 | xterm.js + portable-pty |
| Git 读 | git2（libgit2，关闭 ssh/https 特性，纯本地只读） |
| Git 写 / 网络 | 系统 git CLI（复用 keychain、SSH 配置，GitHub / GitLab / Gitee 通吃） |
| SSH / SFTP | 系统 OpenSSH（ControlMaster 复用）+ openssh-sftp-client（纯 SFTP 协议，不引入加密依赖） |
| 文件树 | `ignore` crate（原生遵循 .gitignore / 全局 exclude） |
| 文件监听 | `notify` |
| 存储 | SQLite（rusqlite bundled，WAL） |
| 文档预览 | marked + DOMPurify（Markdown）、mammoth / SheetJS（Office） |

设计取舍与接口约定见 [DESIGN.md](DESIGN.md)、[SSH/SFTP 方案](docs/ssh-sftp.md)、[SSH/SFTP 前端布局](docs/ssh-sftp-ui.md)。

## 目录结构

```
ark/
├── src/                    # 前端
│   ├── App.tsx             # 布局与状态编排
│   ├── api.ts              # 唯一 IPC 通道（所有 invoke 封装在这）
│   ├── styles.css          # 全部样式与主题 token
│   └── components/         # 文件树 / 编辑器 / Git 面板 / 终端 / 远程文件 / 设置…
├── src-tauri/
│   └── src/                # Rust：git / files / projects / watcher / lsp / terminal / ssh / sftp / connections …
└── scripts/                # 安装与打包脚本
```

## 已知限制

- **单实例**：同一时间只允许一个 Ark 进程，`tauri dev` 与安装版互斥
- 未保存的编辑缓冲在应用退出时不会持久化（重启后需要重新打开文件）
- 文本文件打开上限 16 MB，Office 文档 64 MB；超过 512 KB 的 Markdown 不自动进预览
- LSP 依赖本机已安装对应语言服务器，未安装时降级为基础高亮，不影响编辑
- AI 提交信息需要自备 OpenAI 兼容服务的 key，不配置也不影响其它功能
- SSH / SFTP 依赖系统 OpenSSH 客户端（macOS 自带）；远端需要 sshd 与 SFTP 子系统。远程编辑只支持 UTF-8 文本（≤ 16 MB），暂不支持远程二进制预览、远端外部改动轮询和断点续传。上传文件夹保留空目录和隐藏文件，跳过符号链接；目标同名时不会合并或覆盖文件夹
- Windows 侧未做真机验证

---

如果 Ark 帮你少开了几个窗口，点个 **Star** ⭐ 就是最好的支持；用着有问题或有想要的功能，欢迎[开 Issue](https://github.com/Mr-lixiaoyao/ark/issues)。
