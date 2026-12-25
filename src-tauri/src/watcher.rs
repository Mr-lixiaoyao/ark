use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use tauri::State;

use crate::logger::{self, LoggerState};

/// watcher 状态：当前监听器 + 事件通道（后台任务批量 emit 到前端）
pub struct WatcherState {
    /// 有界通道：高频变更时满则丢弃，不在内存无限堆积
    pub tx: mpsc::SyncSender<String>,
    /// 因通道满被丢弃的事件数：消费端发现它涨了就通知前端整树刷新兜底
    pub dropped: Arc<AtomicUsize>,
    pub windows: Mutex<HashMap<String, Arc<WindowWatch>>>,
}

impl WatcherState {
    fn slot(&self, label: &str) -> Result<Arc<WindowWatch>, String> {
        let mut windows = self.windows.lock().map_err(|e| e.to_string())?;
        Ok(windows.entry(label.to_owned()).or_default().clone())
    }

    pub fn forget(&self, label: &str) {
        if let Ok(mut windows) = self.windows.lock() {
            windows.remove(label);
        }
    }
}

#[derive(Default)]
pub struct WindowWatch {
    watcher: Mutex<Option<RecommendedWatcher>>,
    /// 每次 watch_project 领一个递增序号；异步创建完成时只有当前代的结果才能落位
    pub generation: WatchGeneration,
}

/// watcher 的「代数」：watch_project 先领号再在 spawn_blocking 里创建，完成后对号入座。
/// 旧代码认为「最后调用的一定最后完成」——错。A 项目目录大、创建慢，B 快，
/// 结果 A 后完成把 B 的监听覆盖掉（同时开始尾巴上还是旧监听器）；必须丢弃过期结果。
#[derive(Default)]
pub struct WatchGeneration(AtomicU64);

impl WatchGeneration {
    pub fn next(&self) -> u64 {
        self.0.fetch_add(1, Ordering::SeqCst) + 1
    }
    pub fn is_current(&self, generation: u64) -> bool {
        self.0.load(Ordering::SeqCst) == generation
    }
}

/// 构建产物/依赖/系统目录：监听它们只会制造无意义刷新。
/// 这份名单必须覆盖 `files.rs` 的 `is_skipped_dir`——索引会跳过的目录如果仍被
/// 监听，事件会持续灌进 2048 的有界通道并把真正要刷新的修改挤掉（曾漏掉
/// `.gradle`/`.m2`/`out`/`vendor`/`coverage`，表现为文件树长时间不更新）。
const IGNORED_DIRS: [&str; 30] = [
    ".git",
    ".svn",
    ".hg",
    "CVS",
    "node_modules",
    ".pnpm-store",
    ".yarn",
    ".turbo",
    "target",
    "dist",
    "build",
    "out",
    "vendor",
    "coverage",
    ".next",
    ".nuxt",
    ".vite",
    ".cache",
    ".gradle",
    ".m2",
    ".m2repo",
    ".idea",
    "Pods",
    "DerivedData",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    // is_skipped_dir 里有它、这里漏了：ruff 每次写缓存都会往 2048 有界通道灌事件，
    // 把真实修改挤掉、还会触发 fs://overflow 的全树刷新
    ".ruff_cache",
];

/// 只匹配「相对监听根」的路径分量。按绝对路径任意分量匹配时，项目本身落在
/// `~/dev/target/proj` 这类目录下会让整个项目的事件被误吞。
fn is_ignored(path: &Path, root: &Path) -> bool {
    if path.file_name().and_then(|n| n.to_str()) == Some(".DS_Store") {
        return true;
    }
    let rel = path.strip_prefix(root).unwrap_or(path);
    rel.components().any(|c| {
        let name = c.as_os_str().to_string_lossy();
        IGNORED_DIRS.iter().any(|d| name.as_ref() == *d)
    })
}

