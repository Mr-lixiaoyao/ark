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

/// 统一 walk 配置：.gitignore 过滤 + 显示点文件（.git 目录另行排除）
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

/// 列出单个目录的直接子项（.gitignore 过滤 + git 状态着色）
fn list_dir_inner(path: &str, force: bool) -> Result<Vec<TreeNode>, String> {
    let dir = PathBuf::from(path);
    if !dir.is_dir() {
        return Err("目录不存在".to_string());
    }
    let builder = walker_for(&dir, Some(1));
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
        if is_dir && entry.file_name().to_string_lossy() == ".git" {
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
            name: entry.file_name().to_string_lossy().into_owned(),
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

/// 按文件名搜索（懒加载树的查找入口）：递归遍历，返回匹配的文件（上限 limit）
fn search_files_inner(root: &str, query: &str, limit: usize) -> Result<Vec<TreeNode>, String> {
    let root_path = PathBuf::from(root);
    if !root_path.is_dir() {
        return Err("目录不存在".to_string());
    }
    let q = query.to_lowercase();
    let builder = walker_for(&root_path, None);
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
        if rel.components().any(|c| c.as_os_str() == ".git") {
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
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs"
    )
}

/// 索引路径中应跳过的目录（产物/依赖，避免污染 TS 解析）
fn is_skipped_dir(name: &str) -> bool {
    matches!(
        name,
        "node_modules" | ".git" | "dist" | "build" | "target" | ".next" | "out" | "vendor" | "coverage"
    )
}

const MAX_INDEX_FILE_BYTES: u64 = 512 * 1024;
const MAX_INDEX_TOTAL_BYTES: u64 = 24 * 1024 * 1024;

/// 项目 TS/JS 源文件索引（带内容）：Monaco TS worker 以此为虚拟文件系统，
/// 让打开文件能跨文件补全/跳转（仅含内容，不含 node_modules 等）。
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
pub async fn delete_path(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&path);
        let result = if p.is_dir() {
            std::fs::remove_dir_all(&p)
        } else {
            std::fs::remove_file(&p)
        };
        result.map_err(|e| format!("删除失败：{e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_dir_returns_shallow_sorted_children() {
        let root = concat!(env!("CARGO_MANIFEST_DIR"), "/..");
        let nodes = list_dir_inner(root, true).unwrap();
        assert!(!nodes.is_empty());
        // 顶层节点不应包含 root 自身或 .git
        assert!(nodes.iter().all(|n| !(n.kind == "dir" && n.path == root)));
        assert!(!nodes.iter().any(|n| n.name == ".git"));
        // 目录在前
        let first_file = nodes.iter().position(|n| n.kind == "file").unwrap();
        assert!(nodes[..first_file].iter().all(|n| n.kind == "dir"));
        // 模拟 tauri IPC 序列化
        let json = serde_json::to_string(&nodes).unwrap();
        assert!(!json.is_empty());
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
