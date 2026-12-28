use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::{Arc, Mutex};

use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use serde_json::json;
use tauri::{Emitter, EventTarget, Manager, State, WebviewWindow};

use crate::connections::ConnectionRegistry;
use crate::logger::{self, LoggerState};
use crate::AppState;

/// 内嵌终端：多会话管理（每个会话一个 id，前端标签页一一对应）
pub struct TerminalState {
    pub next_id: Mutex<u32>,
    pub sessions: Mutex<HashMap<u32, Session>>,
}

pub struct Session {
    /// 用 Arc<Mutex> 包着：resize 是 ioctl，克隆出去做可以避免占着全局 sessions 锁
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    child: Box<dyn Child + Send + Sync>,
    /// writer 单独用 Arc<Mutex> 包裹：terminal_input 克隆 Arc 后立刻释放全局
    /// sessions 锁再写。PTY 写入在子进程不读输入时会阻塞（cat 大文件 / 暂停的
    /// less），若在全局锁临界区内写会卡死所有会话的 open/close/resize/input
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    /// SSH 会话在连接注册表里的 terminal lease；EOF 与 terminal_close 只释放一次。
    ssh_lease: Option<SshLease>,
}

#[derive(Clone)]
struct SshLease {
    host_id: i64,
    released: Arc<AtomicBool>,
}

impl SshLease {
    fn new(host_id: i64) -> Self {
        Self { host_id, released: Arc::new(AtomicBool::new(false)) }
    }

    fn release(&self, connections: &ConnectionRegistry) {
        if !self.released.swap(true, Ordering::SeqCst) {
            connections.terminal_exited(self.host_id);
        }
    }
}

fn read_pty_output(mut reader: impl Read, out: SyncSender<String>) {
    let mut buf = [0u8; 8192];
    let mut pending = 0;
    loop {
        let n = match reader.read(&mut buf[pending..]) {
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Ok(0) | Err(_) => break,
            Ok(n) => n,
        };
        let len = pending + n;
        let mut bytes = &buf[..len];
        let mut text = String::with_capacity(len);
        pending = 0;
        while !bytes.is_empty() {
            match std::str::from_utf8(bytes) {
                Ok(valid) => {
                    text.push_str(valid);
                    break;
                }
                Err(error) => {
                    let (valid, rest) = bytes.split_at(error.valid_up_to());
                    text.push_str(&String::from_utf8_lossy(valid));
                    // valid_up_to 为 0 时也可能只是本次恰好只读到半个汉字。
                    // 仅保留不完整的尾部（最多 3 字节），非法字节不能阻塞后续输出。
                    let Some(bad) = error.error_len() else {
                        pending = rest.len();
                        break;
                    };
                    text.push(char::REPLACEMENT_CHARACTER);
                    bytes = &rest[bad..];
                }
            }
        }
        buf.copy_within(len - pending..len, 0);
        if !text.is_empty() && out.send(text).is_err() {
            return;
        }
    }
    if pending > 0 {
        let _ = out.send(char::REPLACEMENT_CHARACTER.to_string());
    }
}

