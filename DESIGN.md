# Ark（方舟）— 本地多项目 Git 管理软件 · 设计文档

> 版本：v0.1（M1 里程碑）　最后更新：2026-08-14
> 本文档为工程主文档：产品设计、架构、接口、风险与里程碑全部以此为准。

---

## 一、产品定位

简化版 VS Code + 多 Git 项目管理器。一条"方舟"装下你所有项目：

- **集中管理**本机多个项目文件夹（添加 / 移除 / 最近打开排序）；
- 每个项目内提供**文件浏览 / 编辑 / 只读预览**；
- 每项目的 **Git 状态**：分支、未提交文件数、暂存区、提交、推送、拉取、历史；
- **远程仓库更新提醒**：后台定时 fetch 远程分支，有新提交时通过系统通知 + 徽标提醒（核心需求）。

平台：优先 macOS，架构预留 Windows（Tauri 2 双平台 + `PathBuf` 全量使用）。

---

## 二、技术栈（已确认）

| 层 | 选型 | 说明 |
|---|---|---|
| 桌面壳 | Tauri 2（Rust 全部核心逻辑） | 体积小、双平台、免 Node 运行时 |
| 前端 | React + TypeScript + Vite | 界面层，组件化（`src/components/`） |
| 编辑器 | Monaco Editor | VS Code 同款内核：语法高亮 / 多光标 / 内置 diff 视图；中文输入法成熟 |
| Git 读操作 | git2（libgit2，本地只读） | status / branch；**关闭 ssh/https 特性**，避免 openssl 依赖 |
| Git 网络操作 | 系统 git CLI | push / pull / fetch 走系统 git，自动复用 macOS keychain / SSH 凭据，GitHub / GitLab / Gitee 通吃，无需 token |
| 存储 | SQLite（rusqlite bundled） | 项目列表、远程同步状态、提醒去重 |
| 文件监听 | notify | 文件变化 → 刷新文件树（M2 起） |
| 后台任务 | tokio（Tauri async runtime） | 定时轮询 fetch（M4） |
| 系统通知 | tauri-plugin-notification | macOS 通知中心（M4） |
| 其他插件 | dialog / opener / single-instance | 目录选择、访达显示、单实例锁 |

**关键选型决策（ADR）**：

1. **Git 网络操作走 CLI 而非 libgit2**：libgit2 无原生 SSH 支持，配 keychain 凭据繁琐；系统 git 与用户已有 SSH 配置 / keychain 天然打通，零配置。
2. **git2 关闭 https/ssh 特性**（`default-features = false, features = ["vendored-libgit2"]`）：M1 仅需本地读（status/branch），不需要 HTTPS 客户端；避免编译期 openssl 依赖链。
3. **Monaco 本地打包不走 CDN**：Vite `?worker` 导入 worker，离线可用（`src/monaco-setup.ts`）。
4. **文件树用 `ignore` crate**（BurntSushi）：原生遵循 .gitignore / .git/info/exclude / 全局 gitignore，纯 Rust 无系统依赖，性能优于自研过滤。
5. **重操作用 `spawn_blocking`**：git status、目录遍历等 IO 密集操作放入线程池，避免阻塞主线程；DB 连接用 `Arc<Mutex<Connection>>` 共享。

---

## 三、总体架构

```
┌─────────────────────────────────────────────┐
│ 前端 (React + Monaco)                        │
│  活动栏 | 项目列表 | 文件树 | 编辑器 | 状态栏 │
└──────────────────┬──────────────────────────┘
                   │ Tauri IPC (invoke / events)
┌──────────────────┴──────────────────────────┐
│ Rust 核心（src-tauri/src/）                   │
│  lib.rs        应用组装：插件、状态、命令注册 │
│  storage.rs    SQLite 初始化与建表            │
│  projects.rs   项目注册 / 扫描 / 最近打开     │
│  git.rs        git2 读（status/log/分支/落后）│
│                 + git CLI 写与网络（add/      │
│                 commit/push/pull/fetch）      │
│  files.rs      文件树(.gitignore) / 读写      │
│  watcher.rs    notify 文件变化 → fs://changed │
│  poller.rs     定时 fetch → 对比 → 通知+去重  │
└─────────────────────────────────────────────┘
```

工程目录结构（M1）：

