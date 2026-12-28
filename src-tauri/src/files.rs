use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use ignore::{WalkBuilder, WalkState};
use serde::Serialize;
use tauri::{AppHandle, Manager};

/// 文本/代码文件的可打开上限。
///
/// 定 16 MB 是因为 Monaco 自己有一条 20 MB 的线（`LARGE_FILE_SIZE_THRESHOLD`，
/// 见 monaco-editor 的 textModel）：一旦构造时超过它，`_isTooLargeForTokenization`
/// 就被永久置位，语法高亮/折叠/bracket 配色全关、之后不可逆。16 MB 既留出余量，
/// 又能覆盖绝大多数"大文件"（打包产物、日志、生成代码）。
///
/// 这个值只管"打开文本"：图片/PDF/音视频走 asset 协议直读磁盘、根本不读内容，
/// Office 文档走 read_file_binary 另有 MAX_DOCUMENT_BYTES(64 MB)，都不受它影响。
pub const MAX_PREVIEW_BYTES: u64 = 16 * 1024 * 1024;

#[derive(Serialize, Clone)]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    /// "dir" | "file"
    pub kind: String,
    /// git 状态字母（A/M/D/C），仅文件且项目为 git 仓库时存在
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    /// 修改时间（Unix 毫秒，取不到为 0）。前端「按修改时间排序」用它，
    /// 顺序由 tree-sort.ts 决定——这里只负责把时间带到前端。
    pub mtime: u64,
}

#[derive(Serialize)]
pub struct FileContent {
    pub binary: bool,
    pub content: String,
    /// 本次读到内容的磁盘版本戳（见 disk_stamp 注释）
    pub stamp: String,
}

/// 磁盘版本戳 = mtime(ns) + 长度，只做相等比较（不解析、不排序）。
/// 用字符串而不是 u64：纳秒时间戳约 1.7e18，超过 JS 的 2^53 安全整数，转 number 会丢精度。
/// 长度一并入戳是因为部分文件系统（HFS+、网络盘）mtime 只有秒级，
/// 同一秒内的改写靠长度区分。
fn disk_stamp(meta: &std::fs::Metadata) -> String {
    let ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{ns}-{}", meta.len())
}

/// 磁盘版本查询结果：文件已被删除/移走时 exists=false（不是错误，前端保留现状即可）
#[derive(Serialize)]
pub struct FileStamp {
    pub exists: bool,
    pub stamp: String,
}

#[derive(Serialize)]
pub struct GrepMatch {
    /// 相对项目根的路径（显示用）
    pub path: String,
    /// 绝对路径（打开文件用）
    pub abs_path: String,
    /// 1 基行号
    pub line: usize,
    /// 命中行文本（超长截断）
    pub text: String,
}

#[derive(Serialize)]
pub struct IndexedFile {
    /// 绝对路径（注册为 Monaco model 的 URI）
    pub abs_path: String,
    pub content: String,
}

#[derive(Serialize)]
pub struct CodeDefinition {
    pub abs_path: String,
    pub line: usize,
    pub column: usize,
}

// =====================================================================
// 文件树懒加载（VSCode 式：展开目录时只读一层）
// =====================================================================

/// 目录 → 仓库根（git 状态着色路径基准）；非 git 目录返回 None
fn repo_workdir(dir: &Path) -> Option<PathBuf> {
    git2::Repository::discover(dir)
        .ok()
        .and_then(|r| r.workdir().map(|w| w.to_path_buf()))
}

/// 统一 walk 配置：.gitignore 过滤 + 显示点文件（内容搜索 / TS 索引等场景用）
fn walker_for(root: &Path, max_depth: Option<usize>) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .git_ignore(true)
        .git_exclude(true)
        .git_global(true) // 尊重 ~/.gitignore_global
        .parents(true) // 尊重父目录 .gitignore
        .ignore(false); // 不套用通用 .ignore 规则
    if let Some(d) = max_depth {
        builder.max_depth(Some(d));
    }
    builder
}

/// 文件树 walk：显示全部条目（含 .gitignore 忽略与点文件），仅 .git 目录另行排除
fn tree_walker(root: &Path, max_depth: Option<usize>) -> WalkBuilder {
    let mut builder = WalkBuilder::new(root);
    builder
        .hidden(false)
        .git_ignore(false)
        .git_exclude(false)
        .git_global(false)
        .parents(false)
        .ignore(false);
    if let Some(d) = max_depth {
        builder.max_depth(Some(d));
    }
    builder
}

/// VS Code Explorer 默认排除项 + 常见操作系统资源分支文件。
/// 点文件本身不在这里过滤（例如 .env/.gitignore），它们仍需显示但由前端弱化样式。
fn is_tree_excluded_name(name: &str, is_dir: bool) -> bool {
    if is_dir && matches!(name, ".git" | ".svn" | ".hg" | "CVS") {
        return true;
    }
    matches!(name, ".DS_Store" | "Thumbs.db" | "desktop.ini" | ".AppleDouble" | ".LSOverride" | "Icon\r")
        || name.starts_with("._")
}

