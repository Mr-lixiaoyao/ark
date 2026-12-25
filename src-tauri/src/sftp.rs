//! SFTP 只做协议层：通过系统 ssh 的 sftp 子系统（stdin/stdout）跑 openssh-sftp-client。
//! 认证复用终端连通的 OpenSSH ControlMaster socket；不自己读私钥，也不处理密码/2FA。

use std::collections::HashMap;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use openssh_sftp_client::file::TokioCompatFile;
use openssh_sftp_client::{Sftp, SftpOptions};
use serde::Serialize;
use serde_json::json;
use tauri::{Emitter, EventTarget, State, WebviewWindow};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use crate::files::MAX_PREVIEW_BYTES;
use crate::ssh::{self, SshHost};
use crate::AppState;

const SFTP_OP_TIMEOUT: Duration = Duration::from_secs(20);
const SFTP_NOT_READY: &str = "SSH 连接尚未就绪（请先在终端完成登录）";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SftpEntry {
    pub name: String,
    pub path: String,
    /// "dir" | "file" | "symlink" | "other"
    pub kind: String,
    pub size: u64,
    /// Unix 秒；远端没给时间时为 None
    pub mtime: Option<u64>,
}

struct SftpProcess {
    sftp: Sftp,
    child: tokio::process::Child,
    stderr: tokio::task::JoinHandle<String>,
}

/// sftp 客户端命令。必须有 `--`（target 不以内容改写参数）；不能带 PTY（-T），
/// 否则二进制帧会被换行转换改写。`-s` 是选项、子系统名在 destination 之后。
fn sftp_args(host: &SshHost) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-o".into(), "ControlMaster=no".into(),
        "-o".into(), format!("ControlPath={}", ssh::control_path(host.id).to_string_lossy()),
        "-o".into(), "BatchMode=yes".into(),
        "-o".into(), "ConnectTimeout=5".into(),
    ];
    if let Some(port) = host.port {
        args.push("-p".into());
        args.push(port.to_string());
    }
    if let Some(key) = host.identity_file.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        args.push("-i".into());
        args.push(ssh::expand_tilde(key));
    }
    for arg in ["-T", "-s", "--"] {
        args.push(arg.to_string());
    }
    args.push(host.target.clone());
    args.push("sftp".into());
    args
}

fn describe_error(prefix: &str, message: &str, stderr: &str) -> String {
    let detail = stderr.lines().map(str::trim).rfind(|line| !line.is_empty());
    match detail {
        Some(line) => format!("{prefix}：{message}（{line}）"),
        None => format!("{prefix}：{message}"),
    }
}

fn kind_from_longname(longname: &[u8]) -> &'static str {
    match longname.first() {
        Some(b'd') => "dir",
        Some(b'l') => "symlink",
        Some(b'-') => "file",
        _ => "other",
    }
}

pub(crate) fn join_remote_path(dir: &str, name: &str) -> String {
    let name = name.trim_start_matches('/');
    if dir.is_empty() || dir == "." {
        return name.to_string();
    }
    let base = dir.trim_end_matches('/');
    if base.is_empty() {
        format!("/{name}")
    } else {
        format!("{base}/{name}")
    }
}

fn trim_trailing_slash(mut path: String) -> String {
    while path.len() > 1 && path.ends_with('/') {
        path.pop();
    }
    path
}