fn spawn_session(
    window: WebviewWindow,
    id: u32,
    path: &str,
    rows: u16,
    cols: u16,
    // None = 本地登录 shell；Some(args) = 直接 spawn 系统 ssh 并带这些参数。
    ssh_args: Option<Vec<String>>,
    ssh_lease: Option<SshLease>,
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

    // 本地会话用登录 shell：GUI 启动的应用没有完整用户环境（PATH 缺少 homebrew 等），
    // -l 会加载 profile；macOS 兜底 /bin/zsh（Finder 启动时 SHELL 环境变量为空）。
    // SSH 会话直接 spawn 系统 ssh（参数由 ssh::terminal_args 构造，目标在 `--` 之后），
    // 密码/2FA/首次指纹确认全部出现在这个 PTY 里，认证仍归 OpenSSH。
    let ssh = ssh_args.is_some();
    let eof_lease = ssh_lease.clone();
    let mut cmd = if let Some(args) = ssh_args {
        let mut cmd = CommandBuilder::new(crate::ssh::ssh_binary());
        for arg in args {
            cmd.arg(arg);
        }
        // macOS ssh_config 默认 SendEnv LANG LC_*。本机 C.UTF-8 在 CentOS 7 等系统不存在，
        // 转发过去会让远端 Vim 退回 encoding=latin1（中文变 UTF-8 字节的 mojibake）。
        // 不能加 `-o SendEnv=`：macOS OpenSSH 把它当缺少参数并直接拒绝连接。
        // 改为从 ssh 子进程环境中移除这些变量，SendEnv 就没有内容可发；
        // 远端用自己的 /etc/locale.conf（该主机是 zh_CN.UTF-8）。
        for (key, _) in std::env::vars_os() {
            if let Some(name) = key.to_str() {
                if name == "LANG" || name == "LANGUAGE" || name.starts_with("LC_") {
                    cmd.env_remove(&key);
                }
            }
        }
        cmd
    } else {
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
        cmd
    };

    // 显式注入终端/语言环境：从访达启动的 .app 没有 TERM/LANG（dev 从终端启动才有）。
    // 缺 TERM 会让 zsh 无法正确初始化 ZLE 行编辑器，导致「输入一个字符回显多个、
    // 退格失效」；且 pty 的输出目标是 xterm.js，TERM 恒为 xterm-256color 才正确
    //（即便 dev 里外层是 tmux/screen，也应以 xterm.js 为准）。
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    // 只给本地 shell 补默认 locale；SSH 会话由远端 locale 决定，补回来又会被 SendEnv 发走。
    if !ssh {
        if std::env::var_os("LANG").is_none() {
            cmd.env("LANG", "en_US.UTF-8");
        }
        if std::env::var_os("LC_CTYPE").is_none() {
            cmd.env("LC_CTYPE", "en_US.UTF-8");
        }
    }

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| format!("启动终端进程失败：{e}"))?;
    drop(pair.slave);

    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| e.to_string())?;

    // 读线程：PTY 输出 -> terminal://output { id, data } -> 前端对应 xterm。
    // 8KB 块边界可能把一个多字节 UTF-8 字符切成两半，用 carry 缓存不完整序列，
    // 与下一块拼接后再解码，避免中文/emoji 输出出现乱码。
    // 用独立 OS 线程而非 spawn_blocking：读循环永不返回，spawn_blocking 会永久
    // 占用 Tokio 阻塞池线程（默认 512），多开会耗尽池子拖垮 DB/git 等阻塞任务
    // 事件合并：原始实现是每个 8KB 读块就 emit 一次，`cargo build`/`cat 大文件`
    // 这种每秒上兆的输出会变成上百次 IPC + JSON 序列化，把主线程压住（终端看着卡、
    // 输入回声变慢）。这里读线程只负责切 UTF-8 边界并送进通道，另起一个线程把
    // 已经排队的块合成一条事件再发：闲时（交互输入）队列里只有一块，行为与原来
    // 完全一致、不引入额外延迟；忙时一次最多带 MAX_BATCH_BYTES，事件数降一个量级。
    const MAX_BATCH_BYTES: usize = 64 * 1024;
    let (out_tx, out_rx) = std::sync::mpsc::sync_channel::<String>(1024);
    std::thread::spawn(move || read_pty_output(reader, out_tx));

    // 广播会让其他窗口把这个会话的全部输出误存为待挂载缓冲。
    let target = EventTarget::labeled(window.label());
    std::thread::spawn(move || {
        while let Ok(first) = out_rx.recv() {
            let mut batch = first;
            // 只合并「已经到达」的块，不等待：交互场景下队列为空，立即发出
            while batch.len() < MAX_BATCH_BYTES {
                match out_rx.try_recv() {
                    Ok(more) => batch.push_str(&more),
                    Err(_) => break,
                }
            }
            let _ = window.emit_to(target.clone(), "terminal://output", json!({ "id": id, "data": batch }));
        }
        // PTY 读到 EOF（ssh/shell 退出）时通知前端：会话还在、屏幕不动，显示「已断开」。
        // 正常 close 时前端已把会话从列表删掉，收到忽略即可。
        let _ = window.emit_to(target, "terminal://exit", json!({ "id": id }));
        if let Some(lease) = eof_lease {
            if let Some(app_state) = window.try_state::<AppState>() {
                lease.release(&app_state.connections);
            }
        }
    });

    Ok(Session {
        master: Arc::new(Mutex::new(pair.master)),
        child,
        writer: Arc::new(Mutex::new(writer)),
        ssh_lease,
    })
}

