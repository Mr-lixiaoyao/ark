use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use tauri::{AppHandle, Emitter, State};

use crate::logger::{self, LoggerState};

/// 内嵌终端：多会话管理（每个会话一个 id，前端标签页一一对应）
pub struct TerminalState {
    pub handle: AppHandle,
    pub next_id: Mutex<u32>,
    pub sessions: Mutex<HashMap<u32, Session>>,
}

pub struct Session {
    master: Box<dyn MasterPty + Send>,
    child: Box<dyn Child + Send + Sync>,
    /// writer 单独用 Arc<Mutex> 包裹：terminal_input 克隆 Arc 后立刻释放全局
    /// sessions 锁再写。PTY 写入在子进程不读输入时会阻塞（cat 大文件 / 暂停的
    /// less），若在全局锁临界区内写会卡死所有会话的 open/close/resize/input
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
}

fn spawn_session(
    handle: &AppHandle,
    id: u32,
    path: &str,
    rows: u16,
    cols: u16,
) -> Result<Session, String> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| format!("创建 PTY 失败：{e}"))?;

    // 用登录 shell：GUI 启动的应用没有完整用户环境（PATH 缺少 homebrew 等），
    // -l 会加载 profile；macOS 兜底 /bin/zsh（Finder 启动时 SHELL 环境变量为空）
    let shell = std::env::var("SHELL").unwrap_or_else(|_| {
        if cfg!(target_os = "macos") {
            "/bin/zsh".to_string()
        } else {
            "sh".to_string()
        }
    });
    let mut cmd = CommandBuilder::new(shell);
    cmd.arg("-l");
    cmd.cwd(path);

    // 显式注入终端/语言环境：从访达启动的 .app 没有 TERM/LANG（dev 从终端启动才有）。
    // 缺 TERM 会让 zsh 无法正确初始化 ZLE 行编辑器，导致「输入一个字符回显多个、
    // 退格失效」；且 pty 的输出目标是 xterm.js，TERM 恒为 xterm-256color 才正确
    //（即便 dev 里外层是 tmux/screen，也应以 xterm.js 为准）。
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    if std::env::var_os("LANG").is_none() {
        cmd.env("LANG", "en_US.UTF-8");
    }
    if std::env::var_os("LC_CTYPE").is_none() {
        cmd.env("LC_CTYPE", "en_US.UTF-8");
    }

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("启动 shell 失败：{e}"))?;
    drop(pair.slave);

    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| e.to_string())?;

    // 读线程：PTY 输出 -> terminal://output { id, data } -> 前端对应 xterm。
    // 8KB 块边界可能把一个多字节 UTF-8 字符切成两半，用 carry 缓存不完整序列，
    // 与下一块拼接后再解码，避免中文/emoji 输出出现乱码。
    // 用独立 OS 线程而非 spawn_blocking：读循环永不返回，spawn_blocking 会永久
    // 占用 Tokio 阻塞池线程（默认 512），多开会耗尽池子拖垮 DB/git 等阻塞任务
    let handle = handle.clone();
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut carry: Vec<u8> = Vec::new();
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut chunk = Vec::with_capacity(carry.len() + n);
                    chunk.extend_from_slice(&carry);
                    chunk.extend_from_slice(&buf[..n]);
                    carry.clear();
                    let cut = match std::str::from_utf8(&chunk) {
                        Ok(_) => chunk.len(),
                        Err(e) => e.valid_up_to(),
                    };
                    if cut == 0 {
                        // 无法与后续字节拼成合法序列（非法字节开头），按替换字符输出，
                        // 避免 carry 无限增长
                        let data = String::from_utf8_lossy(&chunk).to_string();
                        let _ = handle.emit("terminal://output", json!({ "id": id, "data": data }));
                    } else {
                        if cut < chunk.len() {
                            carry.extend_from_slice(&chunk[cut..]);
                        }
                        let data = String::from_utf8_lossy(&chunk[..cut]).to_string();
                        let _ = handle.emit("terminal://output", json!({ "id": id, "data": data }));
                    }
                }
            }
        }
    });

    Ok(Session {
        master: pair.master,
        child,
        writer: Arc::new(Mutex::new(writer)),
    })
}

/// 在指定目录新开一个终端会话，返回会话 id
#[tauri::command]
pub async fn terminal_open(
    state: State<'_, TerminalState>,
    logger: State<'_, LoggerState>,
    path: String,
    rows: Option<u16>,
    cols: Option<u16>,
) -> Result<u32, String> {
    let mut next = state.next_id.lock().map_err(|e| e.to_string())?;
    let id = *next;
    *next += 1;
    drop(next);

    let session = spawn_session(&state.handle, id, &path, rows.unwrap_or(24), cols.unwrap_or(80))?;
    state
        .sessions
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, session);
    logger::log(&logger, "info", "terminal", &format!("会话 #{id} 打开：{path}"));
    Ok(id)
}

/// 写入终端输入（键盘 / 粘贴）。克隆 writer 句柄后立刻释放全局锁，
/// 阻塞写不再影响其他会话的任何操作
#[tauri::command]
pub async fn terminal_input(
    state: State<'_, TerminalState>,
    id: u32,
    data: String,
) -> Result<(), String> {
    let writer = {
        let guard = state.sessions.lock().map_err(|e| e.to_string())?;
        guard.get(&id).map(|s| s.writer.clone())
    };
    let Some(writer) = writer else {
        return Ok(());
    };
    let mut w = writer.lock().map_err(|e| e.to_string())?;
    w.write_all(data.as_bytes())
        .and_then(|_| w.flush())
        .map_err(|e| e.to_string())
}

/// 调整指定会话的 PTY 尺寸
#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, TerminalState>,
    id: u32,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    let guard = state.sessions.lock().map_err(|e| e.to_string())?;
    let Some(session) = guard.get(&id) else {
        return Ok(());
    };
    session
        .master
        .resize(PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())
}

/// 关闭指定会话（前端点 × 或组件卸载时调用）
#[tauri::command]
pub async fn terminal_close(
    state: State<'_, TerminalState>,
    logger: State<'_, LoggerState>,
    id: u32,
) -> Result<(), String> {
    let mut guard = state.sessions.lock().map_err(|e| e.to_string())?;
    if let Some(mut session) = guard.remove(&id) {
        let _ = session.child.kill();
        // kill 后必须 wait() 回收子进程，否则每次开关终端都会泄漏一个僵尸进程
        let _ = session.child.wait();
        logger::log(&logger, "info", "terminal", &format!("会话 #{id} 关闭"));
    }
    Ok(())
}

/// 应用退出时回收全部终端子进程（lib.rs 的 app_close 调用）
pub fn kill_all(state: &TerminalState) {
    if let Ok(mut guard) = state.sessions.lock() {
        for (_, mut session) in guard.drain() {
            let _ = session.child.kill();
            let _ = session.child.wait();
        }
    }
}
