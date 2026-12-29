mod ai;
mod app_icon;
mod clipboard;
mod connections;
mod files;
mod git;
mod hot_exit;
mod logger;
mod lsp;
mod menu;
mod odoc_trampoline;
mod poller;
mod projects;
mod secrets;
mod settings;
mod sftp;
mod ssh;
mod ssh_config;
mod ssh_groups;
mod storage;
mod terminal;
mod upload_source;
mod watcher;

use std::ptr::NonNull;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use objc2_app_kit::NSEvent;
use objc2_foundation::MainThreadMarker;
use rusqlite::Connection;
use tauri::{AppHandle, Emitter, Manager};

/// 新建窗口的序号（首窗固定 label "main"，新窗依次 main-2 / main-3 …）
static WINDOW_SEQ: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(2);

pub use clipboard::InternalClipboard;

/// Finder「打开方式」路径排队：odoc 事件可能在 setup 尚未执行（AppState
/// 还没 manage）时就到达——此前用 AppState 字段排队会因 state() panic
/// 导致进程 abort（崩溃栈：application_open_urls → panic_cannot_unwind）。
/// 静态队列在任意阶段都可用，首窗 ui_ready 后补发。
static PENDING_OPEN: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub struct AppState {
    pub db: Arc<Mutex<Connection>>,
    pub handle: AppHandle,
    pub connections: connections::ConnectionRegistry,
    /// 已就绪（前端挂载完成）的窗口 label 集合。
    /// 按窗口跟踪而非全局布尔：否则新窗口前端未挂载时关窗会被
    /// prevent_close 卡死（全局标志已被主窗口置位，事件却无人监听）
    pub ui_ready: Mutex<std::collections::HashSet<String>>,
    /// 应用内文件剪贴板；None = 空（粘贴回退读系统剪贴板）
    pub clipboard: Mutex<Option<InternalClipboard>>,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // odoc 接力：必须注册在 single-instance 之前——发现自己是被 LS 拉起的
        // 第二进程时，先接住「打开方式」事件再退出（见模块注释）
        .plugin(odoc_trampoline::init())
        // 单实例：重复启动时聚焦已有窗口；若本次启动携带了文件路径
        // （「打开方式」在 LS 解析异常时可能拉起第二进程），转发给现有实例
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_focus();
            }
            let paths: Vec<String> = args
                .iter()
                .skip(1)
                .filter(|a| !a.starts_with('-') && std::path::Path::new(a).exists())
                .cloned()
                .collect();
            if !paths.is_empty() {
                forward_opened(app, paths);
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
            let connections = connections::ConnectionRegistry::new(handle.clone());
            app.manage(AppState {
                db: db.clone(),
                handle: handle.clone(),
                connections,
                ui_ready: Mutex::new(std::collections::HashSet::new()),
                clipboard: Mutex::new(None),
            });
            app.manage(logger::init_logger(&data_dir));
            app.manage(hot_exit::HotExitState {
                path: data_dir.join("hot-exit.json"),
            });
            // 记录可执行文件实际路径：LaunchServices 注册了多份 Ark.app 副本时
            // （target/release 构建产物、/Applications 安装副本、DMG 挂载残留），
            // 「打开方式」事件只会投给 LS 认定的那份实例——此日志用于快速定位
            // “双击文件没反应”是跑错了哪份副本
            logger::log(
                &app.state::<logger::LoggerState>(),
                "info",
                "app",
                &format!(
                    "Ark 启动 exe={}",
                    std::env::current_exe().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default()
                ),
            );

            // 兜底：前端若 3s 内没上报 ui_ready（脚本异常等），也别让窗口一直藏着
            {
                let handle_show = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(3));
                    if let Some(win) = handle_show.get_webview_window("main") {
                        if !win.is_visible().unwrap_or(true) {
                            let _ = win.show();
                        }
                    }
                });
            }

            app.manage(terminal::TerminalState {
                next_id: std::sync::Mutex::new(1),
                sessions: std::sync::Mutex::new(std::collections::HashMap::new()),
            });
            app.manage(lsp::LspState::new(handle.clone()));

            // macOS 应用菜单栏（关于 / 设置 / 编辑 / 窗口等标准项）
            app.set_menu(menu::build(app.handle())?)?;
            // 标记标准"窗口"菜单（见函数注释）：muda 不设置 NSWindowMenu 标识
            let menu_ok = mark_window_menu();
            logger::log(
                &app.state::<logger::LoggerState>(),
                "info",
                "app",
                &format!("窗口菜单标记: {}", if menu_ok { "成功" } else { "未找到「窗口」菜单" }),
            );
            // 键事件监视器：菜单快捷键优先于 WKWebView（见函数注释）
            let monitor_ok = install_menu_key_monitor(app.handle());
            logger::log(
                &app.state::<logger::LoggerState>(),
                "info",
                "app",
                &format!("键事件监视器: {}", if monitor_ok { "已安装" } else { "安装失败" }),
            );
            // 监视器自检（见函数注释）：post 合成键事件，监视器若工作
            // 正常，run loop 起来后会记录一条 [keys] keyCode=105 日志
            if monitor_ok {
                post_monitor_self_test();
            }

            // 文件变化监听：watcher 回调 -> 通道 -> 后台任务批量 emit 到前端。
            // 有界通道（2048）：高频变更（npm install/cargo build）时消费端跟不上也不会
            // 无限堆内存；丢了多少记在 dropped 上，消费端据此通知前端整树刷新兜底
            let (fs_tx, fs_rx) = std::sync::mpsc::sync_channel::<String>(2048);
            let fs_dropped = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
            app.manage(watcher::WatcherState {
                tx: fs_tx,
                dropped: fs_dropped.clone(),
                windows: Default::default(),
            });
            // recv_timeout 是同步阻塞调用：跑在 async 任务里会永久占用一个 Tokio
            // worker 线程，必须放 spawn_blocking
            tauri::async_runtime::spawn_blocking(move || {
                // 批量窗口按「第一条事件到达的时刻 + FS_FLUSH_MS」算，而不是靠
                // recv_timeout 的超时分支：持续事件流下每次 recv 都成功返回，
                // 超时分支永远走不到，pending 会无限增长且一次都不 emit
                // （构建期间前端表现为「文件树彻底停更」）。
                const FS_FLUSH_MS: u64 = 300;
                const FS_IDLE_WAIT_MS: u64 = 1000;
                let mut pending: Vec<String> = Vec::new();
                let mut deadline: Option<std::time::Instant> = None;
                loop {
                    // 先判到点再收：否则事件源源不断时 deadline 再紧也轮不到 emit
                    if deadline.is_some_and(|d| std::time::Instant::now() >= d) {
                        if !pending.is_empty() {
                            let _ = handle.emit("fs://changed", std::mem::take(&mut pending));
                        }
                        deadline = None;
                        // 丢过事件：整树刷新 + 巡检已开标签，别让树停在旧状态
                        if fs_dropped.swap(0, std::sync::atomic::Ordering::Relaxed) > 0 {
                            let _ = handle.emit("fs://overflow", ());
                        }
                        continue;
                    }
                    let wait = match deadline {
                        Some(d) => d.saturating_duration_since(std::time::Instant::now()),
                        None => Duration::from_millis(FS_IDLE_WAIT_MS),
                    };
                    match fs_rx.recv_timeout(wait) {
                        Ok(p) => {
                            if deadline.is_none() {
                                deadline = Some(
                                    std::time::Instant::now() + Duration::from_millis(FS_FLUSH_MS),
                                );
                            }
                            pending.push(p);
                        }
                        Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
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
                | menu::MENU_CLOSE_WINDOW
                | menu::MENU_PASTE
                | menu::MENU_SAVE
                | menu::MENU_COMMAND_PALETTE
                | menu::MENU_VIEW_EXPLORER
                | menu::MENU_VIEW_GIT
                | menu::MENU_GLOBAL_SEARCH
                | menu::MENU_SELECT_ALL => {
                    // get_focused_window 需 unstable feature，改为遍历窗口找聚焦者
                    let target = app
                        .webview_windows()
                        .values()
                        .find(|w| w.is_focused().unwrap_or(false))
                        .cloned()
                        .or_else(|| app.get_webview_window("main"));
                    if let Some(w) = target {
                        // ⌘V 粘贴：先走原生 paste:（WKWebView 响应链），系统视为
                        // 用户发起的粘贴，读取剪贴板不触发 macOS 15.4+ 隐私确认框；
                        // 焦点不在编辑区时为 no-op，再由前端 pasteSignal 粘贴文件
                        if id == menu::MENU_PASTE {
                            clipboard::native_paste();
                        }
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
            #[cfg(target_os = "macos")]
            tauri::WindowEvent::DragDrop(event) => upload_source::capture(window.label(), event),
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
                #[cfg(target_os = "macos")]
                upload_source::clear(window.label());
                if let Some(state) = window.try_state::<watcher::WatcherState>() {
                    state.forget(window.label());
                }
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
            files::list_dirs,
            files::search_files,
            files::grep_files,
            files::index_source_files,
            files::find_code_definitions,
            lsp::lsp_detect,
            lsp::lsp_start,
            lsp::lsp_request,
            lsp::lsp_notify,
            lsp::lsp_stop,
            lsp::lsp_cleanup_idle,
            files::path_type,
            files::allow_asset_file,
            files::read_file,
            files::file_stamp,
            files::read_file_binary,
            files::doc_to_html,
            files::write_file,
            files::append_git_ignore,
            files::create_file,
            files::create_dir,
            files::rename_path,
            files::delete_path,
            files::restore_path,
            clipboard::clipboard_file_paths,
            clipboard::clipboard_set_files,
            clipboard::clipboard_get_files,
            clipboard::copy_into,
            clipboard::move_into,
            git::git_status_cmd,
            git::git_file_at_head_cmd,
            git::git_diff_file_cmd,
            git::git_log_cmd,
            git::git_commit_stats_cmd,
            git::git_commit_files_cmd,
            git::git_file_at_rev_cmd,
            git::git_merge_cmd,
            git::git_rebase_cmd,
            git::git_merge_continue_cmd,
            git::git_merge_abort_cmd,
            git::git_rebase_continue_cmd,
            git::git_rebase_abort_cmd,
            git::git_stash_push_cmd,
            git::git_stash_list_cmd,
            git::git_stash_apply_cmd,
            git::git_stash_pop_cmd,
            git::git_stash_drop_cmd,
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
            git::git_clone_cmd,
            git::git_discard_cmd,
            git::git_remotes_cmd,
            git::git_add_remote_cmd,
            git::git_remove_remote_cmd,
            git::git_set_remote_url_cmd,
            git::git_push_upstream_cmd,
            git::git_rename_branch_cmd,
            watcher::watch_project,
            ssh::ssh_hosts_list,
            ssh_groups::ssh_group_change,
            ssh::ssh_host_save,
            ssh::ssh_host_remove,
            ssh::ssh_hosts_reorder,
            ssh::ssh_host_touch,
            ssh::ssh_resolve,
            ssh::ssh_import_windterm,
            ssh_config::ssh_config_preview,
            ssh_config::ssh_import_config,
            connections::ssh_wait_online,
            connections::sftp_hold,
            connections::sftp_release,
            sftp::sftp_home,
            sftp::sftp_list,
            sftp::sftp_read_text,
            sftp::sftp_write_text,
            sftp::sftp_mkdir,
            sftp::sftp_create_file,
            sftp::sftp_rename,
            sftp::sftp_delete,
            sftp::sftp_download,
            sftp::sftp_upload,
            sftp::transfer_cancel,
            terminal::terminal_open,
            terminal::terminal_open_ssh,
            terminal::terminal_input,
            terminal::terminal_resize,
            terminal::terminal_close,
            ai::generate_commit_message,
            ai::ai_list_models,
            logger::log_add,
            logger::log_get,
            logger::log_clear,
            app_icon::set_app_icon,
            hot_exit::hot_exit_save,
            hot_exit::hot_exit_load,
            hot_exit::hot_exit_clear,
            poller::check_remotes_now,
            settings::get_setting,
            settings::set_setting,
            secrets::secret_get,
            secrets::secret_set,
            secrets::secret_delete,
            ui_ready,
            app_close,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // Finder「打开方式」/ 拖文件到 Dock 图标（macOS 转为 open 事件）
            if let tauri::RunEvent::Opened { urls } = event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                if !paths.is_empty() {
                    forward_opened(app, paths);
                }
            }
        });
}

/// 「打开方式」路径转发：有就绪窗口发给聚焦者（回退首窗），
/// 冷启动前端未挂载时排队（首窗 ui_ready 补发）。
/// 注意 odoc 可能在 setup 前到达：必须用 try_state / 静态队列，
/// 不能用 state()（未 manage 时会 panic，跨 extern "C" 直接 abort）
fn forward_opened(app: &AppHandle, paths: Vec<String>) {
    let log = |msg: String| {
        if let Some(l) = app.try_state::<logger::LoggerState>() {
            logger::log(&l, "info", "app", &msg);
        }
    };
    let ready = app
        .try_state::<AppState>()
        .map(|s| s.ui_ready.lock().map(|s| !s.is_empty()).unwrap_or(false))
        .unwrap_or(false);
    if ready {
        let target = app
            .webview_windows()
            .values()
            .find(|w| w.is_focused().unwrap_or(false))
            .cloned()
            .or_else(|| app.get_webview_window("main"));
        if let Some(w) = target {
            let _ = w.emit_to(
                tauri::EventTarget::labeled(w.label()),
                "open://paths",
                paths.clone(),
            );
            // Finder 在前，Ark 在后：不置前的话用户看不到文件已打开（"没反应"）
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
            log(format!("打开方式转发 → 窗口 {}: {paths:?}", w.label()));
            return;
        }
    }
    if let Ok(mut q) = PENDING_OPEN.lock() {
        q.extend(paths.clone());
    }
    log(format!("打开方式排队（前端未就绪）: {paths:?}"));
}

/// 安装 NSEvent 本地监视器：keyDown 事件先交给主菜单做键等效匹配，
/// 命中即消费。macOS 的键事件派发顺序是"key window（含 WKWebView）优先、
/// 主菜单其次"，WKWebView 会拦截大量带修饰键的组合（⌥⌃方向键等），
/// 导致菜单快捷键——尤其是系统注入到"窗口"菜单的「移到 <显示器名>」
/// 及其用户自定义快捷键——永远收不到键盘事件。
/// 监视器在事件进入正常派发前拦截，恢复与原生 app 一致的菜单优先级。
/// 用 objc2-app-kit 官方 API（此前手写 msg_send 传 block 的版本
/// 安装"成功"但回调从未触发）。
fn install_menu_key_monitor(app: &AppHandle) -> bool {
    use objc2_app_kit::{NSEvent, NSEventMask};

    let handle = app.clone();
    let block: block2::RcBlock<dyn Fn(NonNull<NSEvent>) -> *mut NSEvent> =
        block2::RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
            unsafe { menu_key_first(&handle, event) }
        });
    unsafe {
        let ok = NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::KeyDown,
            &block,
        )
        .is_some();
        if ok {
            // 块保活到进程结束（monitor 及 block 拷贝由 AppKit 持有）
            std::mem::forget(block);
        }
        ok
    }
}