fn sort_entries(entries: &mut [SftpEntry]) {
    entries.sort_by(|a, b| {
        let a_dir = a.kind == "dir";
        let b_dir = b.kind == "dir";
        b_dir
            .cmp(&a_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
}

async fn open_sftp(host: &SshHost) -> Result<SftpProcess, String> {
    // 先确认终端建立的 mux socket 在：否则 ssh -T host sftp 可能试图重新认证/卡在提示。
    if !ssh::control_path(host.id).exists() {
        return Err(SFTP_NOT_READY.to_string());
    }
    let mut child = tokio::process::Command::new(ssh::ssh_binary())
        .args(sftp_args(host))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("无法启动 ssh：{e}"))?;
    let stdin = child.stdin.take().ok_or_else(|| "ssh 子进程没有 stdin".to_string())?;
    let stdout = child.stdout.take().ok_or_else(|| "ssh 子进程没有 stdout".to_string())?;
    let mut stderr_pipe = child.stderr.take().ok_or_else(|| "ssh 子进程没有 stderr".to_string())?;
    let stderr = tokio::spawn(async move {
        let mut buf = String::new();
        let _ = stderr_pipe.read_to_string(&mut buf).await;
        buf
    });

    match tokio::time::timeout(SFTP_OP_TIMEOUT, Sftp::new(stdin, stdout, SftpOptions::default())).await {
        Ok(Ok(sftp)) => Ok(SftpProcess { sftp, child, stderr }),
        Ok(Err(e)) => {
            let _ = child.start_kill();
            let _ = child.wait().await;
            let detail = stderr.await.unwrap_or_default();
            Err(describe_error("SFTP 握手失败", &e.to_string(), &detail))
        }
        Err(_) => {
            let _ = child.start_kill();
            let _ = child.wait().await;
            let _ = stderr.await;
            Err("SFTP 握手超时".to_string())
        }
    }
}

/// 读取远端 home（canonicalize(".")）。只做这一件小事，结束后直接结束子进程。
async fn sftp_home_impl(host: &SshHost) -> Result<String, String> {
    let SftpProcess { sftp, mut child, stderr } = open_sftp(host).await?;
    let outcome = tokio::time::timeout(SFTP_OP_TIMEOUT, async move {
        let mut fs = sftp.fs();
        fs.canonicalize(".").await.map_err(|e| e.to_string())
    })
    .await;
    let _ = child.start_kill();
    let _ = child.wait().await;
    let detail = stderr.await.unwrap_or_default();
    match outcome {
        Ok(Ok(path)) => Ok(trim_trailing_slash(path.to_string_lossy().into_owned())),
        Ok(Err(e)) => Err(describe_error("读取 SFTP 主目录失败", &e, &detail)),
        Err(_) => Err("读取 SFTP 主目录超时".to_string()),
    }
}

async fn sftp_list_impl(host: &SshHost, path: &str) -> Result<Vec<SftpEntry>, String> {
    let requested = path.to_string();
    let SftpProcess { sftp, mut child, stderr } = open_sftp(host).await?;
    let outcome = tokio::time::timeout(SFTP_OP_TIMEOUT, async move {
        let mut fs = sftp.fs();
        let read_dir = fs
            .open_dir(&requested)
            .await
            .map_err(|e| e.to_string())?
            .read_dir();
        // ReadDir 内含 !Unpin 的取消 future，必须 pin 住才能调用 StreamExt::next
        tokio::pin!(read_dir);
        let mut entries = Vec::new();
        while let Some(item) = read_dir.next().await {
            let entry = item.map_err(|e| e.to_string())?;
            let name = entry.filename().to_string_lossy().into_owned();
            if name == "." || name == ".." {
                continue;
            }
            let meta = entry.metadata();
            let kind = match meta.file_type() {
                Some(t) if t.is_dir() => "dir",
                Some(t) if t.is_symlink() => "symlink",
                Some(t) if t.is_file() => "file",
                _ => kind_from_longname(entry.longname()),
            };
            entries.push(SftpEntry {
                path: join_remote_path(&requested, &name),
                name,
                kind: kind.to_string(),
                size: meta.len().unwrap_or(0),
                mtime: meta.modified().map(|t| t.into_raw() as u64),
            });
        }
        sort_entries(&mut entries);
        Ok::<Vec<SftpEntry>, String>(entries)
    })
    .await;
    let _ = child.start_kill();
    let _ = child.wait().await;
    let detail = stderr.await.unwrap_or_default();
    match outcome {
        Ok(Ok(entries)) => Ok(entries),
        Ok(Err(e)) => Err(describe_error("读取远程目录失败", &e, &detail)),
        Err(_) => Err("读取远程目录超时".to_string()),
    }
}

async fn load_host(state: &State<'_, AppState>, host_id: i64) -> Result<SshHost, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        ssh::get_host(&conn, host_id)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 读取远端登录用户的 home 目录（SFTP canonicalize(".")），右栏初始路径用。
#[tauri::command]
pub async fn sftp_home(state: State<'_, AppState>, host_id: i64) -> Result<String, String> {
    let host = load_host(&state, host_id).await?;
    sftp_home_impl(&host).await
}

/// 列一层远程目录（懒加载根）。目录在前、名称不区分大小写排序；隐藏文件照常返回。
#[tauri::command]
pub async fn sftp_list(
    state: State<'_, AppState>,
    host_id: i64,
    path: String,
) -> Result<Vec<SftpEntry>, String> {
    if path.trim().is_empty() {
        return Err("远程路径不能为空".to_string());
    }
    let host = load_host(&state, host_id).await?;
    sftp_list_impl(&host, path.trim()).await
}

// ---------- 远端文本编辑 ----------

#[derive(Debug, Clone, Serialize)]
pub struct SftpText {
    pub content: String,
    /// size:mtime —— 重新保存前比较；mtime 是秒，极短时间同长度改写可能漏检（与本地 stamp 同类近似）
    pub stamp: String,
}

fn make_stamp(len: Option<u64>, mtime: Option<u32>) -> String {
    format!("{}:{}", len.unwrap_or(0), mtime.unwrap_or(0))
}

async fn with_sftp<T, F, Fut>(host: &SshHost, operation: F) -> Result<T, String>
where
    T: Send,
    F: FnOnce(Sftp) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    let SftpProcess { sftp, mut child, stderr } = open_sftp(host).await?;
    let outcome = tokio::time::timeout(SFTP_OP_TIMEOUT, operation(sftp)).await;
    let _ = child.start_kill();
    let _ = child.wait().await;
    let stderr_text = stderr.await.unwrap_or_default();
    match outcome {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(message)) => Err(describe_error("SFTP 操作失败", &message, &stderr_text)),
        Err(_) => Err("SFTP 操作超时".to_string()),
    }
}

fn plain_error(error: openssh_sftp_client::Error) -> String {
  error.to_string()
}

/// 支持 posix-rename 的服务器会直接覆盖已有目标；普通重命名前必须先确认目标不存在。
/// 同名（from == to）保持原行为：no-op。
fn check_rename_destination(from: &str, to: &str, destination_exists: bool) -> Result<(), String> {
    if from == to {
        return Ok(());
    }
    if destination_exists {
        return Err("目标已存在，不能覆盖".to_string());
    }
    Ok(())
}

/// 读远程文本。> 16MB / 二进制 / 非 UTF-8 一律拒绝（与本地 MAX_PREVIEW_BYTES 同一条线）。
#[tauri::command]
pub async fn sftp_read_text(
    state: State<'_, AppState>,
    host_id: i64,
    path: String,
) -> Result<SftpText, String> {
    let host = load_host(&state, host_id).await?;
    with_sftp(&host, move |sftp| async move {
        let mut fs = sftp.fs();
        let meta = fs.metadata(&path).await.map_err(plain_error)?;
        let size = meta.len().unwrap_or(0);
        if size > MAX_PREVIEW_BYTES {
            return Err(format!(
                "远程文件 {size} 字节，超过 {} MB 的文本编辑上限",
                MAX_PREVIEW_BYTES / 1024 / 1024
            ));
        }
        let bytes = fs.read(&path).await.map_err(plain_error)?;
        if bytes.len() as u64 > MAX_PREVIEW_BYTES {
            return Err("远程文件超过文本编辑大小上限".to_string());
        }
        if bytes.contains(&0) {
            return Err("二进制文件暂不支持远程编辑".to_string());
        }
        let content = String::from_utf8(bytes.to_vec())
            .map_err(|_| "远程文件不是 UTF-8 文本，暂不支持编辑".to_string())?;
        let stamp = make_stamp(Some(size), meta.modified().map(|t| t.into_raw()));
        Ok(SftpText { content, stamp })
    })
    .await
}

/// 写回远程文本：先写同目录临时文件，再 rename；带 expected_stamp 防覆盖别人刚改的文件。
/// 不保证所有 SFTP 服务器的 rename 都原子（没有 posix-rename 时退化为普通 rename）。
#[tauri::command]
pub async fn sftp_write_text(
    state: State<'_, AppState>,
    host_id: i64,
    path: String,
    content: String,
    expected_stamp: Option<String>,
) -> Result<String, String> {
    let host = load_host(&state, host_id).await?;
    with_sftp(&host, move |sftp| async move {
        let mut fs = sftp.fs();
        if let Some(expected) = expected_stamp.as_deref().filter(|s| !s.is_empty()) {
            let meta = fs.metadata(&path).await.map_err(plain_error)?;
            let current = make_stamp(meta.len(), meta.modified().map(|t| t.into_raw()));
            if current != expected {
                return Err("远程文件已被其它程序修改，请重新加载后再保存".to_string());
            }
        }
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let tmp = format!("{path}.ark-tmp-{nonce}");
        fs.write(&tmp, content.as_bytes()).await.map_err(plain_error)?;
        if let Err(error) = fs.rename(&tmp, &path).await {
            let _ = fs.remove_file(&tmp).await;
            return Err(format!("替换远程文件失败：{error}"));
        }
        let meta = fs.metadata(&path).await.map_err(plain_error)?;
        Ok(make_stamp(meta.len(), meta.modified().map(|t| t.into_raw())))
    })
    .await
}

#[tauri::command]
pub async fn sftp_mkdir(state: State<'_, AppState>, host_id: i64, path: String) -> Result<(), String> {
    let host = load_host(&state, host_id).await?;
    with_sftp(&host, move |sftp| async move {
        let mut fs = sftp.fs();
        fs.create_dir(&path).await.map_err(plain_error)
    })
    .await
}

/// 新建空文件但不覆盖已有文件（创建前先 stat，存在就报错）。
#[tauri::command]
pub async fn sftp_create_file(
    state: State<'_, AppState>,
    host_id: i64,
    path: String,
) -> Result<(), String> {
    let host = load_host(&state, host_id).await?;
    with_sftp(&host, move |sftp| async move {
        let mut fs = sftp.fs();
        if fs.symlink_metadata(&path).await.is_ok() {
            return Err("已存在同名文件或目录".to_string());
        }
        fs.write(&path, b"").await.map_err(plain_error)
    })
    .await
}

#[tauri::command]
pub async fn sftp_rename(
    state: State<'_, AppState>,
    host_id: i64,
    from: String,
    to: String,
) -> Result<(), String> {
    let host = load_host(&state, host_id).await?;
    with_sftp(&host, move |sftp| async move {
        let mut fs = sftp.fs();
        if from == to {
            return Ok(());
        }
        let destination_exists = fs.symlink_metadata(&to).await.is_ok();
        check_rename_destination(&from, &to, destination_exists)?;
        fs.rename(&from, &to).await.map_err(plain_error)
    })
    .await
}

#[tauri::command]
pub async fn sftp_delete(state: State<'_, AppState>, host_id: i64, path: String) -> Result<(), String> {
    if path.trim() == "/" {
        return Err("不能删除根目录".to_string());
    }
    let host = load_host(&state, host_id).await?;
    with_sftp(&host, move |sftp| async move {
        let mut fs = sftp.fs();
        let meta = fs.symlink_metadata(&path).await.map_err(plain_error)?;
        if meta.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            fs.remove_dir(&path).await.map_err(plain_error)
        } else {
            fs.remove_file(&path).await.map_err(plain_error)
        }
    })
    .await
}

