# AGENTS.md — Ark（方舟）

本地多项目 Git 管理桌面应用（macOS 优先，Tauri 2 + React/TS + Rust）。工程主文档是 [DESIGN.md](DESIGN.md)，改架构/接口前先读它。

## 命令

```bash
npm run tauri dev     # 开发运行（先退出已安装的 Ark.app，单实例互斥）
npm run check         # 提交前统一检查：vitest + tsc/vite build + cargo test + clippy(-D warnings) + git diff --check
npx tsc --noEmit -p . # 快速前端类型检查
npx vitest run src/components/Xxx.test.tsx  # 只跑单个前端测试
cargo test --locked --manifest-path src-tauri/Cargo.toml  # 只跑 Rust 测试
./scripts/install-app.sh  # 构建 release .app 装到 /Applications 并重注册 LaunchServices（不要手拷 .app，会污染 LS 记录）
```

## 架构边界

- **前端** `src/`：`App.tsx` 布局与状态编排；`api.ts` 是唯一 IPC 通道（所有 Tauri invoke 封装在这里）；组件在 `src/components/`。
- **Rust 核心** `src-tauri/src/`：按领域分模块（git/files/projects/poller/watcher/lsp/ai/terminal/menu 等），命令统一在 `lib.rs` 注册。
- **Git 规则（重要）**：读操作走 git2（关闭 ssh/https 特性）；写与网络操作（push/pull/fetch 等）一律走系统 git CLI，复用 keychain/SSH 凭据——不要改成 libgit2 网络请求。
- 重 IO（git status、目录遍历）必须放 `spawn_blocking`，避免阻塞 UI。

## 约定

- **i18n**：所有用户可见文案走 `src/i18n.tsx` 的 `t()`（zh/en 双语，`{n}` 插值），不要硬编码中英文。
- **HTML 预览**：任何渲染外部/文档 HTML 必须经 `src/html-safety.ts` 的 `sanitizePreviewHtml`（DOMPurify）。
- **主题**：全部用 `src/styles.css` 的 CSS 变量（冷蓝灰：深色为 One Dark 系，浅色为冷白 + 冷灰侧栏），新 UI 不要写死颜色。改配色要一起动三处：`styles.css` 的 token、`src/monaco-theme.ts`（`ark-dark`/`ark-light` 编辑器语法色）、`src/components/TerminalPane.tsx` 的 xterm 主题（底色＝`--panel-bg`），漏一处就会露出对不上色的色块。
- **日志**：Rust 侧用 `logger.rs` 的 `logAdd` 写入应用日志，关键用户操作（git 操作、粘贴等）记录 `info` 级。
- **折叠/展开动画统一用 `src/components/Collapse.tsx`**：内容常驻 + CSS `grid-template-rows: 0fr ↔ 1fr` 过渡（不用 JS 量高度，内容变化也不跳），折叠时靠 `visibility` 延迟隐藏，避免 Tab 焦点落进看不见的内容里。别再写 `{open && <div>…</div>}` 的条件渲染——那样没有动画。
- 注释风格：中文注释，且只解释“为什么”（坑、约束、历史 bug），不复述代码。
- 数据库：SQLite WAL，连接用 `Arc<Mutex<Connection>>` 共享。

## 已知坑

