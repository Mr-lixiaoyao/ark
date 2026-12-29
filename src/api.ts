import { invoke } from "@tauri-apps/api/core";
import type { HotExitDraft } from "./hot-exit";

/** hot exit：退出时保存未保存的本地文本缓冲，下次启动恢复 */
export const hotExitSave = (drafts: HotExitDraft[], consumed?: HotExitDraft[]) =>
  invoke<void>("hot_exit_save", { drafts, consumed });
export const hotExitLoad = () => invoke<HotExitDraft[]>("hot_exit_load");
export const hotExitClear = () => invoke<void>("hot_exit_clear");
/** 按当前生效主题切换 macOS Dock 图标（深底白帆 / 浅底深帆） */
export const setAppIcon = (theme: "light" | "dark" | null) => invoke<void>("set_app_icon", { theme });

export interface GitInfo {
  is_git: boolean;
  branch: string | null;
  dirty_count: number;
}

export interface ProjectInfo extends GitInfo {
  id: number;
  path: string;
  name: string;
  added_at: string;
  last_opened: string | null;
  exists: boolean;
}

export interface TreeNode {
  name: string;
  path: string;
  kind: "dir" | "file" | "info";
  status?: string;
  /** 修改时间（Unix 毫秒，取不到为 0）：前端「按修改时间排序」用 */
  mtime?: number;
}

export interface GrepMatch {
  /** 相对项目根的路径（显示用） */
  path: string;
  /** 绝对路径（打开文件用） */
  abs_path: string;
  /** 1 基行号 */
  line: number;
  /** 命中行文本 */
  text: string;
}

export interface IndexedFile {
  /** 绝对路径（注册为 Monaco model 的 URI） */
  abs_path: string;
  content: string;
}

export interface CodeDefinition {
  abs_path: string;
  line: number;
  column: number;
}

export interface LspServerInfo {
  id: string;
  name: string;
  languages: string[];
  installed: boolean;
  path: string | null;
  running: boolean;
  root: string | null;
  status: "starting" | "ready" | "stopped" | string;
}

export interface LspStartResult {
  server: string;
  status: string;
  capabilities: Record<string, unknown>;
}

export interface FileContent {
  binary: boolean;
  content: string;
  /** 本次读到内容的磁盘版本戳（不透明字符串，只做相等比较，见 disk-sync.ts） */
  stamp: string;
}

/** 磁盘版本查询结果：文件已删除/移走时 exists=false（不是错误） */
export interface FileStamp {
  exists: boolean;
  stamp: string;
}

export interface GitFileStatus {
  path: string;
  staged: boolean;
  worktree: boolean;
  kind: string;
  worktree_kind?: string;
}

export interface GitStatus {
  is_git: boolean;
  branch: string | null;
  upstream: string | null;
  upstream_configured: boolean;
  ahead: number;
  behind: number;
  conflicts: number;
  /** 进行中的集成操作：merge / rebase（冲突后等待收尾）；null 表示没有 */
  operation?: string | null;
  files: GitFileStatus[];
}

export interface GitLogEntry {
  id: string;
  short_id: string;
  message: string;
  author: string;
  time: number;
  parents: string[];
  refs: Array<{ name: string; kind: "head" | "local" | "remote" | "tag" | string }>;
}

export interface GitCommitStat {
  changed_files: number;
  additions: number;
  deletions: number;
}

export interface BranchInfo {
  name: string;
  current: boolean;
  /** 是否为远程跟踪分支（如 origin/main） */
  remote: boolean;
}

export interface GitGutterLine {
  /** worktree（编辑器侧）1 基起始行 */
  start: number;
  /** 1 基结束行（含） */
  end: number;
  /** "added" | "modified" | "deleted" */
  kind: "added" | "modified" | "deleted";
}

export interface GitRemote {
  name: string;
  url: string;
  push_url: string;
}

export interface RepoInfo {
  /** 仓库根（绝对路径） */
  root: string;
  /** 仓库目录名（展示用） */
  name: string;
}

