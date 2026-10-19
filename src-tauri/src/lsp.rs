use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

const REQUEST_TIMEOUT: Duration = Duration::from_secs(25);
type PendingRequests = Arc<Mutex<HashMap<u64, mpsc::Sender<Result<Value, String>>>>>;

#[derive(Clone, Serialize)]
pub struct LspServerInfo {
    pub id: String,
    pub name: String,
    pub languages: Vec<String>,
    pub installed: bool,
    pub path: Option<String>,
    pub running: bool,
    pub root: Option<String>,
    pub status: String,
}

#[derive(Clone)]
struct ServerSpec {
    id: &'static str,
    name: &'static str,
    languages: &'static [&'static str],
    commands: &'static [(&'static str, &'static [&'static str])],
}

const SPECS: &[ServerSpec] = &[
    ServerSpec {
        id: "rust-analyzer",
        name: "rust-analyzer",
        languages: &["rust"],
        commands: &[("rust-analyzer", &[])],
    },
    ServerSpec {
        id: "clangd",
        name: "clangd",
        languages: &["c", "cpp"],
        commands: &[("clangd", &["--background-index", "--clang-tidy"])],
    },
    ServerSpec {
        id: "gopls",
        name: "gopls",
        languages: &["go"],
        commands: &[("gopls", &[])],
    },
    ServerSpec {
        id: "basedpyright",
        name: "basedpyright",
        languages: &["python"],
        commands: &[
            ("basedpyright-langserver", &["--stdio"]),
            ("pyright-langserver", &["--stdio"]),
        ],
    },
    ServerSpec {
        id: "jdtls",
        name: "Eclipse JDT LS",
        languages: &["java"],
        commands: &[("jdtls", &[])],
    },
    ServerSpec {
        id: "kotlin-language-server",
        name: "Kotlin Language Server",
        languages: &["kotlin"],
        commands: &[("kotlin-language-server", &[])],
    },
];

struct LspSession {
    root: String,
    server_id: String,
    stdin: Arc<Mutex<ChildStdin>>,
    child: Mutex<Child>,
    pending: PendingRequests,
    next_id: AtomicU64,
    status: Arc<Mutex<String>>,
    capabilities: Mutex<Value>,
    last_used: AtomicU64,
}

#[derive(Clone)]
pub struct LspState {
    handle: AppHandle,
    sessions: Arc<Mutex<HashMap<String, Arc<LspSession>>>>,
    start_lock: Arc<Mutex<()>>,
}

impl LspState {
    pub fn new(handle: AppHandle) -> Self {
        Self {
            handle,
            sessions: Arc::new(Mutex::new(HashMap::new())),
            start_lock: Arc::new(Mutex::new(())),
        }
    }
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn session_key(root: &str, server_id: &str) -> String {
    format!("{root}\0{server_id}")
}

fn spec_for_language(language: &str) -> Option<&'static ServerSpec> {
    SPECS.iter().find(|s| s.languages.contains(&language))
}

fn command_candidates(name: &str) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(paths) = std::env::var_os("PATH") {
        out.extend(std::env::split_paths(&paths).map(|p| p.join(name)));
    }
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        out.push(home.join(".cargo/bin").join(name));
        out.push(home.join(".local/bin").join(name));
        out.push(home.join("go/bin").join(name));
    }
    out.push(PathBuf::from("/opt/homebrew/bin").join(name));
    out.push(PathBuf::from("/usr/local/bin").join(name));
    out.push(PathBuf::from("/usr/bin").join(name));
    out
}

fn resolve_command(spec: &ServerSpec) -> Option<(PathBuf, Vec<String>)> {
    for (name, args) in spec.commands {
        if let Some(path) = command_candidates(name).into_iter().find(|p| p.is_file()) {
            return Some((path, args.iter().map(|x| (*x).to_string()).collect()));
        }
    }
    None
}