```
ark/
├── DESIGN.md                 # 本文档
├── index.html
├── package.json
├── vite.config.ts
├── src/                      # 前端
│   ├── main.tsx              # 入口（先加载 monaco-setup）
│   ├── monaco-setup.ts       # Monaco worker 本地化配置
│   ├── api.ts                # invoke 封装（唯一 IPC 通道）
│   ├── lang.ts               # 扩展名 → Monaco 语言映射
│   ├── App.tsx               # 布局与状态编排
│   ├── styles.css            # 设计 token（冷蓝灰，深/浅两套 CSS 变量）
│   ├── monaco-theme.ts       # Monaco 主题（ark-dark / ark-light，与 token 同色系）
│   └── components/
│       ├── ActivityBar.tsx   # 活动栏（项目 / 文件切换）
│       ├── ProjectList.tsx   # 项目卡片列表
│       ├── FileTree.tsx      # 文件树（递归渲染、展开状态）
│       ├── MonacoPane.tsx    # Monaco 只读预览（M2 转编辑）
│       └── StatusBar.tsx     # 底部状态栏
└── src-tauri/                # Rust 核心
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── capabilities/default.json
    └── src/
        ├── main.rs           # 入口（调 ark_lib::run）
        ├── lib.rs            # Builder 组装 + AppState
        ├── storage.rs
        ├── projects.rs
        ├── git.rs
        └── files.rs
```

---

## 四、数据模型（SQLite，`AppDataDir/ark.db`）

```sql
-- 项目列表（M1 使用）
CREATE TABLE projects (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    path        TEXT NOT NULL UNIQUE,
    name        TEXT NOT NULL,
    added_at    TEXT NOT NULL DEFAULT (datetime('now')),
    last_opened TEXT
);

-- fetch 基线 + 已提醒 commit（M4 使用，按 项目+远程+分支 去重）
CREATE TABLE remote_state (
    project_id      INTEGER NOT NULL,
    remote          TEXT NOT NULL,
    branch          TEXT NOT NULL,
    last_fetched_at TEXT,
    remote_oid      TEXT,
    notified_oid    TEXT,
    PRIMARY KEY (project_id, remote, branch),
    FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
);

-- 空分组和父分组独立持久化，路径用 > 分隔，与 ssh_hosts.group_name 一致
CREATE TABLE ssh_groups (path TEXT PRIMARY KEY NOT NULL);

-- 键值设置（M4：轮询间隔等）
CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
```

约定：`PRAGMA journal_mode = WAL`；`PRAGMA foreign_keys = ON`；时间统一 SQLite UTC `datetime('now')`。

---

## 五、UI 设计（Codex 风格单侧栏）

```
┌──────────────┬───────────────────────────────────────────┐
│ 侧栏(264px)   │           主区域                          │
│  Ark    [折叠]│───────────────────────────────────────────┤
│  项目总览      │  总览：问候头 + 快捷操作卡 + Git 状态/     │
│  文件浏览      │  变更/最近提交（卡片式）                  │
│  项目     [+] │  或：Monaco 编辑器（多标签）              │
│  ▶ 项目列表   │                                           │
│  ─────────── │  欢迎页：添加项目快捷卡                    │
│  设置   [刷新]│                                           │
├──────────────┴───────────────────────────────────────────┤
│ Git 面板（可折叠）                                        │
│ 状态栏：分支 · 修改数                      Ark v0.1.0     │
└───────────────────────────────────────────────────────────┘
```

- **侧栏**：品牌头（折叠按钮）、导航（项目总览/文件浏览）、"项目"分区（紧凑行：图标 + 名称 + 分支/脏文件副标题，悬停显示访达/移除）、底部栏（设置 + 检查远程更新）；**⌘B 或按钮折叠**，折叠后左上角浮动按钮重开，折叠状态持久化；
- **项目行徽标**：远程更新橙色圆点（脉动）、分支名、脏文件数、路径不存在红字；
- **文件树**：遵循 .gitignore，git 状态着色（A/M/D/C），懒加载（展开目录才读一层）、文件名搜索（后端递归遍历）、右键菜单、全部折叠；
- **设置弹窗**：左侧切换外观、编辑器、远程更新和 AI 提交，右侧展示当前分类，修改即时生效。与新建和编辑主机共用 `Modal` 的标题栏和焦点管理。
- **主题**：浅色（冷白纸面 + 冷灰侧栏 + 发丝边框）/ 深色（One Dark 系冷蓝灰：编辑器 #282c34、侧栏 #21252b）/ 跟随系统，全部由 styles.css 的 CSS 变量驱动；编辑器语法色在同色系的 `src/monaco-theme.ts` 里定义，改配色时两处一起改。