// ---------- 传输（上传/下载） ----------

const TRANSFER_CHUNK: usize = 64 * 1024;
const TRANSFER_EMIT_INTERVAL: Duration = Duration::from_millis(100);

// 前端的任务序号从每个窗口的 1 开始，取消标记、临时文件和事件必须属于同一个窗口。
type TransferMap = HashMap<(String, u64), Arc<AtomicBool>>;
static TRANSFER_CANCELS: OnceLock<Mutex<TransferMap>> = OnceLock::new();

fn transfer_cancels() -> &'static Mutex<TransferMap> {
    TRANSFER_CANCELS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn register_transfer_cancel(label: &str, id: u64) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut map) = transfer_cancels().lock() {
        map.insert((label.into(), id), flag.clone());
    }
    flag
}

fn clear_transfer_cancel(label: &str, id: u64) {
    if let Ok(mut map) = transfer_cancels().lock() {
        map.remove(&(label.into(), id));
    }
}

fn emit_transfer_progress(window: &WebviewWindow, id: u64, done: u64, total: u64) {
    let _ = window.emit_to(EventTarget::labeled(window.label()), "sftp://progress", json!({
        "transferId": id, "done": done, "total": total
    }));
}

/// 取消一个进行中的传输：只置 flag，真正的清理（删临时文件、结束子进程）在任务循环里做。
#[tauri::command]
pub fn transfer_cancel(window: WebviewWindow, transfer_id: u64) {
    cancel_for(window.label(), transfer_id);
}