fn write_message(stdin: &Arc<Mutex<ChildStdin>>, message: &Value) -> Result<(), String> {
    let body = serde_json::to_vec(message).map_err(|e| e.to_string())?;
    let mut writer = stdin.lock().map_err(|_| "LSP 输入流锁异常".to_string())?;
    write!(writer, "Content-Length: {}\r\n\r\n", body.len()).map_err(|e| e.to_string())?;
    writer.write_all(&body).map_err(|e| e.to_string())?;
    writer.flush().map_err(|e| e.to_string())
}

fn read_message(reader: &mut BufReader<impl Read>) -> Result<Option<Value>, String> {
    let mut content_length = None;
    loop {
        let mut header = String::new();
        let n = reader.read_line(&mut header).map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(None);
        }
        if header == "\r\n" || header == "\n" {
            break;
        }
        if let Some((name, value)) = header.split_once(':') {
            if name.eq_ignore_ascii_case("Content-Length") {
                content_length = value.trim().parse::<usize>().ok();
            }
        }
    }
    let len = content_length.ok_or_else(|| "LSP 消息缺少 Content-Length".to_string())?;
    if len > 32 * 1024 * 1024 {
        return Err("LSP 消息超过 32MB 限制".to_string());
    }
    let mut body = vec![0; len];
    reader.read_exact(&mut body).map_err(|e| e.to_string())?;
    serde_json::from_slice(&body)
        .map(Some)
        .map_err(|e| e.to_string())
}

fn respond_to_server(stdin: &Arc<Mutex<ChildStdin>>, request: &Value) {
    let Some(id) = request.get("id") else { return };
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let result = match method {
        "workspace/configuration" => {
            let count = request
                .pointer("/params/items")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            Value::Array((0..count).map(|_| Value::Null).collect())
        }
        "workspace/applyEdit" => json!({
            "applied": false,
            "failureReason": "Ark 尚未开放由语言服务器直接修改工作区"
        }),
        _ => Value::Null,
    };
    let _ = write_message(
        stdin,
        &json!({ "jsonrpc": "2.0", "id": id, "result": result }),
    );
}

fn spawn_reader(
    handle: AppHandle,
    root: String,
    server_id: String,
    stdout: std::process::ChildStdout,
    stdin: Arc<Mutex<ChildStdin>>,
    pending: PendingRequests,
    status: Arc<Mutex<String>>,
) {
    std::thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            match read_message(&mut reader) {
                Ok(Some(message)) => {
                    if let Some(id) = message.get("id").and_then(Value::as_u64) {
                        if message.get("method").is_none() {
                            if let Ok(mut waiting) = pending.lock() {
                                if let Some(tx) = waiting.remove(&id) {
                                    let response = message
                                        .get("error")
                                        .map(|e| Err(e.to_string()))
                                        .unwrap_or_else(|| {
                                            Ok(message
                                                .get("result")
                                                .cloned()
                                                .unwrap_or(Value::Null))
                                        });
                                    let _ = tx.send(response);
                                }
                            }
                            continue;
                        }
                    }
                    if message.get("method").is_some() && message.get("id").is_some() {
                        respond_to_server(&stdin, &message);
                    } else if let Some(method) = message.get("method").and_then(Value::as_str) {
                        let _ = handle.emit(
                            "lsp://notification",
                            json!({
                                "root": root,
                                "server": server_id,
                                "method": method,
                                "params": message.get("params").cloned().unwrap_or(Value::Null)
                            }),
                        );
                    }
                }
                Ok(None) => break,
                Err(error) => {
                    let _ = handle.emit(
                        "lsp://notification",
                        json!({ "root": root, "server": server_id, "method": "ark/serverError", "params": { "message": error } }),
                    );
                    break;
                }
            }
        }
        if let Ok(mut value) = status.lock() {
            *value = "stopped".to_string();
        }
        if let Ok(mut waiting) = pending.lock() {
            for (_, tx) in waiting.drain() {
                let _ = tx.send(Err("LSP 进程已结束".to_string()));
            }
        }
        let _ = handle.emit(
            "lsp://notification",
            json!({ "root": root, "server": server_id, "method": "ark/serverStopped", "params": {} }),
        );
    });
}