export interface SshHost {
  id: number;
  label: string;
  target: string;
  port: number | null;
  identity_file: string | null;
  group_name: string | null;
  last_used: string | null;
  sort_order: number;
  created_at: string;
}

export interface SshHostInput {
  id?: number | null;
  label: string;
  target: string;
  port?: number | null;
  identity_file?: string | null;
  group_name?: string | null;
  sort_order?: number;
}

export interface SshResolved {
  user: string;
  hostname: string;
  port: number;
  identity_files: string[];
  proxyjump: string | null;
}

export interface WindtermImportSummary {
  total: number;
  imported: number;
  skipped: number;
  proxy: number;
}

export interface SftpText {
  content: string;
  stamp: string;
}

export interface SftpEntry {
  name: string;
  /** 远程 POSIX 绝对路径（由后端 join 好的） */
  path: string;
  kind: "dir" | "file" | "symlink" | "other" | string;
  size: number;
  /** Unix 秒，无则为 null */
  mtime: number | null;
}

export interface RemoteUpdate {
  project_id: number;
  name: string;
  branch: string;
  behind: number;
}

export const listProjects = () => invoke<ProjectInfo[]>("list_projects");
export const addProject = (path: string) => invoke<ProjectInfo>("add_project", { path });
export const removeProject = (id: number) => invoke<void>("remove_project", { id });
export const touchProject = (id: number) => invoke<void>("touch_project", { id });
export const getGitInfo = (path: string) => invoke<GitInfo>("get_git_info", { path });
/** 扫描工作区内的全部 git 仓库根（含项目根自身），支持多仓库工作区 */
export const discoverRepos = (path: string) => invoke<RepoInfo[]>("discover_repos_cmd", { path });
/** 判别路径类型：拖放文件/文件夹打开用，返回 "file" | "dir" */
export const pathType = (path: string) => invoke<"file" | "dir">("path_type", { path });
/** 用户显式打开项目外文件后，仅授权该文件供 asset 协议预览。 */
export const allowAssetFile = (path: string) => invoke<void>("allow_asset_file", { path });
export const listDir = (path: string, force?: boolean) =>
  invoke<TreeNode[]>("list_dir", { path, force: force ?? false });
/**
 * 增量刷新入口：一次 IPC 重读多个已展开目录。比逐个 listDir 少一轮往返，
 * 且 Rust 侧对同一仓库的 git 状态只失效一次（否则每个目录各跑一遍全仓扫描）。
 * nodes 为 null 表示该目录已不存在。
 */
export const listDirs = (paths: string[], force?: boolean) =>
  invoke<{ path: string; nodes: TreeNode[] | null }[]>("list_dirs", { paths, force: force ?? false });
/**
 * 快速打开 / 文件树过滤的文件名搜索。递归整仓 walk，必须带 scope + generation：
 * 连续输入时让上一次扫描尽快退出，否则每个 query 都会叠一次完整遍历。
 */
export const searchFiles = (
  path: string,
  query: string,
  limit?: number,
  options?: { scope?: string; generation?: number },
) =>
  invoke<TreeNode[]>("search_files", {
    path,
    query,
    limit,
    scope: options?.scope,
    generation: options?.generation,
  });
/** 全局内容搜索：scope + generation 用来取消同一入口的旧扫描。 */
export const grepFiles = (
  path: string,
  query: string,
  limit?: number,
  options?: { scope?: string; generation?: number; maxMatchesPerFile?: number; complete?: boolean },
) => invoke<GrepMatch[]>("grep_files", {
  path,
  query,
  limit,
  options,
});
/** 项目源文件索引（TS/JS worker + Java/Kotlin 类与方法导航） */
export const indexSourceFiles = (path: string, limit?: number) =>
  invoke<IndexedFile[]>("index_source_files", { path, limit });