fn cancel_for(label: &str, transfer_id: u64) {
    if let Ok(map) = transfer_cancels().lock() {
        if let Some(flag) = map.get(&(label.into(), transfer_id)) {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

async fn download_transfer(
    window: &WebviewWindow,
    host: &SshHost,
    transfer_id: u64,
    remote_path: &str,
    local_path: &str,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let SftpProcess { sftp, mut child, stderr } = open_sftp(host).await?;
    let temp_local = format!("{local_path}.ark-part-{}-{transfer_id}", window.label());
    let outcome = async {
        let mut fs = sftp.fs();
        let meta = fs.metadata(remote_path).await.map_err(plain_error)?;
        let total = meta.len().unwrap_or(0);
        let reader: TokioCompatFile = sftp.open(remote_path).await.map_err(plain_error)?.into();
        // TokioCompatFile 内部有 !Unpin 的取消 future，必须钉住后才能 AsyncRead
        let mut reader = std::pin::pin!(reader);
        let mut local = tokio::fs::File::create(&temp_local)
            .await
            .map_err(|e| format!("无法创建本地文件：{e}"))?;
        let mut buf = vec![0u8; TRANSFER_CHUNK];
        let mut done = 0u64;
        let mut last_emit = Instant::now();
        emit_transfer_progress(window, transfer_id, 0, total);
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err("已取消".to_string());
            }
            let n = tokio::time::timeout(Duration::from_secs(30), reader.as_mut().read(&mut buf))
                .await
                .map_err(|_| "读取远端文件超时".to_string())?
                .map_err(|e| format!("读取远端文件失败：{e}"))?;
            if n == 0 {
                break;
            }
            local
                .write_all(&buf[..n])
                .await
                .map_err(|e| format!("写入本地文件失败：{e}"))?;
            done += n as u64;
            if done >= total || last_emit.elapsed() >= TRANSFER_EMIT_INTERVAL {
                emit_transfer_progress(window, transfer_id, done, total);
                last_emit = Instant::now();
            }
        }
        local
            .flush()
            .await
            .map_err(|e| format!("写入本地文件失败：{e}"))?;
        drop(local);
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消".to_string());
        }
        tokio::fs::rename(&temp_local, local_path)
            .await
            .map_err(|e| format!("保存本地文件失败：{e}"))?;
        emit_transfer_progress(window, transfer_id, done, total);
        Ok(())
    }
    .await;
    if outcome.is_err() {
        let _ = tokio::fs::remove_file(&temp_local).await;
    }
    let _ = child.start_kill();
    let _ = child.wait().await;
    let _ = stderr.await;
    outcome
}