/// 在指定目录新开一个终端会话，返回会话 id
#[tauri::command]
pub async fn terminal_open(
    window: WebviewWindow,
    state: State<'_, TerminalState>,
    logger: State<'_, LoggerState>,
    path: String,
    rows: Option<u16>,
    cols: Option<u16>,
) -> Result<u32, String> {
    // 显式块：MutexGuard 必须在下面第一个 await 之前就析构干净，
    // 否则整个 async fn 的 Future 不是 Send（Tauri 命令要求 Send）
    let id = {
        let mut next = state.next_id.lock().map_err(|e| e.to_string())?;
        let id = *next;
        *next += 1;
        id
    };

    // fork/exec 是阻塞调用：直接放在 async 体里会占着一个 Tokio worker，
    // 冷启动 shell（加载 profile、跑 zsh 插件）几百毫秒内会拖慢同 worker 上的
    // 其它 IPC。放进 spawn_blocking 后由阻塞线程池承担。
    let spawn_path = path.clone();
    let rows = rows.unwrap_or(24);
    let cols = cols.unwrap_or(80);
    let session = tauri::async_runtime::spawn_blocking(move || {
        spawn_session(window, id, &spawn_path, rows, cols, None, None)
    })
    .await
    .map_err(|e| e.to_string())??;
    state
        .sessions
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, session);
    logger::log(&logger, "info", "terminal", &format!("会话 #{id} 打开：{path}"));
    Ok(id)
}