/** 大仓库按需查找 Java/Kotlin 类或指定类中的方法定义 */
export const findCodeDefinitions = (path: string, symbol: string, owner?: string) =>
  invoke<CodeDefinition[]>("find_code_definitions", { path, symbol, owner: owner ?? null });
export const lspDetect = () => invoke<LspServerInfo[]>("lsp_detect");
export const lspStart = (root: string, language: string) =>
  invoke<LspStartResult>("lsp_start", { root, language });
export const lspRequest = <T>(root: string, language: string, method: string, params: unknown) =>
  invoke<T>("lsp_request", { root, language, method, params });
export const lspNotify = (root: string, language: string, method: string, params: unknown) =>
  invoke<void>("lsp_notify", { root, language, method, params });
export const lspStop = (root: string) => invoke<void>("lsp_stop", { root });
export const lspCleanupIdle = (maxIdleSecs?: number) =>
  invoke<number>("lsp_cleanup_idle", { maxIdleSecs: maxIdleSecs ?? null });
export const readFile = (path: string, allowMissing = false) => invoke<FileContent>("read_file", { path, allowMissing });
/** 只 stat 不读内容：判断已打开标签的内容是否还是磁盘上的版本（廉价巡检） */
export const fileStamp = (path: string) => invoke<FileStamp>("file_stamp", { path });
/** 读取文件原始字节（docx/xlsx/pptx 预览用）：命令返回 tauri::ipc::Response，resolve 为 ArrayBuffer */
export const readFileBinary = (path: string) => invoke<ArrayBuffer>("read_file_binary", { path });
/** 旧版 Office 文档（doc/rtf/odt）转 HTML：macOS textutil 系统工具转换 */
export const docToHtml = (path: string) => invoke<string>("doc_to_html", { path });
/** 保存文件：返回落盘后的磁盘版本戳，供标签更新比较基准 */
export const appendGitIgnore = (root: string, file: string) =>
  invoke<boolean>("append_git_ignore", { root, file });
export const writeFile = (path: string, content: string) => invoke<FileStamp>("write_file", { path, content });
export const createFile = (parent: string, name: string) => invoke<void>("create_file", { parent, name });
export const createDir = (parent: string, name: string) => invoke<void>("create_dir", { parent, name });
export const renamePath = (path: string, newName: string) => invoke<void>("rename_path", { path, newName });
/** 删除（移入 ~/.Trash），返回废纸篓内路径（供 ⌘Z 撤销） */
export const deletePath = (path: string) => invoke<string>("delete_path", { path });
/** ⌘Z 撤销删除：把废纸篓中的项移回原路径，返回恢复后的实际路径 */
export const restorePath = (trashPath: string, originalPath: string) =>
  invoke<string>("restore_path", { trashPath, originalPath });
/** 系统剪贴板中的文件/文件夹绝对路径（Finder 复制产生），无文件时返回空数组 */
export const clipboardFilePaths = () => invoke<string[]>("clipboard_file_paths");
/** 应用内文件剪贴板（⌘C/⌘X 写入）：跨窗口共享，同时同步到系统剪贴板供 Finder 使用 */
export interface InternalClipboard {
  paths: string[];
  /** true = 剪切（⌘X），粘贴时移动而非复制 */
  cut: boolean;
}
export const clipboardSetFiles = (paths: string[], cut: boolean) =>
  invoke<void>("clipboard_set_files", { paths, cut });
/** 应用内文件剪贴板内容；为空（从未复制过/已随粘贴消费）时返回 null */
export const clipboardGetFiles = () =>
  invoke<InternalClipboard | null>("clipboard_get_files");
/** 把文件/文件夹复制进目标目录（递归，重名自动加序号），返回实际创建路径 */
export const copyInto = (parent: string, sources: string[]) =>
  invoke<string[]>("copy_into", { parent, sources });
/** 部分成功时必须用源路径配对，避免把未移动的标签指向别的文件。 */
export interface MoveResult {
  from: string;
  to: string | null;
  error: string | null;
}
export const moveInto = (parent: string, sources: string[]) =>
  invoke<MoveResult[]>("move_into", { parent, sources });