/// 键事件先走主菜单键等效匹配；返回 null 表示事件已消费。
/// · ⌘Z / ⇧⌘Z 例外：放行给前端（文件删除撤销）和 WKWebView（文本撤销）
/// · ⌥⌃←/→：用户在系统设置为「移到 <显示器名>」配置的快捷键——先试
///   菜单键等效（系统注入项，注入是延迟的），未命中则自行移动窗口
unsafe fn menu_key_first(handle: &AppHandle, event: NonNull<NSEvent>) -> *mut NSEvent {
    use objc2_app_kit::{NSApplication, NSEventModifierFlags};

    let Some(mtm) = MainThreadMarker::new() else {
        return event.as_ptr();
    };
    let ev = unsafe { event.as_ref() };
    let flags = ev.modifierFlags();
    let cmd = flags.contains(NSEventModifierFlags::Command);
    let opt = flags.contains(NSEventModifierFlags::Option);
    let ctrl = flags.contains(NSEventModifierFlags::Control);
    let key_code = ev.keyCode();

    // 文本编辑快捷键交回 WKWebView/Monaco。若在这里通过主菜单执行，
    // AppKit 会把事件标记为已处理，但 Monaco 的隐藏 textarea 收不到命令；
    // 典型表现就是 ⌘A 菜单命中却无法全选。粘贴 ⌘V 仍走自定义菜单路由，
    // 因为非编辑区需要把 Finder 文件粘贴到文件树。
    if cmd && !opt && !ctrl {
        let chars = ev.charactersIgnoringModifiers();
        if let Some(s) = &chars {
            if matches!(s.to_string().as_str(), "c" | "x" | "z" | "f" | "g") {
                return event.as_ptr();
            }
        }
    }

    let app = NSApplication::sharedApplication(mtm);

    // ⌥⌃←/→（keyCode 123/124）：窗口移动快捷键，循环切换到相邻显示器。
    // 不再先试菜单键等效：系统「移到 <显示器>」项是懒注入的（首次打开
    // 窗口菜单才出现），注入前后行为不一致；且用户在系统设置里给这些
    // 项配的快捷键引用的显示器名可能已不存在（换显示器后失效），
    // 键等效永远匹配不上。循环语义下双屏 = 任意方向键都切到另一块屏，
    // 多屏 = 越过末尾回绕，保证每次按键都有可见反馈
    if opt && ctrl && !cmd && !shift_only_off(&flags) && (key_code == 123 || key_code == 124) {
        // 按住不放的自动重复不重复移动（一次按键一次切换）
        if ev.isARepeat() {
            return std::ptr::null_mut();
        }
        let moved = move_key_window(mtm, key_code == 124);
        log_keys(
            handle,
            key_code,
            &flags,
            if moved { "窗口已移动" } else { "无法移动（未找到当前显示器）" },
        );
        return std::ptr::null_mut();
    }

    // 其余按键：主菜单键等效优先于 WKWebView（与原生 app 一致）。
    // 只处理带 ⌘/⌥/⌃ 的组合：menu.rs 里没有"裸键"快捷键，而把普通打字键也丢给
    // 菜单系统会干扰输入法——中文输入法用 CapsLock 切中英文时，performKeyEquivalent
    // 会让这次切换以"原样提交预编辑"结束（拼音音节之间的分隔空格被写进终端；
    // 同样的操作在 Safari 里是规范化后提交的）。裸键一律直接放行。
    let handled = if cmd || opt || ctrl {
        app.mainMenu()
            .map(|m| m.performKeyEquivalent(ev))
            .unwrap_or(false)
    } else {
        false
    };

    // 诊断：带 ⌘/⌥/⌃ 的 keyDown 全记录（定位快捷键问题）；无修饰键的打字不记
    if cmd || opt || ctrl {
        log_keys(handle, key_code, &flags, if handled { "菜单命中" } else { "放行" });
    }

    if handled {
        std::ptr::null_mut()
    } else {
        event.as_ptr()
    }
}

