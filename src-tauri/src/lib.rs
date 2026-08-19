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

use std::sync::{Arc, Mutex};
use std::time::Duration;

use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

/// 新建窗口的序号（首窗固定 label "main"，新窗依次 main-2 / main-3 …）
static WINDOW_SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(2);

pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub handle: AppHandle,
    /// 已就绪（前端挂载完成）的窗口 label 集合。
    /// 按窗口跟踪而非全局布尔：否则新窗口前端未挂载时关窗会被
    /// prevent_close 卡死（全局标志已被主窗口置位，事件却无人监听）
    pub ui_ready: Mutex<std::collections::HashSet<String>>,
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
                ui_ready: Mutex::new(std::collections::HashSet::new()),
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
        // 菜单自定义项（设置/切换侧栏/切换面板/关标签/关窗口/新建窗口）。
        // 多窗口下动作只发给当前聚焦的窗口（回退到首窗），避免两个窗口同时响应
        .on_menu_event(|app, event| {
            let id = event.id().0.as_str();
            match id {
                menu::MENU_NEW_WINDOW => {
                    if let Err(e) = open_new_window(app) {
                        eprintln!("新建窗口失败: {e}");
                    }
                }
                menu::MENU_SETTINGS
                | menu::MENU_TOGGLE_SIDEBAR
                | menu::MENU_TOGGLE_PANEL
                | menu::MENU_CLOSE_TAB
                | menu::MENU_CLOSE_WINDOW => {
                    // get_focused_window 需 unstable feature，改为遍历窗口找聚焦者
                    let target = app
                        .webview_windows()
                        .values()
                        .find(|w| w.is_focused().unwrap_or(false))
                        .cloned()
                        .or_else(|| app.get_webview_window("main"));
                    if let Some(w) = target {
                        // 同上：window.emit 会广播，必须 emit_to 精确投递，配合前端窗口级监听。
                        // 注意用 labeled(AnyLabel)：前端 getCurrentWindow().listen 注册的是
                        // Window target，而 webview_window target 不会与之匹配（事件将丢失）
                        let _ = w.emit_to(
                            tauri::EventTarget::labeled(w.label()),
                            menu::MENU_EVENT,
                            id,
                        );
                    }
                }
                _ => {}
            }
        })
        // 关窗保护：前端就绪后，关窗（Cmd+Q / 关闭按钮）先 prevent 并通知前端做未保存确认；
        // 前端确认后调用 app_close 真正销毁窗口。前端未就绪时直接放行，避免卡死无法退出。
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                let ready = window
                    .state::<AppState>()
                    .ui_ready
                    .lock()
                    .map(|s| s.contains(window.label()))
                    .unwrap_or(false);
                if ready {
                    api.prevent_close();
                    // 必须精确投递到本窗口：window.emit 是全局广播，
                    // 会让所有窗口的前端都收到 close://requested 而全部退出。
                    // 用 labeled(AnyLabel) 匹配前端 Window/WebviewWindow 两种监听方式
                    let _ = window.emit_to(
                        tauri::EventTarget::labeled(window.label()),
                        "close://requested",
                        (),
                    );
                }
            }
            // 窗口销毁后清理就绪记录，避免集合无限增长
            tauri::WindowEvent::Destroyed => {
                if let Ok(mut s) = window.state::<AppState>().ui_ready.lock() {
                    s.remove(window.label());
                }
            }
            _ => {}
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

/// 前端挂载完成通知（关窗保护依赖它），按窗口记录
#[tauri::command]
fn ui_ready(window: tauri::WebviewWindow, state: tauri::State<'_, AppState>) {
    if let Ok(mut s) = state.ui_ready.lock() {
        s.insert(window.label().to_string());
    }
}

/// 前端确认退出后真正销毁窗口（destroy 不触发 CloseRequested，避免死循环）。
/// 多窗口：销毁发起调用的窗口，而不是固定 "main"
#[tauri::command]
fn app_close(window: tauri::WebviewWindow) {
    let app = window.app_handle();
    // 终端会话全局共享：只在关闭最后一个窗口时回收，避免杀掉其他窗口正在用的终端
    if app.webview_windows().len() <= 1 {
        if let Some(term) = app.try_state::<terminal::TerminalState>() {
            terminal::kill_all(&term);
        }
    }
    let _ = window.destroy();
}

/// 新建窗口（文件菜单 → 新建窗口，⌘⇧N）：与主窗同尺寸/同标题栏样式
fn open_new_window(app: &AppHandle) -> tauri::Result<()> {
    let n = WINDOW_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let label = format!("main-{n}");
    let window = tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::App("index.html".into()))
        .title("")
        .inner_size(1200.0, 800.0)
        .min_inner_size(940.0, 600.0)
        .accept_first_mouse(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .traffic_light_position(tauri::Position::Logical(tauri::LogicalPosition::new(16.0, 14.0)))
        .build()?;
    let _ = window.set_focus();
    Ok(())
}
