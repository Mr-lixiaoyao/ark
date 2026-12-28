use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use git2::{BranchType, Reference, Repository, Status};
use serde::Serialize;

// =====================================================================
// M1：徽标读取
// =====================================================================

/// 统一的 status 选项。
/// 关键点是 `update_index(true)`：libgit2 默认不回写 stat 缓存，于是「内容没变
/// 但 mtime 变了」的文件每次都要重新做一次内容哈希——track 了大体积资源的仓库
/// （实测一个 148MB 字体的项目）单次 status 要 0.33s，而 CLI 写过 index 后只要
/// 0.01s。用户在终端跑 git 没事、在 Ark 里什么都慢，差的就是这一行。
/// 注意：与 `no_refresh(true)` 互斥（同开会 GIT_ERROR_INVALID），别一起加。
fn status_options(update_index: bool) -> git2::StatusOptions {
    let mut opts = git2::StatusOptions::new();
    opts.include_untracked(true);
    // 递归展开未跟踪目录：否则整个目录（如 node_modules/）会作为单一条目
    // 出现在变更列表里，变成一坨"文件夹"且无法逐文件查看/提交
    opts.recurse_untracked_dirs(true);
    opts.update_index(update_index);
    opts
}

/// 跑一次 status。回写 stat 缓存是优化，但 `update_index` 写索引失败会让整个
/// 调用报错——只读工作区、网络盘、索引被别的进程锁住时不该连带看不到变更，
/// 所以写索引失败后退回不回写的模式再试一次。
fn repo_statuses(repo: &Repository) -> Result<git2::Statuses<'_>, git2::Error> {
    match repo.statuses(Some(&mut status_options(true))) {
        Ok(statuses) => Ok(statuses),
        Err(err) => match repo.statuses(Some(&mut status_options(false))) {
            Ok(statuses) => Ok(statuses),
            Err(_) => Err(err),
        },
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct GitInfo {
    pub is_git: bool,
    pub branch: Option<String>,
    pub dirty_count: usize,
}

// ===== git 状态快照缓存 =====
//
// 文件树、项目徽标和 Git 面板必须看到同一次扫描，否则面板已经刷新，树和徽标
// 却会在 TTL 内继续显示旧状态。缓存原始标记，避免从单个着色字母反推部分暂存。

/// 快照有效期：展开目录/徽标刷新时复用，避免每次触发都全仓扫描
pub(crate) const STATUS_CACHE_TTL: Duration = Duration::from_secs(30);

struct StatusEntry {
    at: Instant,
    snapshot: Arc<StatusSnapshot>,
}

struct StatusSnapshot {
    changes: Vec<(String, Status)>,
    conflicts: usize,
    // 启动时会读取每个项目的徽标，仅给真正打开过文件树的仓库构造着色图。
    tree: OnceLock<Arc<HashMap<String, String>>>,
}

impl StatusSnapshot {
    fn read(repo: &Repository) -> Result<Self, String> {
        let statuses = repo_statuses(repo).map_err(|e| e.to_string())?;
        let mut changes = Vec::with_capacity(statuses.len());
        let mut conflicts = 0;
        for entry in statuses.iter() {
            let flags = entry.status();
            if flags.contains(Status::CONFLICTED) {
                conflicts += 1;
            }
            if let Some(path) = entry.path() {
                changes.push((path.to_string(), flags));
            }
        }
        Ok(Self { changes, conflicts, tree: OnceLock::new() })
    }

    fn tree_map(&self) -> Arc<HashMap<String, String>> {
        self.tree.get_or_init(|| {
            let mut map = HashMap::with_capacity(self.changes.len());
            for (path, st) in &self.changes {
                let ch = if st.contains(Status::CONFLICTED) {
                    'C'
                } else if st.intersects(Status::WT_NEW | Status::INDEX_NEW) {
                    'A'
                } else if st.intersects(Status::WT_DELETED | Status::INDEX_DELETED) {
                    'D'
                } else {
                    'M'
                };
                map.insert(path.clone(), ch.to_string());
            }
            Arc::new(map)
        }).clone()
    }
}

/// 按仓库根缓存（支持一个项目内含多个 git 仓库，各自一份缓存）
static STATUS_CACHE: OnceLock<Mutex<HashMap<PathBuf, StatusEntry>>> = OnceLock::new();

/// 扫描完成的通知闸门：bool 表示该仓库是否正在扫描
type ScanGate = Arc<(Mutex<bool>, std::sync::Condvar)>;
static SCAN_GATES: OnceLock<Mutex<HashMap<PathBuf, ScanGate>>> = OnceLock::new();

/// 扫描结束时复位闸门。用 Drop 而不是顺序代码，是为了扫描中途 panic 时不把
/// 同仓库的其他等待者永久挂住。
///
/// 注意**不能**在这里把闸门从 `SCAN_GATES` 里删掉：等待者手里握着的是同一个
/// `Arc`，删掉之后新来的线程会建一把新闸门、和刚被唤醒的那个等待者同时开跑，
/// 单飞就失效了。仓库根数量有限，条目留着不占什么。
struct ScanGuard {
    gate: ScanGate,
}

impl Drop for ScanGuard {
    fn drop(&mut self) {
        if let Ok(mut running) = self.gate.0.lock() {
            *running = false;
        }
        self.gate.1.notify_all();
    }
}

/// 带 TTL 的 git 状态着色缓存（按仓库根分桶）；force 时跳过缓存重新全仓扫描。
///
/// 两条纪律：
/// 1. **扫描必须在锁外做**。一次全仓 git status 在大仓库上要几百毫秒到数秒，
///    以前整段都在 `STATUS_CACHE` 的全局 Mutex 里，于是「文件树刷新 / 目录展开 /
///    多窗口」这些调用全排成一队串行——一个项目的卡顿会传染给所有窗口。
/// 2. **同一仓库同时只允许一个扫描（单飞）**。只把扫描挪出锁还不够：同一仓库的
///    几个目录并发刷新会各自 miss 缓存、同时开跑同一次全仓 status，既白烧 CPU
///    又会在 `.git/index` 上互相打架（update_index 写锁冲突）。
fn status_snapshot(
    root: &Path,
    force: bool,
    read: impl FnOnce() -> Result<StatusSnapshot, String>,
) -> Result<Arc<StatusSnapshot>, String> {
    // 临时目录等路径可能有 /var 和 /private/var 两种拼法，缓存和闸门必须用同一个键。
    let key = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let root = key.as_path();
    // 记下「什么时候开始要这份数据」：等锁期间若有别人刚扫完，凡是在这之后
    // 完成的快照都不比我们自己扫出来的旧，可以直接用
    let asked_at = Instant::now();
    if let Some(hit) = cached_status(root, force, None) {
        return Ok(hit);
    }

    // 单飞等待：同一仓库已有扫描在跑就等它结束（不同仓库互不阻塞）
    let gate: ScanGate = {
        let mut gates = SCAN_GATES.get_or_init(Default::default).lock().unwrap();
        gates
            .entry(root.to_path_buf())
            .or_insert_with(|| Arc::new((Mutex::new(false), std::sync::Condvar::new())))
            .clone()
    };
    {
        let mut running = gate.0.lock().unwrap();
        while *running {
            running = gate.1.wait(running).unwrap();
        }
        *running = true;
    }
    let _guard = ScanGuard {
        gate: gate.clone(),
    };
    // 等锁期间别人可能刚扫完：非 force 的直接吃这份结果（TTL 内），force 的只认
    // 「快照时间不早于本次请求时刻」——否则 git 操作后的强刷会拿到操作前的旧快照，
    // 表现得像「提交完了树还是脏的」，而且这份旧快照还会一直留在缓存里等 TTL 过期
    if !force {
        if let Some(hit) = cached_status(root, false, None) {
            return Ok(hit);
        }
    } else if let Some(hit) = cached_status(root, true, Some(asked_at)) {
        return Ok(hit);
    }

    // 失败不能把一份假的空工作区写进共享缓存，也不能吞掉面板原本能显示的错误。
    let snapshot = Arc::new(read()?);
    let entry = StatusEntry { at: Instant::now(), snapshot: snapshot.clone() };
    let old = STATUS_CACHE.get_or_init(Default::default).lock().unwrap().insert(key, entry);
    // 大仓库旧快照的释放也放在全局锁外。
    drop(old);
    Ok(snapshot)
}

/// 缓存命中。`force` 时不看 TTL；`not_before` 要求快照不早于该时刻（force 专用）
fn cached_status(
    root: &Path,
    force: bool,
    not_before: Option<Instant>,
) -> Option<Arc<StatusSnapshot>> {
    if force && not_before.is_none() {
        return None;
    }
    let guard = STATUS_CACHE.get_or_init(Default::default).lock().unwrap();
    let entry = guard.get(root)?;
    let fresh = match not_before {
        Some(at) => entry.at >= at,
        None => entry.at.elapsed() < STATUS_CACHE_TTL,
    };
    fresh.then(|| entry.snapshot.clone())
}

fn repo_snapshot(repo: &Repository, force: bool) -> Result<Arc<StatusSnapshot>, String> {
    match repo.workdir() {
        Some(root) => status_snapshot(root, force, || StatusSnapshot::read(repo)),
        None => StatusSnapshot::read(repo).map(Arc::new),
    }
}

/// 仓库子目录上的项目徽标也按 workdir 共享快照。
pub fn git_info(path: &str) -> GitInfo {
    let repo = match Repository::discover(path) {
        Ok(repo) => repo,
        Err(_) => {
            return GitInfo {
                is_git: false,
                branch: None,
                dirty_count: 0,
            }
        }
    };

    let branch = repo
        .head()
        .ok()
        .and_then(|head| head.shorthand().map(|s| s.to_string()));

    let dirty_count = repo_snapshot(&repo, false).map_or(0, |snapshot| snapshot.changes.len());

    GitInfo {
        is_git: true,
        branch,
        dirty_count,
    }
}

/// 两个路径是否指向同一目录：先规范化（解析符号链接、去掉尾斜杠）再比。
/// canonicalize 失败时退回字符串比较，避免把"路径已删"误判成"同一目录"。
pub(crate) fn same_dir(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => a == b,
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct RepoInfo {
    /// 仓库根（绝对路径）
    pub root: String,
    /// 仓库目录名（展示用）
    pub name: String,
}

/// 跳过扫描的常见大目录（避免深扫 node_modules 等拖慢仓库发现）。
/// 注意：绝不能过滤 ".git" —— 它本身就是仓库检测目标。
fn is_skip_dir(name: &str) -> bool {
    matches!(
        name,
        "node_modules"
            | "dist"
            | "build"
            | "target"
            | "out"
            | ".next"
            | ".nuxt"
            | "vendor"
            | ".venv"
            | "venv"
            | "__pycache__"
            | ".idea"
            | ".vscode"
    )
}

fn is_worktree_root(path: &Path) -> bool {
    // 只对候选目录打开仓库。uv 的空 .git 是占位文件，但子模块和 worktree 的 .git
    // 也是文件，不能只按类型判断。open 不向上查找，避免误认外层仓库。
    path.join(".git").exists()
        && Repository::open(path)
            .is_ok_and(|repo| repo.workdir().is_some_and(|root| same_dir(root, path)))
}

/// 外层仓库可能忽略单独检出的 worktree，发现仓库时仍需扫描这些目录。
pub fn discover_repos(root: &str) -> Vec<RepoInfo> {
    let root_path = Path::new(root);
    let mut out: Vec<RepoInfo> = Vec::new();
    if !root_path.is_dir() {
        return out;
    }
    let mut builder = ignore::WalkBuilder::new(root_path);
    builder
        .hidden(false)
        .git_ignore(false)
        .git_exclude(false)
        .git_global(false)
        .ignore(false)
        .require_git(false)
        .max_depth(Some(10)) // 防深扫；仓库一般不会比这更深
        .filter_entry(|e| {
            if e.depth() == 0 {
                return true;
            }
            let name = e.file_name().to_string_lossy();
            // .git 不再需要被遍历（见上面的判断方式），剪掉能省掉 objects 整棵树
            if name == ".git" {
                return false;
            }
            !(e.file_type().is_some_and(|t| t.is_dir()) && is_skip_dir(&name))
        });
    for entry in builder.build() {
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_some_and(|t| t.is_dir()) {
            continue;
        }
        let path = entry.path();
        if !is_worktree_root(path) {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("repo")
            .to_string();
        out.push(RepoInfo {
            root: path.to_string_lossy().into_owned(),
            name,
        });
    }
    // 稳定排序：库根尽量靠前，其余按路径
    out.sort_by(|a, b| {
        let a_is_self = a.root == root_path.to_string_lossy();
        let b_is_self = b.root == root_path.to_string_lossy();
        match (a_is_self, b_is_self) {
            (true, false) => std::cmp::Ordering::Less,
            (false, true) => std::cmp::Ordering::Greater,
            _ => a.root.cmp(&b.root),
        }
    });
    out
}

#[tauri::command]
pub async fn discover_repos_cmd(path: String) -> Result<Vec<RepoInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(discover_repos(&path)))
        .await
        .map_err(|e| e.to_string())?
}

// =====================================================================
// M3：git2 读操作（status / 文件历史版本 / log / branches / 落后统计）
// =====================================================================

fn open(path: &str) -> Result<Repository, String> {
    Repository::discover(path).map_err(|e| format!("不是 Git 仓库：{e}"))
}

#[derive(Serialize, Clone, Debug)]
pub struct GitFileStatus {
    pub path: String,
    pub staged: bool,
    pub worktree: bool,
    pub kind: String, // added | modified | deleted | renamed | conflict | typechange
    // 同一路径可同时存在两种改动，例如已暂存新增，随后工作区删除。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_kind: Option<&'static str>,
}

fn change_kind(st: Status) -> &'static str {
    if st.contains(Status::CONFLICTED) {
        "conflict"
    } else if st.intersects(Status::WT_NEW | Status::INDEX_NEW) {
        "added"
    } else if st.intersects(Status::WT_MODIFIED | Status::INDEX_MODIFIED) {
        "modified"
    } else if st.intersects(Status::WT_DELETED | Status::INDEX_DELETED) {
        "deleted"
    } else if st.intersects(Status::WT_RENAMED | Status::INDEX_RENAMED) {
        "renamed"
    } else if st.intersects(Status::WT_TYPECHANGE | Status::INDEX_TYPECHANGE) {
        "typechange"
    } else {
        "modified"
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct GitStatus {
    pub is_git: bool,
    pub branch: Option<String>,
    pub upstream: Option<String>,
    /// 是否真正配置了跟踪（branch.<name>.remote + merge）；upstream 字段带 origin/<branch>
    /// 兜底仅供展示，发布引导必须用这个字段，避免"有远程引用但未配置跟踪"时误判
    pub upstream_configured: bool,
    pub ahead: usize,
    pub behind: usize,
    pub conflicts: usize,
    /// 进行中的集成操作：merge / rebase（冲突后等待收尾）；null 表示没有
    pub operation: Option<String>,
    pub files: Vec<GitFileStatus>,
}

/// 当前分支的上游（本地分支配置的 upstream；无则兜底 origin/<branch>）
fn upstream_of(repo: &Repository, branch_name: &str) -> Option<(String, git2::Oid)> {
    // detached HEAD 时 shorthand() 返回 "HEAD"，本地无同名分支，会错误地兜底命中
    // refs/remotes/origin/HEAD，拿不相干的 ref 算 ahead/behind 造成误报，直接跳过
    if branch_name == "HEAD" {
        return None;
    }
    if let Ok(branch) = repo.find_branch(branch_name, BranchType::Local) {
        if let Ok(up) = branch.upstream() {
            let name = up.name().ok().flatten().map(|s| s.to_string());
            if let Some(oid) = up.get().target() {
                return Some((name.unwrap_or_default(), oid));
            }
        }
    }
    if let Ok(r) = repo.find_reference(&format!("refs/remotes/origin/{branch_name}")) {
        if let Some(oid) = r.target() {
            return Some((format!("origin/{branch_name}"), oid));
        }
    }
    None
}

/// 仓库是否停在进行中的 merge / rebase（冲突后等待用户收尾）。
/// repo.path() 是 gitdir（linked worktree 下也对），rebase 两种后端都要认。
fn operation_in_progress(repo: &Repository) -> Option<&'static str> {
    let gitdir = repo.path();
    if gitdir.join("rebase-merge").exists() || gitdir.join("rebase-apply").exists() {
        Some("rebase")
    } else if gitdir.join("MERGE_HEAD").exists() {
        Some("merge")
    } else {
        None
    }
}

fn git_status(path: &str, force: bool) -> Result<GitStatus, String> {
    let repo = open(path)?;
    let head = repo.head().ok();
    let branch = head.as_ref().and_then(|h| h.shorthand().map(|s| s.to_string()));

    let (upstream, ahead, behind) = match (&head, branch.clone()) {
        (Some(h), Some(branch_name)) => match upstream_of(&repo, &branch_name) {
            Some((name, remote_oid)) => match h.peel_to_commit() {
                Ok(local) => {
                    let (a, b) = repo
                        .graph_ahead_behind(local.id(), remote_oid)
                        .unwrap_or((0, 0));
                    (Some(name), a, b)
                }
                Err(_) => (Some(name), 0, 0),
            },
            None => (None, 0, 0),
        },
        _ => (None, 0, 0),
    };

    let upstream_configured = branch.as_deref().is_some_and(|name| {
        repo.find_branch(name, BranchType::Local)
            .ok()
            .and_then(|b| b.upstream().ok())
            .is_some()
    });

    let snapshot = repo_snapshot(&repo, force)?;
    let mut files = Vec::with_capacity(snapshot.changes.len());
    for (path, flags) in &snapshot.changes {
        let st = *flags;
        let staged_flags = Status::INDEX_NEW
            | Status::INDEX_MODIFIED
            | Status::INDEX_DELETED
            | Status::INDEX_RENAMED
            | Status::INDEX_TYPECHANGE;
        let staged = st.intersects(staged_flags);
        let kind = change_kind(if staged { st & staged_flags } else { st });
        let worktree = st.intersects(
            Status::WT_NEW
                | Status::WT_MODIFIED
                | Status::WT_DELETED
                | Status::WT_RENAMED
                | Status::WT_TYPECHANGE,
        );
        files.push(GitFileStatus {
            path: path.clone(),
            staged,
            worktree,
            kind: kind.to_string(),
            worktree_kind: (staged && worktree).then(|| change_kind(st - staged_flags)),
        });
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));

    Ok(GitStatus {
        is_git: true,
        branch,
        upstream,
        upstream_configured,
        ahead,
        behind,
        conflicts: snapshot.conflicts,
        operation: operation_in_progress(&repo).map(|s| s.to_string()),
        files,
    })
}