/// 切换监听的项目目录（前端选中项目时调用）
#[tauri::command]
pub async fn watch_project(
    window: tauri::WebviewWindow,
    state: State<'_, WatcherState>,
    logger: State<'_, LoggerState>,
    path: String,
) -> Result<(), String> {
    // 只替换发起请求的窗口；窗口关闭后在途的创建结果也不会把条目重新插回去。
    let slot = state.slot(window.label())?;
    let generation = slot.generation.next();
    let tx = state.tx.clone();
    let dropped = state.dropped.clone();

    let log_path = logger.path.clone();
    let log_lock = logger.lock.clone();
    let log_size = logger.size.clone();
    let root = PathBuf::from(&path);
    // 回调里要按监听根做相对路径判断，闭包捕获一份
    let ignore_root = root.clone();
    let build_root = root.clone();
    // FSEvents（macOS 上的推荐实现）的建立与递归登记要遍历整棵目录树，几万文件的
    // 项目实测数百毫秒。这段是同步阻塞代码，直接跑在 async 体里会占住 Tokio 的
    // async 线程（默认只有一个 worker 也是可能的），期间所有其它 IPC 都排在后面
    let watcher = tauri::async_runtime::spawn_blocking(move || {
        let mut watcher = notify::recommended_watcher(
            move |res: notify::Result<notify::Event>| match res {
        Ok(event) => {
            for p in event.paths {
                if is_ignored(&p, &ignore_root) {
                    continue;
                }
                // try_send：通道满（2048）时丢弃事件，但记一笔账——
                // 消费端据此 emit fs://overflow 让前端整树刷新兜底
                if tx.try_send(p.to_string_lossy().into_owned()).is_err() {
                    dropped.fetch_add(1, Ordering::Relaxed);
                }
            }
        }
                Err(e) => {
                    logger::write_line(
                        &log_path,
                        &log_lock,
                        &log_size,
                        "warn",
                        "watcher",
                        &format!("监听事件错误：{e}"),
                    );
                }
            },
        )
        .map_err(|e| format!("无法创建文件监听：{e}"))?;

        watcher
            .watch(&build_root, RecursiveMode::Recursive)
            .map_err(|e| format!("无法监听目录：{e}"))?;
        Ok::<_, String>(watcher)
    })
    .await
    .map_err(|e| e.to_string())??;

    {
        let mut guard = slot.watcher.lock().map_err(|e| e.to_string())?;
        // 创建期间已经又切了项目：本次结果已过期，丢弃（watcher 变量 drop 即停止监听），
        // 不覆盖更新一代的监听器。
        if !slot.generation.is_current(generation) {
            return Ok(());
        }
        *guard = Some(watcher);
    }
    logger::log(&logger, "info", "watcher", &format!("开始监听：{path}"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// files::SKIPPED_DIRS 里的目录名必须都在 watcher 名单里。
    /// 这两份名单是各写各的（watcher 在 std 侧监听、files 在遍历侧过滤），
    /// 漏一个的后果是那个目录（历史上是 .ruff_cache）里的缓存写入持续触发事件，
    /// 挤掉真实修改、还会让前端收到 fs://overflow 做整树刷新。
    #[test]
    fn ignored_dirs_covers_skipped_dirs() {
        for name in crate::files::SKIPPED_DIRS {
            assert!(
                IGNORED_DIRS.contains(name),
                "watcher 的 IGNORED_DIRS 漏了 {name}（files::SKIPPED_DIRS 里有）"
            );
        }
    }

    #[test]
    fn watch_slots_are_window_local() {
        let state = WatcherState {
            tx: mpsc::sync_channel(1).0,
            dropped: Default::default(),
            windows: Default::default(),
        };
        let a = state.slot("main").unwrap();
        let generation = a.generation.next();
        state.slot("main-2").unwrap().generation.next();
        assert!(state.slot("main").unwrap().generation.is_current(generation));
        state.forget("main");
        assert!(!Arc::ptr_eq(&a, &state.slot("main").unwrap()));
    }

    /// 快速切项目：先领号的 watcher 如果后完成，必须被丢弃（不能覆盖新一代的监听）。
    #[test]
    fn watch_generation_only_accepts_the_latest() {
        let generation = WatchGeneration::default();
        let slow = generation.next();
        let fast = generation.next();
        assert!(!generation.is_current(slow), "旧一代的异步结果必须作废");
        assert!(generation.is_current(fast), "最新一代才允许落位");
    }
}
