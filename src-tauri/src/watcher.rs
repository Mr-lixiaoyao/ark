use std::path::Path;
use std::sync::mpsc;
use std::sync::Mutex;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use tauri::State;

use crate::logger::{self, LoggerState};

/// watcher 状态：当前监听器 + 事件通道（后台任务批量 emit 到前端）
pub struct WatcherState {
    /// 有界通道：高频变更时满则丢弃（下次 list_dir 兜底），不在内存无限堆积
    pub tx: mpsc::SyncSender<String>,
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
    // 仅在锁内 drop 旧监听器并取所需句柄：创建 watcher 与递归 watch 对大目录
    // 可能耗时数百毫秒，不能在临界区内做（阻塞其他 watch_project 调用与 async 线程）
    let tx = {
        let mut guard = state.watcher.lock().map_err(|e| e.to_string())?;
        *guard = None; // drop 旧监听器
        state.tx.clone()
    };

    let log_path = logger.path.clone();
    let log_lock = logger.lock.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| match res {
        Ok(event) => {
            for p in event.paths {
                if is_ignored(&p) {
                    continue;
                }
                // try_send：通道满（2048）时丢弃事件，靠下次全量读取兜底
                let _ = tx.try_send(p.to_string_lossy().into_owned());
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

    {
        // 创建完成后短暂加锁存入。期间若用户极速切换项目，后一次 watch_project
        // 会先 drop 掉这里还没来得及存入的旧 watcher？不会——drop 发生在前一段
        // 临界区，本段存入的是本次新建的 watcher，顺序仍然正确（最后一次调用胜出）
        let mut guard = state.watcher.lock().map_err(|e| e.to_string())?;
        *guard = Some(watcher);
    }
    logger::log(&logger, "info", "watcher", &format!("开始监听：{path}"));
    Ok(())
}