/// 文件树着色用：path（相对仓库根）→ 状态字母（A/M/D/C）。非 git 仓库返回空表。
pub(crate) fn status_map_cached(root: &Path, force: bool) -> Arc<HashMap<String, String>> {
    status_snapshot(root, force, || {
        let repo = Repository::discover(root).map_err(|e| e.to_string())?;
        if !repo.workdir().is_some_and(|dir| same_dir(dir, root)) {
            return Err("路径不是 Git 工作区根目录".to_string());
        }
        StatusSnapshot::read(&repo)
    })
    .map(|snapshot| snapshot.tree_map())
    .unwrap_or_default()
}

/// 文件在 HEAD 中的内容（diff 的 original 侧；新文件返回 None）
/// blob 过大就不取内容：这个函数的返回值会整份经 IPC 传回前端做并排 diff
/// （`read_file` 有 16MB 上限，这里不设限的话大文件会让半边有内容半边报错，
/// 还会把几百 MB 的字符串塞进 IPC）。上限直接复用 `read_file` 的常量，
/// 两处写死各改各的必然漂移成"一边能开一边报错"
const MAX_HEAD_BLOB_BYTES: usize = crate::files::MAX_PREVIEW_BYTES as usize;

pub fn file_at_head(path: &str, file: &str) -> Option<String> {
    let repo = Repository::discover(path).ok()?;
    let head = repo.head().ok()?;
    let tree = head.peel_to_tree().ok()?;
    let entry = tree.get_path(Path::new(file)).ok()?;
    let blob = repo.find_blob(entry.id()).ok()?;
    // 先看 size 再取内容：content() 是整份载入，先取再判长度等于白读一遍
    if blob.is_binary() || blob.size() > MAX_HEAD_BLOB_BYTES {
        return None;
    }
    Some(String::from_utf8_lossy(blob.content()).into_owned())
}

#[derive(Serialize, Clone, Debug)]
pub struct GitGutterLine {
    /// worktree（编辑器侧）1 基起始行
    pub start: u32,
    /// 1 基结束行（含）
    pub end: u32,
    /// "added" | "modified" | "deleted"
    pub kind: String,
}

/// 文件相对 HEAD 的改动行区间（编辑器左侧 gutter 标记）。新文件（不在 HEAD）整文件为 added。
///
/// 只收文件绝对路径、仓库由它自己 discover：多仓库项目里"项目根"未必是该文件所属仓库的根
/// （嵌套仓库/子模块），按项目根 discover 会拿到外层仓库，diff 结果整个错位。
pub fn diff_file_gutter(file: &str) -> Result<Vec<GitGutterLine>, String> {
    let target = Path::new(file);
    // 路径先规范化再比：git2 的 workdir 是 realpath，调用方传来的却可能带符号链接
    // （macOS 的 /tmp → /private/tmp、/var → /private/var），不规范化 strip_prefix 就会失败。
    // 已删除的文件自身不存在，退化成"父目录 realpath + 文件名"。
    let target_abs = match std::fs::canonicalize(target) {
        Ok(p) => p,
        Err(_) => match target.parent().and_then(|p| std::fs::canonicalize(p).ok()) {
            Some(parent) => parent.join(target.file_name().unwrap_or_default()),
            None => target.to_path_buf(),
        },
    };
    // 已删除的文件用父目录去 discover（discover 需要一条可达的路径）
    let probe = if target_abs.exists() {
        target_abs.as_path()
    } else {
        target_abs.parent().ok_or("路径无效")?
    };
    let repo = Repository::discover(probe).map_err(|e| e.to_string())?;
    let workdir = repo.workdir().ok_or("该仓库没有工作区")?;
    let workdir_abs = std::fs::canonicalize(workdir).unwrap_or_else(|_| workdir.to_path_buf());
    let rel = target_abs
        .strip_prefix(&workdir_abs)
        .map_err(|_| "文件不在仓库工作区内".to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    let head = repo.head().map_err(|e| e.to_string())?;
    let tree = head.peel_to_tree().map_err(|e| e.to_string())?;
    let mut opts = git2::DiffOptions::new();
    opts.pathspec(&rel);
    // 0 行上下文：默认 3 行上下文会把改动行上下各 3 行也吞进 hunk，
    // gutter 就会多标一大片（VS Code 只标真正改动的那几行）
    opts.context_lines(0);
    let diff = repo
        .diff_tree_to_workdir(Some(&tree), Some(&mut opts))
        .map_err(|e| e.to_string())?;
    let mut out: Vec<GitGutterLine> = Vec::new();
    diff.foreach(
        &mut |_delta, _progress| true,
        None,
        Some(&mut |_delta, hunk: git2::DiffHunk<'_>| {
            let old_lines = hunk.old_lines();
            let new_lines = hunk.new_lines();
            if new_lines == 0 {
                // 纯删除：new 侧没有这些行，把标记锚定到删除点（new_start 为插入点）
                let start = if hunk.new_start() == 0 { 1 } else { hunk.new_start() };
                out.push(GitGutterLine {
                    start,
                    end: start,
                    kind: "deleted".into(),
                });
            } else if old_lines == 0 {
                out.push(GitGutterLine {
                    start: hunk.new_start(),
                    end: hunk.new_start() + new_lines - 1,
                    kind: "added".into(),
                });
            } else {
                out.push(GitGutterLine {
                    start: hunk.new_start(),
                    end: hunk.new_start() + new_lines - 1,
                    kind: "modified".into(),
                });
            }
            true
        }),
        None,
    )
    .map_err(|e| e.to_string())?;
    Ok(out)
}

#[tauri::command]
pub async fn git_diff_file_cmd(file: String) -> Result<Vec<GitGutterLine>, String> {
    tauri::async_runtime::spawn_blocking(move || diff_file_gutter(&file))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize, Clone, Debug)]