/// 仅按住 ⇧（可能连带 ⌘）时视为"非纯 ⌥⌃"组合——用于排除 ⇧⌥⌃ 等变体
fn shift_only_off(flags: &objc2_app_kit::NSEventModifierFlags) -> bool {
    flags.contains(objc2_app_kit::NSEventModifierFlags::Shift)
}

/// 键事件诊断日志（keys 频道）
fn log_keys(handle: &AppHandle, key_code: u16, flags: &objc2_app_kit::NSEventModifierFlags, result: &str) {
    if let Some(l) = handle.try_state::<logger::LoggerState>() {
        logger::log(
            &l,
            "info",
            "keys",
            &format!("keyCode={key_code} flags={flags:?} → {result}"),
        );
    }
}

/// 监视器自检：向事件队列 post 一个合成的 ⌥⌃F13（keyCode 105，无任何
/// 菜单绑定，无副作用）keyDown。事件经 run loop → sendEvent 时本地监视器
/// 应能收到——若监视器链路正常，启动后日志会出现一条
/// `[keys] keyCode=105 flags=… → 放行`；没有该条说明监视器仍未被调用，
/// 可据此把"监视器未触发"与"快捷键被其他层拦截"两类问题区分开
fn post_monitor_self_test() {
    use objc2_app_kit::{NSApplication, NSEvent, NSEventModifierFlags, NSEventType};
    use objc2_foundation::{NSPoint, NSString};

    {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let ev =
            NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                NSEventType::KeyDown,
                NSPoint::new(0.0, 0.0),
                NSEventModifierFlags::Option | NSEventModifierFlags::Control,
                0.0,
                0,
                None,
                &NSString::from_str(""),
                &NSString::from_str(""),
                false,
                105, // F13
            );
        if let Some(ev) = ev {
            NSApplication::sharedApplication(mtm).postEvent_atStart(&ev, true);
        }
    }
}