export const watchProject = (path: string) => invoke<void>("watch_project", { path });

export const gitStatus = (path: string, force = true) => invoke<GitStatus>("git_status_cmd", { path, force });
export const gitFileAtHead = (path: string, file: string) =>
  invoke<string | null>("git_file_at_head_cmd", { path, file });
/** 文件相对 HEAD 的改动行区间（编辑器行内 git 标记）。传文件绝对路径：所属仓库由文件自己 discover */
export const gitDiffFile = (file: string) => invoke<GitGutterLine[]>("git_diff_file_cmd", { file });
export const gitLog = (path: string, limit?: number) =>
  invoke<GitLogEntry[]>("git_log_cmd", { path, limit });

export interface GitCommitFile {
  /** 仓库根相对路径（重命名取新路径） */
  path: string;
  /** A=新增 D=删除 M=修改 R=重命名 */
  status: string;
}
/** 提交修改的文件列表（与第一父提交 diff；id 支持短哈希等 git revision 语法） */
export const gitCommitFiles = (path: string, id: string) =>
  invoke<GitCommitFile[]>("git_commit_files_cmd", { path, id });
/** 单个提交的改动统计（列表接口不再返回，展开提交时才查） */
export const gitCommitStats = (path: string, id: string) =>
  invoke<GitCommitStat>("git_commit_stats_cmd", { path, id });

export interface GitRevFile {
  /** "text" | "binary" | "missing" | "too_large" */
  kind: string;
  text: string | null;
}
/** 文件在指定版本的内容（rev 支持 HEAD、提交哈希、"哈希^" 等） */
export const gitFileAtRev = (path: string, file: string, rev: string) =>
  invoke<GitRevFile>("git_file_at_rev_cmd", { path, file, rev });
export const gitBranches = (path: string) => invoke<BranchInfo[]>("git_branches_cmd", { path });
export const gitStage = (path: string, files: string[]) => invoke<string>("git_stage_cmd", { path, files });
export const gitUnstage = (path: string, files: string[]) =>
  invoke<string>("git_unstage_cmd", { path, files });
export const gitCommit = (path: string, message: string) =>
  invoke<string>("git_commit_cmd", { path, message });
export const gitSetIdentity = (path: string, name: string, email: string) =>
  invoke<string>("git_set_identity_cmd", { path, name, email });
/** 把 HTTPS 远程的用户名+令牌存进系统凭据助手（macOS 钥匙串），之后 push/pull 自动复用 */
export const gitStoreCredential = (path: string, username: string, password: string) =>
  invoke<string>("git_store_credential_cmd", { path, username, password });
export const gitPush = (path: string) => invoke<string>("git_push_cmd", { path });
export const gitPull = (path: string) => invoke<string>("git_pull_cmd", { path });
export const gitSwitchBranch = (path: string, name: string) =>
  invoke<string>("git_switch_branch_cmd", { path, name });
export const gitCreateBranch = (path: string, name: string) =>
  invoke<string>("git_create_branch_cmd", { path, name });
export const gitDeleteBranch = (path: string, name: string) =>
  invoke<string>("git_delete_branch_cmd", { path, name });
/** 合并分支到当前分支（工作区须干净；冲突时报错并保留冲突状态） */
export const gitMerge = (path: string, branch: string) =>
  invoke<string>("git_merge_cmd", { path, branch });
/** 将当前分支变基到目标分支之上（工作区须干净） */
export const gitRebase = (path: string, branch: string) =>
  invoke<string>("git_rebase_cmd", { path, branch });