pub struct GitRefLabel {
    pub name: String,
    /// head=当前分支，local=本地分支，remote=远程分支，tag=标签
    pub kind: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct GitLogEntry {
    pub id: String,
    pub short_id: String,
    pub message: String,
    pub author: String,
    pub time: i64,
    pub parents: Vec<String>,
    pub refs: Vec<GitRefLabel>,
}

/// 单个提交的改动统计：列表页不算，展开时才查。
/// 在 revwalk 里给每个提交现算 tree-diff 是 O(limit × 改动量)——1734 文件的仓库
/// 取 60 条实测 1.11s（`git log -60 --oneline` 只要 0.01s），面板一打开就整块卡住。
#[derive(Serialize, Clone, Debug)]
pub struct GitCommitStat {
    pub changed_files: usize,
    pub additions: usize,
    pub deletions: usize,
}

pub fn git_log(path: &str, limit: usize) -> Result<Vec<GitLogEntry>, String> {
    let repo = open(path)?;
    let head_name = repo.head().ok().and_then(|head| head.name().map(str::to_string));
    let mut refs_by_commit: HashMap<git2::Oid, Vec<GitRefLabel>> = HashMap::new();
    if let Ok(references) = repo.references() {
        for reference in references.flatten() {
            let Some(full_name) = reference.name() else { continue };
            // origin/HEAD 等符号引用只会制造重复标签，VS Code 图表也默认不显示。
            if full_name.starts_with("refs/remotes/") && full_name.ends_with("/HEAD") {
                continue;
            }
            let (name, kind) = if let Some(name) = full_name.strip_prefix("refs/heads/") {
                (name, if head_name.as_deref() == Some(full_name) { "head" } else { "local" })
            } else if let Some(name) = full_name.strip_prefix("refs/remotes/") {
                (name, "remote")
            } else if let Some(name) = full_name.strip_prefix("refs/tags/") {
                (name, "tag")
            } else {
                continue;
            };
            if let Ok(commit) = reference.peel_to_commit() {
                refs_by_commit.entry(commit.id()).or_default().push(GitRefLabel {
                    name: name.to_string(),
                    kind: kind.to_string(),
                });
            }
        }
    }
    // detached HEAD 没有 refs/heads/* 标签，仍显式标出当前位置。
    if repo.head_detached().unwrap_or(false) {
        if let Ok(head) = repo.head().and_then(|value| value.peel_to_commit()) {
            refs_by_commit.entry(head.id()).or_default().push(GitRefLabel {
                name: "HEAD".to_string(),
                kind: "head".to_string(),
            });
        }
    }
    for labels in refs_by_commit.values_mut() {
        labels.sort_by_key(|label| match label.kind.as_str() {
            "head" => 0,
            "local" => 1,
            "remote" => 2,
            _ => 3,
        });
    }
    let mut revwalk = repo.revwalk().map_err(|e| e.to_string())?;
    revwalk.push_head().map_err(|e| e.to_string())?;
    revwalk
        .set_sorting(git2::Sort::TIME | git2::Sort::TOPOLOGICAL)
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for oid in revwalk.take(limit) {
        let Ok(oid) = oid else { continue };
        let Ok(commit) = repo.find_commit(oid) else { continue };
        let author = commit.author();
        out.push(GitLogEntry {
            id: oid.to_string(),
            short_id: oid.to_string().chars().take(7).collect(),
            message: commit.message().unwrap_or("").trim().to_string(),
            author: author.name().unwrap_or("").to_string(),
            time: author.when().seconds(),
            parents: commit.parent_ids().map(|parent| parent.to_string()).collect(),
            refs: refs_by_commit.remove(&oid).unwrap_or_default(),
        });
    }
    Ok(out)
}

/// 单个提交的改动统计（面板里展开某条提交时才调用，与 commit_files 同源）
pub fn commit_stats(path: &str, id: &str) -> Result<GitCommitStat, String> {
    let repo = open(path)?;
    let obj = repo.revparse_single(id).map_err(|e| e.to_string())?;
    let commit = obj.peel_to_commit().map_err(|e| e.to_string())?;
    let tree = commit.tree().map_err(|e| e.to_string())?;
    let parent_tree = commit.parent(0).and_then(|p| p.tree()).ok();
    let stats = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
        .map_err(|e| e.to_string())?
        .stats()
        .map_err(|e| e.to_string())?;
    Ok(GitCommitStat {
        changed_files: stats.files_changed(),
        additions: stats.insertions(),
        deletions: stats.deletions(),
    })
}

#[derive(Serialize, Clone, Debug)]
pub struct GitCommitFile {
    /// 仓库根相对路径（重命名取新路径）
    pub path: String,
    /// A=新增 D=删除 M=修改 R=重命名
    pub status: String,
}

/// 提交修改的文件列表：与第一父提交做树对树 diff（根提交与空树比较）。
/// id 支持 git revision 语法（短哈希、HEAD、"哈希^" 等）。
pub fn commit_files(path: &str, id: &str) -> Result<Vec<GitCommitFile>, String> {
    let repo = open(path)?;
    let obj = repo.revparse_single(id).map_err(|e| e.to_string())?;
    let commit = obj.peel_to_commit().map_err(|e| e.to_string())?;
    let tree = commit.tree().map_err(|e| e.to_string())?;
    let parent_tree = commit.parent(0).and_then(|p| p.tree()).ok();
    let diff = repo
        .diff_tree_to_tree(parent_tree.as_ref(), Some(&tree), None)
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for delta in diff.deltas() {
        let status = match delta.status() {
            git2::Delta::Added => "A",
            git2::Delta::Deleted => "D",
            git2::Delta::Renamed => "R",
            _ => "M",
        };
        let p = delta
            .new_file()
            .path()
            .or_else(|| delta.old_file().path());
        let Some(p) = p else { continue };
        out.push(GitCommitFile {
            path: p.to_string_lossy().into_owned(),
            status: status.into(),
        });
    }
    Ok(out)
}

/// 文件在指定版本的内容（rev 支持 HEAD、提交哈希、"哈希^" 等）。
/// 区分"不存在"与"二进制"：前端提交 diff 需要用空侧渲染新增/删除文件。
#[derive(Serialize, Clone, Debug)]
pub struct GitRevFile {
    /// "text" | "binary" | "missing" | "too_large"
    pub kind: String,
    pub text: Option<String>,
}

pub fn file_at_rev(path: &str, file: &str, rev: &str) -> Result<GitRevFile, String> {
    let repo = open(path)?;
    let obj = repo.revparse_single(rev).map_err(|e| e.to_string())?;
    let commit = obj.peel_to_commit().map_err(|e| e.to_string())?;
    let tree = commit.tree().map_err(|e| e.to_string())?;
    let Ok(entry) = tree.get_path(Path::new(file)) else {
        return Ok(GitRevFile { kind: "missing".into(), text: None });
    };
    let blob = repo.find_blob(entry.id()).map_err(|e| e.to_string())?;
    if blob.is_binary() {
        return Ok(GitRevFile { kind: "binary".into(), text: None });
    }
    // 先看 size 再取内容：content() 会把整份 blob 载入内存，超限的文件在这里
    // 就该停手（上层一次提交 diff 还要并发取两份：父提交 + 本次提交）。
    // 上限与 file_at_head / read_file 同源，避免"一边能开、一边报错"
    if blob.size() > MAX_HEAD_BLOB_BYTES {
        return Ok(GitRevFile { kind: "too_large".into(), text: None });
    }
    Ok(GitRevFile {
        kind: "text".into(),
        text: Some(String::from_utf8_lossy(blob.content()).into_owned()),
    })
}

#[derive(Serialize, Clone, Debug)]
pub struct BranchInfo {
    pub name: String,
    pub current: bool,
    /// 是否为远程跟踪分支（如 origin/main）
    pub remote: bool,
}

pub fn git_branches(path: &str) -> Result<Vec<BranchInfo>, String> {
    let repo = open(path)?;
    let head = repo
        .head()
        .ok()
        .and_then(|h| h.shorthand().map(|s| s.to_string()));
    let mut out = Vec::new();
    for bt in [BranchType::Local, BranchType::Remote] {
        let branches = repo.branches(Some(bt)).map_err(|e| e.to_string())?;
        for b in branches {
            let (branch, _) = b.map_err(|e| e.to_string())?;
            // 过滤 origin/HEAD 之类的 symbolic ref：不是真实分支，列出来只是噪声
            if branch.get().symbolic_target().is_some() {
                continue;
            }
            if let Some(name) = branch.name().ok().flatten() {
                out.push(BranchInfo {
                    name: name.to_string(),
                    current: Some(name) == head.as_deref(),
                    remote: bt == BranchType::Remote,
                });
            }
        }
    }
    out.sort_by(|a, b| b.current.cmp(&a.current).then(a.name.cmp(&b.name)));
    Ok(out)
}

/// 落后统计（M4 poller 用）：返回 (当前分支, 落后数, 上游名, 远程 oid)
pub type BehindInfo = (Option<String>, usize, Option<String>, Option<String>);

pub fn behind_count(path: &str) -> Result<BehindInfo, String> {
    let repo = open(path)?;
    let head = repo.head().map_err(|e| e.to_string())?;
    let Some(branch) = head.shorthand().map(|s| s.to_string()) else {
        return Ok((None, 0, None, None));
    };
    // 仅统计真正配置了跟踪的分支："有 origin/<branch> ref 但未配 tracking"的
    // 分支不一定打算跟踪远程，用兜底 ref 算出的落后数发通知纯属误导
    let configured = repo
        .find_branch(&branch, BranchType::Local)
        .ok()
        .and_then(|b| b.upstream().ok())
        .is_some();
    if !configured {
        return Ok((Some(branch), 0, None, None));
    }
    let Some((up_name, remote_oid)) = upstream_of(&repo, &branch) else {
        return Ok((Some(branch), 0, None, None));
    };
    let local = head.peel_to_commit().map_err(|e| e.to_string())?;
    let (_, behind) = repo
        .graph_ahead_behind(local.id(), remote_oid)
        .map_err(|e| e.to_string())?;
    Ok((Some(branch), behind, Some(up_name), Some(remote_oid.to_string())))
}

// =====================================================================
// 写操作与网络操作（系统 git CLI，复用 keychain/SSH 凭据）
// =====================================================================

/// 网络操作超时：push/pull/fetch 可能因 SSH 挂起永久阻塞，超时后强制中止。
/// 600s 过长：轮询 N 个项目串行时最坏 N×10min，取 120s 兼顾慢网络与可用性
const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);

/// 读取 macOS 系统代理配置（`scutil --proxy`）→ (http_proxy, https_proxy)。
/// GUI 应用（Finder/Dock 启动）不继承 shell 的代理环境变量，git 直连远程会
/// 失败/超时；这里读系统级配置补齐。每次网络操作前现读（不缓存）：
/// 代理软件随时开关，缓存会拿到过期状态。
#[cfg(target_os = "macos")]
fn system_proxies() -> (Option<String>, Option<String>) {
    let Ok(out) = Command::new("scutil").arg("--proxy").output() else {
        return (None, None);
    };
    if !out.status.success() {
        return (None, None);
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let val = |key: &str| -> Option<String> {
        text.lines()
            .find(|l| l.trim_start().starts_with(key))
            .and_then(|l| l.split_once(':'))
            .map(|(_, v)| v.trim().to_string())
    };
    let url = |enable: &str, host: &str, port: &str| -> Option<String> {
        if val(enable).as_deref() != Some("1") {
            return None;
        }
        Some(format!("http://{}:{}", val(host)?, val(port)?))
    };
    (
        url("HTTPEnable", "HTTPProxy", "HTTPPort"),
        url("HTTPSEnable", "HTTPSProxy", "HTTPSPort"),
    )
}

/// 给 git 网络命令注入系统代理环境变量（push/pull/fetch/clone）。
/// 显式设置的 http(s)_proxy 不覆盖（如从配置过代理的终端启动）；
/// 注入时补 no_proxy 放行本机地址，避免本地远程（含测试用的本地 bare 仓库
/// 走 localhost）被代理劫持。
fn inject_proxy_env(cmd: &mut Command) {
    #[cfg(target_os = "macos")]
    {
        let (http, https) = system_proxies();
        let mut injected = false;
        for (lower, upper, url) in [
            ("http_proxy", "HTTP_PROXY", http),
            ("https_proxy", "HTTPS_PROXY", https),
        ] {
            if url.is_none() {
                continue;
            }
            // 显式环境变量优先
            if std::env::var_os(lower).is_some() || std::env::var_os(upper).is_some() {
                continue;
            }
            let url = url.expect("上面已过滤 None");
            cmd.env(lower, &url).env(upper, &url);
            injected = true;
        }
        if injected && std::env::var_os("no_proxy").is_none() && std::env::var_os("NO_PROXY").is_none()
        {
            cmd.env("no_proxy", "localhost,127.0.0.1,::1");
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = cmd;
    }
}

fn git_cmd(path: &str, args: &[&str]) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(path)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat");
    // 清理可能劫持仓库定位/配置的环境变量（direnv、git worktree 等工具会设置），
    // 确保 git -C <path> 一定操作目标仓库
    for k in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_KEY_0",
        "GIT_CONFIG_VALUE_0",
        "GIT_CONFIG_PARAMETERS",
    ] {
        cmd.env_remove(k);
    }
    cmd
}

fn read_pipe<R: Read>(mut r: R) -> Vec<u8> {
    let mut v = Vec::new();
    let _ = r.read_to_end(&mut v);
    v
}

/// 普通 git CLI（本地读/写，无超时）
/// 本地 git 命令的超时上限。不设超时的 `output()` 会一直等下去：`git commit` 要跑
/// hooks，`git merge`/`cherry-pick` 可能拉起外部合并工具，一旦卡住就是「点完按钮
/// 永远转圈、其余操作全被这一条 IPC 拖住」。正常本地操作是几十毫秒，60s 足够宽裕
const LOCAL_GIT_TIMEOUT: Duration = Duration::from_secs(60);

fn git_cli(path: &str, args: &[&str]) -> Result<String, String> {
    git_cli_timeout(path, args, LOCAL_GIT_TIMEOUT)
}

/// 只有联网的子命令值得为代理付一次 `scutil --proxy`：本地 add/commit/config
/// 也各来一次的话，一次操作（常常连发 2-4 条 CLI）就是 2-4 次 fork。
fn needs_network_proxy(args: &[&str]) -> bool {
    matches!(
        args.first().copied(),
        Some("push" | "pull" | "fetch" | "clone" | "ls-remote")
    )
}