impl LspSession {
    fn request(&self, method: &str, params: Value) -> Result<Value, String> {
        self.last_used.store(now_secs(), Ordering::Relaxed);
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = mpsc::channel();
        self.pending
            .lock()
            .map_err(|_| "LSP 请求表锁异常".to_string())?
            .insert(id, tx);
        if let Err(error) = write_message(
            &self.stdin,
            &json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }),
        ) {
            if let Ok(mut waiting) = self.pending.lock() {
                waiting.remove(&id);
            }
            return Err(error);
        }
        match rx.recv_timeout(REQUEST_TIMEOUT) {
            Ok(result) => result,
            Err(_) => {
                if let Ok(mut waiting) = self.pending.lock() {
                    waiting.remove(&id);
                }
                Err(format!("LSP 请求超时：{method}"))
            }
        }
    }

    fn notify(&self, method: &str, params: Value) -> Result<(), String> {
        self.last_used.store(now_secs(), Ordering::Relaxed);
        write_message(
            &self.stdin,
            &json!({ "jsonrpc": "2.0", "method": method, "params": params }),
        )
    }

    fn stop(&self) {
        let _ = self.notify("exit", Value::Null);
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Ok(mut value) = self.status.lock() {
            *value = "stopped".to_string();
        }
    }
}

fn start_session(state: &LspState, root: &str, language: &str) -> Result<Arc<LspSession>, String> {
    // 同一时刻只初始化一个服务，避免两个并发首请求重复启动并覆盖同一会话。
    let _start_guard = state.start_lock.lock().map_err(|_| "LSP 启动锁异常")?;
    let spec = spec_for_language(language).ok_or_else(|| format!("暂不支持 {language} 的 LSP"))?;
    let key = session_key(root, spec.id);
    {
        let mut sessions = state.sessions.lock().map_err(|_| "LSP 状态锁异常")?;
        if let Some(existing) = sessions.get(&key).cloned() {
            let running = existing
                .status
                .lock()
                .map(|value| value.as_str() != "stopped")
                .unwrap_or(false);
            if running {
                return Ok(existing);
            }
            sessions.remove(&key);
        }
    }
    if !Path::new(root).is_dir() {
        return Err("LSP 项目目录不存在".to_string());
    }
    // 资源上限：最多保留两个本地语言服务器，超出时回收最久未使用的实例。
    let evicted = {
        let mut sessions = state.sessions.lock().map_err(|_| "LSP 状态锁异常")?;
        if sessions.len() < 2 {
            None
        } else {
            let oldest = sessions
                .iter()
                .min_by_key(|(_, session)| session.last_used.load(Ordering::Relaxed))
                .map(|(key, _)| key.clone());
            oldest.and_then(|oldest| sessions.remove(&oldest))
        }
    };
    if let Some(session) = evicted {
        session.stop();
    }
    let (program, args) = resolve_command(spec).ok_or_else(|| format!("未安装 {}", spec.name))?;
    let mut child = Command::new(&program)
        .args(&args)
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("无法启动 {}：{e}", spec.name))?;
    let stdin = Arc::new(Mutex::new(child.stdin.take().ok_or("无法连接 LSP 输入流")?));
    let stdout = child.stdout.take().ok_or("无法连接 LSP 输出流")?;
    let pending = Arc::new(Mutex::new(HashMap::new()));
    let status = Arc::new(Mutex::new("starting".to_string()));
    spawn_reader(
        state.handle.clone(),
        root.to_string(),
        spec.id.to_string(),
        stdout,
        stdin.clone(),
        pending.clone(),
        status.clone(),
    );
    let session = Arc::new(LspSession {
        root: root.to_string(),
        server_id: spec.id.to_string(),
        stdin,
        child: Mutex::new(child),
        pending,
        next_id: AtomicU64::new(1),
        status,
        capabilities: Mutex::new(Value::Null),
        last_used: AtomicU64::new(now_secs()),
    });
    let root_uri = tauri::Url::from_file_path(root)
        .map_err(|_| "无法生成项目 file URI".to_string())?
        .to_string();
    let init = match session.request(
        "initialize",
        json!({
            "processId": std::process::id(),
            "clientInfo": { "name": "Ark", "version": env!("CARGO_PKG_VERSION") },
            "rootUri": root_uri,
            "workspaceFolders": [{ "uri": root_uri, "name": Path::new(root).file_name().and_then(|x| x.to_str()).unwrap_or("workspace") }],
            "capabilities": {
                "general": { "positionEncodings": ["utf-16"] },
                "workspace": { "workspaceFolders": true, "configuration": true },
                "textDocument": {
                    "synchronization": { "didSave": true, "dynamicRegistration": false },
                    "completion": { "completionItem": { "snippetSupport": false, "documentationFormat": ["markdown", "plaintext"] } },
                    "hover": { "contentFormat": ["markdown", "plaintext"] },
                    "signatureHelp": { "signatureInformation": { "documentationFormat": ["markdown", "plaintext"], "parameterInformation": { "labelOffsetSupport": true } } },
                    "definition": { "linkSupport": true },
                    "references": {},
                    "publishDiagnostics": { "relatedInformation": true, "versionSupport": true }
                }
            }
        }),
    ) {
        Ok(value) => value,
        Err(error) => {
            session.stop();
            return Err(error);
        }
    };
    if let Ok(mut caps) = session.capabilities.lock() {
        *caps = init.get("capabilities").cloned().unwrap_or(Value::Null);
    }
    if let Err(error) = session.notify("initialized", json!({})) {
        session.stop();
        return Err(error);
    }
    if let Ok(mut value) = session.status.lock() {
        *value = "ready".to_string();
    }
    state
        .sessions
        .lock()
        .map_err(|_| "LSP 状态锁异常")?
        .insert(key, session.clone());
    Ok(session)
}

