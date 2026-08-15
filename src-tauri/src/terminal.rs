use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::Mutex;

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
    writer: Box<dyn Write + Send>,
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
    let handle = handle.clone();
    tauri::async_runtime::spawn_blocking(move || {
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
        writer,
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

/// 写入终端输入（键盘 / 粘贴）
#[tauri::command]
pub async fn terminal_input(
    state: State<'_, TerminalState>,
    id: u32,
    data: String,
) -> Result<(), String> {
    let mut guard = state.sessions.lock().map_err(|e| e.to_string())?;
    let Some(session) = guard.get_mut(&id) else {
        return Ok(());
    };
    session
        .writer
        .write_all(data.as_bytes())
        .and_then(|_| session.writer.flush())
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
