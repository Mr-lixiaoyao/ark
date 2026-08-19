mod ai;
mod files;
mod git;
mod logger;
mod menu;
mod poller;
mod projects;
mod secrets;
mod settings;
mod storage;
mod terminal;
mod watcher;

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub handle: AppHandle,
    /// 前端是否已挂载（就绪后关窗才交给前端做未保存确认，避免前端未就绪时无法退出）
    pub ui_ready: AtomicBool,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 单实例：重复启动时聚焦已有窗口
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let conn = storage::init(&data_dir.join("ark.db"))?;
            let db = Arc::new(Mutex::new(conn));
            let handle = app.handle().clone();
            app.manage(AppState {
                db: db.clone(),
                handle: handle.clone(),
                ui_ready: AtomicBool::new(false),
            });
            app.manage(logger::init_logger(&data_dir));
            logger::log(&app.state::<logger::LoggerState>(), "info", "app", "Ark 启动");

            app.manage(terminal::TerminalState {
                handle: handle.clone(),
                next_id: std::sync::Mutex::new(1),
                sessions: std::sync::Mutex::new(std::collections::HashMap::new()),
            });

            // macOS 应用菜单栏（关于 / 设置 / 编辑 / 窗口等标准项）
            app.set_menu(menu::build(app.handle())?)?;

            // 文件变化监听：watcher 回调 -> 通道 -> 后台任务 300ms 批量 emit 到前端。
            // 有界通道（2048）：高频变更（npm install/cargo build）时消费端跟不上也不会
            // 无限堆内存，满时丢弃的事件由下次 list_dir 全量读取兜底
            let (fs_tx, fs_rx) = std::sync::mpsc::sync_channel::<String>(2048);
            app.manage(watcher::WatcherState {
                tx: fs_tx,
                watcher: std::sync::Mutex::new(None),
            });
            // recv_timeout 是同步阻塞调用：跑在 async 任务里会永久占用一个 Tokio
            // worker 线程，必须放 spawn_blocking
            tauri::async_runtime::spawn_blocking(move || {
                let mut pending: Vec<String> = Vec::new();
                loop {
                    match fs_rx.recv_timeout(Duration::from_millis(300)) {
                        Ok(p) => pending.push(p),
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                            if !pending.is_empty() {
                                let _ = handle.emit("fs://changed", pending.clone());
                                pending.clear();
                            }
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                    }
                }
            });

            // 远程更新轮询：启动立即一轮，之后按 settings 间隔（默认 10 分钟）
            let poll_db = db.clone();
            let poll_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut first = true;
                loop {
                    if first {
                        first = false;
                    } else {
                        // DB 锁被毒化时兜底用默认间隔，绝不让轮询任务 panic 停摆
                        let secs = poll_db
                            .lock()
                            .map(|conn| poller::poll_interval_secs(&conn))
                            .unwrap_or(poller::DEFAULT_POLL_INTERVAL_SECS);
                        tokio::time::sleep(Duration::from_secs(secs)).await;
                    }
                    let _ = poller::poll_once(poll_db.clone(), poll_handle.clone()).await;
                }
            });

            Ok(())
        })
        // 菜单自定义项（设置/切换侧栏/切换面板）→ 转发给前端
        .on_menu_event(|app, event| {
            let id = event.id().0.as_str();
            match id {
                menu::MENU_SETTINGS
                | menu::MENU_TOGGLE_SIDEBAR
                | menu::MENU_TOGGLE_PANEL
                | menu::MENU_CLOSE_TAB
                | menu::MENU_CLOSE_WINDOW => {
                    let _ = app.emit(menu::MENU_EVENT, id);
                }
                _ => {}
            }
        })
        // 关窗保护：前端就绪后，关窗（Cmd+Q / 关闭按钮）先 prevent 并通知前端做未保存确认；
        // 前端确认后调用 app_close 真正销毁窗口。前端未就绪时直接放行，避免卡死无法退出。
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let ready = window
                    .state::<AppState>()
                    .ui_ready
                    .load(std::sync::atomic::Ordering::Acquire);
                if ready {
                    api.prevent_close();
                    let _ = window.emit("close://requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            projects::list_projects,
            projects::add_project,
            projects::remove_project,
            projects::touch_project,
            projects::get_git_info,
            git::discover_repos_cmd,
            files::list_dir,
            files::search_files,
            files::grep_files,
            files::index_source_files,
            files::path_type,
            files::read_file,
            files::write_file,
            files::create_file,
            files::create_dir,
            files::rename_path,
            files::delete_path,
            git::git_status_cmd,
            git::git_file_at_head_cmd,
            git::git_diff_file_cmd,
            git::git_log_cmd,
            git::git_branches_cmd,
            git::git_stage_cmd,
            git::git_unstage_cmd,
            git::git_commit_cmd,
            git::git_set_identity_cmd,
            git::git_store_credential_cmd,
            git::git_push_cmd,
            git::git_pull_cmd,
            git::git_switch_branch_cmd,
            git::git_create_branch_cmd,
            git::git_delete_branch_cmd,
            git::git_undo_commit_cmd,
            git::git_fetch_cmd,
            git::git_discard_cmd,
            git::git_remotes_cmd,
            git::git_add_remote_cmd,
            git::git_remove_remote_cmd,
            git::git_set_remote_url_cmd,
            git::git_push_upstream_cmd,
            git::git_rename_branch_cmd,
            watcher::watch_project,
            terminal::terminal_open,
            terminal::terminal_input,
            terminal::terminal_resize,
            terminal::terminal_close,
            ai::generate_commit_message,
            ai::ai_list_models,
            logger::log_add,
            logger::log_get,
            logger::log_clear,
            poller::check_remotes_now,
            settings::get_setting,
            settings::set_setting,
            secrets::secret_get,
            secrets::secret_set,
            secrets::secret_delete,
            ui_ready,
            app_close,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// 前端挂载完成通知（关窗保护依赖它）
#[tauri::command]
fn ui_ready(state: tauri::State<'_, AppState>) {
    state
        .ui_ready
        .store(true, std::sync::atomic::Ordering::Release);
}

/// 前端确认退出后真正销毁窗口（destroy 不触发 CloseRequested，避免死循环）
#[tauri::command]
fn app_close(handle: AppHandle) {
    // 退出前主动回收终端子进程：依赖 Drop 的 SIGHUP 顺序不保证，
    // 不 kill 的话强制退出时可能残留 shell 进程
    if let Some(term) = handle.try_state::<terminal::TerminalState>() {
        terminal::kill_all(&term);
    }
    if let Some(w) = handle.get_webview_window("main") {
        let _ = w.destroy();
    }
}