async fn upload_transfer(
    window: &WebviewWindow,
    host: &SshHost,
    transfer_id: u64,
    local_path: &str,
    remote_path: &str,
    cancel: Arc<AtomicBool>,
) -> Result<(), String> {
    let SftpProcess { sftp, mut child, stderr } = open_sftp(host).await?;
    let temp_remote = format!("{remote_path}.ark-tmp-{}-{transfer_id}", window.label());
    let outcome = async {
        let meta = tokio::fs::metadata(local_path)
            .await
            .map_err(|e| format!("无法读取本地文件：{e}"))?;
        let total = meta.len();
        let mut local = tokio::fs::File::open(local_path)
            .await
            .map_err(|e| format!("无法读取本地文件：{e}"))?;
        let file = sftp.create(&temp_remote).await.map_err(plain_error)?;
        let writer: TokioCompatFile = file.into();
        // 同上：!Unpin，用 Box::pin 包住才能 AsyncWrite
        let mut writer = Box::pin(writer);
        let mut buf = vec![0u8; TRANSFER_CHUNK];
        let mut done = 0u64;
        let mut last_emit = Instant::now();
        emit_transfer_progress(window, transfer_id, 0, total);
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Err("已取消".to_string());
            }
            let n = local
                .read(&mut buf)
                .await
                .map_err(|e| format!("读取本地文件失败：{e}"))?;
            if n == 0 {
                break;
            }
            writer
                .as_mut()
                .write_all(&buf[..n])
                .await
                .map_err(|e| format!("写入远端文件失败：{e}"))?;
            done += n as u64;
            if done >= total || last_emit.elapsed() >= TRANSFER_EMIT_INTERVAL {
                emit_transfer_progress(window, transfer_id, done, total);
                last_emit = Instant::now();
            }
        }
        writer
            .as_mut()
            .flush()
            .await
            .map_err(|e| format!("写入远端文件失败：{e}"))?;
        drop(writer);
        if cancel.load(Ordering::Relaxed) {
            return Err("已取消".to_string());
        }
        let mut fs = sftp.fs();
        fs.rename(&temp_remote, remote_path).await.map_err(plain_error)?;
        emit_transfer_progress(window, transfer_id, done, total);
        Ok(())
    }
    .await;
    if outcome.is_err() {
        let mut fs = sftp.fs();
        let _ = fs.remove_file(&temp_remote).await;
    }
    let _ = child.start_kill();
    let _ = child.wait().await;
    let _ = stderr.await;
    outcome
}