/// ⌥⌃←/→：把聚焦窗口循环移到相邻显示器（保持尺寸与相对位置）。
/// 屏幕按全局坐标 (x, y) 排序（AppKit 坐标：原点在主屏左下，y 向上），
/// → 取序列中下一块（末尾回绕到首块），← 取上一块（首块回绕到末块）。
/// 双屏布局（含垂直堆叠）下任意方向键都切换到另一块屏。
fn move_key_window(mtm: MainThreadMarker, to_right: bool) -> bool {
    use objc2_app_kit::{NSApplication, NSScreen};
    use objc2_foundation::{NSPoint, NSRect, NSSize};

    {
        let app = NSApplication::sharedApplication(mtm);
        let Some(win) = app.keyWindow() else { return false };
        let Some(cur) = win.screen() else { return false };
        let mut screens: Vec<_> = NSScreen::screens(mtm).into_iter().collect();
        if screens.len() < 2 {
            return false;
        }
        // (x, y) 双键排序：先左右、再上下，顺序确定（不依赖 screens 返回顺序）
        screens.sort_by_key(|s| (s.frame().origin.x as i64, s.frame().origin.y as i64));
        let cur_frame = cur.frame();
        let Some(idx) = screens.iter().position(|s| s.frame() == cur_frame) else {
            return false;
        };
        // 循环取相邻屏：末尾→首块 / 首块→末尾
        let n = screens.len();
        let target = &screens[(idx + if to_right { 1 } else { n - 1 }) % n];
        let tgt = target.frame();
        let win_f = win.frame();
        // 相对位置映射：窗口在原屏的位置比例平移到目标屏
        let rel_x = (win_f.origin.x - cur_frame.origin.x) / cur_frame.size.width;
        let rel_y = (win_f.origin.y - cur_frame.origin.y) / cur_frame.size.height;
        // 尺寸保持（超出目标屏则截到目标屏大小）
        let size = NSSize::new(
            win_f.size.width.min(tgt.size.width),
            win_f.size.height.min(tgt.size.height),
        );
        // clamp 保证窗口完整落在目标屏内
        let x = (tgt.origin.x + rel_x * (tgt.size.width - size.width))
            .clamp(tgt.origin.x, tgt.origin.x + tgt.size.width - size.width);
        let y = (tgt.origin.y + rel_y * (tgt.size.height - size.height))
            .clamp(tgt.origin.y, tgt.origin.y + tgt.size.height - size.height);
        win.setFrame_display(NSRect::new(NSPoint::new(x, y), size), true);
        true
    }
}