#[tauri::command]
pub async fn lsp_detect(state: State<'_, LspState>) -> Result<Vec<LspServerInfo>, String> {
    // 先把会话快照搬出锁，再去碰磁盘。`resolve_command` 会沿 PATH 逐个 `is_file()`
    // （6 个 spec × 十来条候选路径），网络盘/冷缓存上这轮 stat 能到几十毫秒；
    // 持着 sessions 锁做它会把其它 LSP 命令（通知、诊断拉取）一起堵住。
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        type SessionSnapshot = (String, String, String);
        let running: Vec<SessionSnapshot> = match state.sessions.lock() {
            Ok(guard) => guard
                .values()
                .map(|s| {
                    (
                        s.server_id.clone(),
                        s.root.clone(),
                        s.status
                            .lock()
                            .map(|x| x.clone())
                            .unwrap_or_else(|_| "stopped".to_string()),
                    )
                })
                .collect(),
            Err(_) => return Err("LSP 状态锁异常".to_string()),
        };
        Ok(SPECS
            .iter()
            .map(|spec| {
                let installed = resolve_command(spec);
                let active = running.iter().find(|(id, _, _)| id == spec.id);
                LspServerInfo {
                    id: spec.id.to_string(),
                    name: spec.name.to_string(),
                    languages: spec.languages.iter().map(|x| (*x).to_string()).collect(),
                    installed: installed.is_some(),
                    path: installed.map(|x| x.0.to_string_lossy().into_owned()),
                    running: active.is_some(),
                    root: active.map(|(_, root, _)| root.clone()),
                    status: active
                        .map(|(_, _, status)| status.clone())
                        .unwrap_or_else(|| "stopped".to_string()),
                }
            })
            .collect())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lsp_start(
    state: State<'_, LspState>,
    root: String,
    language: String,
) -> Result<Value, String> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let session = start_session(&state, &root, &language)?;
        let caps = session
            .capabilities
            .lock()
            .map(|x| x.clone())
            .unwrap_or(Value::Null);
        Ok(json!({ "server": session.server_id, "status": "ready", "capabilities": caps }))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn find_session(state: &LspState, root: &str, language: &str) -> Result<Arc<LspSession>, String> {
    let spec = spec_for_language(language).ok_or_else(|| format!("暂不支持 {language} 的 LSP"))?;
    state
        .sessions
        .lock()
        .map_err(|_| "LSP 状态锁异常".to_string())?
        .get(&session_key(root, spec.id))
        .cloned()
        .ok_or_else(|| format!("{} 尚未启动", spec.name))
}

#[tauri::command]
pub async fn lsp_request(
    state: State<'_, LspState>,
    root: String,
    language: String,
    method: String,
    params: Value,
) -> Result<Value, String> {
    let session = find_session(&state, &root, &language)?;
    tauri::async_runtime::spawn_blocking(move || session.request(&method, params))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn lsp_notify(
    state: State<'_, LspState>,
    root: String,
    language: String,
    method: String,
    params: Value,
) -> Result<(), String> {
    find_session(&state, &root, &language)?.notify(&method, params)
}

#[tauri::command]
pub async fn lsp_stop(state: State<'_, LspState>, root: String) -> Result<(), String> {
    let sessions: Vec<Arc<LspSession>> = {
        let mut all = state.sessions.lock().map_err(|_| "LSP 状态锁异常")?;
        let keys: Vec<String> = all
            .iter()
            .filter_map(|(key, session)| (session.root == root).then_some(key.clone()))
            .collect();
        keys.into_iter()
            .filter_map(|key| all.remove(&key))
            .collect()
    };
    for session in sessions {
        session.stop();
    }
    Ok(())
}

#[tauri::command]
pub async fn lsp_cleanup_idle(
    state: State<'_, LspState>,
    max_idle_secs: Option<u64>,
) -> Result<usize, String> {
    let cutoff = now_secs().saturating_sub(max_idle_secs.unwrap_or(15 * 60).max(60));
    let sessions: Vec<Arc<LspSession>> = {
        let mut all = state.sessions.lock().map_err(|_| "LSP 状态锁异常")?;
        let keys: Vec<String> = all
            .iter()
            .filter_map(|(key, session)| {
                (session.last_used.load(Ordering::Relaxed) < cutoff).then_some(key.clone())
            })
            .collect();
        keys.into_iter()
            .filter_map(|key| all.remove(&key))
            .collect()
    };
    let count = sessions.len();
    for session in sessions {
        session.stop();
    }
    Ok(count)
}

pub fn kill_all(state: &LspState) {
    let sessions: Vec<Arc<LspSession>> = state
        .sessions
        .lock()
        .map(|mut all| all.drain().map(|(_, session)| session).collect())
        .unwrap_or_default();
    for session in sessions {
        session.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn reads_framed_json_rpc_messages() {
        let first = br#"{"jsonrpc":"2.0","id":1,"result":{"ok":true}}"#;
        let second = br#"{"jsonrpc":"2.0","method":"window/logMessage","params":{}}"#;
        let wire = format!(
            "Content-Length: {}\r\n\r\n{}Content-Length: {}\r\n\r\n{}",
            first.len(),
            String::from_utf8_lossy(first),
            second.len(),
            String::from_utf8_lossy(second)
        );
        let mut reader = BufReader::new(Cursor::new(wire.into_bytes()));
        assert_eq!(read_message(&mut reader).unwrap().unwrap()["id"], 1);
        assert_eq!(
            read_message(&mut reader).unwrap().unwrap()["method"],
            "window/logMessage"
        );
        assert!(read_message(&mut reader).unwrap().is_none());
    }

    #[test]
    fn language_servers_are_allowlisted() {
        assert_eq!(
            spec_for_language("rust").map(|x| x.id),
            Some("rust-analyzer")
        );
        assert_eq!(spec_for_language("cpp").map(|x| x.id), Some("clangd"));
        assert!(spec_for_language("shell").is_none());
        assert!(spec_for_language("../../malicious").is_none());
    }
}