/// 目录项的修改时间（Unix 毫秒），取不到给 0（前端按最旧排）。
/// 每个目录项多一次 stat：条目已在内存里，代价是微秒级；
/// 在前端做「按修改时间排序」就只能把时间一起带过来，否则得逐项再发 IPC。
fn mtime_millis(entry: &ignore::DirEntry) -> u64 {
    entry
        .metadata()
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 列出单个目录的直接子项（显示全部条目 + git 状态着色）
fn list_dir_inner(path: &str, force: bool) -> Result<Vec<TreeNode>, String> {
    let dir = PathBuf::from(path);
    if !dir.is_dir() {
        return Err("目录不存在".to_string());
    }
    let repo_root = repo_workdir(&dir);
    let status_map = repo_root
        .as_deref()
        .map(|r| crate::git::status_map_cached(r, force))
        .unwrap_or_default();
    list_dir_with_status(&dir, repo_root.as_deref(), &status_map)
}

/// 读目录的实体：git 状态着色图由调用方提供。
/// 拆出来是为了批量重读（list_dirs）能自己控制「哪个仓库需要重新扫描状态」——
/// 每个目录各跑一次全仓 git status 是增量刷新最贵的一步。
fn list_dir_with_status(
    dir: &Path,
    repo_root: Option<&Path>,
    status_map: &HashMap<String, String>,
) -> Result<Vec<TreeNode>, String> {
    let builder = tree_walker(dir, Some(1));
    // git2 返回真实仓库根，但树必须保留用户打开的路径。每个目录只解析一次，
    // 文件名保留原样，避免把已跟踪的符号链接误算成它指向的文件。
    let repo_relative_dir = repo_root.filter(|_| !status_map.is_empty()).and_then(|root| {
        let real_dir = dir.canonicalize().ok()?;
        let real_root = root.canonicalize().ok()?;
        real_dir.strip_prefix(real_root).ok().map(Path::to_path_buf)
    });

    let mut nodes = Vec::new();
    for entry in builder.build() {
        let Ok(entry) = entry else { continue };
        let ep = entry.path();
        let Ok(rel) = ep.strip_prefix(dir) else { continue };
        // 跳过 dir 自身（max_depth(1) 会把根目录作为第一个条目）
        if rel.as_os_str().is_empty() {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let name = entry.file_name().to_string_lossy();
        if is_tree_excluded_name(&name, is_dir) {
            continue;
        }
        let status = if is_dir {
            None
        } else {
            repo_relative_dir.as_ref().and_then(|prefix| {
                status_map.get(prefix.join(rel).to_string_lossy().as_ref()).cloned()
            })
        };
        nodes.push(TreeNode {
            name: name.into_owned(),
            path: ep.to_string_lossy().into_owned(),
            kind: if is_dir { "dir" } else { "file" }.to_string(),
            status,
            mtime: mtime_millis(&entry),
        });
    }
    // 目录在前，按名（不区分大小写）排序
    nodes.sort_by(|a, b| match (a.kind == "dir", b.kind == "dir") {
        (true, false) => std::cmp::Ordering::Less,
        (false, true) => std::cmp::Ordering::Greater,
        _ => a.name.to_lowercase().cmp(&b.name.to_lowercase()),
    });
    Ok(nodes)
}

/// 快速打开的最大遍历深度。不设上限时，深嵌套的生成产物会让一次 walk
/// 从几十毫秒涨到几百毫秒——它跟「连续输入」叠加起来就是肉眼可见的卡顿。
const MAX_QUICK_OPEN_DEPTH: usize = 20;

/// 按文件名搜索（懒加载树的查找入口）：递归遍历全部条目（含 .gitignore 忽略），
/// 返回匹配的文件（上限 limit）。
///
/// 三处都是输入热路径上的实测问题：
/// · 并行 walker + 目录级 Skip：在遍历层就剪掉依赖/产物目录，而不是走完再过滤；
/// · 代令牌（与 grep_files 同一套）：连续输入时旧扫描尽快退出，不再叠加多次全仓 walk；
/// · 候选名的小写形式随节点一起收集，排序时不再对每次比较重新分配字符串。
fn search_files_inner(
    root: &str,
    query: &str,
    limit: usize,
    cancellation: Option<(Arc<AtomicU64>, u64)>,
) -> Result<Vec<TreeNode>, String> {
    let root_path = PathBuf::from(root);
    if !root_path.is_dir() {
        return Err("目录不存在".to_string());
    }
    let q = query.to_lowercase();
    // 快速打开只展示工程文件：遵循 gitignore，并排除依赖/构建产物，避免
    // target/*.class、node_modules 等噪声挤占真正的源码结果。
    let mut builder = walker_for(&root_path, Some(MAX_QUICK_OPEN_DEPTH));
    builder.threads(std::thread::available_parallelism().map_or(4, usize::from).min(8));
    let hits: Mutex<Vec<(TreeNode, String)>> = Mutex::new(Vec::new());
    builder.build_parallel().run(|| {
        let hits = &hits;
        let q = q.clone();
        let cancellation = cancellation.clone();
        Box::new(move |entry| {
            if cancellation
                .as_ref()
                .is_some_and(|(token, generation)| token.load(Ordering::Acquire) != *generation)
            {
                return WalkState::Quit;
            }
            let Ok(entry) = entry else { return WalkState::Continue };
            let Some(ft) = entry.file_type() else { return WalkState::Continue };
            let name = entry.file_name().to_string_lossy();
            if ft.is_dir() {
                return if is_tree_excluded_name(&name, true) || is_skipped_dir(&name) {
                    WalkState::Skip
                } else {
                    WalkState::Continue
                };
            }
            if !ft.is_file() || is_tree_excluded_name(&name, false) {
                return WalkState::Continue;
            }
            let lower = name.to_lowercase();
            if !lower.contains(&q) {
                return WalkState::Continue;
            }
            hits.lock().unwrap().push((
                TreeNode {
                    name: name.into_owned(),
                    path: entry.path().to_string_lossy().into_owned(),
                    kind: "file".to_string(),
                    // 快速打开不展示 git 着色；为它扫描一次全仓状态会让第一次输入明显卡顿。
                    status: None,
                    mtime: mtime_millis(&entry),
                },
                lower,
            ));
            WalkState::Continue
        })
    });
    let mut hits = hits.into_inner().unwrap();
    // 必须在完整候选集上排序后再截断；遍历到 limit 就停会让后面的精确命中“搜不到”。
    hits.sort_by(|(a, an), (b, bn)| {
        let rank = |name: &str| {
            if name == q {
                0
            } else if name.starts_with(&q) {
                1
            } else {
                2
            }
        };
        rank(an)
            .cmp(&rank(bn))
            .then(an.len().cmp(&bn.len()))
            .then(a.path.cmp(&b.path))
    });
    hits.truncate(limit);
    Ok(hits.into_iter().map(|(node, _)| node).collect())
}

#[tauri::command]
pub async fn list_dir(path: String, force: bool) -> Result<Vec<TreeNode>, String> {
    tauri::async_runtime::spawn_blocking(move || list_dir_inner(&path, force))
        .await
        .map_err(|e| e.to_string())?
}

/// 批量重读目录的结果。nodes 为 None 表示该目录已不存在（前端据此清掉它的缓存）。
#[derive(Serialize)]
pub struct DirListing {
    pub path: String,
    pub nodes: Option<Vec<TreeNode>>,
}

/// 批量重读实体（与命令分离，便于测试）。
/// 两点关键：
/// · 每个目录单独 list_dir 会在同一仓库上重复跑全仓 git status（force 语义是
///   「跳过缓存」），所以这里按仓库根去重，每个仓库最多失效一次；
/// · 目录在两次事件之间被删掉是常态（重命名/删除），返回 None 让前端剪掉缓存，
///   不要整批报错——否则一个消失的目录会让同批其它目录的更新一起丢掉。
fn list_dirs_inner(paths: Vec<String>, force: bool) -> Vec<DirListing> {
    let mut forced: std::collections::HashSet<PathBuf> = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(paths.len());
    for path in paths {
        let dir = PathBuf::from(&path);
        if !dir.is_dir() {
            out.push(DirListing { path, nodes: None });
            continue;
        }
        let repo_root = repo_workdir(&dir);
        let status_map = match repo_root.as_deref() {
            // 首次遇到该仓库：跳过缓存拿最新状态；同批后续目录复用这次结果。
            // force=false 时仍按 TTL 吃缓存（增量刷新走这条路，没必要每次全仓重扫）
            Some(r) => crate::git::status_map_cached(r, force && forced.insert(r.to_path_buf())),
            None => std::sync::Arc::new(HashMap::new()),
        };
        match list_dir_with_status(&dir, repo_root.as_deref(), &status_map) {
            Ok(nodes) => out.push(DirListing { path, nodes: Some(nodes) }),
            // 读取期间目录消失（检查与读取之间）：同样按"不存在"处理
            Err(_) => out.push(DirListing { path, nodes: None }),
        }
    }
    out
}

/// 增量刷新入口：一次 IPC 重读若干个已展开的目录（文件树只重读变更所在的目录，
/// 而不是整棵树）。
#[tauri::command]
pub async fn list_dirs(paths: Vec<String>, force: Option<bool>) -> Result<Vec<DirListing>, String> {
    let force = force.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || list_dirs_inner(paths, force))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_files(
    window: tauri::WebviewWindow,
    path: String,
    query: String,
    limit: Option<usize>,
    scope: Option<String>,
    generation: Option<u64>,
) -> Result<Vec<TreeNode>, String> {
    let cancellation = scope.zip(generation).map(|(scope, generation)| {
        (grep_generation(window.label(), &path, &scope, generation), generation)
    });
    tauri::async_runtime::spawn_blocking(move || {
        search_files_inner(&path, &query, limit.unwrap_or(200), cancellation)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 内容搜索跳过大于该大小的文件（避免读大产物/二进制）
const MAX_GREP_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// 命中行文本最大展示字符数（超出时以命中处为中心开窗，两侧加省略号）
const MAX_GREP_LINE_CHARS: usize = 240;
/// 开窗时命中词两侧各保留的字符数（实际会按 240 预算收窄）
const MATCH_PAD_CHARS: usize = 40;

/// 同一搜索入口的新请求会使旧扫描尽快退出，避免连续输入时多个全仓扫描叠加。
static GREP_GENERATIONS: OnceLock<Mutex<HashMap<String, Arc<AtomicU64>>>> = OnceLock::new();

/// 每个搜索入口最多保留这么多代令牌。令牌以「窗口 + 路径 + scope」为键，用户随手点几个
/// 不同目录、不同输入框就会各占一条，而旧条目永远不会被回收——一次会话下来
/// HashMap 只增不减（虽然量级不大，但这是个只写不读的泄漏）
const MAX_GREP_GENERATIONS: usize = 64;

fn grep_generation(window: &str, path: &str, scope: &str, generation: u64) -> Arc<AtomicU64> {
    // 各窗口独立计数，同项目的并发查询不能相互取消。
    let key = format!("{window}\0{path}\0{scope}");
    let mut all = GREP_GENERATIONS.get_or_init(Default::default).lock().unwrap();
    if !all.contains_key(&key) && all.len() >= MAX_GREP_GENERATIONS {
        // 正在进行中的扫描各自持有 Arc 克隆，把映射条目删掉不会打断它（只是那条
        // 扫描失去取消通道，跑完自然结束）；之后同名 scope 再来会重新建令牌。
        // 与其为了保住取消能力让 HashMap 无限增长，不如在这个上限上直接清空
        all.clear();
    }
    let token = all
        .entry(key)
        .or_insert_with(|| Arc::new(AtomicU64::new(generation)))
        .clone();
    token.store(generation, Ordering::Release);
    token
}

fn line_contains_query(line: &[u8], query: &str, query_lower: &str) -> bool {
    if query.is_ascii() {
        let needle = query.as_bytes();
        return line
            .windows(needle.len())
            .any(|part| part.eq_ignore_ascii_case(needle));
    }
    String::from_utf8_lossy(line).to_lowercase().contains(query_lower)
}

fn grep_file(
    root: &Path,
    path: &Path,
    query: &str,
    query_lower: &str,
    max_matches: usize,
) -> Vec<GrepMatch> {
    let Ok(meta) = std::fs::metadata(path) else { return Vec::new() };
    if meta.len() > MAX_GREP_FILE_BYTES {
        return Vec::new();
    }
    let Ok(file) = std::fs::File::open(path) else { return Vec::new() };
    let Ok(rel) = path.strip_prefix(root) else { return Vec::new() };
    let rel_path = rel.to_string_lossy().into_owned();
    let abs_path = path.to_string_lossy().into_owned();
    let mut reader = BufReader::with_capacity(64 * 1024, file);
    let mut line = Vec::new();
    let mut line_number = 0;
    let mut matches = Vec::new();
    loop {
        line.clear();
        let Ok(read) = reader.read_until(b'\n', &mut line) else { break };
        if read == 0 {
            break;
        }
        line_number += 1;
        if line.contains(&0) {
            return Vec::new();
        }
        if !line_contains_query(&line, query, query_lower) {
            continue;
        }
        let raw = String::from_utf8_lossy(&line);
        let trimmed = raw.trim_end_matches(['\r', '\n']);
        let text = windowed_match_text(trimmed, query);
        matches.push(GrepMatch {
            path: rel_path.clone(),
            abs_path: abs_path.clone(),
            line: line_number,
            text,
        });
        if matches.len() >= max_matches {
            break;
        }
    }
    matches
}

/// 命中行的展示文本：把窗口开到**命中处**附近，而不是从行首硬截。
///
/// 从行首取 240 字符时，命中词一旦落在 240 字符之后就被截掉了——列表里会出现
/// 一行「看起来跟查询毫无关系」的文字（用户报的「结果看着很乱不清晰」有一半来自这里）。
/// 现在命中处两侧各留 `MATCH_PAD_CHARS`，两侧超出部分用省略号表示。
fn windowed_match_text(trimmed: &str, query: &str) -> String {
    if trimmed.chars().count() <= MAX_GREP_LINE_CHARS {
        return trimmed.to_string();
    }
    // 在 char 序列上做大小写不敏感的定位，不碰字节边界
    let chars: Vec<char> = trimmed.chars().collect();
    let needle: Vec<char> = query.chars().collect();
    let lower_chars: Vec<char> = trimmed.to_lowercase().chars().collect();
    let lower_needle: Vec<char> = query.to_lowercase().chars().collect();
    if needle.is_empty() || lower_needle.len() > lower_chars.len() {
        return format!("{}…", trimmed.chars().take(MAX_GREP_LINE_CHARS).collect::<String>());
    }
    // to_lowercase 可能改变字符数（如 İ），此时长度对不上，退回行首截断
    if lower_chars.len() != chars.len() {
        return format!("{}…", trimmed.chars().take(MAX_GREP_LINE_CHARS).collect::<String>());
    }
    let Some(hit) = (0..=lower_chars.len() - lower_needle.len())
        .find(|&i| lower_chars[i..i + lower_needle.len()] == lower_needle[..])
    else {
        return format!("{}…", trimmed.chars().take(MAX_GREP_LINE_CHARS).collect::<String>());
    };
    // 命中处两侧先各留一半，余量按「前面不够就补到后面」分配，保证输出不超过预算
    let budget = MAX_GREP_LINE_CHARS.saturating_sub(lower_needle.len());
    let pad = MATCH_PAD_CHARS.min(budget / 2);
    let from = hit.saturating_sub(pad);
    let tail_pad = pad + budget.saturating_sub(hit - from + pad);
    let to = (hit + lower_needle.len() + tail_pad).min(chars.len());
    let mut out = String::new();
    if from > 0 {
        out.push('…');
    }
    out.extend(chars[from..to].iter());
    if to < chars.len() {
        out.push('…');
    }
    out
}

/// 全局内容搜索（⌘⇧F）：.gitignore 过滤 + 跳过二进制/大文件，逐行子串匹配（不区分大小写）
fn grep_files_inner(
    root: &str,
    query: &str,
    limit: usize,
    max_matches_per_file: usize,
    complete: bool,
    cancellation: Option<(Arc<AtomicU64>, u64)>,
) -> Result<Vec<GrepMatch>, String> {
    let root_path = PathBuf::from(root);
    if !root_path.is_dir() {
        return Err("目录不存在".to_string());
    }
    let q = query.to_lowercase();
    if q.is_empty() {
        return Err("搜索内容为空".to_string());
    }
    let out = Arc::new(Mutex::new(Vec::new()));
    let mut builder = walker_for(&root_path, None);
    builder.threads(std::thread::available_parallelism().map_or(4, usize::from).min(8));
    builder.build_parallel().run(|| {
        let out = out.clone();
        let root_path = root_path.clone();
        let query = query.to_string();
        let query_lower = q.clone();
        let cancellation = cancellation.clone();
        Box::new(move |entry| {
            if cancellation
                .as_ref()
                .is_some_and(|(token, generation)| token.load(Ordering::Acquire) != *generation)
            {
                return WalkState::Quit;
            }
            let Ok(entry) = entry else { return WalkState::Continue };
            let Some(ft) = entry.file_type() else { return WalkState::Continue };
            if ft.is_dir() {
                let name = entry.file_name().to_string_lossy();
                // 搜索结果只包含工程文件；依赖缓存里的哈希文件名既无可读性，也会挤占源码命中。
                return if is_tree_excluded_name(&name, true) || is_skipped_dir(&name) {
                    WalkState::Skip
                } else {
                    WalkState::Continue
                };
            }
            if !ft.is_file() {
                return WalkState::Continue;
            }
            let matches = grep_file(
                &root_path,
                entry.path(),
                &query,
                &query_lower,
                max_matches_per_file,
            );
            if matches.is_empty() {
                return WalkState::Continue;
            }
            let mut results = out.lock().unwrap();
            if complete {
                results.extend(matches);
                WalkState::Continue
            } else {
                let remaining = limit.saturating_sub(results.len());
                results.extend(matches.into_iter().take(remaining));
                if results.len() >= limit { WalkState::Quit } else { WalkState::Continue }
            }
        })
    });
    let mut out = match Arc::try_unwrap(out) {
        Ok(results) => results.into_inner().unwrap(),
        Err(results) => results.lock().unwrap().drain(..).collect(),
    };
    out.sort_by(|a, b| a.path.cmp(&b.path).then(a.line.cmp(&b.line)));
    out.truncate(limit);
    Ok(out)
}

#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GrepOptions {
    scope: Option<String>,
    generation: Option<u64>,
    max_matches_per_file: Option<usize>,
    complete: Option<bool>,
}

#[tauri::command]
pub async fn grep_files(
    window: tauri::WebviewWindow,
    path: String,
    query: String,
    limit: Option<usize>,
    options: Option<GrepOptions>,
) -> Result<Vec<GrepMatch>, String> {
    let options = options.unwrap_or_default();
    let cancellation = options.scope.zip(options.generation).map(|(scope, generation)| {
        (grep_generation(window.label(), &path, &scope, generation), generation)
    });
    tauri::async_runtime::spawn_blocking(move || {
        grep_files_inner(
            &path,
            &query,
            limit.unwrap_or(500),
            options.max_matches_per_file.unwrap_or(usize::MAX).max(1),
            options.complete.unwrap_or(false),
            cancellation,
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 参与项目级 TS/JS 智能提示的源文件扩展名
fn is_indexable_src(path: &std::path::Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).unwrap_or(""),
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "java" | "kt" | "kts"
    )
}

/// 索引/搜索路径中应跳过的目录（产物/依赖，避免污染 TS 解析与搜索结果）。
/// watcher 的 IGNORED_DIRS 是另一份名单，两边必须同进同退——漏一个，那个目录下的
/// 缓存写入就会持续灌进 2048 有界事件通道，把真实修改挤掉。有测试钉住覆盖率。
pub(crate) const SKIPPED_DIRS: &[&str] = &[
    "node_modules",
    ".pnpm-store",
    ".yarn",
    ".git",
    ".idea",
    ".gradle",
    ".m2",
    ".m2repo",
    ".cache",
    ".turbo",
    ".next",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "dist",
    "build",
    "target",
    "out",
    "vendor",
    "coverage",
];

fn is_skipped_dir(name: &str) -> bool {
    SKIPPED_DIRS.contains(&name)
}

const MAX_INDEX_FILE_BYTES: u64 = 512 * 1024;
const MAX_INDEX_TOTAL_BYTES: u64 = 24 * 1024 * 1024;

/// 项目源码索引：TS/JS 供 Monaco worker 跨文件解析，Java/Kotlin
/// 供前端构建类与方法导航索引（不含依赖、构建产物等）。
fn index_source_files_inner(root: &str, limit: usize) -> Result<Vec<IndexedFile>, String> {
    let root_path = PathBuf::from(root);
    if !root_path.is_dir() {
        return Err("目录不存在".to_string());
    }
    let builder = walker_for(&root_path, None);
    let mut out: Vec<IndexedFile> = Vec::new();
    let mut total: u64 = 0;
    for entry in builder.build() {
        if out.len() >= limit || total >= MAX_INDEX_TOTAL_BYTES {
            break;
        }
        let Ok(entry) = entry else { continue };
        let ep = entry.path();
        let Some(ft) = entry.file_type() else { continue };
        if !ft.is_file() || !is_indexable_src(ep) {
            continue;
        }
        let Ok(rel) = ep.strip_prefix(&root_path) else { continue };
        if rel.components().any(|c| is_skipped_dir(&c.as_os_str().to_string_lossy())) {
            continue;
        }
        let Ok(meta) = std::fs::metadata(ep) else { continue };
        if meta.len() > MAX_INDEX_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(ep) else { continue };
        if bytes.iter().take(8192).any(|&b| b == 0) {
            continue; // 二进制
        }
        total += bytes.len() as u64;
        out.push(IndexedFile {
            abs_path: ep.to_string_lossy().into_owned(),
            content: String::from_utf8_lossy(&bytes).into_owned(),
        });
    }
    Ok(out)
}

#[tauri::command]
pub async fn index_source_files(
    path: String,
    limit: Option<usize>,
) -> Result<Vec<IndexedFile>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        index_source_files_inner(&path, limit.unwrap_or(800))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn symbol_at(line: &str, symbol: &str) -> Option<usize> {
    line.match_indices(symbol).find_map(|(i, _)| {
        let before = line[..i].chars().next_back();
        let after = line[i + symbol.len()..].chars().next();
        let ident = |c: Option<char>| c.is_some_and(|x| x.is_alphanumeric() || x == '_' || x == '$');
        (!ident(before) && !ident(after)).then_some(i)
    })
}

fn is_class_definition(line: &str, symbol: &str) -> Option<usize> {
    ["class", "interface", "enum", "record", "object"].iter().find_map(|kind| {
        let marker = format!("{kind} {symbol}");
        line.find(&marker).map(|i| i + kind.len() + 1)
    })
}

fn is_method_definition(line: &str, symbol: &str) -> Option<usize> {
    let i = symbol_at(line, symbol)?;
    if !line[i + symbol.len()..].trim_start().starts_with('(') {
        return None;
    }
    let prefix = line[..i].trim();
    let rejected = ["return", "throw", "new", "if", "for", "while", "switch", "when"];
    if prefix.contains('=') || prefix.ends_with('.') || rejected.contains(&prefix) {
        return None;
    }
    // Java/Kotlin 声明在方法名前至少有返回类型、修饰符或 `fun`。
    // 不能要求 prefix 自身包含空格：接口里常见的 `HealthCheckResult health();`
    // 在 trim 后 prefix 只有一个返回类型单词。
    (!prefix.is_empty() && !prefix.contains('(') && !prefix.contains(')')).then_some(i)
}

/// 大仓库按需定义查找：启动索引未覆盖目标时，只扫描类名对应的 Java/Kotlin 文件。
fn find_code_definitions_inner(root: &str, symbol: &str, owner: Option<&str>, limit: usize) -> Result<Vec<CodeDefinition>, String> {
    if symbol.is_empty() || !symbol.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '$') {
        return Ok(Vec::new());
    }
    let target = owner.unwrap_or(symbol);
    let root_path = PathBuf::from(root);
    let mut out = Vec::new();
    for entry in walker_for(&root_path, None).build() {
        if out.len() >= limit { break; }
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if !entry.file_type().is_some_and(|x| x.is_file()) || !matches!(path.extension().and_then(|x| x.to_str()), Some("java" | "kt" | "kts")) {
            continue;
        }
        if path.file_stem().and_then(|x| x.to_str()) != Some(target) { continue; }
        let Ok(content) = std::fs::read_to_string(path) else { continue };
        for (line_no, line) in content.lines().enumerate() {
            let column = if owner.is_some() { is_method_definition(line, symbol) } else { is_class_definition(line, symbol) };
            if let Some(column) = column {
                out.push(CodeDefinition { abs_path: path.to_string_lossy().into_owned(), line: line_no + 1, column: column + 1 });
                if out.len() >= limit { break; }
            }
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn find_code_definitions(path: String, symbol: String, owner: Option<String>) -> Result<Vec<CodeDefinition>, String> {
    tauri::async_runtime::spawn_blocking(move || find_code_definitions_inner(&path, &symbol, owner.as_deref(), 20))
        .await
        .map_err(|e| e.to_string())?
}

/// 判别路径类型（拖放文件/文件夹打开用）："file" | "dir"
#[tauri::command]
pub fn path_type(path: String) -> Result<String, String> {
    let p = Path::new(&path);
    if p.is_dir() {
        Ok("dir".to_string())
    } else if p.is_file() {
        Ok("file".to_string())
    } else {
        Err("路径不存在".to_string())
    }
}

/// 外部文件（Finder 拖入/“打开方式”）必须由用户动作逐个授权给 asset 协议；
/// 注册项目目录则由 projects 模块统一授权。
#[tauri::command]
pub fn allow_asset_file(app: AppHandle, path: String) -> Result<(), String> {
    let canonical = std::fs::canonicalize(&path).map_err(|e| format!("无法读取文件：{e}"))?;
    if !canonical.is_file() {
        return Err("不是文件".to_string());
    }
    app.asset_protocol_scope()
        .allow_file(canonical)
        .map_err(|e| format!("无法授权文件预览：{e}"))
}

#[tauri::command]
pub async fn read_file(path: String, allow_missing: Option<bool>) -> Result<FileContent, String> {
    tauri::async_runtime::spawn_blocking(move || read_text_file(&path, allow_missing.unwrap_or(false)))
        .await
        .map_err(|e| e.to_string())?
}

fn read_text_file(path: &str, allow_missing: bool) -> Result<FileContent, String> {
    // 只有工作区 diff 允许把删除表示为空右侧，其余读取错误仍需提示。
    let meta = match std::fs::metadata(path) {
        Ok(meta) => meta,
        Err(e) if allow_missing && e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(FileContent { binary: false, content: String::new(), stamp: String::new() });
        }
        Err(e) => return Err(format!("无法读取文件：{e}")),
    };
    if !meta.is_file() {
        return Err("不是文件".to_string());
    }
    if meta.len() > MAX_PREVIEW_BYTES {
        return Err(format!(
            "文件过大（{} MB），编辑器最多打开 {} MB 的文件",
            meta.len() / 1024 / 1024,
            MAX_PREVIEW_BYTES / 1024 / 1024
        ));
    }
    // 戳取「读之前」的 metadata：万一读的瞬间文件又被外部改写，戳会偏旧，
    // 前端下次巡检再重读一遍（内容相同则无操作），比取读之后的戳"漏掉改动"安全
    let stamp = disk_stamp(&meta);
    let bytes = std::fs::read(path).map_err(|e| format!("无法读取文件：{e}"))?;
    // 前 8 KB 含 NUL 字节视为二进制
    if bytes.iter().take(8192).any(|&b| b == 0) {
        return Ok(FileContent {
            binary: true,
            content: String::new(),
            stamp,
        });
    }
    Ok(FileContent {
        binary: false,
        // 替换字符写回后无法还原原字节，编辑入口必须拒绝有损解码。
        content: decode_text(bytes)?,
        stamp,
    })
}

fn decode_text(bytes: Vec<u8>) -> Result<String, String> {
    String::from_utf8(bytes).map_err(|_| "ed.invalidEncoding".to_string())
}

// 只能追加。读失败不能当成空文件，检查后到写入之间的外部修改也不能被截断。
fn append_ignore_at(path: &Path, file: &str) -> Result<bool, String> {
    use std::io::{Read, Write};
    if file.is_empty() || file.contains(['\r', '\n', '\0']) {
        return Err("git.invalidIgnore".into());
    }
    let mut target = std::fs::OpenOptions::new()
        .read(true)
        .append(true)
        .create(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    Read::take(&mut target, MAX_PREVIEW_BYTES + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_PREVIEW_BYTES || bytes.contains(&0) {
        return Err("git.invalidIgnore".into());
    }
    let existing = decode_text(bytes)?;
    let entry = format!("/{file}");
    if existing.lines().any(|line| line.trim() == entry || line.trim() == file) {
        return Ok(false);
    }
    let eol = if existing.contains("\r\n") { "\r\n" } else { "\n" };
    let prefix = if existing.is_empty() || existing.ends_with('\n') { "" } else { eol };
    target.write_all(format!("{prefix}{entry}{eol}").as_bytes()).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub async fn append_git_ignore(root: String, file: String) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || append_ignore_at(&Path::new(&root).join(".gitignore"), &file))
        .await
        .map_err(|e| e.to_string())?
}

/// 轻量磁盘版本查询：只 stat 不读内容。切标签、窗口回到前台、文件变化事件
/// 都靠它先做一次廉价判断，避免每次切换都把整文件读一遍
fn file_stamp_inner(path: &str) -> FileStamp {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() => FileStamp {
            exists: true,
            stamp: disk_stamp(&meta),
        },
        // 目录/不存在/无权限一律按"不存在的文件"处理：前端保留已打开的内容，不报错
        Ok(_) => FileStamp {
            exists: false,
            stamp: String::new(),
        },
        Err(_) => FileStamp {
            exists: false,
            stamp: String::new(),
        },
    }
}

#[tauri::command]
pub async fn file_stamp(path: String) -> Result<FileStamp, String> {
    tauri::async_runtime::spawn_blocking(move || file_stamp_inner(&path))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn write_file(path: String, content: String) -> Result<FileStamp, String> {
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(&path, content).map_err(|e| format!("保存失败：{e}"))?;
        // 回传落盘后的版本戳：前端更新标签基准，自己的保存才不会被当成"外部修改"
        let meta = std::fs::metadata(&path).map_err(|e| format!("保存失败：{e}"))?;
        Ok(FileStamp {
            exists: true,
            stamp: disk_stamp(&meta),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Office 文档（docx/xlsx/pptx）预览上限：带嵌入媒体的文档远大于纯文本，放宽到 64 MB
pub const MAX_DOCUMENT_BYTES: u64 = 64 * 1024 * 1024;

/// 读取文件原始字节（Office 文档预览专用）：走 Tauri 原始 IPC，不经 UTF-8 转换/JSON 字符串
#[tauri::command]
pub async fn read_file_binary(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let meta = std::fs::metadata(&path).map_err(|e| format!("无法读取文件：{e}"))?;
        if !meta.is_file() {
            return Err("不是文件".to_string());
        }
        if meta.len() > MAX_DOCUMENT_BYTES {
            return Err(format!(
                "文件过大（{} MB），文档预览支持不超过 {} MB",
                meta.len() / 1024 / 1024,
                MAX_DOCUMENT_BYTES / 1024 / 1024
            ));
        }
        let bytes = std::fs::read(&path).map_err(|e| format!("无法读取文件：{e}"))?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 旧版 Office 文档（.doc/.rtf/.odt）转 HTML：调用 macOS 自带 textutil（零依赖）。
/// mammoth 只认 .docx 的 zip 结构，老式二进制格式由系统工具兜底
#[tauri::command]
pub async fn doc_to_html(path: String) -> Result<String, String> {
    let ext_ok = Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| matches!(e.to_ascii_lowercase().as_str(), "doc" | "rtf" | "odt"))
        .unwrap_or(false);
    if !ext_ok {
        return Err("不支持的文档格式".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let meta = std::fs::metadata(&path).map_err(|e| format!("无法读取文件：{e}"))?;
        if !meta.is_file() {
            return Err("不是文件".to_string());
        }
        if meta.len() > MAX_DOCUMENT_BYTES {
            return Err(format!(
                "文件过大（{} MB），文档预览支持不超过 {} MB",
                meta.len() / 1024 / 1024,
                MAX_DOCUMENT_BYTES / 1024 / 1024
            ));
        }
        let out = std::process::Command::new("/usr/bin/textutil")
            .args(["-convert", "html", "-stdout", &path])
            .output()
            .map_err(|e| format!("textutil 启动失败：{e}"))?;
        if !out.status.success() {
            let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if msg.is_empty() { "textutil 转换失败".to_string() } else { msg });
        }
        Ok(String::from_utf8_lossy(&out.stdout).into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn valid_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains('/') && !name.contains('\\')
}

#[tauri::command]
pub async fn create_file(parent: String, name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !valid_name(&name) {
            return Err("文件名不合法".to_string());
        }
        let path = Path::new(&parent).join(&name);
        // 另一个窗口可能刚创建同名文件，不能在检查存在性后用 write 截断它。
        std::fs::File::create_new(&path).map(|_| ()).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "同名文件已存在".to_string()
            } else {
                format!("创建失败：{e}")
            }
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn create_dir(parent: String, name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !valid_name(&name) {
            return Err("目录名不合法".to_string());
        }
        let path = Path::new(&parent).join(&name);
        if path.exists() {
            return Err("同名目录已存在".to_string());
        }
        std::fs::create_dir(&path).map_err(|e| format!("创建失败：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn rename_path(window: tauri::WebviewWindow, path: String, new_name: String) -> Result<(), String> {
    let (from, to) = tauri::async_runtime::spawn_blocking(move || {
        if !valid_name(&new_name) {
            return Err("文件名不合法".to_string());
        }
        let p = Path::new(&path);
        let parent = p.parent().ok_or_else(|| "无法解析路径".to_string())?;
        let target = parent.join(&new_name);
        crate::clipboard::rename_exclusive(p, &target).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "同名文件已存在".to_string()
            } else {
                format!("重命名失败：{e}")
            }
        })?;
        Ok((path, target.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())??;
    crate::clipboard::emit_moved(&window, std::iter::once((from.as_str(), to.as_str())));
    Ok(())
}

#[tauri::command]
/// 删除：移入用户废纸篓（~/.Trash，Finder 可见），返回废纸篓内实际路径
/// （供前端 ⌘Z 撤销时移回原位置）。同名冲突时由后端追加序号。
pub async fn delete_path(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = std::env::var_os("HOME").ok_or("无法定位用户主目录")?;
        let trash = Path::new(&home).join(".Trash");
        move_into_trash(&trash, Path::new(&path)).map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
/// ⌘Z 撤销删除：把废纸篓中的项移回原路径。
/// 原父目录已被删时自动重建；原位置被新文件占用时按 Finder 习惯追加序号。
pub async fn restore_path(trash_path: String, original_path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        restore_from_trash(Path::new(&trash_path), Path::new(&original_path))
            .map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 把 path 移入指定废纸篓目录，返回废纸篓内的目标路径
fn move_into_trash(trash: &Path, p: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(trash).map_err(|e| format!("无法访问废纸篓：{e}"))?;
    let name = p.file_name().ok_or("无效路径")?;
    crate::clipboard::move_unique(p, &trash.join(name)).map_err(|e| format!("移入废纸篓失败：{e}"))
}

fn restore_from_trash(src: &Path, orig: &Path) -> Result<PathBuf, String> {
    if std::fs::symlink_metadata(src).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound) {
        return Err("废纸篓中已找不到该项（可能已被清空）".to_string());
    }
    let parent = orig.parent().ok_or("无效的原始路径")?;
    std::fs::create_dir_all(parent).map_err(|e| format!("无法重建原目录：{e}"))?;
    crate::clipboard::move_unique(src, orig).map_err(|e| format!("恢复失败：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grep_options_match_frontend_keys() {
        let options: GrepOptions = serde_json::from_value(serde_json::json!({
            "scope": "search-pane", "generation": 9, "maxMatchesPerFile": 2, "complete": true
        })).unwrap();
        assert_eq!(options.scope.as_deref(), Some("search-pane"));
        assert_eq!(options.generation, Some(9));
        assert_eq!(options.max_matches_per_file, Some(2));
        assert_eq!(options.complete, Some(true));
    }

    #[test]
    fn search_cancellation_is_local_to_window_project_and_scope() {
        let first = grep_generation("main", "/a", "search-pane", 1);
        let other = grep_generation("main-2", "/a", "search-pane", 2);
        let quick = grep_generation("main", "/a", "title-bar", 3);
        let project = grep_generation("main", "/b", "search-pane", 4);
        assert_eq!(first.load(Ordering::Acquire), 1);
        grep_generation("main", "/a", "search-pane", 5);
        assert_eq!(first.load(Ordering::Acquire), 5);
        assert_eq!(other.load(Ordering::Acquire), 2);
        assert_eq!(quick.load(Ordering::Acquire), 3);
        assert_eq!(project.load(Ordering::Acquire), 4);
    }

    #[test]
    fn only_diff_can_read_a_missing_worktree_file_as_empty() {
        let path = std::env::temp_dir().join(format!("ark-missing-diff-{}", std::process::id()));
        let file = path.to_str().unwrap();
        assert!(read_text_file(file, false).is_err());
        let empty = read_text_file(file, true).unwrap();
        assert!(!empty.binary && empty.content.is_empty() && empty.stamp.is_empty());
        assert!(read_text_file(path.parent().unwrap().to_str().unwrap(), true).is_err());
    }

    #[test]
    fn ignore_append_preserves_existing_data_and_rejects_invalid_text() {
        let p = std::env::temp_dir().join(format!("ark-ignore-test-{}", std::process::id()));
        std::fs::write(&p, b"old\r\nlast").unwrap();
        assert!(append_ignore_at(&p, "file.ts").unwrap());
        assert!(!append_ignore_at(&p, "file.ts").unwrap());
        assert_eq!(std::fs::read(&p).unwrap(), b"old\r\nlast\r\n/file.ts\r\n");
        for bytes in [b"\xff\xfe".as_slice(), b"a\0b"] {
            std::fs::write(&p, bytes).unwrap();
            assert!(append_ignore_at(&p, "file.ts").is_err());
            assert_eq!(std::fs::read(&p).unwrap(), bytes);
        }
        std::fs::remove_file(&p).unwrap();
        assert!(append_ignore_at(&p, "new").unwrap());
        assert_eq!(std::fs::read(&p).unwrap(), b"/new\n");
        std::fs::remove_file(p).unwrap();
    }

    #[test]
    fn concurrent_trash_and_restore_keep_every_file() {
        use std::fs;
        let base = std::env::temp_dir().join(format!("ark-trash-race-{}", std::process::id()));
        let trash = base.join("trash");
        let names = ["a", "b", "c", "d", "e", "f", "g", "h"];
        for name in names {
            fs::create_dir_all(base.join(name)).unwrap();
            fs::write(base.join(name).join("same.txt"), name).unwrap();
        }
        let start = std::sync::Barrier::new(names.len());
        let removed = std::thread::scope(|scope| {
            let mut jobs = Vec::new();
            for name in names {
                let src = base.join(name).join("same.txt");
                let (start, trash) = (&start, &trash);
                jobs.push(scope.spawn(move || {
                    start.wait();
                    move_into_trash(trash, &src).unwrap()
                }));
            }
            jobs.into_iter().map(|job| job.join().unwrap()).collect::<Vec<_>>()
        });
        assert_eq!(fs::read_dir(&trash).unwrap().count(), names.len());
        let restore = base.join("restore/same.txt");
        std::thread::scope(|scope| {
            for (name, src) in names.into_iter().zip(removed) {
                let (start, restore) = (&start, &restore);
                scope.spawn(move || {
                    start.wait();
                    let actual = restore_from_trash(&src, restore).unwrap();
                    assert_eq!(fs::read_to_string(&actual).unwrap(), name);
                });
            }
        });
        assert_eq!(fs::read_dir(base.join("restore")).unwrap().count(), names.len());
        fs::remove_dir_all(base).unwrap();
    }

    #[test]
    fn trash_roundtrip_and_name_conflict() {
        let base = std::env::temp_dir().join(format!("ark-trash-test-{}", std::process::id()));
        let trash = base.join("trash");
        let work = base.join("work");
        std::fs::create_dir_all(&trash).unwrap();
        std::fs::create_dir_all(work.join("sub")).unwrap();
        std::fs::write(work.join("sub").join("a.txt"), "hello").unwrap();

        // 1) 删除目录项 → 移入 trash
        let victim = work.join("sub");
        let in_trash = move_into_trash(&trash, &victim).unwrap();
        assert!(!victim.exists());
        assert!(in_trash.join("a.txt").exists());

        // 2) 原父目录被删 → 恢复时自动重建
        std::fs::remove_dir_all(&work).unwrap();
        let restored = restore_from_trash(&in_trash, &victim).unwrap();
        assert_eq!(restored, victim);
        assert_eq!(std::fs::read_to_string(victim.join("a.txt")).unwrap(), "hello");
        assert!(!in_trash.exists()); // 已从废纸篓移走

        // 3) 原位置被占用 → 追加 " 2"
        std::fs::write(work.join("b.txt"), "old").unwrap();
        let b_trash = move_into_trash(&trash, &work.join("b.txt")).unwrap();
        std::fs::write(work.join("b.txt"), "new").unwrap();
        let restored2 = restore_from_trash(&b_trash, &work.join("b.txt")).unwrap();
        assert!(restored2.ends_with("b 2.txt"));
        assert_eq!(std::fs::read_to_string(work.join("b.txt")).unwrap(), "new");

        // 4) 废纸篓里的项丢失 → 明确报错
        assert!(restore_from_trash(&trash.join("none.txt"), &work.join("none.txt")).is_err());

        std::fs::remove_dir_all(&base).unwrap();
    }

    /// 按修改时间排序发生在前端（tree-sort.ts），前提是列表把 mtime 带过来；
    /// 字段名一旦改掉前端会静默拿到 undefined，排序退化成"全按名"，所以钉死 JSON 形状。
    #[test]
    fn list_dir_carries_mtime() {
        let dir = std::env::temp_dir().join(format!("ark-mtime-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.txt"), "a").unwrap();

        let nodes = list_dir_inner(dir.to_str().unwrap(), false).unwrap();
        let a = nodes.iter().find(|n| n.name == "a.txt").unwrap();
        assert!(a.mtime > 0, "刚写的文件 mtime 必须非零");

        let v: serde_json::Value = serde_json::from_str(&serde_json::to_string(a).unwrap()).unwrap();
        assert_eq!(v["mtime"], a.mtime);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// 磁盘版本戳是「标签内容是否过期」的唯一判据，必须满足两条：
    /// 文件没动时戳稳定（否则每次巡检都白读一遍整文件）、文件改了戳必须变。
    /// 戳里带长度是因为部分文件系统的 mtime 只有秒级精度。
    #[test]
    fn disk_stamp_stable_until_file_changes() {
        let path = std::env::temp_dir().join(format!("ark-stamp-{}.txt", std::process::id()));
        std::fs::write(&path, "one").unwrap();
        let a = file_stamp_inner(path.to_str().unwrap());
        assert!(a.exists);
        assert_eq!(a.stamp, file_stamp_inner(path.to_str().unwrap()).stamp);
        assert_eq!(a.stamp, disk_stamp(&std::fs::metadata(&path).unwrap()));

        // 改写（含同长度改写）后必须换戳
        std::fs::write(&path, "two").unwrap();
        let same_len = file_stamp_inner(path.to_str().unwrap());
        assert_ne!(a.stamp, same_len.stamp, "同长度改写只能靠 mtime 分辨，戳必须变");
        std::fs::write(&path, "two plus more").unwrap();
        assert_ne!(a.stamp, file_stamp_inner(path.to_str().unwrap()).stamp);

        // 文件消失：exists=false（不是错误，前端保留已打开的内容）
        std::fs::remove_file(&path).unwrap();
        let gone = file_stamp_inner(path.to_str().unwrap());
        assert!(!gone.exists && gone.stamp.is_empty());
        // 目录同理，避免把"路径变成了目录"当成可读文件
        assert!(!file_stamp_inner(std::env::temp_dir().to_str().unwrap()).exists);
    }

    /// IPC 字段名就是前端读的名字（read_file.stamp / file_stamp.exists）：
    /// 一旦 serde 重命名或 skip 掉，前端会拿到 undefined 戳——症状是"外部改动永远发现不了"，
    /// 而这种静默失效不会有任何报错，所以在这里钉死。
    #[test]
    fn disk_stamp_json_shape_matches_frontend() {
        let fc = FileContent {
            binary: false,
            content: "x".to_string(),
            stamp: "1-2".to_string(),
        };
        let v: serde_json::Value = serde_json::from_str(&serde_json::to_string(&fc).unwrap()).unwrap();
        assert_eq!(v["stamp"], "1-2");
        assert_eq!(v["binary"], false);
        let st = FileStamp {
            exists: true,
            stamp: "1-2".to_string(),
        };
        let v: serde_json::Value = serde_json::from_str(&serde_json::to_string(&st).unwrap()).unwrap();
        assert_eq!(v["exists"], true);
        assert_eq!(v["stamp"], "1-2");
    }

    #[test]
    fn list_dir_returns_shallow_sorted_children() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
        let nodes = list_dir_inner(root, true).unwrap();
        assert!(!nodes.is_empty());
        // 顶层节点不应包含 root 自身或 .git
        assert!(nodes.iter().all(|n| !(n.kind == "dir" && n.path == root)));
        assert!(!nodes.iter().any(|n| n.name == ".git"));
        assert!(!nodes.iter().any(|n| n.name == ".DS_Store"));
        // 目录在前
        let first_file = nodes.iter().position(|n| n.kind == "file").unwrap();
        assert!(nodes[..first_file].iter().all(|n| n.kind == "dir"));
        // 模拟 tauri IPC 序列化
        let json = serde_json::to_string(&nodes).unwrap();
        assert!(!json.is_empty());
    }

    /// 批量重读：存在的目录返回列表（且按传入的状态图着色），已消失的目录返回
    /// None 而不是报错——文件树的增量刷新靠这个信号去剪掉失效缓存。
    #[test]
    fn list_dirs_reports_missing_dir_as_none() {
        let base = std::env::temp_dir().join(format!("ark-list-dirs-{}", std::process::id()));
        let src = base.join("src");
        std::fs::create_dir_all(src.join("sub")).unwrap();
        std::fs::write(src.join("a.txt"), "x").unwrap();
        let missing = base.join("gone");

        let mut status = HashMap::new();
        status.insert("a.txt".to_string(), "M".to_string());
        // 状态图的键是相对仓库根的路径，这里让 src 充当仓库根
        let nodes = list_dir_with_status(&src, Some(&src), &status).unwrap();
        assert_eq!(
            nodes.iter().find(|n| n.name == "a.txt").and_then(|n| n.status.clone()),
            Some("M".to_string())
        );
        // 目录项不参与 git 着色
        assert!(nodes.iter().find(|n| n.name == "sub").unwrap().status.is_none());

        let out = list_dirs_inner(
            vec![
                src.to_string_lossy().into_owned(),
                missing.to_string_lossy().into_owned(),
            ],
            false,
        );
        assert_eq!(out.len(), 2);
        assert!(out[0].nodes.is_some()); // 结果顺序与请求顺序一致
        assert!(out[1].nodes.is_none());
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn tree_excludes_vscode_and_os_junk_but_keeps_dotfiles() {
        assert!(is_tree_excluded_name(".git", true));
        assert!(is_tree_excluded_name(".svn", true));
        assert!(is_tree_excluded_name(".DS_Store", false));
        assert!(is_tree_excluded_name("Thumbs.db", false));
        assert!(is_tree_excluded_name("._README.md", false));
        assert!(!is_tree_excluded_name(".env", false));
        assert!(!is_tree_excluded_name(".vscode", true));
    }

    #[cfg(unix)]
    #[test]
    fn tree_status_keeps_user_paths_when_the_project_root_is_a_symlink() {
        let base = std::env::temp_dir().join(format!("ark-tree-alias-{}", std::process::id()));
        let root = base.join("repo");
        let alias = base.join("alias");
        std::fs::create_dir_all(root.join("src")).unwrap();
        let repo = git2::Repository::init(&root).unwrap();
        std::fs::write(root.join("src/new.txt"), "new").unwrap();
        std::os::unix::fs::symlink(&root, &alias).unwrap();
        let nodes = list_dir_inner(&alias.join("src").to_string_lossy(), true).unwrap();
        drop(repo);
        std::fs::remove_dir_all(&base).unwrap();
        let file = nodes.iter().find(|n| n.name == "new.txt").unwrap();
        assert_eq!(file.path, alias.join("src/new.txt").to_string_lossy());
        assert_eq!(file.status.as_deref(), Some("A"));
    }

    #[test]
    fn code_navigation_indexes_jvm_sources_and_skips_build_dirs() {
        let base = std::env::temp_dir().join(format!("ark-index-test-{}", std::process::id()));
        std::fs::create_dir_all(base.join("src/main/java/demo")).unwrap();
        std::fs::create_dir_all(base.join("build/generated")).unwrap();
        std::fs::write(
            base.join("src/main/java/demo/UserService.java"),
            "interface UserService {\n    HealthCheckResult health();\n    default void find() {}\n}",
        )
        .unwrap();
        std::fs::write(base.join("src/main/java/demo/App.kt"), "class App { fun run() {} }").unwrap();
        std::fs::write(base.join("build/generated/Noise.java"), "class Noise {}").unwrap();

        let indexed = index_source_files_inner(base.to_str().unwrap(), 20).unwrap();
        assert!(indexed.iter().any(|f| f.abs_path.ends_with("UserService.java")));
        assert!(indexed.iter().any(|f| f.abs_path.ends_with("App.kt")));
        assert!(!indexed.iter().any(|f| f.abs_path.ends_with("Noise.java")));
        let class_defs = find_code_definitions_inner(base.to_str().unwrap(), "UserService", None, 10).unwrap();
        let method_defs = find_code_definitions_inner(base.to_str().unwrap(), "find", Some("UserService"), 10).unwrap();
        let interface_method_defs =
            find_code_definitions_inner(base.to_str().unwrap(), "health", Some("UserService"), 10).unwrap();
        assert_eq!(class_defs.len(), 1);
        assert_eq!(method_defs.len(), 1);
        assert_eq!(interface_method_defs.len(), 1);
        assert!(is_method_definition("return health();", "health").is_none());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn list_dir_subdir_and_search() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
        let sub = format!("{root}/src-tauri/src");
        let nodes = list_dir_inner(&sub, true).unwrap();
        assert!(nodes.iter().any(|n| n.name == "git.rs"));

        let found = search_files_inner(root, "git.rs", 50, None).unwrap();
        assert!(found
            .iter()
            .any(|n| n.path.ends_with("src-tauri/src/git.rs")));

        let base = std::env::temp_dir().join(format!("ark-search-{}", std::process::id()));
        std::fs::create_dir_all(base.join("src")).unwrap();
        std::fs::create_dir_all(base.join("target/classes")).unwrap();
        std::fs::create_dir_all(base.join(".pnpm-store/v11/files/ab")).unwrap();
        std::fs::write(base.join("src/Needle.java"), "class Needle {}").unwrap();
        std::fs::write(base.join("src/Needle"), "exact").unwrap();
        std::fs::write(base.join("src/LongNeedleName.java"), "partial").unwrap();
        std::fs::write(base.join("target/classes/Needle.class"), "noise").unwrap();
        std::fs::write(
            base.join(".pnpm-store/v11/files/ab/3a829232b7078e3df"),
            "ENTITY_REPLACEMENT needle",
        )
        .unwrap();
        let filtered = search_files_inner(base.to_str().unwrap(), "Needle", 20, None).unwrap();
        assert!(filtered.iter().any(|n| n.path.ends_with("src/Needle.java")));
        assert!(!filtered.iter().any(|n| n.path.contains("target/classes")));
        let best = search_files_inner(base.to_str().unwrap(), "Needle", 1, None).unwrap();
        assert_eq!(best[0].name, "Needle");

        std::fs::write(
            base.join("src/First.java"),
            "COMMON needle\nsecond NEEDLE\n中文命中",
        )
        .unwrap();
        std::fs::write(base.join("src/Second.java"), "another Needle").unwrap();
        let spread = grep_files_inner(base.to_str().unwrap(), "needle", 20, 1, true, None).unwrap();
        assert_eq!(spread.iter().filter(|m| m.path.ends_with("First.java")).count(), 1);
        assert!(spread.iter().any(|m| m.path.ends_with("Second.java")));
        assert!(!spread.iter().any(|m| m.path.contains(".pnpm-store")));
        let unicode = grep_files_inner(base.to_str().unwrap(), "中文", 20, 20, true, None).unwrap();
        assert_eq!(unicode.len(), 1);
        assert_eq!(unicode[0].line, 3);
        let _ = std::fs::remove_dir_all(base);
    }

    /// 命中行超过 240 字符时必须把窗口开到**命中处**：旧实现从行首截断，
    /// 命中词落在 240 字符之后就被切掉了，列表里那行看起来跟查询毫无关系。
    #[test]
    fn grep_long_line_windows_around_match() {
        // 命中在行尾（前缀 300 个 x，远超 240）
        let tail_hit = format!("{}NEEDLE", "x".repeat(300));
        let shown = windowed_match_text(&tail_hit, "NEEDLE");
        assert!(shown.contains("NEEDLE"), "命中词必须出现在展示文本里：{shown}");
        assert!(shown.starts_with('…'), "前面被截断要能看出来：{shown}");
        assert!(shown.chars().count() <= MAX_GREP_LINE_CHARS + 2, "长度要受控：{shown}");

        // 命中在行首
        let head_hit = format!("NEEDLE{}", "y".repeat(300));
        let shown = windowed_match_text(&head_hit, "NEEDLE");
        assert!(shown.starts_with("NEEDLE"));
        assert!(shown.ends_with('…'));

        // 短行原样返回，不因为开窗而变形
        assert_eq!(windowed_match_text("short NEEDLE line", "needle"), "short NEEDLE line");

        // 中文命中不能被多字节切坏（char 边界）
        let cn = format!("{}标注工具{}", "中".repeat(300), "文".repeat(300));
        let shown = windowed_match_text(&cn, "标注");
        assert!(shown.contains("标注"), "中文命中词不能被切坏：{shown}");
    }
}