---

## 六、模块接口（Tauri commands，前端经 `src/api.ts` 调用）

所有重操作（git status、目录遍历）均在 `tauri::async_runtime::spawn_blocking` 中执行，不阻塞 UI 线程。

| Command | 参数 | 返回 | 说明 |
|---|---|---|---|
| `list_projects` | – | `ProjectInfo[]` | 项目列表（最近打开排序）+ 每项 git 徽标 + 路径存在性 |
| `add_project` | `path: string` | `ProjectInfo` | 添加项目；重复添加仅刷新 last_opened（幂等） |
| `remove_project` | `id: i64` | `()` | 从库中移除（不删磁盘文件） |
| `touch_project` | `id: i64` | `()` | 更新 last_opened |
| `get_git_info` | `path: string` | `GitInfo` | 单项目徽标，和 Git 面板及文件树共享仓库快照，监听文件事件并节流刷新 |
| `list_dir` | `path: string, force?: bool` | `TreeNode[]` | 目录直接子项（.gitignore 过滤、git 状态着色；懒加载按展开加载，force 强制刷新状态缓存） |
| `search_files` | `path, query, limit?` | `TreeNode[]` | 按文件名递归搜索（懒加载树的查找入口，默认上限 200 条） |
| `grep_files` | `path, query, limit?, options?` | `GrepMatch[]` | options 包括 scope、generation、maxMatchesPerFile、complete。文件名与内容搜索均按窗口、路径和入口隔离取消令牌 |
| `move_into` | `parent, sources` | `{from, to, error}[]` | 按源逐项反馈，to 是成功目标，error 是失败原因，两者皆空表示原地跳过。同卷排他改名，跨卷复制确认后才删源 |
| `read_file` | `path: string, allowMissing?: bool` | `FileContent` | 读取文件（>16MB 拒绝；二进制检测；非 UTF-8 文本拒绝编辑；附磁盘版本戳 `stamp`）。仅工作区 diff 允许文件不存在时读作空文本 |
| `file_stamp` | `path: string` | `FileStamp` | 只 stat 不读内容：判断已打开标签是否还是磁盘上的版本 |
| `write_file` | `path, content` | `FileStamp` | 保存文件（编辑器 Cmd+S），回传落盘后的版本戳 |
| `hot_exit_save` | `drafts, consumed?` | `()` | 退出时按文件路径合并草稿；启动恢复仅移除与 consumed 完全一致的记录 |
| `append_git_ignore` | `root, file` | `bool` | 检查重复后仅追加至 .gitignore，返回是否新增规则 |
| `watch_project` | `path: string` | `()` | 按窗口切换 notify 监听，窗口销毁时释放 |
| `ssh_hosts_list` | – | `{hosts, groups}` | 同一次读取返回主机和包括空目录在内的分组路径 |
| `ssh_host_save` | `host: SshHostInput` | `SshHost` | 保存主机时在同一事务内自动补齐分组路径，层级用 `>` 分隔 |
| `ssh_host_remove` | `id` | `()` | 删除前核查所有窗口的终端和远程文件占用 |
| `ssh_group_change` | `change` | `string 或 null` | 复制、移动或重命名分组、移动主机、按确认清单删除整棵分组和主机。返回值仅报告提交后的密码清理错误 |
| `ssh_config_preview` | – | `string[]` | 用户主动预览 OpenSSH 配置中尚未导入的具体 Host 别名 |
| `ssh_import_config` | `selected: string[], group?: string` | `number` | 重新核对所选别名，事务内去重并添加到主机库，返回新增数量 |
| `git_status_cmd` | `path, force?: bool` | `GitStatus` | 默认强刷，首次展示可传 false 复用状态快照。 分支/上游/领先落后/变更文件列表（部分暂存时 kind 表示暂存侧，worktree_kind 表示工作区侧） |
| `git_file_at_head_cmd` | `path, file` | `string?` | HEAD 中的文件内容（diff 原始侧；新文件 null） |
| `git_diff_file_cmd` | `file`（文件绝对路径） | `GitGutterLine[]` | 编辑器左侧 git 改动标记的行区间；仓库由文件自己 discover，`context_lines(0)` |
| `git_log_cmd` | `path, limit?` | `GitLogEntry[]` | 提交历史（短 oid/消息/作者/时间） |
| `git_branches_cmd` | `path` | `BranchInfo[]` | 本地分支列表（标记当前分支） |
| `git_stage_cmd` / `git_unstage_cmd` | `path, files` | `string` | 暂存/取消暂存（git add / reset HEAD --） |
| `git_commit_cmd` | `path, message` | `string` | 提交已暂存内容（git commit -m） |
| `git_push_cmd` / `git_pull_cmd` | `path` | `string` | 推送/拉取（系统 git，复用 keychain/SSH） |
| `git_switch_branch_cmd` | `path, name` | `string` | 切换分支（git switch） |
| `git_fetch_cmd` | `path` | `string` | 手动 fetch |
| `check_remotes_now` | – | `RemoteUpdate[]` | 手动全量检查远程更新（含通知+去重） |