#[tauri::command]
pub async fn sftp_download(
    window: WebviewWindow,
    state: State<'_, AppState>,
    transfer_id: u64,
    host_id: i64,
    remote_path: String,
    local_path: String,
) -> Result<(), String> {
    let host = load_host(&state, host_id).await?;
    let cancel = register_transfer_cancel(window.label(), transfer_id);
    tokio::spawn(async move {
        let result = download_transfer(&window, &host, transfer_id, &remote_path, &local_path, cancel.clone()).await;
        clear_transfer_cancel(window.label(), transfer_id);
        let ok = result.is_ok();
        let cancelled = !ok && cancel.load(Ordering::Relaxed);
        let _ = window.emit_to(EventTarget::labeled(window.label()), "sftp://done", json!({
            "transferId": transfer_id, "ok": ok, "cancelled": cancelled, "reason": result.err()
        }));
    });
    Ok(())
}

#[tauri::command]
pub async fn sftp_upload(
    window: WebviewWindow,
    state: State<'_, AppState>,
    transfer_id: u64,
    host_id: i64,
    local_path: String,
    remote_path: String,
) -> Result<(), String> {
    let host = load_host(&state, host_id).await?;
    let cancel = register_transfer_cancel(window.label(), transfer_id);
    tokio::spawn(async move {
        let result = upload_transfer(&window, &host, transfer_id, &local_path, &remote_path, cancel.clone()).await;
        clear_transfer_cancel(window.label(), transfer_id);
        let ok = result.is_ok();
        let cancelled = !ok && cancel.load(Ordering::Relaxed);
        let _ = window.emit_to(EventTarget::labeled(window.label()), "sftp://done", json!({
            "transferId": transfer_id, "ok": ok, "cancelled": cancelled, "reason": result.err()
        }));
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host() -> SshHost {
        SshHost {
            id: 42,
            label: "web-01".into(),
            target: "deploy@10.0.1.7".into(),
            port: Some(2222),
            identity_file: Some("/tmp/key".into()),
            group_name: None,
            last_used: None,
            sort_order: 0,
            created_at: String::new(),
        }
    }

    #[test]
    fn sftp_args_put_destination_after_terminator_and_subsystem_last() {
        let args = sftp_args(&host());
        let dash = args.iter().position(|a| a == "--").unwrap();
        assert_eq!(args[dash + 1], "deploy@10.0.1.7");
        assert_eq!(args.last().unwrap(), "sftp");
        assert!(args.iter().any(|a| a == "-T"));
        assert!(args.iter().any(|a| a == "-s"));
        assert!(args.iter().any(|a| a == "ControlMaster=no"));
        assert!(args.iter().any(|a| a == "BatchMode=yes"));
        assert!(args.iter().any(|a| a.starts_with("ControlPath=")));
        assert!(!args.iter().any(|a| a == "ControlMaster=auto"));
        assert!(args.contains(&"2222".to_string()));
        assert!(args.contains(&"/tmp/key".to_string()));
    }

    #[test]
    fn same_transfer_id_in_two_windows_is_independent() {
        let a = register_transfer_cancel("main", 1);
        let b = register_transfer_cancel("main-2", 1);
        cancel_for("main", 1);
        assert!(a.load(Ordering::Relaxed));
        assert!(!b.load(Ordering::Relaxed));
        clear_transfer_cancel("main", 1);
        cancel_for("main-2", 1);
        assert!(b.load(Ordering::Relaxed));
        clear_transfer_cancel("main-2", 1);
    }

    #[test]
    fn join_remote_path_is_pure_posix() {
        assert_eq!(join_remote_path("/", "etc"), "/etc");
        assert_eq!(join_remote_path("/home/deploy/", "app"), "/home/deploy/app");
        assert_eq!(join_remote_path(".", "foo"), "foo");
        assert_eq!(join_remote_path("/home/deploy", "/etc/passwd"), "/home/deploy/etc/passwd");
    }

    #[test]
    fn trim_trailing_slash_keeps_root() {
        assert_eq!(trim_trailing_slash("/".into()), "/");
        assert_eq!(trim_trailing_slash("/home/deploy/".into()), "/home/deploy");
    }

    #[test]
    fn kind_from_longname_fallback() {
        assert_eq!(kind_from_longname(b"drwxr-xr-x 2 root root"), "dir");
        assert_eq!(kind_from_longname(b"-rw-r--r-- 1 root root"), "file");
        assert_eq!(kind_from_longname(b"lrwxrwxrwx"), "symlink");
        assert_eq!(kind_from_longname(b"weird"), "other");
    }

    #[test]
    fn sort_entries_puts_dirs_first_then_case_insensitive_name() {
        let entry = |name: &str, kind: &str| SftpEntry {
            name: name.into(),
            path: format!("/{name}"),
            kind: kind.into(),
            size: 0,
            mtime: None,
        };
        let mut entries = vec![
            entry("zeta.txt", "file"),
            entry("Readme.md", "file"),
            entry("logs", "dir"),
            entry("app", "dir"),
        ];
        sort_entries(&mut entries);
        let names: Vec<&str> = entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["app", "logs", "Readme.md", "zeta.txt"]);
    }

    #[test]
    fn rename_rejects_existing_destination_but_allows_same_path() {
        assert!(check_rename_destination("/a", "/b", true).is_err());
        assert!(check_rename_destination("/a", "/b", false).is_ok());
        assert!(check_rename_destination("/a", "/a", true).is_ok());
    }
}