/// 通过系统 ssh 新开一个 SSH 终端会话：认证、2FA、首次指纹确认都在这个 PTY 里走
/// OpenSSH（不额外做密码弹窗）。会话与本地终端共用同一套 PTY/布局/输出管线。
#[tauri::command]
pub async fn terminal_open_ssh(
    window: WebviewWindow,
    state: State<'_, TerminalState>,
    app_state: State<'_, AppState>,
    logger: State<'_, LoggerState>,
    host_id: i64,
    rows: Option<u16>,
    cols: Option<u16>,
) -> Result<u32, String> {
    let db = app_state.db.clone();
    let connections = app_state.connections.clone();
    let registry = connections.clone();
    let host = tauri::async_runtime::spawn_blocking(move || {
        // 查主机和登记连接共用数据库锁，避免另一窗口恰好在两者之间删除整个分组。
        let conn = db.lock().map_err(|e| e.to_string())?;
        let host = crate::ssh::get_host(&conn, host_id)?;
        registry.terminal_opened(&host);
        Ok::<_, String>(host)
    })
    .await
    .map_err(|e| e.to_string())??;
    let lease = SshLease::new(host_id);
    if let Err(e) = crate::ssh::ensure_control_dir() {
        lease.release(&connections);
        return Err(e);
    }
    let ssh_args = crate::ssh::terminal_args(&host);

    let id = {
        let mut next = state.next_id.lock().map_err(|e| e.to_string())?;
        let id = *next;
        *next += 1;
        id
    };
    let rows = rows.unwrap_or(24);
    let cols = cols.unwrap_or(80);
    let lease_for_spawn = lease.clone();
    let spawned = tauri::async_runtime::spawn_blocking(move || {
        spawn_session(window, id, "", rows, cols, Some(ssh_args), Some(lease_for_spawn))
    })
    .await;
    let session = match spawned {
        Ok(Ok(session)) => session,
        Ok(Err(e)) => {
            lease.release(&connections);
            return Err(e);
        }
        Err(e) => {
            lease.release(&connections);
            return Err(e.to_string());
        }
    };
    state
        .sessions
        .lock()
        .map_err(|e| e.to_string())?
        .insert(id, session);
    logger::log(&logger, "info", "ssh", &format!("SSH 会话 #{id} 打开：{} ({})", host.label, host.target));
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
    // 子进程不读输入时（暂停的 less、build 中、cat 大文件）PTY 缓冲写满会无限阻塞。
    // 这是 async 命令，直接在 worker 上写等于把一个 Tokio worker 永久借出去。
    tauri::async_runtime::spawn_blocking(move || {
        let mut w = writer.lock().map_err(|e| e.to_string())?;
        w.write_all(data.as_bytes())
            .and_then(|_| w.flush())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 调整指定会话的 PTY 尺寸。
/// resize 是 ioctl，持有全局 sessions 锁时做它会把「别的标签页正在 open/close/
/// input」全部串在这一个调用后面（拖分隔条 = 每秒上百次 ioctl），所以照
/// terminal_input 的办法：锁内只把 master 的 Arc 克隆出来，出锁再真的改尺寸。
#[tauri::command]
pub async fn terminal_resize(
    state: State<'_, TerminalState>,
    id: u32,
    rows: u16,
    cols: u16,
) -> Result<(), String> {
    let master = {
        let guard = state.sessions.lock().map_err(|e| e.to_string())?;
        guard.get(&id).map(|session| session.master.clone())
    };
    let Some(master) = master else {
        return Ok(());
    };
    let master = master.lock().map_err(|e| e.to_string())?;
    master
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
    app_state: State<'_, AppState>,
    id: u32,
) -> Result<(), String> {
    // 锁内只摘出会话：kill + wait 会阻塞到子进程真的退出（zsh 正在跑 build 时
    // 可能要几十毫秒），放在全局锁里会连带卡住其它标签页的输入/开合
    let session = {
        let mut guard = state.sessions.lock().map_err(|e| e.to_string())?;
        guard.remove(&id)
    };
    if let Some(session) = session {
        let lease = session.ssh_lease.clone();
        // kill + wait 会阻塞到子进程真的退出（前台跑着 build 时要几十毫秒），
        // 同样不该占 Tokio worker
        let killed = tauri::async_runtime::spawn_blocking(move || {
            let mut session = session;
            let _ = session.child.kill();
            // kill 后必须 wait() 回收子进程，否则每次开关终端都会泄漏一个僵尸进程
            let _ = session.child.wait();
        })
        .await;
        if let Some(lease) = lease {
            lease.release(&app_state.connections);
        }
        killed.map_err(|e| e.to_string())?;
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

#[cfg(test)]
mod tests {
    use super::*;

    fn output(reader: impl Read) -> String {
        let (tx, rx) = std::sync::mpsc::sync_channel(16);
        read_pty_output(reader, tx);
        rx.into_iter().collect()
    }

    #[test]
    fn pty_preserves_characters_split_across_reads() {
        for text in ["中", "🚀", "é", "前缀中🚀文\r\n"] {
            let bytes = text.as_bytes();
            for split in 1..bytes.len() {
                assert_eq!(output(bytes[..split].chain(&bytes[split..])), text);
            }
        }
        let bytes = "🚀".as_bytes();
        let single_bytes = bytes[..1].chain(&bytes[1..2]).chain(&bytes[2..3]).chain(&bytes[3..]);
        assert_eq!(output(single_bytes), "🚀");
        let full = format!("{}中", "x".repeat(8191));
        assert_eq!(output(full.as_bytes()), full);
    }

    #[test]
    fn pty_replaces_invalid_bytes_and_flushes_incomplete_eof() {
        let bytes = b"a\xffb\xe4\xb8\xad\xe2\x82c\xf0\x9f";
        for split in 1..bytes.len() {
            assert_eq!(output(bytes[..split].chain(&bytes[split..])), "a�b中�c�");
        }
    }
}