```ts
// 数据结构（前后端一致）
interface GitInfo    { is_git: boolean; branch: string | null; dirty_count: number }
interface ProjectInfo extends GitInfo { id: number; path: string; name: string;
                         added_at: string; last_opened: string | null; exists: boolean }
interface TreeNode   { name: string; path: string; kind: "dir" | "file" | "info"; children?: TreeNode[] }
interface FileContent{ binary: boolean; content: string; stamp: string }  // stamp = mtime(ns)+长度
interface FileStamp  { exists: boolean; stamp: string }
```

事件（Rust → 前端推送）：

| 事件 | 触发时机 | 用途 |
|---|---|---|
| `fs://moved` | 移动或重命名成功 | 携带 origin 与成功路径对 pairs，其他窗口按来源同步本地标签 |
| `fs://changed` | notify 检测到文件变化（300ms 批量） | 刷新文件树 / 外部修改巡检（`src/disk-sync.ts`，所有已打开标签） |
| `terminal://output` / `terminal://exit` | PTY 输出或退出 | 仅通知会话所属窗口 |
| `sftp://progress` / `sftp://done` | 文件传输进度或完成 | 仅通知任务所属窗口，取消任务也按窗口区分 |
| `remote://updates` | poller 对比完成后 | 项目卡片橙色圆点（behind 数） |

系统通知由 poller 在 Rust 侧直接发出（tauri-plugin-notification），不经前端。

---

## 七、远程更新提醒机制（核心需求，M4 实现）

1. **触发**：应用启动时、命令面板「检查所有项目的远程更新」（⌘⇧P）、默认每 10 分钟（settings 表可配）；
2. **拉取**：`git fetch` 走系统 git CLI → 自动复用 macOS keychain / SSH 凭据，无需 token，GitHub / GitLab / Gitee 通吃；
3. **对比**：`origin/<branch>` 与本地 tracking 分支的 HEAD 对比（git2 本地读），behind > 0 即判定"有更新"；
4. **记录**：`remote_state` 表存 fetch 基线 `remote_oid` 与已提醒 oid `notified_oid`；
5. **去重**：仅当 `notified_oid != remote_oid` 时才通知一次，通知后更新 `notified_oid`，同批新提交不重复提醒；
6. **展示**：系统通知（tauri-plugin-notification）+ 活动栏/项目卡片橙色圆点；
7. **演进**：后续可加 GitHub/GitLab API 集成（PR/issue 提醒），开关存 settings。

---

## 八、里程碑

| 里程碑 | 内容 | 状态 |
|---|---|---|
| **M1** | DESIGN.md + 工程骨架：应用壳、项目列表（添加/移除/访达显示）、文件树（.gitignore 过滤）、文件只读预览（Monaco）、项目卡片分支/脏文件数徽标、SQLite 持久化、单实例 | ✅ |
| **M2** | 编辑器：编辑/保存（Cmd+S）/多标签/外部修改检测（notify → fs://changed） | ✅ |
| **M3** | Git 核心：git2 status/diff/log/branches + git CLI 暂存/提交/推送/拉取/切分支 + 底部 Git 面板（变更/diff/提交/历史）+ 文件树 git 状态着色 | ✅ |
| **M4** | 远程提醒：poller 定时 fetch（默认 10 分钟 + 启动 + 手动）+ 系统通知 + 卡片橙色圆点 + SQLite 去重 | ✅ |
| M5 | 打磨 + Windows 适配 | 部分完成：正式打包（.app/.dmg）+ 应用图标 + 路径兼容修正；Windows 真机验证待办 |