/// 带超时的 git CLI：SSH 挂起时到点 kill 整组子进程并报错
fn git_cli_timeout(path: &str, args: &[&str], timeout: Duration) -> Result<String, String> {
    let mut cmd = git_cmd(path, args);
    // 网络操作注入系统代理（GUI 应用不继承 shell 代理变量）
    if needs_network_proxy(args) {
        inject_proxy_env(&mut cmd);
    }
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
    // git 成为新进程组首领：push/pull/fetch 会 spawn ssh 子进程，超时时必须杀整组，
    // 只杀 git 的话存活的 ssh 持有管道写端，reader 线程读不到 EOF 导致 join 永久挂起
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn().map_err(|e| format!("无法执行 git：{e}"))?;
    let stdout = child.stdout.take().expect("stdout 已 piped");
    let stderr = child.stderr.take().expect("stderr 已 piped");
    // 用独立线程读管道，避免子进程输出填满管道缓冲导致死锁
    let out_t = std::thread::spawn(move || read_pipe(stdout));
    let err_t = std::thread::spawn(move || read_pipe(stderr));

    let deadline = Instant::now() + timeout;
    let mut poll_ms: u64 = 1;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break s,
            Ok(None) if Instant::now() >= deadline => {
                #[cfg(unix)]
                unsafe {
                    libc::killpg(child.id() as i32, libc::SIGKILL);
                }
                #[cfg(not(unix))]
                let _ = child.kill();
                let _ = child.wait();
                let _ = out_t.join();
                let _ = err_t.join();
                return Err(format!("git 操作超时（超过 {} 秒已中止）", timeout.as_secs()));
            }
            // 退避轮询：本地命令几十毫秒就结束，固定 100ms 会让每次提交/暂存都白等
            // 半拍；网络操作则很快退到 20ms 一探，对 CPU 无感
            Ok(None) => {
                std::thread::sleep(Duration::from_millis(poll_ms));
                poll_ms = (poll_ms * 2).min(20);
            }
            Err(e) => return Err(format!("git 进程异常：{e}")),
        }
    };

    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out_t.join().unwrap_or_default()),
        String::from_utf8_lossy(&err_t.join().unwrap_or_default())
    )
    .trim()
    .to_string();
    if status.success() {
        Ok(text)
    } else {
        Err(text)
    }
}

pub fn git_stage(path: &str, files: &[String]) -> Result<String, String> {
    if files.is_empty() {
        return Err("未选择任何文件".to_string());
    }
    // --literal-pathspecs：`--` 只结束选项，不关 pathspec magic。仓库里若有一个叫
    // `:(glob)**` 的文件，对它的单文件 add / restore / clean 会被展开成整个仓库。
    // 不能全局设 GIT_LITERAL_PATHSPECS：那会弄坏 git stash push -u（未跟踪文件留在工作区）。
    let mut args = vec!["--literal-pathspecs", "add", "--"];
    args.extend(files.iter().map(|s| s.as_str()));
    git_cli(path, &args)
}

pub fn git_unstage(path: &str, files: &[String]) -> Result<String, String> {
    // 空 pathspec 的 `git reset HEAD --` 会清空整个暂存区（破坏性），必须前置拦截
    if files.is_empty() {
        return Err("未选择任何文件".to_string());
    }
    let mut args = vec!["--literal-pathspecs", "reset", "HEAD", "--"];
    args.extend(files.iter().map(|s| s.as_str()));
    git_cli(path, &args)
}

pub fn git_commit(path: &str, message: &str) -> Result<String, String> {
    // 提交前校验身份：git 原始报错（"Please tell me who you are"）对用户不友好，
    // 这里给出可识别的错误，前端据此弹引导框补配 user.name / user.email 后重试
    if let Ok(repo) = open(path) {
        if let Ok(cfg) = repo.config() {
            let name = cfg.get_string("user.name").unwrap_or_default();
            let email = cfg.get_string("user.email").unwrap_or_default();
            if name.trim().is_empty() || email.trim().is_empty() {
                return Err("未配置 Git 用户信息（user.name / user.email），无法提交".to_string());
            }
        }
    }
    git_cli(path, &["commit", "-m", message])
}

/// 写仓库级提交者身份（提交引导框用）
pub fn git_set_identity(path: &str, name: &str, email: &str) -> Result<String, String> {
    if name.trim().is_empty() || email.trim().is_empty() {
        return Err("姓名和邮箱都不能为空".to_string());
    }
    git_cli(path, &["config", "user.name", name.trim()])?;
    git_cli(path, &["config", "user.email", email.trim()])?;
    Ok(String::new())
}

/// 解析 HTTP(S) 远程地址 → (protocol, host)；SSH 等其他格式返回 None
fn parse_http_remote(url: &str) -> Option<(String, String)> {
    let u = url.trim();
    let protocol = u.split("://").next()?;
    if protocol != "http" && protocol != "https" {
        return None;
    }
    let rest = u.strip_prefix(&format!("{protocol}://"))?;
    // 去掉可能内嵌的 user:pass@ 前缀，取 auth 之后的 host 部分
    let host = rest.split('/').next()?.rsplit('@').next()?;
    if host.is_empty() {
        return None;
    }
    Some((protocol.to_string(), host.to_string()))
}

/// 把 HTTPS 远程的用户名 + 访问令牌存进系统凭据助手（macOS 钥匙串）。
/// 走 `git credential approve` 标准协议：令牌只经 stdin 传递（不出现在进程参数里），
/// 之后所有 git push/pull 自动复用，无需再次输入。
pub fn git_store_credential(path: &str, username: &str, password: &str) -> Result<String, String> {
    if username.trim().is_empty() || password.trim().is_empty() {
        return Err("用户名和访问令牌都不能为空".to_string());
    }
    let repo = open(path)?;
    // 凭据按推送目标远程的 host 存储（与 push 的远程解析顺序一致）
    let branch = repo
        .head()
        .ok()
        .and_then(|h| h.shorthand().map(|s| s.to_string()));
    let remote_name = branch
        .as_deref()
        .and_then(|b| push_target_remote(&repo, b))
        .or_else(|| {
            let remotes = repo.remotes().ok()?;
            let names: Vec<&str> = remotes.iter().flatten().collect();
            if names.len() == 1 {
                Some(names[0].to_string())
            } else {
                names.contains(&"origin").then(|| "origin".to_string())
            }
        })
        .ok_or_else(|| "仓库未配置远程，无法保存凭据".to_string())?;
    let remote = repo.find_remote(&remote_name).map_err(|e| e.to_string())?;
    let url = remote.pushurl().or_else(|| remote.url()).unwrap_or("").to_string();
    let (protocol, host) = parse_http_remote(&url).ok_or_else(|| {
        format!("远程 {remote_name} 不是 HTTPS 地址（{url}）。SSH 远程请改用密钥认证，无需在此保存令牌")
    })?;

    // 无凭据助手时 approve 会静默丢弃：先检查，缺失则给本仓库配 osxkeychain
    let helpers = git_cli(path, &["config", "--get-all", "credential.helper"]).unwrap_or_default();
    if helpers.trim().is_empty() {
        #[cfg(target_os = "macos")]
        {
            git_cli(path, &["config", "credential.helper", "osxkeychain"])
                .map_err(|e| format!("配置凭据助手失败：{e}"))?;
        }
        #[cfg(not(target_os = "macos"))]
        {
            return Err("系统未配置 git 凭据助手（credential.helper），请先在终端配置后再试".to_string());
        }
    }

    // 先清掉该 host 可能存在的旧凭据：换令牌/换用户名重试时，approve 同 host 不同
    // username 会在钥匙串里并存多条，git 取到哪条不确定，必须先 reject 再写入
    {
        let mut rej = git_cmd(path, &["credential", "reject"]);
        rej.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if let Ok(mut child) = rej.spawn() {
            if let Some(mut stdin) = child.stdin.take() {
                // 写完 drop → EOF，credential 才会处理并退出；失败不阻塞（旧凭据可能本就不存在）
                let _ = stdin.write_all(format!("protocol={protocol}\nhost={host}\n\n").as_bytes());
            }
            let _ = child.wait();
        }
    }

    let mut cmd = git_cmd(path, &["credential", "approve"]);
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("无法执行 git：{e}"))?;
    {
        let stdin = child.stdin.as_mut().expect("stdin 已 piped");
        stdin
            .write_all(
                format!(
                    "protocol={protocol}\nhost={host}\nusername={}\npassword={}\n\n",
                    username.trim(),
                    password.trim()
                )
                .as_bytes(),
            )
            .map_err(|e| format!("写入凭据失败：{e}"))?;
    }
    let out = child.wait_with_output().map_err(|e| e.to_string())?;
    let text = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    )
    .trim()
    .to_string();
    if out.status.success() {
        Ok(text)
    } else {
        Err(if text.is_empty() {
            "凭据助手写入失败".to_string()
        } else {
            text
        })
    }
}

/// git 的推送目标解析顺序：branch.<name>.remote → remote.pushDefault → 唯一远程 → origin
fn push_target_remote(repo: &Repository, branch: &str) -> Option<String> {
    let cfg = repo.config().ok()?;
    if let Ok(r) = cfg.get_string(&format!("branch.{branch}.remote")) {
        if repo.find_remote(&r).is_ok() {
            return Some(r);
        }
    }
    if let Ok(r) = cfg.get_string("remote.pushdefault") {
        if repo.find_remote(&r).is_ok() {
            return Some(r);
        }
    }
    let remotes = repo.remotes().ok()?;
    let names: Vec<&str> = remotes.iter().flatten().collect();
    if names.len() == 1 {
        return Some(names[0].to_string());
    }
    names.contains(&"origin").then(|| "origin".to_string())
}

/// 推送当前分支。无上游时前端会弹"发布分支"确认框走 git_push_upstream；
/// 这里兜底返回可读错误，避免把 git 的原始 fatal 直接甩给用户
pub fn git_push(path: &str) -> Result<String, String> {
    let repo = open(path)?;
    let Some(branch) = repo
        .head()
        .ok()
        .and_then(|h| h.shorthand().map(|s| s.to_string()))
    else {
        // detached HEAD：保持 git 原始报错
        return git_cli_timeout(path, &["push"], NETWORK_TIMEOUT);
    };
    let has_upstream = repo
        .find_branch(&branch, BranchType::Local)
        .ok()
        .and_then(|b| b.upstream().ok())
        .is_some();
    if has_upstream {
        return git_cli_timeout(path, &["push"], NETWORK_TIMEOUT);
    }
    if push_target_remote(&repo, &branch).is_none() {
        return Err(format!("分支 {branch} 没有上游，且仓库未配置远程，无法推送"));
    }
    Err(format!("分支 {branch} 没有上游，请先发布（推送并设置上游）"))
}

pub fn git_pull(path: &str) -> Result<String, String> {
    git_cli_timeout(path, &["pull"], NETWORK_TIMEOUT)
}

// =====================================================================
// 名称校验：进 argv 的分支/远程名必须先过这里
// =====================================================================

/// 分支名校验：git 的 parse-options 会把 - 开头的参数解析为选项，而 refname
/// 规则允许 - 开头（git branch -- -foo 可创建），恶意仓库可借分支名注入 git
/// 选项（如 --force）。先拒绝 - 开头，其余字符规则交给 libgit2 的 refname
/// 校验（与 git check-ref-format 一致）。
fn valid_branch_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && Reference::is_valid_name(&format!("refs/heads/{name}"))
}

/// 远程名校验：作为 config 子段名（remote.<name>.url），无 refname 规则可套用。
/// 拒绝 - 开头（选项注入）、. 开头与空白/控制字符（config 解析歧义）、反斜杠。
fn valid_remote_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.starts_with('.')
        && !name.chars().any(|c| c.is_whitespace() || c.is_control())
        && !name.contains('\\')
}

/// 远程地址校验：- 开头会被 git 当选项解析（选项注入）；控制字符（尤其换行）
/// 会破坏 git credential 的 stdin 协议（可伪造 protocol/host 行，把凭据写向
/// 别的 host）。
fn valid_remote_url(url: &str) -> bool {
    !url.is_empty() && !url.starts_with('-') && !url.chars().any(|c| c.is_control())
}

/// 切换分支：本地分支直接 switch；远程跟踪分支（origin/x）学 VSCode——
/// 有同名本地分支则切到它，否则 `switch -c <短名> --track <远程>` 创建跟踪分支
pub fn git_switch(path: &str, branch: &str) -> Result<String, String> {
    if !valid_branch_name(branch) {
        return Err(format!("分支名不合法：{branch}"));
    }
    let repo = open(path)?;
    if repo.find_branch(branch, BranchType::Local).is_ok() {
        return git_cli(path, &["switch", branch]);
    }
    if repo.find_branch(branch, BranchType::Remote).is_ok() {
        let short = branch.split_once('/').map(|(_, rest)| rest).unwrap_or(branch);
        if !valid_branch_name(short) {
            return Err(format!("分支名不合法：{short}"));
        }
        if repo.find_branch(short, BranchType::Local).is_ok() {
            return git_cli(path, &["switch", short]);
        }
        return git_cli(path, &["switch", "-c", short, "--track", branch]);
    }
    Err(format!("分支不存在：{branch}"))
}

/// 新建分支并切换过去（git switch -c）
pub fn git_create_branch(path: &str, name: &str) -> Result<String, String> {
    if !valid_branch_name(name) {
        return Err(format!("分支名不合法：{name}"));
    }
    git_cli(path, &["switch", "-c", name])
}

/// 删除分支（git branch -d，未合并时安全失败）
pub fn git_delete_branch(path: &str, name: &str) -> Result<String, String> {
    if !valid_branch_name(name) {
        return Err(format!("分支名不合法：{name}"));
    }
    git_cli(path, &["branch", "-d", name])
}