- 文件树构建必须跳过 rel 为空路径的条目（root 自身），否则无限递归栈溢出（有回归测试）。
- `.app` 的「打开方式」依赖 LaunchServices 对 `com.ark.manager` 的注册：安装一律走 `scripts/install-app.sh`（只打 `--bundles app` + `lsregister -f`），DMG 挂载残留会导致双击文件无响应。
- **文件夹关联必须声明 `public.folder`，声明 `public.directory` 等于没声明**。磁盘上目录的真实 UTI 是 `public.folder`；LS 给「打开方式」菜单挑文件夹处理器时只认声明了 `public.folder` 的 app（VS Code、Trae、ChatGPT、VLC 全是这么写的），**不走** folder→directory 的 conformance 继承链（`UTType.folder.conforms(to: .directory)` 为 true 但 LS 不买账）。曾用 `public.directory` + Viewer role，导致右键文件夹的「打开方式」里永远没有 Ark。role 用 Editor 才能进 Finder 可见列表（Viewer 声明者如 VLC/ChatGPT 被排到「其他…」后面）。验证手段：`LSCopyApplicationURLsForURL(文件夹, .all)` 看返回里有没有 Ark。
- 上下文菜单依赖 mousedown 冒泡顺序（window 关闭器在 click 前），菜单容器必须 `onMouseDown stopPropagation`。
- ⌘V 粘贴目标解析顺序：显式目标 > 选区目录 > `pasteTargetRef`（最近展开/右键目录）> 项目根；点文件树空白处要同时清选区并把 pasteTarget 归零。
- Monaco worker 本地打包（Vite `?worker`），不走 CDN。
- ⌘J 在文件树中定位目标走 `src/tree-reveal.ts`：`revealAncestorDirectories` 只返回**祖先目录链（不含文件自身）**，展开后要另行选中/滚动到该文件；`isPathInProject` 是路径围栏**不可省**——它会拦截项目外的目标（跨项目跳转、symlink 指出去），否则文件树会一路展开到项目根之外。有回归测试 `src/tree-reveal.test.ts`。
- `.gitignore` 对**已跟踪文件无效**：`diagnostics-screenshots/`、`ark_shot*.png`、`.workbuddy/`、`.zcode/` 这些条目对应文件在加规则前就已入库，忽略并未生效。判断某文件是否真被忽略要查 `git ls-files`，不能只看 `.gitignore`；确需移除得 `git rm`。
- **asset 协议 scope 为空 = 一个路径都不放行**。二进制预览（图片/PDF/音视频）走 `asset:` 协议直读磁盘，但 `tauri.conf.json` 的 `assetProtocol.scope` 是 `[]`；Tauri 的 asset 处理器只校验 `scope.is_allowed()`，未授权的路径返回 **403 空 body**——前端表现为一片空白，且控制台/应用日志全都没有报错，极难排查。所以**任何新的 `convertFileSrc` 入口都必须先 `allow_asset_file` 授权**。项目目录由 `projects.rs` 在 `list_projects`/`add_project` 里整目录放行，但别依赖它（那会让预览依赖「项目列表已加载过」这一前置条件）：文件树打开、拖入、恢复标签页都要自己显式授权。改回 `"**"` 能"修好"，但等于放开整块磁盘，不要这么干。
- **GUI 应用看不到终端里的 PATH**。macOS 由 launchd 启动 App，PATH 只有 `/usr/bin:/bin:/usr/sbin:/sbin`，任何要解析外部 CLI 的功能都可能因此找不到可执行文件（历史案例：AI 面板的 harness 曾因 opencode 换到 `~/.nvm/versions/node/*/bin` 而整体不可用，该功能已移除，实现参考 git 历史 `harness.rs` 的 `candidate_dirs()`/`login_shell_path_dirs()`）。`npm run check` 与 `install-app.sh` 里的 `cargo` 同样吃这个坑：要 `PATH="$HOME/.cargo/bin:$PATH" npm run check`。
- **下拉弹层（`.select-popup`）会被 overflow 祖先裁掉，判方向要按「裁剪祖先」而不是视口**。设置弹窗里 Model 是最后一行，旧实现固定向下展开，弹层顶到 `.modal-body` 底边、列表下半截被裁成残缺，表现为「获取模型后列表显示不全」。`Select` 现在用 `clipBounds()` 沿父链找第一个 `overflow != visible` 的祖先算上下可用空间，装不下就自动上翻，并在容器滚动/窗口缩放时重算。注意 `getBoundingClientRect()` 给的是布局框、**不受 overflow 裁剪影响**，要确认视觉上是否被裁得用 `document.elementFromPoint()` 探针。
- **同权重 CSS 规则靠后者胜出，不要在文件末尾重复定义组件类**。`styles.css` 末尾曾有一份重复的 `.modal-select { width: 150px }`，排在 `.ai-model-select { width: 230px }` 之后，把模型下拉的宽度静默压成 150px，长模型名全被截成同一段前缀。改组件尺寸前先搜一遍类名有没有重复定义。
- **弹层比触发按钮宽时必须靠右对齐**（`.ai-model-select .select-popup` 用 `left: auto; right: 0`）。默认 `left: 0` 左对齐会让弹层向右顶出容器，右侧被裁掉且**不带 ellipsis**（硬切），看起来像文字被砍断而不是省略。
- **左栏 `.sidebar-wrap` 必须是「横向两列」：`.sidebar` 与 `.drag-handle` 同级并排**（对应 `Sidebar.tsx` 的 DOM 顺序）。改成 `flex-direction: column`，或给 `.drag-handle` 加 `min-height: 100%`，手柄会占满整列高度、把 `.sidebar`（`flex: 1` + `overflow: hidden`）压成 **0 高**：DOM 在、控制台无报错、tsc/vitest 全绿，只是左栏变成一条只有背景色和右边框的空带。删 AI 面板那次顺手重写侧栏 CSS 就这么踩了，还一并删掉了组件仍在用的 `.sidebar-pane`/`.sidebar-header`/`.sidebar-body`/`.side-section`/`.sidebar-hint` 等结构类。判定手段：浏览器里量 `document.querySelector('.sidebar').getBoundingClientRect().height` 是否为 0；`src/styles.test.ts` 会在「组件用了但样式没定义」时报警。
- **启动白闪是三件事叠出来的，都别退回**：① 主题存在 SQLite 里，等 IPC 回来才 apply 的话首帧会用 `:root` 的浅色画一遍 → `index.html` 里同步读 `localStorage["ark.theme.effective"]` 先落 `data-theme`，`App.tsx` 的 settings 初值也取这个缓存（默认 `system` 在浅色系统上会先渲染浅色再翻深色）；② 首帧前画布得有色 → `html { background: var(--bg) }` + token 里的 `color-scheme`；③ WKWebView 在页面首帧之前是白底，而 **macOS 上 `set_background_color` 是空操作**（wry 把它 gate 在 `transparent` feature 后面）→ 窗口在 `tauri.conf.json` 里 `visible: false`，前端 `ui_ready` 时再 `show()`（Rust 侧另有 3s 兜底显示，避免前端异常时窗口永远不出现）；菜单新建的窗口同样先隐藏。
- **设置项必须「写 + 读」成对加**：`SETTING_KEYS` 只管写，启动加载那段的 `Promise.all` 里还要补 `getSetting(key)` 和范围校验，否则表现为「拖了不生效 / 重启就回默认」。`sidebar_width` 与 `panel_height` 就这么漏过：拖完宽度写进了库、启动却不读，每次重启回到默认 264，用户的感觉是"侧栏老是偏窄、文件名被截断"（默认值已对齐 VS Code 的 300）。
- **sash 拖拽期间一个 `setState` 都不能有**。侧栏宽度/面板高度以前在 `mousemove` 里直接 `updateSettings(...)`：`settings` 是 `App.tsx` 顶层的 state，每帧合并一次就会重渲染整棵树（文件树 + Monaco + xterm），外加每帧一次 `setSetting` 写 SQLite（WAL fsync），拖动立刻掉帧——"Rust 写的为什么比 VS Code 还卡"主要是这个。现在拖拽只往 `.sidebar-wrap` / `.bottom-panel` 的 DOM 上写 width/height（`requestAnimationFrame` 合帧，`.dragging` 类把 width 过渡关掉），**松手才**提交一次 `onSidebarWidthChange`/`updateSettings`（一次 state + 一次落库）。改这块别把逐帧回调加回来。侧栏宽度上限也不再写死 480：只夹 `SIDEBAR_MIN` 与 `window.innerWidth - 160`（指针出不了窗口，硬上限就是窗口宽），两处判据统一走 `clampSidebarWidth`。回归测试 `src/components/Sidebar.test.tsx`。
- **变更状态字母/圆点按「改动语义」上色**，见 `src/git-status-badge.ts`（U/A 绿、M/T 橙、D/C 红、R 蓝，与 VS Code 一致）。别按 `staged`/`worktree` 上色——未跟踪文件的 `U` 会被涂成"已修改"的橙色，看着突兀；已暂存/未暂存的区分由列表分组标题承担。回归测试 `src/git-status-badge.test.ts`。
- **WKWebView 的输入法会「原样提交」预编辑**：中文输入法里打几个字母不按空格/回车、直接按 CapsLock 切中英文时，Ark 的 webview 提交的是 `s d f`（拼音音节分隔的空格一起进来），而 Safari / VS Code 会先规范化成 `sdf`。这与 xterm、与按键过滤都无关（Monaco 同样中招），是 webview 层的行为差异，只能在消费侧规范化：`src/ime-commit.ts` 在 compositionend 的**捕获阶段**做两件事——改 `e.data`（Monaco 用事件数据应用输入，`data` 是原型只读访问器，要在实例上 `defineProperty` 盖掉）+ 改 `textarea.value`（xterm 读的是值）。只对 `.xterm` / `.inputarea` 两个非受控 textarea 生效，受控输入框改 value 会让 React state 与 DOM 脱节。回归测试 `src/ime-commit.test.ts`。
- **终端不能出现黑边：`.terminal-wrap` 与 `.xterm-viewport` 的底色必须是 `--panel-bg`**。`.term-host` 有 `10px/6px` 内边距，留白处显示的是 `.terminal-wrap` 的底色（曾写死 `#17171c`，看着就是终端左侧/顶部一条黑边）；另外 xterm 自带 `.xterm .xterm-viewport { background-color: #000 }`，画布网格按整数行列算、容器除不尽时也会露出这条缝，两处都要跟随终端底色（xterm 只是要求"不透明"，macOS 滚动条才实心）。
- **终端宿主的留白只能用 `inset`，不能写 `padding` —— 写回去就静默少一行**。`@xterm/addon-fit` 的 `proposeDimensions()` 拿 `getComputedStyle(父元素).height` 当可用高度，**只减 `.xterm` 自己的 padding**，父元素的 padding 一分都不算；而 `* { box-sizing: border-box }` 下 **WKWebView 的 `getComputedStyle().height` 给的是 border-box 高度**（实测同一容器：`padding` 版 1275px / 无 padding 版 1263px）。于是每格多算一行：面板拉高到 1275px（全屏 + 面板最大化）时算成 `floor(1275/17)=75` 行，正确值是 `floor(1263/17)=74` 行 —— **最后一行正好是用户正在输入的那行**，被面板底边裁掉下半截，画布还越界 5px 盖住状态栏顶边（症状就是「一全屏终端下面的被遮挡」）。现在 `.term-host` 用 `inset: 6px 0 6px 10px`（无 padding 时 content-box 与 border-box 读数一致，任何引擎都算得对），gap 处露出的仍是 `.terminal-wrap` 底色，观感不变。另有一层代码兜底：`src/terminal-fit.ts` 的 `fitTerminal()` 按 content-box 复算行数（行高由 xterm 写进 `.xterm-screen` 的高度反推，不用私有 API），三处 fit 调用点都走它。回归测试 `src/terminal-fit.test.ts` + `src/styles.test.ts` 的 `.term-host` 守卫。
- **终端输入法过滤不能只看 `e.isComposing`**。中文输入法用空格/回车确认候选词时，keydown 的 `isComposing` 是 true（该丢，否则 xterm 会把拼音直接发给 PTY），但紧跟的 **keypress 已经变回 false**——只按 isComposing 判断会让这个空格/回车被 xterm 当普通按键再发一次（终端里凭空多空格，回车则直接执行命令）。用 `src/terminal-ime.ts` 的 `createImeKeyFilter()`（composition 事件跟踪 + 229 + 合成结束后的 keypress 尾巴），回归测试 `src/terminal-ime.test.ts`。
- **终端多格布局的树在 `src/terminal-layout.ts`，别在组件里另起一套**。`LayoutNode = leaf(paneId) | split(dir: row|col, sizes[], children[])`：叶子是一个「格」（持有一个或多个会话），节点是一次拆分；`sizes` 通过 `.term-slot` 的 `flexGrow` 落到 DOM。三个坑：① **xterm 实例不能 dispose 重建**——把会话拖到别的格时 React 会拆旧 host 挂新 host，`attachHost` 必须把已有的 `term.element` 搬到新容器（`node.appendChild(existing.term.element)`），重新 new Terminal 会让屏幕内容整块丢失（PTY 不会重放已打印的输出）；② **`openSession` 的去重必须按目标格**，全局互斥会让「一键四格」连开 3 个终端被自己挡成 1 个；③ `panes` / `layout` / `focusedPaneId` 三份状态由 `applyPanes` / `applyLayout` / `setFocus` 同步回写 ref（一次操作要连带改多处，只用 setState 会读到渲染前的旧值把格子反复重置）。
- **终端分隔条拖拽期间一个 setState 都不能有**（与侧栏/面板高度同一套纪律）：rAF 里只写相邻两个 `.term-slot` 的 `flexGrow`，松手才 `resizeSplit()` 提交一次 state。每格自带 ResizeObserver，容器一变就 `fit.fit()` + `terminalResize`，多格各自的行列数是自动的，不用手动同步。回归测试：`src/terminal-layout.test.ts`（纯逻辑）+ `src/components/TerminalPane.test.tsx`。
- **把终端会话拖到别的格，绝不能用 HTML5 拖放（`draggable`/`dragstart`/`dragover`/`drop`）——在 macOS 的 Tauri 壳里这条链路是死的**。wry 覆写了 NSView 的 `draggingEntered:`/`draggingUpdated:`/`performDragOperation:`，而 Tauri 注册的 handler 恒返回 `true`（`tauri-runtime-wry` 里那个闭包末尾硬编码 `true`，`dragDropEnabled` 默认 true），wry 见 `listener(...) == true` 就不再调 `super`——WebKit 因此从不向 DOM 派发 dragover/drop，`onDragOver` 写了等于没写。**症状极具迷惑性**：jsdom 直接派发合成事件，所以单测全绿、tsc/clippy 全过，真机拖动毫无反应；更糟的是拖拽被 OS 接成原生拖入会话，屏幕上浮出应用级的「松开以打开」蒙层（用户原话「这个终端拖动好像没有任何作用」）。现在走**指针事件**（`mousedown` 起拖 + window 上的 mousemove/mouseup，位移过 `DRAG_THRESHOLD_PX` 才算拖，松手用坐标算落点、中间=移入、22% 边带=在那一侧拆格），落点判定在 `src/terminal-drag.ts`（纯逻辑，回归测试 `src/terminal-drag.test.ts`）。三个配套坑：① 鼠标在窗口外松开时 `mouseup` 收不到，所以新一轮拖拽开始和组件卸载都要 `chipDragTeardown.current?.()` 摘监听，否则留下悬挂会话；② `mouseup` 之后浏览器还会补一次 `click`，不挡掉就会「拖完顺手把终端也切了」——用 `dragJustEnded()` 的时间窗判据（别用 flag，丢了自愈能力）；③ 拖拽期间 `userSelect = "none"`，否则划过终端会选中一片文字。改这块时**任何 HTML5 拖放属性都别加回来**。
- **文件树刷新默认走增量，别退回「整树清缓存重读」**。watcher 事件带路径，App 累积后交 `bumpTreePaths(paths)`；`FileTree` 用 `tree-refresh.ts` 的 `affectedDirs` 只重读「变更所在 + 已加载」的目录，一次 `list_dirs` IPC 合并提交。历史 bug：任何一次保存（编辑器 ⌘S、终端、外部工具）都触发 `bumpTree()` → `setChildrenMap(new Map())` 把所有已展开目录的子节点当场卸载，树塌成只剩根、滚动位置被顶回顶部再长回来，就是用户说的「整块刷新、很难受」。`bumpTree()`（paths=null 的整树刷新）只留给切项目 / git 操作 / 手动刷新按钮。回归测试：`src/tree-refresh.test.ts`（纯逻辑）+ `src/components/FileTree.test.tsx`（刷新后节点 DOM 引用必须不变，改回清缓存会红）。
- **项目根也在 `childrenMap` 里（键 = projectPath）**，根与子目录共用 `mergeDirListing`/`pruneStaleDirs` 的替换与失效规则；不要再拆出独立的 `rootNodes` state，两份状态会让增量更新出现「根已新、子目录还是旧的」。目录重读后必须剪掉已消失子目录的缓存（含子树），否则同名目录删掉再建、展开时会命中旧缓存显示过期内容。
- **`list_dirs` 的 git 状态要按仓库根去重失效**。`status_map_cached(root, force)` 的 force 语义是「跳过缓存」，逐个目录传 force=true 会让 N 个已展开目录跑 N 次全仓 git status（大仓库上就是「树卡住不动」）。`list_dirs_inner` 里用 `HashSet` 保证每个仓库只失效一次；目录不存在返回 `nodes=null` 让前端剪缓存，不要整批报错——否则一个消失的目录会让同批其它目录的更新一起丢掉。
- **git 改动标记（gutter）不能在渲染时就 `gitVersion === 0 → return`**。新标签的 `gitVersion` 正是 0，老代码因此只在"保存过一次"之后才画改动条——普通打开一个有改动的文件，左侧一条标记都没有（用户："普通的 git 文件也应该显示有 git 改动的地方"）。现在用 onMount 的 `ready` 信号触发首次加载，保存（gitVersion）与外部重载（reloadToken）后重画。另外两处配套：① `git_diff_file_cmd` 只收**文件绝对路径**，仓库由文件自己 `discover`（多仓库/嵌套仓库里按项目根 discover 会拿到外层仓库，标记整片错位），路径两侧都 `canonicalize` 后再 `strip_prefix`（macOS `/tmp`→`/private/tmp` 这类符号链接会让 strip_prefix 直接失败）；② `DiffOptions::context_lines(0)`，默认 3 行上下文会把改动行上下各 3 行也吞进来，gutter 多标一大片。回归测试 `git::tests::gutter_marks_use_files_own_repo`。
- **diff 里看不清的注释是配色问题，不是渲染 bug**。One Dark 的注释色 `#5c6370` 在 `#282c34` 上只有 2.9:1，再叠上 Monaco 默认的 diff 底色（行级 `rgba(155,185,85,.2)` + 词级 `#9ccc2c33`）就掉到 2:1。现在注释提到 `#9aa5b1`（浅色 `#646d79`），diff 叠加层换成 Ark 自己的绿/红低透明度版（行底 10%、词级 16%）。**改配色必须过 `src/monaco-theme.test.ts` 的对比度断言**（正文/注释 ≥4.5:1，词级高亮区 ≥3:1，语法色在 diff 底色上 ≥3:1）——这类"糊在一起"肉眼很难量化，只能靠测试钉住。浅色主题的字符串绿也从 One Light 的 `#50a14f`（白底 3.2:1）压到 `#3a8a39`。
- **标签内容是内存态，外部改动靠 `src/disk-sync.ts` 的巡检拉回来（别再只盯活动标签）**。Monaco 非受控、内容不回写 state，所以"磁盘上改了但 Ark 还显示旧内容"只能靠重读。历史 bug：重读只在「watcher 事件 + 该标签正好是活动标签」时发生，后台标签放久了永远是旧内容，切过去/在文件树里点它都只做激活不重读——用户报的原话是「文件内容有缓存」。现在三条触发路径都巡检：标签激活、`fs://changed`（**所有**已打开文本标签，不只活动的）、窗口 `onFocusChanged`（项目外文件没有 watcher，只有这条能兜住）。判据是后端 `disk_stamp()`（mtime ns + 长度，字符串，只做相等比较）而不是每次整文件读；脏标签**只挂 `externalModified` 标记、绝不覆盖内容，也不推进 `diskStamp`**（推进了下次就因"戳一致"跳过，标记清掉后再也发现不了）。冲突标记是**粘性**的：继续打字不清它（清了下次巡检又挂上，像提示在闪），消解只有三条路——横幅「重新加载」（取磁盘版）、「保留我的修改」（显式忽略，此时才推进 `diskStamp` 让巡检不再重读）、⌘S（用我的覆盖磁盘，写回戳由后端回传）。自己的保存用 `write_file` 回传的新戳回填，否则保存触发的 watcher 会让自己的写盘变成"外部修改"。watcher 事件走 `revalidate(path, force=true)` 直接重读，不吃 mtime 精度（网络盘/秒级文件系统上"同秒同长度改写"会骗过戳）。回归测试 `src/disk-sync.test.ts`（含竞态：巡检期间又来事件要排队重跑、读取期间用户开始编辑要改用最新 dirty、强制重读遇内容一致不许 bump reloadToken）。
