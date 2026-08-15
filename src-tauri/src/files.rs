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

// =====================================================================
// 文件树懒加载（VSCode 式：展开目录时只读一层）
// =====================================================================

struct StatusCache {
    root: PathBuf,
    at: Instant,
    /// Arc 包裹：大仓库着色图可能有上万条目，命中时 clone 整个 HashMap 是 O(n)，
    /// clone Arc 只是引用计数 +1
    map: std::sync::Arc<HashMap<String, String>>,
}

static STATUS_CACHE: OnceLock<Mutex<Option<StatusCache>>> = OnceLock::new();

/// 带 TTL 的 git 状态着色缓存；force 时跳过缓存重新全仓扫描
fn status_map_cached(root: &Path, force: bool) -> std::sync::Arc<HashMap<String, String>> {
    let guard = STATUS_CACHE.get().and_then(|m| m.lock().ok());
    if let Some(g) = guard.as_ref() {
        if !force {
            if let Some(c) = g.as_ref() {
                if c.root == root && c.at.elapsed() < STATUS_CACHE_TTL {
                    return c.map.clone();
                }
            }
        }
    }
    let map = std::sync::Arc::new(crate::git::status_map(root.to_string_lossy().as_ref()));
    if let Some(mut g) = guard {
        *g = Some(StatusCache {
            root: root.to_path_buf(),
            at: Instant::now(),
            map: map.clone(),
        });
    }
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

#[tauri::command]
pub async fn read_file(path: String) -> Result<FileContent, String> {
    tauri::async_runtime::spawn_blocking(move || {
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
