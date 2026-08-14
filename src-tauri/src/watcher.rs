use std::path::Path;
use std::sync::mpsc;
use std::sync::Mutex;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use tauri::State;

use crate::logger::{self, LoggerState};

/// watcher 状态：当前监听器 + 事件通道（后台任务批量 emit 到前端）
pub struct WatcherState {
    pub tx: mpsc::Sender<String>,
    pub watcher: Mutex<Option<RecommendedWatcher>>,
}

/// 构建产物/依赖/系统目录：文件树本就按 .gitignore 过滤，监听它们只会制造无意义刷新
const IGNORED_DIRS: [&str; 15] = [
    ".git",
    "node_modules",
    "target",
    "dist",
    "build",
    ".vite",
    ".next",
    ".nuxt",
    ".cache",
    ".idea",
    ".svn",
    ".venv",
    "venv",
    "__pycache__",
    "Pods",
];

fn is_ignored(path: &Path) -> bool {
    if path.file_name().and_then(|n| n.to_str()) == Some(".DS_Store") {
        return true;
    }
    path.components().any(|c| {
        let name = c.as_os_str().to_string_lossy();
        IGNORED_DIRS.iter().any(|d| name.as_ref() == *d)
    })
}

/// 切换监听的项目目录（前端选中项目时调用）
#[tauri::command]
pub async fn watch_project(
    state: State<'_, WatcherState>,
    logger: State<'_, LoggerState>,
    path: String,
) -> Result<(), String> {
    let mut guard = state.watcher.lock().map_err(|e| e.to_string())?;
    *guard = None; // drop 旧监听器

    let tx = state.tx.clone();
    let log_path = logger.path.clone();
    let log_lock = logger.lock.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| match res {
        Ok(event) => {
            for p in event.paths {
                if is_ignored(&p) {
                    continue;
                }
                let _ = tx.send(p.to_string_lossy().into_owned());
            }
        }
        Err(e) => {
            logger::write_line(&log_path, &log_lock, "warn", "watcher", &format!("监听事件错误：{e}"));
        }
    })
    .map_err(|e| format!("无法创建文件监听：{e}"))?;

    watcher
        .watch(Path::new(&path), RecursiveMode::Recursive)
        .map_err(|e| format!("无法监听目录：{e}"))?;
    *guard = Some(watcher);
    logger::log(&logger, "info", "watcher", &format!("开始监听：{path}"));
    Ok(())
}