/// 标记标准"窗口"菜单：设置 NSMenu identifier = NSWindowMenu 并赋给
/// NSApp.windowsMenu。muda（Tauri 菜单底层）不设置该标识，AppKit 无法
/// 识别自建的"窗口"子菜单，导致系统不会自动注入：
/// · 「移到 <显示器名>」多屏迁移项
/// · 窗口平铺 Move & Zoom（macOS 15+）
/// · 活动窗口列表（自动勾选当前窗口）
fn mark_window_menu() -> bool {
    use objc2_app_kit::{NSApplication, NSUserInterfaceItemIdentification};
    use objc2_foundation::NSString;

    {
        let Some(mtm) = MainThreadMarker::new() else { return false };
        let app = NSApplication::sharedApplication(mtm);
        let Some(main_menu) = app.mainMenu() else { return false };
        // 菜单标题须与 menu.rs 中子菜单标题一致
        let title = NSString::from_str("窗口");
        let Some(item) = main_menu.itemWithTitle(&title) else { return false };
        let Some(submenu) = item.submenu() else { return false };
        submenu.setIdentifier(Some(&NSString::from_str("NSWindowMenu")));
        app.setWindowsMenu(Some(&submenu));
        true
    }
}

/// 前端挂载完成通知（关窗保护依赖它），按窗口记录
#[tauri::command]
fn ui_ready(window: tauri::WebviewWindow, state: tauri::State<'_, AppState>) {
    if let Ok(mut s) = state.ui_ready.lock() {
        s.insert(window.label().to_string());
    }
    // 窗口创建时是隐藏的（tauri.conf.json 的 visible:false）：等前端把首帧画完再显示，
    // 否则会先看到 WKWebView 的白底、随后才变成主题色（启动白闪）。
    // macOS 上 set_background_color 需要 wry 的 transparent feature 才生效，不能靠它。
    if !window.is_visible().unwrap_or(true) {
        let _ = window.show();
        let _ = window.set_focus();
    }
    // 冷启动期间排队的「打开方式」路径：首窗就绪即补发（静态队列见定义处注释）
    let mut pending: Vec<String> = Vec::new();
    if let Ok(mut q) = PENDING_OPEN.lock() {
        pending.append(&mut q);
    }
    if !pending.is_empty() {
        let _ = window.emit_to(
            tauri::EventTarget::labeled(window.label()),
            "open://paths",
            pending,
        );
        // 冷启动排队路径补发后同样置前（启动时 Finder 还挡在前面）
        let _ = window.show();
        let _ = window.set_focus();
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
        if let Some(lsp) = app.try_state::<lsp::LspState>() {
            lsp::kill_all(&lsp);
        }
        if let Some(app_state) = app.try_state::<AppState>() {
            app_state.connections.shutdown_all();
        }
        crate::ssh::cleanup_control_dir();
    }
    let _ = window.destroy();
}

/// 新建窗口（文件菜单 → 新建窗口，⌘⇧N）：与主窗同尺寸/同标题栏样式
fn open_new_window(app: &AppHandle) -> tauri::Result<()> {
    let n = WINDOW_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let label = format!("main-{n}");
    let window = tauri::WebviewWindowBuilder::new(app, &label, tauri::WebviewUrl::App("index.html".into()))
        .title("")
        // 与主窗口一致：先隐藏，等前端 ui_ready 再显示，避免白底闪一下
        .visible(false)
        .inner_size(1200.0, 800.0)
        .min_inner_size(940.0, 600.0)
        .accept_first_mouse(true)
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        // tao 的 y 语义：红绿灯中心距窗口顶 ≈ y-3（容器高=12+y，按钮距容器底约 9）。
        // 44px 标题栏中心在 22 → y=25 使红绿灯与导航行/搜索框垂直居中对齐
        .traffic_light_position(tauri::Position::Logical(tauri::LogicalPosition::new(16.0, 25.0)))
        .build()?;
    let _ = window.set_focus();
    Ok(())
}
