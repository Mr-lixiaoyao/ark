use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use ignore::WalkBuilder;
use serde::Serialize;

/// M1 只读预览的最大文件大小（2 MB）
pub const MAX_PREVIEW_BYTES: u64 = 2 * 1024 * 1024;

/// git 状态着色缓存有效期：展开目录时复用，避免每次展开都全仓扫描
const STATUS_CACHE_TTL: Duration = Duration::from_secs(30);

#[derive(Serialize, Clone)]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    /// "dir" | "file"
    pub kind: String,
    /// git 状态字母（A/M/D/C），仅文件且项目为 git 仓库时存在
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

#[derive(Serialize)]
pub struct FileContent {
    pub binary: bool,
    pub content: String,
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

struct StatusEntry {
    at: Instant,
    /// Arc 包裹：大仓库着色图可能有上万条目，命中时 clone 整个 HashMap 是 O(n)，
    /// clone Arc 只是引用计数 +1
    map: std::sync::Arc<HashMap<String, String>>,
}

/// 按仓库根缓存的 git 状态着色图（支持一个项目内含多个 git 仓库，各自一份缓存）
static STATUS_CACHE: OnceLock<Mutex<HashMap<PathBuf, StatusEntry>>> = OnceLock::new();

/// 带 TTL 的 git 状态着色缓存（按仓库根分桶）；force 时跳过缓存重新全仓扫描
fn status_map_cached(root: &Path, force: bool) -> std::sync::Arc<HashMap<String, String>> {
    let mut map_guard = STATUS_CACHE.get_or_init(Default::default).lock().unwrap();
    if !force {
        if let Some(e) = map_guard.get(root) {
            if e.at.elapsed() < STATUS_CACHE_TTL {
                return e.map.clone();
            }
        }
    }
    let map = std::sync::Arc::new(crate::git::status_map(root.to_string_lossy().as_ref()));
    map_guard.insert(
        root.to_path_buf(),
        StatusEntry {
            at: Instant::now(),
            map: map.clone(),
        },
    );
    map
}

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

/// 列出单个目录的直接子项（显示全部条目 + git 状态着色）
fn list_dir_inner(path: &str, force: bool) -> Result<Vec<TreeNode>, String> {
    let dir = PathBuf::from(path);
    if !dir.is_dir() {
        return Err("目录不存在".to_string());
    }
    let builder = tree_walker(&dir, Some(1));
    let repo_root = repo_workdir(&dir);
    let status_map = repo_root
        .as_deref()
        .map(|r| status_map_cached(r, force))
        .unwrap_or_default();

    let mut nodes = Vec::new();
    for entry in builder.build() {
        let Ok(entry) = entry else { continue };
        let ep = entry.path();
        let Ok(rel) = ep.strip_prefix(&dir) else { continue };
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
            repo_root
                .as_deref()
                .and_then(|r| ep.strip_prefix(r).ok())
                .and_then(|r| status_map.get(&r.to_string_lossy().into_owned()).cloned())
        };
        nodes.push(TreeNode {
            name: name.into_owned(),
            path: ep.to_string_lossy().into_owned(),
            kind: if is_dir { "dir" } else { "file" }.to_string(),
            status,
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

/// 按文件名搜索（懒加载树的查找入口）：递归遍历全部条目（含 .gitignore 忽略），
/// 返回匹配的文件（上限 limit）
fn search_files_inner(root: &str, query: &str, limit: usize) -> Result<Vec<TreeNode>, String> {
    let root_path = PathBuf::from(root);
    if !root_path.is_dir() {
        return Err("目录不存在".to_string());
    }
    let q = query.to_lowercase();
    let builder = tree_walker(&root_path, None);
    let repo_root = repo_workdir(&root_path);
    let status_map = repo_root
        .as_deref()
        .map(|r| status_map_cached(r, false))
        .unwrap_or_default();

    let mut out = Vec::new();
    for entry in builder.build() {
        if out.len() >= limit {
            break;
        }
        let Ok(entry) = entry else { continue };
        let ep = entry.path();
        let Ok(rel) = ep.strip_prefix(&root_path) else { continue };
        if rel.as_os_str().is_empty() {
            continue;
        }
        if rel.components().any(|c| {
            let name = c.as_os_str().to_string_lossy();
            is_tree_excluded_name(&name, true) || is_tree_excluded_name(&name, false)
        }) {
            continue;
        }
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        let name = entry.file_name().to_string_lossy();
        if is_dir || !name.to_lowercase().contains(&q) {
            continue;
        }
        let status = repo_root
            .as_deref()
            .and_then(|r| ep.strip_prefix(r).ok())
            .and_then(|r| status_map.get(&r.to_string_lossy().into_owned()).cloned());
        out.push(TreeNode {
            name: name.into_owned(),
            path: ep.to_string_lossy().into_owned(),
            kind: "file".to_string(),
            status,
        });
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

#[tauri::command]
pub async fn list_dir(path: String, force: bool) -> Result<Vec<TreeNode>, String> {
    tauri::async_runtime::spawn_blocking(move || list_dir_inner(&path, force))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn search_files(
    path: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<TreeNode>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        search_files_inner(&path, &query, limit.unwrap_or(200))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 内容搜索跳过大于该大小的文件（避免读大产物/二进制）
const MAX_GREP_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// 命中行文本最大展示字符数（超出截断加省略号）
const MAX_GREP_LINE_CHARS: usize = 240;

/// 全局内容搜索（⌘⇧F）：.gitignore 过滤 + 跳过二进制/大文件，逐行子串匹配（不区分大小写）
fn grep_files_inner(root: &str, query: &str, limit: usize) -> Result<Vec<GrepMatch>, String> {
    let root_path = PathBuf::from(root);
    if !root_path.is_dir() {
        return Err("目录不存在".to_string());
    }
    let q = query.to_lowercase();
    if q.is_empty() {
        return Err("搜索内容为空".to_string());
    }
    let builder = walker_for(&root_path, None);

    let mut out = Vec::new();
    for entry in builder.build() {
        if out.len() >= limit {
            break;
        }
        let Ok(entry) = entry else { continue };
        let ep = entry.path();
        let Some(ft) = entry.file_type() else { continue };
        if !ft.is_file() {
            continue;
        }
        let Ok(rel) = ep.strip_prefix(&root_path) else { continue };
        if rel.components().any(|c| c.as_os_str() == ".git") {
            continue;
        }
        let Ok(meta) = std::fs::metadata(ep) else { continue };
        if meta.len() > MAX_GREP_FILE_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(ep) else { continue };
        if bytes.iter().take(8192).any(|&b| b == 0) {
            continue; // 二进制
        }
        let content = String::from_utf8_lossy(&bytes);
        let rel_path = rel.to_string_lossy().into_owned();
        let abs_path = ep.to_string_lossy().into_owned();
        for (i, line_raw) in content.lines().enumerate() {
            let line = line_raw.trim_end();
            if line.to_lowercase().contains(&q) {
                let text: String = if line.chars().count() > MAX_GREP_LINE_CHARS {
                    let truncated: String = line.chars().take(MAX_GREP_LINE_CHARS).collect();
                    format!("{truncated}…")
                } else {
                    line.to_string()
                };
                out.push(GrepMatch {
                    path: rel_path.clone(),
                    abs_path: abs_path.clone(),
                    line: i + 1,
                    text,
                });
                if out.len() >= limit {
                    break;
                }
            }
        }
    }
    out.sort_by(|a, b| a.path.cmp(&b.path).then(a.line.cmp(&b.line)));
    Ok(out)
}

#[tauri::command]
pub async fn grep_files(
    path: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<GrepMatch>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        grep_files_inner(&path, &query, limit.unwrap_or(500))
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

/// 索引路径中应跳过的目录（产物/依赖，避免污染 TS 解析）
fn is_skipped_dir(name: &str) -> bool {
    matches!(
        name,
        "node_modules" | ".git" | ".idea" | ".gradle" | ".m2" | ".m2repo" | "dist" | "build" | "target" | ".next" | "out" | "vendor" | "coverage"
    )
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
    if prefix.contains('=') || prefix.ends_with('.') || rejected.iter().any(|x| prefix == *x) {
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

#[tauri::command]
pub async fn read_file(path: String) -> Result<FileContent, String> {    tauri::async_runtime::spawn_blocking(move || {
        let meta = std::fs::metadata(&path).map_err(|e| format!("无法读取文件：{e}"))?;
        if !meta.is_file() {
            return Err("不是文件".to_string());
        }
        if meta.len() > MAX_PREVIEW_BYTES {
            return Err(format!(
                "文件过大（{} MB），M1 仅支持预览不超过 2 MB 的文件",
                meta.len() / 1024 / 1024
            ));
        }
        let bytes = std::fs::read(&path).map_err(|e| format!("无法读取文件：{e}"))?;
        // 前 8 KB 含 NUL 字节视为二进制
        if bytes.iter().take(8192).any(|&b| b == 0) {
            return Ok(FileContent {
                binary: true,
                content: String::new(),
            });
        }
        Ok(FileContent {
            binary: false,
            content: String::from_utf8_lossy(&bytes).into_owned(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn write_file(path: String, content: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::write(&path, content).map_err(|e| format!("保存失败：{e}"))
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
        if path.exists() {
            return Err("同名文件已存在".to_string());
        }
        std::fs::write(&path, "").map_err(|e| format!("创建失败：{e}"))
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
pub async fn rename_path(path: String, new_name: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !valid_name(&new_name) {
            return Err("文件名不合法".to_string());
        }
        let p = Path::new(&path);
        let parent = p.parent().ok_or_else(|| "无法解析路径".to_string())?;
        let target = parent.join(&new_name);
        if target.exists() {
            return Err("同名文件已存在".to_string());
        }
        std::fs::rename(&p, &target).map_err(|e| format!("重命名失败：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
/// 删除：移入用户废纸篓（~/.Trash，Finder 可见），返回废纸篓内实际路径
/// （供前端 ⌘Z 撤销时移回原位置）。同名冲突时追加纳秒时间戳。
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
    if !p.exists() {
        return Err(format!("路径不存在：{}", p.display()));
    }
    std::fs::create_dir_all(trash).map_err(|e| format!("无法访问废纸篓：{e}"))?;
    let name = p
        .file_name()
        .ok_or("无效路径")?
        .to_string_lossy()
        .into_owned();
    let mut target = trash.join(&name);
    if target.exists() {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        target = trash.join(format!("{name}.{ts}"));
    }
    // 同卷 rename 瞬时完成；跨卷（外接盘项目）回退为复制后删除
    if std::fs::rename(p, &target).is_err() {
        crate::clipboard::copy_recursive(p, &target).map_err(|e| format!("移入废纸篓失败：{e}"))?;
        let removed = if p.is_dir() {
            std::fs::remove_dir_all(p)
        } else {
            std::fs::remove_file(p)
        };
        removed.map_err(|e| format!("移入废纸篓失败：{e}"))?;
    }
    Ok(target)
}

/// 把废纸篓中的 src 移回 original（父目录缺失自动重建，占用时追加序号）
fn restore_from_trash(src: &Path, orig: &Path) -> Result<PathBuf, String> {
    if !src.exists() {
        return Err("废纸篓中已找不到该项（可能已被清空）".to_string());
    }
    let parent = orig.parent().ok_or("无效的原始路径")?;
    std::fs::create_dir_all(parent).map_err(|e| format!("无法重建原目录：{e}"))?;
    // 原位置被占用 → "name 2.ext"
    let name = orig
        .file_name()
        .ok_or("无效的原始路径")?
        .to_string_lossy()
        .into_owned();
    let (stem, ext) = match name.rsplit_once('.') {
        Some((s, e)) if !e.is_empty() => (s.to_string(), format!(".{e}")),
        _ => (name, String::new()),
    };
    let mut target = orig.to_path_buf();
    let mut i = 2;
    while target.exists() {
        target = parent.join(format!("{stem} {i}{ext}"));
        i += 1;
    }
    if std::fs::rename(src, &target).is_err() {
        crate::clipboard::copy_recursive(src, &target).map_err(|e| format!("恢复失败：{e}"))?;
        let removed = if src.is_dir() {
            std::fs::remove_dir_all(src)
        } else {
            std::fs::remove_file(src)
        };
        removed.map_err(|e| format!("恢复失败：{e}"))?;
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::*;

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

        let found = search_files_inner(root, "git.rs", 50).unwrap();
        assert!(found
            .iter()
            .any(|n| n.path.ends_with("src-tauri/src/git.rs")));
    }
}