/** 冲突解决并暂存后继续 merge / rebase，或放弃本次操作 */
export const gitMergeContinue = (path: string) => invoke<string>("git_merge_continue_cmd", { path });
export const gitMergeAbort = (path: string) => invoke<string>("git_merge_abort_cmd", { path });
export const gitRebaseContinue = (path: string) => invoke<string>("git_rebase_continue_cmd", { path });
export const gitRebaseAbort = (path: string) => invoke<string>("git_rebase_abort_cmd", { path });
export interface GitStashEntry {
  index: number;
  oid: string;
  message: string;
}
export const gitStashList = (path: string) => invoke<GitStashEntry[]>("git_stash_list_cmd", { path });
export const gitStashPush = (path: string, message: string, includeUntracked: boolean) =>
  invoke<string>("git_stash_push_cmd", { path, message, includeUntracked });
export const gitStashApply = (path: string, index: number) =>
  invoke<string>("git_stash_apply_cmd", { path, index });
export const gitStashPop = (path: string, index: number) =>
  invoke<string>("git_stash_pop_cmd", { path, index });
export const gitStashDrop = (path: string, index: number) =>
  invoke<string>("git_stash_drop_cmd", { path, index });

export const gitUndoCommit = (path: string) => invoke<string>("git_undo_commit_cmd", { path });
export const gitFetch = (path: string) => invoke<string>("git_fetch_cmd", { path });
/** 克隆仓库：dest 为父目录，仓库子目录按地址自动命名；返回克隆出的仓库路径 */
export const gitClone = (url: string, dest: string) =>
  invoke<string>("git_clone_cmd", { url, dest });
export const gitDiscard = (path: string, files: string[]) =>
  invoke<string>("git_discard_cmd", { path, files });
export const gitRemotes = (path: string) => invoke<GitRemote[]>("git_remotes_cmd", { path });
export const gitAddRemote = (path: string, name: string, url: string) =>
  invoke<string>("git_add_remote_cmd", { path, name, url });
export const gitRemoveRemote = (path: string, name: string) =>
  invoke<string>("git_remove_remote_cmd", { path, name });
export const gitSetRemoteUrl = (path: string, name: string, url: string) =>
  invoke<string>("git_set_remote_url_cmd", { path, name, url });
export const gitPushUpstream = (path: string) => invoke<string>("git_push_upstream_cmd", { path });
export const gitRenameBranch = (path: string, old: string, next: string) =>
  invoke<string>("git_rename_branch_cmd", { path, old, next });
export const checkRemotesNow = () => invoke<RemoteUpdate[]>("check_remotes_now");
export const getSetting = (key: string) => invoke<string | null>("get_setting", { key });
export const setSetting = (key: string, value: string) => invoke<void>("set_setting", { key, value });

export const terminalOpen = (path: string, rows?: number, cols?: number) =>
  invoke<number>("terminal_open", { path, rows, cols });
export const terminalInput = (id: number, data: string) => invoke<void>("terminal_input", { id, data });
export const terminalResize = (id: number, rows: number, cols: number) =>
  invoke<void>("terminal_resize", { id, rows, cols });
export const terminalClose = (id: number) => invoke<void>("terminal_close", { id });

// SSH 主机库（配置只存目标与显示信息；密码不落盘，认证都由 OpenSSH 处理）
export type HostGroupChange =
  | { kind: "move" | "copy"; source: string; target: string }
  | { kind: "remove"; source: string; ids: number[]; folders: string[] }
  | { kind: "moveHost"; id: number; target: string };
export const sshGroupChange = (change: HostGroupChange) => invoke<string | null>("ssh_group_change", { change });
export const sshHostsList = () => invoke<{ hosts: SshHost[]; groups: string[] }>("ssh_hosts_list");
export const sshHostSave = (host: SshHostInput) => invoke<SshHost>("ssh_host_save", { host });
export const sshHostRemove = (id: number) => invoke<void>("ssh_host_remove", { id });
export const sshHostsReorder = (ids: number[]) => invoke<void>("ssh_hosts_reorder", { ids });
export const sshHostTouch = (id: number) => invoke<void>("ssh_host_touch", { id });
export const sshResolve = (host: SshHostInput) => invoke<SshResolved>("ssh_resolve", { host });
export const sshImportWindterm = (group?: string) => invoke<WindtermImportSummary>("ssh_import_windterm", { group });
export const sshConfigPreview = () => invoke<string[]>("ssh_config_preview");
export const sshImportConfig = (selected: string[], group?: string) => invoke<number>("ssh_import_config", { selected, group });