/// 撤销最近一次提交（soft reset，更改保留在暂存区）
pub fn git_undo_commit(path: &str) -> Result<String, String> {
    git_cli(path, &["reset", "--soft", "HEAD~1"])
}

pub fn git_fetch(path: &str) -> Result<String, String> {
    git_cli_timeout(path, &["fetch", "--all", "--prune"], NETWORK_TIMEOUT)
}

/// 克隆仓库：git clone <url> <dest>（dest 为父目录，子目录按仓库名自动创建）。
/// 返回克隆出的仓库目录绝对路径（前端据此 add_project）。
pub fn git_clone(url: &str, dest: &str) -> Result<String, String> {
    if !valid_remote_url(url) {
        return Err(format!("远程地址不合法：{url}"));
    }
    let dest_path = Path::new(dest);
    if !dest_path.is_dir() {
        return Err(format!("目标目录不存在：{dest}"));
    }
    // 由地址推断默认目录名（git clone 行为一致）：最后一段去掉 .git
    let name = url
        .trim_end_matches('/')
        .rsplit(['/', ':'])
        .next()
        .unwrap_or("repo")
        .trim_end_matches(".git");
    if name.is_empty() || name.starts_with('.') {
        return Err(format!("无法从地址推断仓库名：{url}"));
    }
    let target = dest_path.join(name);
    if target.exists() {
        return Err(format!("目标目录已存在：{}", target.display()));
    }
    // 克隆可能很大：push/pull 的 120s 偏紧，clone 单独放宽到 10 分钟
    git_cli_timeout(dest, &["clone", url], Duration::from_secs(600))?;
    Ok(target.to_string_lossy().into_owned())
}

// =====================================================================
// 远程仓库管理（列表用 git2 读，增删改用 git CLI）
// =====================================================================

#[derive(Serialize, Clone, Debug)]
pub struct GitRemote {
    pub name: String,
    pub url: String,
    pub push_url: String,
}