---

## 九、风险登记表

| # | 风险 | 影响 | 对策 | 状态 |
|---|---|---|---|---|
| 1 | libgit2 无原生 SSH / keychain 支持 | 网络操作无法免密 | 网络操作一律走系统 git CLI（架构已定） | 已规避 |
| 2 | 大仓库 `status` 慢 | 徽标卡顿、UI 冻结 | git2 增量扫描 + 结果缓存；spawn_blocking 隔离；M3 完善 | M1 已用线程池，M3 加固 |
| 3 | 超大仓库文件树构建慢 | 侧栏卡顿 | 文件树懒加载（展开目录才读一层）+ git 状态 30s TTL 缓存 + 线程池 | 已处理 |
| 4 | 多实例并发写 DB / 抢焦点 | 数据损坏、体验混乱 | tauri-plugin-single-instance 单实例锁 | 已处理 |
| 5 | Windows 路径/API 差异 | 编译或运行时错误 | PathBuf 全量使用；Tauri 插件双平台适配；M5 专项验证 | 待办 |
| 6 | Monaco 体积大（~90MB 依赖） | 打包体积 | 仅打包所需 worker；最终可做语言裁剪（M5） | 已评估 |
| 7 | 非 UTF-8 文本文件 | 保存时损坏原始字节 | read_file 拒绝无效 UTF-8 文本并提示编码问题 | 已处理 |
| 8 | libgit2 vendored 编译依赖 cmake | 构建环境门槛 | M1 已通过 brew 安装 cmake；备选：骨架期退化为 git CLI 实现徽标 | 已处理 |
| 9 | 系统通知权限未授权 | 收不到提醒 | M4 首次启用时引导授权（notification 插件） | 待办 |
| 10 | 文件树构建时 root 自身节点误入 `tree[""]` | `build_children` 对 root 的 `child_rel` 仍是空路径 → **无限递归 → 栈溢出崩溃**（tokio 线程栈仅 2MB，M1 实测崩溃） | 跳过 `rel` 为空路径的条目；配套回归测试（2MB 栈 + 真实大目录） | 已修复 |

---

## 十、构建与运行

```bash
# 前置：Rust stable（项目锁定依赖至少要求 1.89）、Node 20.19+（20.x）或 ≥ 22.12、cmake（git2 vendored 构建用）、Xcode CLT
npm install          # 前端依赖
npm run tauri dev    # 开发运行（vite dev + cargo run，窗口自动打开）
npm run build        # 前端类型检查 + 产物构建
cargo check          # Rust 快速编译检查（在 src-tauri/ 下）
npm run tauri build  # 打包 .dmg/.app（M5 发布用）
```

M1 已验证：macOS arm64，`npm run tauri dev` 正常启动。

---

## 十一、交付清单核对（M1–M4）

- [x] DESIGN.md（本文档）
- [x] Tauri 2 + React-TS 工程骨架，应用名 Ark，identifier `com.ark.manager`
- [x] 项目列表：添加（目录选择器）/ 移除（确认提示）/ 在访达中显示 / 最近打开排序
- [x] 项目卡片徽标：git 分支 + 脏文件数（git2），非 Git 仓库 / 路径不存在状态展示，远程更新橙色圆点
- [x] 文件树：.gitignore 过滤、git 状态着色（A/M/D/C）、懒加载按需展开、后端文件名搜索
- [x] 编辑器：Monaco 本地 worker、按扩展名高亮、编辑 + Cmd+S 保存、多标签、外部修改检测提示
- [x] Git 面板：变更列表（暂存区/工作区）、Monaco diff、暂存/取消暂存、提交、推送/拉取、分支切换、提交历史；远程仓库管理（查看/添加/删除/改地址）、推送并设置上游、重命名分支
- [x] 远程更新提醒：启动/定时（10 分钟）/手动 fetch → 落后对比 → 系统通知 + 圆点 + SQLite 去重
- [x] SQLite 持久化（projects / remote_state / settings 三表全用）
- [x] 单实例、通知条、状态栏、徽标 30s 自动刷新
- [x] 单元测试（文件树回归、git2 读链路、CLI 写链路）全过；`npm run tauri dev` 端到端验证（真实 bare 远程场景：fetch→落后→通知→去重）