// 新开一个走系统 ssh 的终端会话；rows/cols 是初始 PTY 尺寸
export const terminalOpenSsh = (hostId: number, rows?: number, cols?: number) =>
  invoke<number>("terminal_open_ssh", { hostId, rows, cols });

// 等终端的 SSH ControlPath 就绪（后端阻塞等待，替代前端 80×800ms 轮询）。
export const sshWaitOnline = (hostId: number) => invoke<void>("ssh_wait_online", { hostId });
// 远端标签打开期间持有连接 lease；终端关掉后由 Rust keepalive 保住 mux。
export const sftpHold = (hostId: number) => invoke<void>("sftp_hold", { hostId });
export const sftpRelease = (hostId: number) => invoke<void>("sftp_release", { hostId });

// SFTP 文件浏览：经终端建立的 SSH ControlMaster socket 跑 sftp 子系统。
export const sftpHome = (hostId: number) => invoke<string>("sftp_home", { hostId });
export const sftpList = (hostId: number, path: string) =>
  invoke<SftpEntry[]>("sftp_list", { hostId, path });
export const sftpReadText = (hostId: number, path: string) =>
  invoke<SftpText>("sftp_read_text", { hostId, path });
export const sftpWriteText = (hostId: number, path: string, content: string, expectedStamp: string | null) =>
  invoke<string>("sftp_write_text", { hostId, path, content, expectedStamp });
export const sftpMkdir = (hostId: number, path: string) => invoke<void>("sftp_mkdir", { hostId, path });
export const sftpCreateFile = (hostId: number, path: string) =>
  invoke<void>("sftp_create_file", { hostId, path });
export const sftpRename = (hostId: number, from: string, to: string) =>
  invoke<void>("sftp_rename", { hostId, from, to });
export const sftpDelete = (hostId: number, path: string) =>
  invoke<void>("sftp_delete", { hostId, path });

// 上传先打开本地源文件，成功启动后进度和结束走 sftp://progress / sftp://done 事件（transferId 由前端分配）。
export const sftpDownload = (transferId: number, hostId: number, remotePath: string, localPath: string) =>
  invoke<void>("sftp_download", { transferId, hostId, remotePath, localPath });
export const sftpUpload = (transferId: number, hostId: number, localPath: string, remotePath: string, fromDrop: boolean) =>
  invoke<"started" | "cancelled" | "directoryDenied" | "permissionDenied" | "unreadable">("sftp_upload", {
    transferId, hostId, localPath, remotePath, fromDrop,
  });
export const transferCancel = (transferId: number) => invoke<void>("transfer_cancel", { transferId });

export const generateCommitMessage = (path: string) =>
  invoke<string>("generate_commit_message", { path });

// 拉取 AI 模型列表（GET {base_url}/models，OpenAI 兼容）
export const aiListModels = (baseUrl: string, apiKey: string) =>
  invoke<string[]>("ai_list_models", { baseUrl, apiKey });

export const logAdd = (level: string, source: string, message: string) =>
  invoke<void>("log_add", { level, source, message });
export const logGet = () => invoke<string>("log_get");
export const logClear = () => invoke<void>("log_clear");

// 系统 keychain 机密存取（AI API Key）
export const secretGet = (key: string) => invoke<string | null>("secret_get", { key });
export const secretSet = (key: string, value: string) => invoke<void>("secret_set", { key, value });
export const secretDelete = (key: string) => invoke<void>("secret_delete", { key });

// 关窗保护：前端挂载完成通知 + 确认退出后销毁窗口
export const uiReady = () => invoke<void>("ui_ready");
export const appClose = () => invoke<void>("app_close");