/// 列出仓库配置的全部远程及其 fetch/push 地址
pub fn git_remotes(path: &str) -> Result<Vec<GitRemote>, String> {
    let repo = open(path)?;
    let names = repo.remotes().map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for name in names.iter().flatten() {
        let Ok(remote) = repo.find_remote(name) else {
            continue;
        };
        let url = remote.url().unwrap_or("").to_string();
        let push_url = remote.pushurl().unwrap_or(&url).to_string();
        out.push(GitRemote {
            name: name.to_string(),
            url,
            push_url,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub fn git_add_remote(path: &str, name: &str, url: &str) -> Result<String, String> {
    if !valid_remote_name(name) {
        return Err(format!("远程名不合法：{name}"));
    }
    if !valid_remote_url(url) {
        return Err(format!("远程地址不合法：{url}"));
    }
    git_cli(path, &["remote", "add", name, url])
}

pub fn git_remove_remote(path: &str, name: &str) -> Result<String, String> {
    if !valid_remote_name(name) {
        return Err(format!("远程名不合法：{name}"));
    }
    git_cli(path, &["remote", "remove", name])
}

pub fn git_set_remote_url(path: &str, name: &str, url: &str) -> Result<String, String> {
    if !valid_remote_name(name) {
        return Err(format!("远程名不合法：{name}"));
    }
    if !valid_remote_url(url) {
        return Err(format!("远程地址不合法：{url}"));
    }
    git_cli(path, &["remote", "set-url", name, url])
}

/// 推送当前分支并设置上游（"发布分支"引导确认后调用）
pub fn git_push_upstream(path: &str) -> Result<String, String> {
    let repo = open(path)?;
    let branch = repo
        .head()
        .ok()
        .and_then(|h| h.shorthand().map(|s| s.to_string()))
        .ok_or_else(|| "HEAD 未指向分支，无法推送".to_string())?;
    let remote =
        push_target_remote(&repo, &branch).ok_or_else(|| "仓库未配置远程，无法推送".to_string())?;
    git_cli_timeout(path, &["push", "-u", &remote, "HEAD"], NETWORK_TIMEOUT)
}

/// 重命名分支（git branch -m old new）
pub fn git_rename_branch(path: &str, old: &str, new: &str) -> Result<String, String> {
    if !valid_branch_name(old) || !valid_branch_name(new) {
        return Err(format!("分支名不合法：{old} → {new}"));
    }
    git_cli(path, &["branch", "-m", old, new])
}

/// Merge/Rebase 的共同前置检查：目标是另一条存在的本地分支，且工作区干净。
fn ensure_integrate_ready(path: &str, branch: &str) -> Result<(), String> {
    if !valid_branch_name(branch) {
        return Err(format!("分支名不合法：{branch}"));
    }
    let repo = open(path)?;
    let current = repo.head().ok().and_then(|h| h.shorthand().map(|s| s.to_string()))
        .ok_or_else(|| "HEAD 未指向分支，无法操作".to_string())?;
    if current == branch {
        return Err(format!("不能操作分支自身：{branch}"));
    }
    if repo.find_branch(branch, BranchType::Local).is_err() {
        return Err(format!("本地分支不存在：{branch}"));
    }
    // 只需要「有没有脏文件」，不递归未跟踪目录也不用回写 stat 缓存
    let mut opts = git2::StatusOptions::new();
    opts.include_untracked(true);
    let dirty = repo.statuses(Some(&mut opts)).map_err(|e| e.to_string())?.iter().count();
    if dirty > 0 {
        return Err(format!("工作区有 {dirty} 处未提交变更，请先提交或还原后再操作"));
    }
    Ok(())
}

/// 将目标分支 merge 到当前分支；冲突状态保留在工作区。
pub fn git_merge(path: &str, branch: &str) -> Result<String, String> {
    ensure_integrate_ready(path, branch)?;
    git_cli(path, &["merge", "--no-edit", branch])
}

/// 将当前分支 rebase 到目标分支之上；冲突时保留 rebase 状态。
pub fn git_rebase(path: &str, branch: &str) -> Result<String, String> {
    ensure_integrate_ready(path, branch)?;
    git_cli(path, &["rebase", branch])
}

/// merge 冲突收尾：解决冲突并暂存（git add）之后，continue 完成合并提交。
/// `-c core.editor=true`：GUI 里没有终端，git commit 若拉起编辑器会卡到 60s 超时。
pub fn git_merge_continue(path: &str) -> Result<String, String> {
    git_cli(path, &["-c", "core.editor=true", "merge", "--continue"])
}

pub fn git_merge_abort(path: &str) -> Result<String, String> {
    git_cli(path, &["merge", "--abort"])
}

/// rebase 冲突收尾：每解决一个提交的冲突并暂存后 continue；同样禁止拉起编辑器。
pub fn git_rebase_continue(path: &str) -> Result<String, String> {
    git_cli(path, &["-c", "core.editor=true", "rebase", "--continue"])
}

pub fn git_rebase_abort(path: &str) -> Result<String, String> {
    git_cli(path, &["rebase", "--abort"])
}

#[derive(Serialize, Clone, Debug)]
pub struct GitStashEntry {
    pub index: usize,
    pub oid: String,
    pub message: String,
}

/// 把工作区改动存进 stash；message 为空时不传 -m（用 git 默认的 WIP 信息）。
pub fn git_stash_push(path: &str, message: &str, include_untracked: bool) -> Result<String, String> {
    let mut args: Vec<&str> = vec!["stash", "push"];
    if include_untracked {
        args.push("--include-untracked");
    }
    if !message.trim().is_empty() {
        args.push("-m");
        args.push(message.trim());
    }
    git_cli(path, &args)
}

/// 读 stash 列表。输出用 %x1f 分隔，避免 stash 信息里的空格/冒号干扰解析。
pub fn git_stash_list(path: &str) -> Result<Vec<GitStashEntry>, String> {
    let out = git_cli(path, &["stash", "list", "--format=%gd%x1f%H%x1f%gs"])?;
    let mut list = Vec::new();
    for (i, line) in out.lines().enumerate() {
        let mut parts = line.split('\u{1f}');
        let selector = parts.next().unwrap_or("");
        let oid = parts.next().unwrap_or("").to_string();
        let message = parts.next().unwrap_or("").to_string();
        let index = selector
            .trim_start_matches("stash@{")
            .trim_end_matches('}')
            .parse::<usize>()
            .unwrap_or(i);
        list.push(GitStashEntry { index, oid, message });
    }
    Ok(list)
}

fn stash_ref(index: usize) -> String {
    format!("stash@{{{index}}}")
}

pub fn git_stash_apply(path: &str, index: usize) -> Result<String, String> {
    let r = stash_ref(index);
    git_cli(path, &["stash", "apply", &r])
}

pub fn git_stash_pop(path: &str, index: usize) -> Result<String, String> {
    let r = stash_ref(index);
    git_cli(path, &["stash", "pop", &r])
}

pub fn git_stash_drop(path: &str, index: usize) -> Result<String, String> {
    let r = stash_ref(index);
    git_cli(path, &["stash", "drop", &r])
}

/// AI 提交信息素材：(完整变更文件清单, 暂存 diff)。
/// 文件清单走 --name-status 且不截断——diff 超长被裁时模型仍能知道全部改动范围
pub fn git_commit_material(path: &str) -> Result<(String, String), String> {
    let files = git_cli(path, &["diff", "--cached", "--name-status"])?;
    let diff = git_cli(path, &["diff", "--cached", "--no-ext-diff"])?;
    let diff = if diff.chars().count() > 24000 {
        format!(
            "{}\n\n…（diff 过长已截断，请结合上方文件清单理解整体变更）",
            diff.chars().take(24000).collect::<String>()
        )
    } else {
        diff
    };
    Ok((files, diff))
}

/// 放弃工作区修改：已跟踪文件走 git restore，未跟踪文件走 git clean -f。
/// `git restore -- <未跟踪文件>` 会报 pathspec 不匹配导致整批失败，必须分开处理。
/// 冲突文件在 index 里只有 stage 1/2/3 条目（查 stage 0 会漏），且 git restore
/// 对未合并路径报错，单独走 git checkout --。
pub fn git_discard(path: &str, files: &[String]) -> Result<String, String> {
    if files.is_empty() {
        return Err("未选择任何文件".to_string());
    }
    let repo = open(path)?;
    let index = repo.index().map_err(|e| e.to_string())?;
    let mut tracked = Vec::new();
    let mut conflicted = Vec::new();
    let mut untracked = Vec::new();
    for f in files {
        let p = Path::new(f);
        if index.get_path(p, 0).is_some() {
            tracked.push(f.clone());
        } else if (1..=3).any(|s| index.get_path(p, s).is_some()) {
            conflicted.push(f.clone());
        } else {
            untracked.push(f.clone());
        }
    }

    let mut out = String::new();
    let run = |args_prefix: &[&str], list: &[String], out: &mut String| -> Result<(), String> {
        if list.is_empty() {
            return Ok(());
        }
        let mut args = args_prefix.to_vec();
        args.extend(list.iter().map(|s| s.as_str()));
        let r = git_cli(path, &args)?;
        if !r.is_empty() {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str(&r);
        }
        Ok(())
    };
    run(&["--literal-pathspecs", "restore", "--"], &tracked, &mut out)?;
    run(&["--literal-pathspecs", "checkout", "--"], &conflicted, &mut out)?;
    run(&["--literal-pathspecs", "clean", "-f", "-d", "--"], &untracked, &mut out)?;
    Ok(out)
}

// =====================================================================
// Tauri 命令包装（全部 spawn_blocking，避免阻塞 UI）
// =====================================================================

#[tauri::command]
pub async fn git_status_cmd(path: String, force: Option<bool>) -> Result<GitStatus, String> {
    tauri::async_runtime::spawn_blocking(move || git_status(&path, force.unwrap_or(true)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_file_at_head_cmd(path: String, file: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(file_at_head(&path, &file)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_log_cmd(path: String, limit: Option<usize>) -> Result<Vec<GitLogEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || git_log(&path, limit.unwrap_or(30)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_commit_stats_cmd(path: String, id: String) -> Result<GitCommitStat, String> {
    tauri::async_runtime::spawn_blocking(move || commit_stats(&path, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_commit_files_cmd(
    path: String,
    id: String,
) -> Result<Vec<GitCommitFile>, String> {
    tauri::async_runtime::spawn_blocking(move || commit_files(&path, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_file_at_rev_cmd(
    path: String,
    file: String,
    rev: String,
) -> Result<GitRevFile, String> {
    tauri::async_runtime::spawn_blocking(move || file_at_rev(&path, &file, &rev))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_branches_cmd(path: String) -> Result<Vec<BranchInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || git_branches(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_stage_cmd(path: String, files: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_stage(&path, &files))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_unstage_cmd(path: String, files: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_unstage(&path, &files))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_commit_cmd(path: String, message: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_commit(&path, &message))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_set_identity_cmd(path: String, name: String, email: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_set_identity(&path, &name, &email))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_store_credential_cmd(path: String, username: String, password: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_store_credential(&path, &username, &password))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_push_cmd(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_push(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_pull_cmd(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_pull(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_switch_branch_cmd(path: String, name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_switch(&path, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_create_branch_cmd(path: String, name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_create_branch(&path, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_delete_branch_cmd(path: String, name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_delete_branch(&path, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_undo_commit_cmd(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_undo_commit(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_fetch_cmd(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_fetch(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_clone_cmd(
    state: tauri::State<'_, crate::logger::LoggerState>,
    url: String,
    dest: String,
) -> Result<String, String> {
    crate::logger::log(&state, "info", "git", &format!("克隆开始：{url} → {dest}"));
    let result = tauri::async_runtime::spawn_blocking(move || git_clone(&url, &dest))
        .await
        .map_err(|e| e.to_string())?;
    match &result {
        Ok(path) => crate::logger::log(&state, "info", "git", &format!("克隆成功：{path}")),
        Err(e) => crate::logger::log(&state, "error", "git", &format!("克隆失败：{e}")),
    }
    result
}

#[tauri::command]
pub async fn git_discard_cmd(path: String, files: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_discard(&path, &files))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_remotes_cmd(path: String) -> Result<Vec<GitRemote>, String> {
    tauri::async_runtime::spawn_blocking(move || git_remotes(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_add_remote_cmd(path: String, name: String, url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_add_remote(&path, &name, &url))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_remove_remote_cmd(path: String, name: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_remove_remote(&path, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_set_remote_url_cmd(path: String, name: String, url: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_set_remote_url(&path, &name, &url))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_push_upstream_cmd(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_push_upstream(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_rename_branch_cmd(path: String, old: String, new: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_rename_branch(&path, &old, &new))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_merge_cmd(path: String, branch: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_merge(&path, &branch))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_rebase_cmd(path: String, branch: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_rebase(&path, &branch))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn git_merge_continue_cmd(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_merge_continue(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_merge_abort_cmd(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_merge_abort(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_rebase_continue_cmd(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_rebase_continue(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_rebase_abort_cmd(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_rebase_abort(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_stash_push_cmd(path: String, message: String, include_untracked: bool) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_stash_push(&path, &message, include_untracked))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_stash_list_cmd(path: String) -> Result<Vec<GitStashEntry>, String> {
    tauri::async_runtime::spawn_blocking(move || git_stash_list(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_stash_apply_cmd(path: String, index: usize) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_stash_apply(&path, index))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_stash_pop_cmd(path: String, index: usize) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_stash_pop(&path, index))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_stash_drop_cmd(path: String, index: usize) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || git_stash_drop(&path, index))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    static TEST_SEQ: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

    fn temp_repo() -> (String, git2::Repository) {
        let seq = TEST_SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!("ark-git-test-{}-{seq}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let repo = Repository::init(&dir).unwrap();
        let mut cfg = repo.config().unwrap();
        cfg.set_str("user.name", "ark-test").unwrap();
        cfg.set_str("user.email", "ark@test.local").unwrap();
        drop(cfg);
        (dir.to_str().unwrap().to_string(), repo)
    }

    fn commit_file(repo: &Repository, name: &str, content: &str, message: &str) {
        let p = repo.workdir().unwrap();
        std::fs::write(p.join(name), content).unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new(name)).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let sig = git2::Signature::now("t", "t@t").unwrap();
        let parents = repo.head().ok().and_then(|h| h.peel_to_commit().ok());
        let refs = parents.iter().collect::<Vec<_>>();
        repo.commit(Some("HEAD"), &sig, &sig, message, &tree, &refs).unwrap();
    }

    /// gutter 标记（普通编辑器左侧改动条）的回归测试：
    /// 传入的是**文件绝对路径**，仓库要由文件自己 discover——多仓库项目里
    /// 按项目根 discover 会拿到外层仓库，标记会整片错位。
    #[test]
    fn gutter_marks_use_files_own_repo() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "a.txt", "one\ntwo\nthree\n", "init");
        let root = Path::new(&dir);
        // 嵌套仓库：外层仓库不跟踪它的内容
        let inner = root.join("nested");
        Repository::init(&inner).unwrap();
        commit_file(&Repository::open(&inner).unwrap(), "b.txt", "x\ny\n", "inner init");

        // 1) 改一行 → modified（第 2 行）
        std::fs::write(root.join("a.txt"), "one\nTWO\nthree\n").unwrap();
        let marks = diff_file_gutter(root.join("a.txt").to_str().unwrap()).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].start, marks[0].end, marks[0].kind.as_str()), (2, 2, "modified"));

        // 2) 追加两行 → added（第 4-5 行）
        std::fs::write(root.join("a.txt"), "one\nTWO\nthree\nfour\nfive\n").unwrap();
        let marks = diff_file_gutter(root.join("a.txt").to_str().unwrap()).unwrap();
        assert!(marks.iter().any(|m| m.kind == "added" && m.start == 4 && m.end == 5));

        // 3) 删除整文件 → deleted 锚定在删除点，不 panic
        std::fs::remove_file(root.join("a.txt")).unwrap();
        let marks = diff_file_gutter(root.join("a.txt").to_str().unwrap()).unwrap();
        assert!(marks.iter().all(|m| m.kind == "deleted" && m.start >= 1));

        // 4) 嵌套仓库里的文件：必须按内层仓库算（外层根本没跟踪它 → 整个文件 added）
        std::fs::write(inner.join("b.txt"), "x\ny\nz\n").unwrap();
        let marks = diff_file_gutter(inner.join("b.txt").to_str().unwrap()).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!((marks[0].start, marks[0].end), (3, 3));

        // 5) 不在任何仓库里的文件：报错而不是静默返回空（前端 catch 后不画标记）
        let outside = std::env::temp_dir().join(format!("ark-gutter-outside-{}.txt", std::process::id()));
        std::fs::write(&outside, "x").unwrap();
        assert!(diff_file_gutter(outside.to_str().unwrap()).is_err());
        let _ = std::fs::remove_file(&outside);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_merge_and_rebase_branches() {        let (dir, repo) = temp_repo();
        commit_file(&repo, "base.txt", "base", "base");
        let main = repo.head().unwrap().shorthand().unwrap().to_string();
        repo.branch("merge-me", &repo.head().unwrap().peel_to_commit().unwrap(), false).unwrap();
        repo.branch("rebase-me", &repo.head().unwrap().peel_to_commit().unwrap(), false).unwrap();

        git_cli(&dir, &["switch", "merge-me"]).unwrap();
        commit_file(&Repository::open(&dir).unwrap(), "merged.txt", "ok", "merge work");
        git_cli(&dir, &["switch", &main]).unwrap();
        git_merge(&dir, "merge-me").unwrap();
        assert!(repo.workdir().unwrap().join("merged.txt").exists());

        git_cli(&dir, &["switch", "rebase-me"]).unwrap();
        commit_file(&Repository::open(&dir).unwrap(), "rebased.txt", "ok", "rebase work");
        git_rebase(&dir, &main).unwrap();
        assert!(repo.workdir().unwrap().join("merged.txt").exists());
        assert!(repo.workdir().unwrap().join("rebased.txt").exists());

        std::fs::write(repo.workdir().unwrap().join("dirty.txt"), "dirty").unwrap();
        assert!(git_rebase(&dir, &main).unwrap_err().contains("未提交变更"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_read_ops_roundtrip() {
        let (dir, repo) = temp_repo();
        // 初始提交
        std::fs::write(repo.workdir().unwrap().join("a.txt"), "hello").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("a.txt")).unwrap();
        index.write().unwrap();
        let tree_id = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        let sig = git2::Signature::now("t", "t@t").unwrap();
        repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap();

        let st = git_status(&dir, true).unwrap();
        assert!(st.is_git);
        assert!(st.files.is_empty(), "初始提交后应无变更");
        let log = git_log(&dir, 5).unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].message, "init");
        assert_eq!(log[0].id.len(), 40);
        assert!(log[0].parents.is_empty());
        // 统计不再随列表返回（列表页不算 diff），单独查
        let stats = commit_stats(&dir, &log[0].id).unwrap();
        assert_eq!(stats.changed_files, 1);
        assert_eq!(stats.additions, 1);
        assert!(log[0].refs.iter().any(|label| label.kind == "head"));
        let branches = git_branches(&dir).unwrap();
        assert_eq!(branches.len(), 1);
        assert!(branches[0].current);
        let head = file_at_head(&dir, "a.txt");
        assert_eq!(head.as_deref(), Some("hello"));
        assert!(file_at_head(&dir, "nope.txt").is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn commit_files_and_file_at_rev() {
        let (dir, repo) = temp_repo();
        let p = repo.workdir().unwrap();
        std::fs::write(p.join("a.txt"), "v1").unwrap();
        std::fs::write(p.join("del.txt"), "gone").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("a.txt")).unwrap();
        index.add_path(Path::new("del.txt")).unwrap();
        index.write().unwrap();
        let sig = git2::Signature::now("t", "t@t").unwrap();
        let tree_id = index.write_tree().unwrap();
        let tree = repo.find_tree(tree_id).unwrap();
        let init = repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[]).unwrap();

        // 第二次提交：改 a.txt、删 del.txt、新增 b.txt
        std::fs::write(p.join("a.txt"), "v2").unwrap();
        std::fs::remove_file(p.join("del.txt")).unwrap();
        std::fs::write(p.join("b.txt"), "new").unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new("a.txt")).unwrap();
        index.remove_path(Path::new("del.txt")).unwrap();
        index.add_path(Path::new("b.txt")).unwrap();
        index.write().unwrap();
        let tree_id2 = index.write_tree().unwrap();
        let tree2 = repo.find_tree(tree_id2).unwrap();
        let parent = repo.find_commit(init).unwrap();
        let second = repo
            .commit(Some("HEAD"), &sig, &sig, "second", &tree2, &[&parent])
            .unwrap();

        // 根提交：全部为新增
        let root_files = commit_files(&dir, &init.to_string()).unwrap();
        assert!(root_files.iter().any(|f| f.path == "a.txt" && f.status == "A"));
        // 第二次提交：M/D 齐全（b.txt 为 A）
        let files = commit_files(&dir, "HEAD").unwrap();
        assert!(files.iter().any(|f| f.path == "a.txt" && f.status == "M"));
        assert!(files.iter().any(|f| f.path == "del.txt" && f.status == "D"));
        assert!(files.iter().any(|f| f.path == "b.txt" && f.status == "A"));
        assert_eq!(files.len(), 3);

        // 版本内容：HEAD 与 "短哈希^" 父提交语法
        let short = second.to_string().chars().take(7).collect::<String>();
        assert_eq!(file_at_rev(&dir, "a.txt", "HEAD").unwrap().text.as_deref(), Some("v2"));
        assert_eq!(file_at_rev(&dir, "a.txt", &format!("{short}^")).unwrap().text.as_deref(), Some("v1"));
        // 删除的文件在 HEAD 缺失、在父提交存在
        assert_eq!(file_at_rev(&dir, "del.txt", "HEAD").unwrap().kind, "missing");
        assert_eq!(file_at_rev(&dir, "del.txt", &format!("{short}^")).unwrap().text.as_deref(), Some("gone"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_cli_write_ops_roundtrip() {
        let (dir, repo) = temp_repo();
        let p = repo.workdir().unwrap();
        std::fs::write(p.join("a.txt"), "v1").unwrap();

        // 暂存 → 提交 → 干净
        git_stage(&dir, &["a.txt".to_string()]).unwrap();
        let st = git_status(&dir, true).unwrap();
        assert!(st.files.iter().any(|f| f.path == "a.txt" && f.staged));
        git_commit(&dir, "cli commit").unwrap();
        assert!(git_status(&dir, true).unwrap().files.is_empty());

        // 修改 → 未暂存；unstage 对未暂存文件无影响
        std::fs::write(p.join("a.txt"), "v2").unwrap();
        let st = git_status(&dir, true).unwrap();
        assert!(st.files.iter().any(|f| f.path == "a.txt" && f.worktree));

        // 新增未暂存 → unstage（reset HEAD --）不改变
        std::fs::write(p.join("b.txt"), "x").unwrap();
        git_unstage(&dir, &["a.txt".to_string(), "b.txt".to_string()]).unwrap();
        let st = git_status(&dir, true).unwrap();
        assert!(st.files.len() >= 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_remote_ops_roundtrip() {
        let (dir, repo) = temp_repo();
        let p = repo.workdir().unwrap();
        std::fs::write(p.join("a.txt"), "v1").unwrap();
        git_stage(&dir, &["a.txt".to_string()]).unwrap();
        git_commit(&dir, "init").unwrap();

        assert!(git_remotes(&dir).unwrap().is_empty());
        git_add_remote(&dir, "origin", "https://example.com/repo.git").unwrap();
        let remotes = git_remotes(&dir).unwrap();
        assert_eq!(remotes.len(), 1);
        assert_eq!(remotes[0].name, "origin");
        assert_eq!(remotes[0].url, "https://example.com/repo.git");
        assert_eq!(remotes[0].push_url, remotes[0].url);

        git_set_remote_url(&dir, "origin", "https://example.com/other.git").unwrap();
        let remotes = git_remotes(&dir).unwrap();
        assert_eq!(remotes[0].url, "https://example.com/other.git");

        git_remove_remote(&dir, "origin").unwrap();
        assert!(git_remotes(&dir).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 推送 -u 到本地 bare 仓库：应建立 origin/<branch> 跟踪引用并设置上游
    #[test]
    fn git_push_upstream_sets_tracking() {
        let (dir, repo) = temp_repo();
        let p = repo.workdir().unwrap();
        std::fs::write(p.join("a.txt"), "v1").unwrap();
        git_stage(&dir, &["a.txt".to_string()]).unwrap();
        git_commit(&dir, "init").unwrap();
        let branch = git_branches(&dir).unwrap().into_iter().next().unwrap().name;

        let bare = std::env::temp_dir().join(format!(
            "ark-git-bare-{}-{}",
            std::process::id(),
            TEST_SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&bare);
        let out = Command::new("git")
            .arg("init")
            .arg("--bare")
            .arg(&bare)
            .output()
            .expect("git init --bare 失败");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));

        git_add_remote(&dir, "origin", bare.to_str().unwrap()).unwrap();
        git_push_upstream(&dir).unwrap();

        // 跟踪引用与上游配置都应建立
        let repo = Repository::discover(&dir).unwrap();
        assert!(repo
            .find_reference(&format!("refs/remotes/origin/{branch}"))
            .is_ok());
        let up = repo.find_branch(&branch, BranchType::Local).unwrap().upstream();
        assert!(up.is_ok(), "push -u 应设置上游分支");

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&bare);
    }

    /// 无上游时普通推送应给出引导错误（前端据此弹"发布分支"确认框，而不是自动设置默认值）
    #[test]
    fn git_push_without_upstream_gives_guidance_error() {
        let (dir, repo) = temp_repo();
        let p = repo.workdir().unwrap();
        std::fs::write(p.join("a.txt"), "v1").unwrap();
        git_stage(&dir, &["a.txt".to_string()]).unwrap();
        git_commit(&dir, "init").unwrap();

        let bare = std::env::temp_dir().join(format!(
            "ark-git-bare-{}-{}",
            std::process::id(),
            TEST_SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
        let _ = std::fs::remove_dir_all(&bare);
        let out = Command::new("git")
            .arg("init")
            .arg("--bare")
            .arg(&bare)
            .output()
            .expect("git init --bare 失败");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));

        git_add_remote(&dir, "origin", bare.to_str().unwrap()).unwrap();
        // 普通推送（无上游）不应静默设置上游，而是给出引导错误
        let err = git_push(&dir).unwrap_err();
        assert!(err.contains("没有上游"), "应提示没有上游，实际：{err}");
        assert!(err.contains("发布"), "应引导发布分支，实际：{err}");

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&bare);
    }

    /// 无上游且未配置远程：应给出可读错误而非 git 的原始 fatal
    #[test]
    fn git_push_without_remote_gives_friendly_error() {
        let (dir, repo) = temp_repo();
        let p = repo.workdir().unwrap();
        std::fs::write(p.join("a.txt"), "v1").unwrap();
        git_stage(&dir, &["a.txt".to_string()]).unwrap();
        git_commit(&dir, "init").unwrap();

        let err = git_push(&dir).unwrap_err();
        assert!(err.contains("未配置远程"), "应给出可读错误，实际：{err}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 克隆到本地父目录：子目录按仓库名创建，返回实际克隆路径，且克隆的是完整仓库
    #[test]
    fn git_clone_roundtrip() {
        // 远端：本地 bare 仓库
        let seq = TEST_SEQ.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let bare = std::env::temp_dir().join(format!("ark-git-clone-bare-{}-{seq}", std::process::id()));
        let _ = std::fs::remove_dir_all(&bare);
        let out = Command::new("git")
            .arg("init")
            .arg("--bare")
            .arg(&bare)
            .output()
            .expect("git init --bare 失败");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        // 新版 git 的 init --bare 默认 HEAD 指向 main，而测试源仓库（libgit2 初始化）默认分支是
        // master；把 bare HEAD 指回 master，clone 时才能正确检出文件
        let out = Command::new("git")
            .arg("--git-dir")
            .arg(&bare)
            .arg("symbolic-ref")
            .arg("HEAD")
            .arg("refs/heads/master")
            .output()
            .expect("设置 bare HEAD 失败");
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        // 往 bare 仓库推入一个提交（否则 clone 空仓库无 HEAD）
        {
            let (src, repo) = temp_repo();
            let p = repo.workdir().unwrap();
            std::fs::write(p.join("a.txt"), "hello").unwrap();
            git_stage(&src, &["a.txt".to_string()]).unwrap();
            git_commit(&src, "init").unwrap();
            git_add_remote(&src, "origin", bare.to_str().unwrap()).unwrap();
            git_push_upstream(&src).unwrap();
            let _ = std::fs::remove_dir_all(&src);
        }

        let dest = std::env::temp_dir().join(format!("ark-git-clone-dest-{}-{seq}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dest);
        std::fs::create_dir_all(&dest).unwrap();

        let cloned = git_clone(bare.to_str().unwrap(), dest.to_str().unwrap()).unwrap();
        assert!(Path::new(&cloned).is_dir(), "克隆路径应为目录：{cloned}");
        let name = Path::new(&cloned).file_name().unwrap().to_string_lossy();
        assert_eq!(
            name.as_ref(),
            bare.file_name().unwrap().to_string_lossy().as_ref(),
            "子目录应取远端名"
        );

        // 克隆出的应是可读的 git 仓库，且文件完整
        let st = git_status(&cloned, true).unwrap();
        assert!(st.is_git);
        assert!(st.files.is_empty(), "刚克隆的仓库应干净");
        assert_eq!(file_at_head(&cloned, "a.txt").as_deref(), Some("hello"));

        // 目标已存在时应拒绝，避免静默覆盖
        let err = git_clone(bare.to_str().unwrap(), dest.to_str().unwrap()).unwrap_err();
        assert!(err.contains("已存在"), "应提示目录已存在，实际：{err}");

        let _ = std::fs::remove_dir_all(&bare);
        let _ = std::fs::remove_dir_all(&dest);
    }

    #[test]
    fn git_rename_branch_roundtrip() {
        let (dir, repo) = temp_repo();
        let p = repo.workdir().unwrap();
        std::fs::write(p.join("a.txt"), "v1").unwrap();
        git_stage(&dir, &["a.txt".to_string()]).unwrap();
        git_commit(&dir, "init").unwrap();
        let old = git_branches(&dir).unwrap().into_iter().next().unwrap().name;

        git_rename_branch(&dir, &old, "feature/x").unwrap();
        let names: Vec<String> = git_branches(&dir).unwrap().into_iter().map(|b| b.name).collect();
        assert_eq!(names, vec!["feature/x".to_string()]);
        assert!(git_branches(&dir).unwrap()[0].current);

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 分支/远程名进 argv 前的注入防护：- 开头会被 git 解析为选项
    #[test]
    fn name_validation_blocks_option_injection() {
        // - 开头：选项注入载体（git branch -- -foo 可创建这种分支）
        assert!(!valid_branch_name("-oProxyCommand=x"));
        assert!(!valid_branch_name("--force"));
        assert!(!valid_branch_name("-"));
        // 空与违反 refname 规则
        assert!(!valid_branch_name(""));
        assert!(!valid_branch_name("a..b"));
        assert!(!valid_branch_name("a b"));
        assert!(!valid_branch_name("feature.lock"));
        assert!(!valid_branch_name("a\\b"));
        // 合法名（含层级、中划线、点号）
        assert!(valid_branch_name("main"));
        assert!(valid_branch_name("feature/x"));
        assert!(valid_branch_name("fix-123"));
        assert!(valid_branch_name("release/v1.2"));

        // 远程名：选项注入与 config 歧义形态
        assert!(!valid_remote_name("-x"));
        assert!(!valid_remote_name(""));
        assert!(!valid_remote_name(".hidden"));
        assert!(!valid_remote_name("a b"));
        assert!(!valid_remote_name("a\\b"));
        assert!(valid_remote_name("origin"));
        assert!(valid_remote_name("upstream-2"));

        // 远程地址：- 开头（选项注入）与控制字符（credential stdin 协议伪造）
        assert!(!valid_remote_url("--upload-pack=evil"));
        assert!(!valid_remote_url("https://a\nhost=evil\n"));
        assert!(!valid_remote_url(""));
        assert!(valid_remote_url("https://github.com/u/r.git"));
        assert!(valid_remote_url("git@github.com:u/r.git"));
        assert!(valid_remote_url("/tmp/local-bare.git"));
    }

    /// 恶意分支名必须被函数入口拦截，而不是拼进 git argv
    #[test]
    fn branch_ops_reject_dangerous_names() {
        let (dir, _repo) = temp_repo();
        for evil in ["--force", "-oProxyCommand=x", "a..b", "a b"] {
            let err = git_create_branch(&dir, evil).unwrap_err();
            assert!(err.contains("分支名不合法"), "{evil} 应被拦截：{err}");
            let err = git_delete_branch(&dir, evil).unwrap_err();
            assert!(err.contains("分支名不合法"), "{evil} 应被拦截：{err}");
            let err = git_rename_branch(&dir, "main", evil).unwrap_err();
            assert!(err.contains("分支名不合法"), "{evil} 应被拦截：{err}");
            let err = git_switch(&dir, evil).unwrap_err();
            assert!(err.contains("分支名不合法"), "{evil} 应被拦截：{err}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 恶意远程名/地址必须被函数入口拦截
    #[test]
    fn remote_ops_reject_dangerous_names() {
        let (dir, _repo) = temp_repo();
        // 远程名选项注入
        let err = git_add_remote(&dir, "--mirror", "https://e.com/x.git").unwrap_err();
        assert!(err.contains("远程名不合法"), "应拦截：{err}");
        // 地址选项注入
        let err = git_add_remote(&dir, "origin", "--upload-pack=evil").unwrap_err();
        assert!(err.contains("远程地址不合法"), "应拦截：{err}");
        // 地址含换行（credential stdin 协议伪造）
        let err = git_add_remote(&dir, "origin", "https://a\nhost=evil\n").unwrap_err();
        assert!(err.contains("远程地址不合法"), "应拦截：{err}");
        // set-url / remove 同样拦截
        let err = git_set_remote_url(&dir, "origin", "-x").unwrap_err();
        assert!(err.contains("远程地址不合法"), "应拦截：{err}");
        let err = git_remove_remote(&dir, "-x").unwrap_err();
        assert!(err.contains("远程名不合法"), "应拦截：{err}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_http_remote_variants() {
        assert_eq!(
            parse_http_remote("https://github.com/user/repo.git"),
            Some(("https".to_string(), "github.com".to_string()))
        );
        assert_eq!(
            parse_http_remote("http://git.example.com:8080/a/b"),
            Some(("http".to_string(), "git.example.com:8080".to_string()))
        );
        // 内嵌 auth 信息：host 取 @ 之后
        assert_eq!(
            parse_http_remote("https://user:token@github.com/a/b"),
            Some(("https".to_string(), "github.com".to_string()))
        );
        // SSH / scp 风格地址不适用
        assert_eq!(parse_http_remote("git@github.com:user/repo.git"), None);
        assert_eq!(parse_http_remote("ssh://git@github.com/user/repo.git"), None);
        assert_eq!(parse_http_remote(""), None);
    }

    #[test]
    fn discover_finds_nested_repos() {
        let (dir, _repo) = temp_repo();
        let root = Path::new(&dir);
        git_cli(&dir, &["init", "repoA"]).unwrap();
        git_cli(&dir, &["init", "repoB"]).unwrap();
        std::fs::create_dir_all(root.join("plain/deep/nested")).unwrap();
        let repos = discover_repos(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(repos.len(), 3);
        assert_eq!(repos[0].root, dir);
        assert_eq!(repos[1].name, "repoA");
        assert_eq!(repos[2].name, "repoB");
    }

    #[test]
    fn discover_rejects_cache_markers_and_broken_repositories() {
        let (dir, _repo) = temp_repo();
        let root = Path::new(&dir);
        std::fs::write(root.join(".gitignore"), ".runtime/\n").unwrap();
        for (subdir, marker) in [
            (".runtime/uv-cache/sdists-v9", ""),
            ("invalid", "not a gitfile"),
            ("missing", "gitdir: ../no-such-repo\n"),
        ] {
            let path = root.join(subdir);
            std::fs::create_dir_all(&path).unwrap();
            std::fs::write(path.join(".git"), marker).unwrap();
        }
        std::fs::create_dir_all(root.join("empty/.git")).unwrap();
        let repos = discover_repos(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(repos.len(), 1, "{repos:?}");
        assert_eq!(repos[0].root, dir);
    }

    #[test]
    fn discover_keeps_linked_worktrees_and_submodules() {
        let (dir, repo) = temp_repo();
        let (source, module) = temp_repo();
        commit_file(&repo, "a.txt", "a", "init");
        commit_file(&module, "b.txt", "b", "init");
        // worktree 常被外层仓库忽略，仍然需要独立的 Git 操作入口。
        std::fs::write(Path::new(&dir).join(".gitignore"), "linked/\n").unwrap();
        git_cli(&dir, &["worktree", "add", "--detach", "linked", "HEAD"]).unwrap();
        git_cli(&dir, &["-c", "protocol.file.allow=always", "submodule", "add", &source, "module"]).unwrap();
        let repos = discover_repos(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&source);
        assert_eq!(repos.len(), 3, "{repos:?}");
        assert_eq!(repos[0].root, dir);
        assert_eq!(repos[1].name, "linked");
        assert_eq!(repos[2].name, "module");
    }

    /// 徽标脏文件数必须走共享快照：`git_info` 每次调用都全仓 status 的话，
    /// watcher 驱动的徽标刷新会把连续保存放大成一串全仓扫描。
    /// 判据是"改了工作区但 TTL 内读数不变"——正是缓存生效的样子。
    #[test]
    fn git_info_reuses_status_cache() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "a.txt", "one\n", "init");

        // 新建一个未跟踪文件 → 脏文件数 1
        std::fs::write(std::path::Path::new(&dir).join("new.txt"), "x").unwrap();
        let first = git_info(&dir);
        assert!(first.is_git);
        assert_eq!(first.dirty_count, 1);

        // 再新建一个：TTL 内仍读到 cached 快照（1），证明走的是缓存而不是重扫
        std::fs::write(std::path::Path::new(&dir).join("another.txt"), "y").unwrap();
        let cached = git_info(&dir);
        assert_eq!(cached.dirty_count, 1, "TTL 内应命中缓存");

        // 强刷后能拿到真实值 2：证明缓存只是延迟，不会永久卡住
        let fresh = status_map_cached(std::path::Path::new(&dir), true);
        assert_eq!(fresh.len(), 2);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn git_panel_tree_and_badge_share_snapshots_in_both_directions() {
        let (dir, repo) = temp_repo();
        let root = Path::new(&dir);
        commit_file(&repo, "a.txt", "one\n", "init");
        assert_eq!(git_info(&dir).dirty_count, 0);
        std::fs::write(root.join("a.txt"), "changed\n").unwrap();
        assert!(git_status(&dir, false).unwrap().files.is_empty());
        let panel = git_status(&dir, true).unwrap();
        assert_eq!(panel.files[0].kind, "modified");

        // 第二个文件只在第一次强刷之后出现。树和徽标不能各自重扫，也不能继续命中空快照。
        std::fs::write(root.join("b.txt"), "new\n").unwrap();
        assert_eq!(git_info(&dir).dirty_count, 1);
        let tree = status_map_cached(root, false);
        assert_eq!(tree.len(), 1);
        assert_eq!(tree["a.txt"], "M");
        assert!(Arc::ptr_eq(&tree, &status_map_cached(repo.workdir().unwrap(), false)));

        git_stage(&dir, &["b.txt".to_string()]).unwrap();
        std::fs::write(root.join("b.txt"), "another change\n").unwrap();
        let fresh = status_map_cached(root, true);
        assert_eq!(fresh["b.txt"], "A");
        std::fs::remove_file(root.join("b.txt")).unwrap();
        let panel = git_status(&dir, false).unwrap();
        assert_eq!(panel.files.len(), 2);
        assert_eq!(panel.files[1].kind, "added");
        assert_eq!(panel.files[1].worktree_kind, Some("modified"));
        assert_eq!(git_info(&dir).dirty_count, 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn status_snapshot_failure_does_not_publish_empty_tree() {
        let (dir, repo) = temp_repo();
        let root = Path::new(&dir);
        std::fs::write(root.join("new.txt"), "new\n").unwrap();
        let original = repo_snapshot(&repo, false).unwrap();
        assert!(status_snapshot(root, true, || Err("read failed".into())).is_err());
        let cached = repo_snapshot(&repo, false).unwrap();
        assert!(Arc::ptr_eq(&original, &cached));
        assert_eq!(cached.changes.len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 非 git 目录不 panic、is_git=false
    #[test]
    fn git_info_non_repo() {
        let dir = std::env::temp_dir().join(format!("ark-nonrepo-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let info = git_info(dir.to_str().unwrap());
        assert!(!info.is_git);
        assert_eq!(info.dirty_count, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn partial_stage_keeps_both_change_kinds() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "keep.txt", "one\n", "init");
        let file = Path::new(&dir).join("new.txt");
        std::fs::write(&file, "first").unwrap();
        git_stage(&dir, &["new.txt".to_string()]).unwrap();
        std::fs::write(&file, "second").unwrap();
        let status = git_status(&dir, true).unwrap();
        assert_eq!(status.files[0].kind, "added");
        assert_eq!(status.files[0].worktree_kind, Some("modified"));
        std::fs::remove_file(file).unwrap();
        let status = git_status(&dir, true).unwrap();
        assert_eq!(status.files[0].kind, "added");
        assert_eq!(status.files[0].worktree_kind, Some("deleted"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 文件名里带 pathspec magic（`: (glob)**`）时，单文件暂存只能碰它自己。
    /// `--` 只结束选项、不关闭 pathspec magic；不设 GIT_LITERAL_PATHSPECS 的
    /// `git add -- ':(glob)**'` 会把全仓改动都暂存进来。
    #[test]
    fn pathspec_magic_in_file_name_is_literal() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "keep.txt", "one\n", "init");
        std::fs::write(std::path::Path::new(&dir).join(":(glob)**"), "magic").unwrap();
        std::fs::write(std::path::Path::new(&dir).join("other.txt"), "other").unwrap();
        git_stage(&dir, &[":(glob)**".to_string()]).unwrap();
        let staged = git_cli(&dir, &["diff", "--cached", "--name-only"]).unwrap();
        assert_eq!(staged.trim(), ":(glob)**", "只应暂存这个文件，不能展开到全仓");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// 项目根是仓库子目录（monorepo）时也要走仓库根的状态缓存：
    /// 旧实现只在 same_dir(workdir, path) 时用缓存，否则每次 git_info 都全仓扫，
    /// watcher 驱动的徽标刷新会把编辑放大成一串全仓 status。
    #[test]
    fn git_info_subdir_project_uses_status_cache() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "a.txt", "one\n", "init");
        let sub = std::path::Path::new(&dir).join("pkg");
        std::fs::create_dir_all(&sub).unwrap();
        let sub_str = sub.to_str().unwrap().to_string();

        let first = git_info(&sub_str);
        assert!(first.is_git);
        assert_eq!(first.dirty_count, 0);

        // TTL 内新增未跟踪文件：命中缓存时仍读 0；旧实现每次重扫会立刻变成 1
        std::fs::write(sub.join("new.txt"), "x").unwrap();
        let cached = git_info(&sub_str);
        assert_eq!(cached.dirty_count, 0, "子目录项目应共享仓库根的状态缓存");

        let fresh = status_map_cached(repo.workdir().unwrap(), true);
        assert_eq!(fresh.len(), 1);

        let _ = std::fs::remove_dir_all(&dir);
    }


    /// merge 冲突后：状态里能看出「正在 merge」，解决并暂存后能 continue 收尾。
    #[test]
    fn merge_conflict_reports_operation_and_continues() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "conflict.txt", "base\n", "base");
        let main = repo.head().unwrap().shorthand().unwrap().to_string();
        repo.branch("feature", &repo.head().unwrap().peel_to_commit().unwrap(), false).unwrap();
        git_switch(&dir, "feature").unwrap();
        commit_file(&repo, "conflict.txt", "feature\n", "feature change");
        git_switch(&dir, &main).unwrap();
        commit_file(&repo, "conflict.txt", "main\n", "main change");

        assert!(git_merge(&dir, "feature").is_err(), "冲突时 merge 应失败并保留状态");
        let st = git_status(&dir, true).unwrap();
        assert_eq!(st.operation.as_deref(), Some("merge"));
        assert_eq!(st.conflicts, 1);

        // 未解决冲突时 continue 不能假装成功（让 git 把错误原样报出来）
        assert!(git_merge_continue(&dir).is_err());

        std::fs::write(std::path::Path::new(&dir).join("conflict.txt"), "resolved\n").unwrap();
        git_stage(&dir, &["conflict.txt".to_string()]).unwrap();
        git_merge_continue(&dir).unwrap();
        let st = git_status(&dir, true).unwrap();
        assert!(st.operation.is_none(), "收尾后应不再处于 merge 中");
        assert_eq!(st.conflicts, 0);
        assert_eq!(repo.head().unwrap().peel_to_commit().unwrap().parent_count(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn merge_conflict_can_be_aborted() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "conflict.txt", "base\n", "base");
        let main = repo.head().unwrap().shorthand().unwrap().to_string();
        repo.branch("feature", &repo.head().unwrap().peel_to_commit().unwrap(), false).unwrap();
        git_switch(&dir, "feature").unwrap();
        commit_file(&repo, "conflict.txt", "feature\n", "feature change");
        git_switch(&dir, &main).unwrap();
        commit_file(&repo, "conflict.txt", "main\n", "main change");

        assert!(git_merge(&dir, "feature").is_err());
        git_merge_abort(&dir).unwrap();
        let st = git_status(&dir, true).unwrap();
        assert!(st.operation.is_none());
        assert_eq!(st.conflicts, 0);
        assert_eq!(std::fs::read_to_string(std::path::Path::new(&dir).join("conflict.txt")).unwrap(), "main\n");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// rebase 冲突后：operation=rebase，解决冲突并暂存后 continue 能收尾（rebase 没有这一步就走不下去）。
    #[test]
    fn rebase_conflict_reports_operation_and_continues() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "conflict.txt", "base\n", "base");
        let main = repo.head().unwrap().shorthand().unwrap().to_string();
        repo.branch("feature", &repo.head().unwrap().peel_to_commit().unwrap(), false).unwrap();
        git_switch(&dir, "feature").unwrap();
        commit_file(&repo, "conflict.txt", "feature\n", "feature change");
        git_switch(&dir, &main).unwrap();
        commit_file(&repo, "conflict.txt", "main\n", "main change");
        git_switch(&dir, "feature").unwrap();

        assert!(git_rebase(&dir, &main).is_err());
        let st = git_status(&dir, true).unwrap();
        assert_eq!(st.operation.as_deref(), Some("rebase"));
        assert!(st.conflicts >= 1);

        std::fs::write(std::path::Path::new(&dir).join("conflict.txt"), "resolved\n").unwrap();
        git_stage(&dir, &["conflict.txt".to_string()]).unwrap();
        git_rebase_continue(&dir).unwrap();
        let st = git_status(&dir, true).unwrap();
        assert!(st.operation.is_none());
        assert_eq!(st.conflicts, 0);
        assert_eq!(git_cli(&dir, &["log", "-1", "--format=%s"]).unwrap(), "feature change");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rebase_conflict_can_be_aborted() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "conflict.txt", "base\n", "base");
        let main = repo.head().unwrap().shorthand().unwrap().to_string();
        repo.branch("feature", &repo.head().unwrap().peel_to_commit().unwrap(), false).unwrap();
        git_switch(&dir, "feature").unwrap();
        commit_file(&repo, "conflict.txt", "feature\n", "feature change");
        git_switch(&dir, &main).unwrap();
        commit_file(&repo, "conflict.txt", "main\n", "main change");
        git_switch(&dir, "feature").unwrap();

        assert!(git_rebase(&dir, &main).is_err());
        git_rebase_abort(&dir).unwrap();
        let st = git_status(&dir, true).unwrap();
        assert!(st.operation.is_none());
        assert_eq!(st.conflicts, 0);
        assert_eq!(std::fs::read_to_string(std::path::Path::new(&dir).join("conflict.txt")).unwrap(), "feature\n");
        let _ = std::fs::remove_dir_all(&dir);
    }


    /// stash 最基本闭环：push → list → apply → pop → drop。
    #[test]
    fn git_stash_roundtrip() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "a.txt", "one\n", "init");
        std::fs::write(std::path::Path::new(&dir).join("a.txt"), "two\n").unwrap();

        git_stash_push(&dir, "wip test", false).unwrap();
        let list = git_stash_list(&dir).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].index, 0);
        assert!(list[0].message.contains("wip test"), "message: {}", list[0].message);
        assert_eq!(std::fs::read_to_string(std::path::Path::new(&dir).join("a.txt")).unwrap(), "one\n");

        git_stash_apply(&dir, 0).unwrap();
        assert_eq!(std::fs::read_to_string(std::path::Path::new(&dir).join("a.txt")).unwrap(), "two\n");
        assert_eq!(git_stash_list(&dir).unwrap().len(), 1, "apply 不应删除 stash");
        // apply 后工作区已经带改动，直接 pop 会再套一次而冲突；先回到基线再 pop
        git_cli(&dir, &["restore", "a.txt"]).unwrap();
        git_stash_pop(&dir, 0).unwrap();
        assert_eq!(std::fs::read_to_string(std::path::Path::new(&dir).join("a.txt")).unwrap(), "two\n");
        assert!(git_stash_list(&dir).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// push 可选包含未跟踪文件；drop 只删 stash 记录。
    #[test]
    fn git_stash_push_can_include_untracked_and_drop() {
        let (dir, repo) = temp_repo();
        commit_file(&repo, "a.txt", "one\n", "init");
        std::fs::write(std::path::Path::new(&dir).join("new.txt"), "new").unwrap();
        git_stash_push(&dir, "", true).unwrap();
        assert!(!std::path::Path::new(&dir).join("new.txt").exists(), "未跟踪文件也应进入 stash");
        assert_eq!(git_stash_list(&dir).unwrap().len(), 1);
        git_stash_drop(&dir, 0).unwrap();
        assert!(git_stash_list(&dir).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
