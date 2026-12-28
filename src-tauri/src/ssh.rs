use std::path::PathBuf;
use std::process::Command;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::connections::ConnectionRegistry;
use crate::AppState;

/// 一行 SSH 主机配置。字段名与 SQLite 列、前端 `SshHost` 一致（snake_case）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshHost {
    pub id: i64,
    pub label: String,
    pub target: String,
    pub port: Option<u16>,
    pub identity_file: Option<String>,
    pub group_name: Option<String>,
    pub last_used: Option<String>,
    pub sort_order: i64,
    pub created_at: String,
}

/// 新增/编辑表单的输入。id 为空表示新增。
#[derive(Debug, Clone, Deserialize, Default)]
pub struct SshHostInput {
    pub id: Option<i64>,
    pub label: String,
    pub target: String,
    #[serde(default)]
    pub port: Option<u16>,
    #[serde(default)]
    pub identity_file: Option<String>,
    #[serde(default)]
    pub group_name: Option<String>,
    #[serde(default)]
    pub sort_order: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SshResolved {
    pub user: String,
    pub hostname: String,
    pub port: u16,
    pub identity_files: Vec<String>,
    pub proxyjump: Option<String>,
}

fn row_to_host(row: &rusqlite::Row<'_>) -> rusqlite::Result<SshHost> {
    let port: Option<i64> = row.get(3)?;
    Ok(SshHost {
        id: row.get(0)?,
        label: row.get(1)?,
        target: row.get(2)?,
        port: port.map(|p| p as u16),
        identity_file: row.get(4)?,
        group_name: row.get(5)?,
        last_used: row.get(6)?,
        sort_order: row.get(7)?,
        created_at: row.get(8)?,
    })
}

const HOST_COLUMNS: &str = "id, label, target, port, identity_file, group_name, last_used, sort_order, created_at";

pub fn list_hosts(conn: &Connection) -> Result<Vec<SshHost>, String> {
    let sql = format!(
        "SELECT {HOST_COLUMNS} FROM ssh_hosts \
         ORDER BY (group_name IS NULL OR group_name = '') ASC, \
                  group_name COLLATE NOCASE, sort_order, label COLLATE NOCASE"
    );
    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], row_to_host)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

pub fn get_host(conn: &Connection, id: i64) -> Result<SshHost, String> {
    let sql = format!("SELECT {HOST_COLUMNS} FROM ssh_hosts WHERE id = ?1");
    conn.query_row(&sql, params![id], row_to_host)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => "主机不存在".to_string(),
            other => other.to_string(),
        })
}

fn required(value: &str, message: &str) -> Result<String, String> {
    let v = value.trim();
    if v.is_empty() {
        return Err(message.to_string());
    }
    if v.contains('\n') || v.contains('\r') {
        return Err("不能包含换行".to_string());
    }
    Ok(v.to_string())
}

fn optional(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_string)
}

/// 保存一条主机。返回值重新从库里读，保证 created_at / id 与前端收到的一致。
pub fn save_host(conn: &Connection, input: &SshHostInput) -> Result<SshHost, String> {
    let label = required(&input.label, "请填写主机名称")?;
    let target = required(&input.target, "请填写目标地址或 ~/.ssh/config 里的别名")?;
    if let Some(port) = input.port {
        if port == 0 {
            return Err("端口必须在 1–65535 之间".to_string());
        }
    }
    let identity = optional(&input.identity_file);
    let group = optional(&input.group_name)
        .map(|s| crate::ssh_groups::normalize(&s))
        .filter(|s| !s.is_empty());
    if let Some(path) = &group {
        crate::ssh_groups::remember(conn, path).map_err(|e| e.to_string())?;
    }

    match input.id {
        Some(id) => {
            let existing = get_host(conn, id)?;
            let sort = input.sort_order.unwrap_or(existing.sort_order);
            let changed = conn
                .execute(
                    "UPDATE ssh_hosts SET label=?1, target=?2, port=?3, identity_file=?4, \
                     group_name=?5, sort_order=?6 WHERE id=?7",
                    params![label, target, input.port, identity, group, sort, id],
                )
                .map_err(|e| e.to_string())?;
            if changed == 0 {
                return Err("主机不存在".to_string());
            }
            get_host(conn, id)
        }
        None => {
            conn.execute(
                "INSERT INTO ssh_hosts (label, target, port, identity_file, group_name, sort_order) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![label, target, input.port, identity, group, input.sort_order.unwrap_or(0)],
            )
            .map_err(|e| e.to_string())?;
            let id = conn.last_insert_rowid();
            get_host(conn, id)
        }
    }
}

pub fn remove_host(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM ssh_hosts WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

fn remove_idle_host(conn: &Connection, connections: &ConnectionRegistry, id: i64) -> Result<(), String> {
    // 单个窗口看不到其他窗口的终端，终端退出后远程文件也可能仍需查主机才能保存。
    if connections.in_use(&[id]) {
        return Err("hosts.removeBusy".into());
    }
    remove_host(conn, id)
}

/// 同级主机重新排序：传入的顺序就是新的 sort_order（0,1,2...）。
/// 只给同一个分组的全部 host id，调用方负责；失败时事务整体回滚。
pub fn reorder_hosts(conn: &mut Connection, ids: &[i64]) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    for (index, id) in ids.iter().enumerate() {
        let changed = tx
            .execute(
                "UPDATE ssh_hosts SET sort_order = ?1 WHERE id = ?2",
                params![index as i64, id],
            )
            .map_err(|e| e.to_string())?;
        if changed == 0 {
            return Err("主机不存在".to_string());
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

pub fn touch_host(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE ssh_hosts SET last_used = datetime('now') WHERE id = ?1",
        params![id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ---------- WindTerm 导入 ----------

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WindtermImportSummary {
    pub total: usize,
    pub imported: usize,
    pub skipped: usize,
    /// 导入项中带 WindTerm 代理/JumpServer 配置的数量（Ark 主机模型暂不保存这些代理字段）
    pub proxy: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct WindtermSession {
    label: String,
    target: String,
    port: Option<u16>,
    group_name: Option<String>,
    uses_proxy: bool,
}

/// 解析 WindTerm 的 user.sessions（JSON 数组，键名带点）。只取 SSH 连接和可移植的字段；
/// autoLogin（加密保存的密码）与 proxyPassword 绝不读出/记录。
fn parse_windterm_sessions(text: &str) -> Result<Vec<WindtermSession>, String> {
    let value: serde_json::Value =
        serde_json::from_str(text).map_err(|e| format!("WindTerm 会话文件不是合法 JSON：{e}"))?;
    let arr = value
        .as_array()
        .ok_or_else(|| "WindTerm 会话文件格式异常：根不是数组".to_string())?;
    let mut out = Vec::new();
    for item in arr {
        let Some(obj) = item.as_object() else { continue };
        let text_field = |key: &str| obj.get(key).and_then(serde_json::Value::as_str);
        if !text_field("session.protocol").is_some_and(|p| p.eq_ignore_ascii_case("ssh")) {
            continue;
        }
        let target = text_field("session.target").unwrap_or("").trim();
        if target.is_empty() {
            continue;
        }
        let label = text_field("session.label")
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .unwrap_or(target)
            .to_string();
        let port = obj
            .get("session.port")
            .and_then(|v| v.as_u64().or_else(|| v.as_str().and_then(|s| s.parse().ok())))
            .and_then(|p| u16::try_from(p).ok())
            .filter(|p| *p > 0);
        let group_name = text_field("session.group")
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string);
        let proxy = text_field("session.proxy").unwrap_or("None");
        let uses_proxy = !proxy.eq_ignore_ascii_case("none")
            || text_field("session.proxyJumpServer1")
                .is_some_and(|v| !v.trim().is_empty());
        // WindTerm 的登录用户名在加密的 autoLogin 里，user.sessions 没有明文；按 Ark 的默认约定补 root。
        // 已有 user@host 的 target 保持原样。
        let target = if target.contains('@') { target.to_string() } else { format!("root@{target}") };
        out.push(WindtermSession { label, target, port, group_name, uses_proxy });
    }
    Ok(out)
}

/// 去重只看标签 + 主机（去掉 user@）+ 端口；现有 host 的 port=None 按 22 算。
/// 这样 Ark 已有的 `root@10.20.200.14` 与 WindTerm 的 `10.20.200.14` 不会重复。
fn host_dedupe_key(label: &str, target: &str, port: Option<u16>) -> String {
    let host = target.rsplit('@').next().unwrap_or(target).trim().to_ascii_lowercase();
    let label = label.trim().to_lowercase();
    format!("{label}|{host}|{}", port.unwrap_or(22))
}

fn import_windterm_sessions(
    conn: &Connection,
    sessions: &[WindtermSession],
) -> Result<WindtermImportSummary, String> {
    let mut seen: std::collections::HashSet<String> = list_hosts(conn)?
        .into_iter()
        .map(|h| host_dedupe_key(&h.label, &h.target, h.port))
        .collect();
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut proxy = 0usize;
    for (index, session) in sessions.iter().enumerate() {
        let key = host_dedupe_key(&session.label, &session.target, session.port);
        if seen.contains(&key) {
            skipped += 1;
            continue;
        }
        let input = SshHostInput {
            id: None,
            label: session.label.clone(),
            target: session.target.clone(),
            port: session.port,
            identity_file: None,
            group_name: session.group_name.clone(),
            sort_order: Some(index as i64),
        };
        match save_host(conn, &input) {
            Ok(_) => {
                seen.insert(key);
                imported += 1;
                if session.uses_proxy {
                    proxy += 1;
                }
            }
            Err(_) => skipped += 1,
        }
    }
    Ok(WindtermImportSummary { total: sessions.len(), imported, skipped, proxy })
}

fn windterm_profile_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        roots.push(home.join("Library/Application Support/WindTerm/.wind/profiles"));
        roots.push(home.join(".config/WindTerm/.wind/profiles"));
        roots.push(home.join(".local/share/WindTerm/.wind/profiles"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        roots.push(PathBuf::from(appdata).join("WindTerm/.wind/profiles"));
    }
    roots
}

fn windterm_session_files() -> Vec<PathBuf> {
    let mut files = Vec::new();
    for root in windterm_profile_roots() {
        let Ok(profiles) = std::fs::read_dir(root) else { continue };
        for profile in profiles.flatten() {
            let candidate = profile.path().join("terminal/user.sessions");
            if candidate.is_file() {
                files.push(candidate);
            }
        }
    }
    files.sort();
    files.dedup();
    files
}

#[tauri::command]
pub async fn ssh_import_windterm(
    group: Option<String>,
    state: State<'_, AppState>,
) -> Result<WindtermImportSummary, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let files = windterm_session_files();
        if files.is_empty() {
            return Err("未找到 WindTerm 的 user.sessions（确认 WindTerm 已安装并保存过会话）".to_string());
        }
        let mut sessions = Vec::new();
        for path in files {
            let text = std::fs::read_to_string(&path)
                .map_err(|e| format!("读取 WindTerm 会话文件失败（{}）：{e}", path.display()))?;
            sessions.extend(parse_windterm_sessions(&text)?);
        }
        let conn = db.lock().map_err(|e| e.to_string())?;
        if let Some(base) = group {
            for session in &mut sessions {
                session.group_name = Some(match &session.group_name {
                    Some(name) => format!("{base}>{name}"),
                    None => base.clone(),
                });
            }
        }
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let summary = import_windterm_sessions(&tx, &sessions)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(summary)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- Tauri commands ----------

#[derive(Serialize)]
pub struct HostLibrary {
    hosts: Vec<SshHost>,
    groups: std::collections::BTreeSet<String>,
}

#[tauri::command]
pub async fn ssh_hosts_list(state: State<'_, AppState>) -> Result<HostLibrary, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        Ok(HostLibrary { hosts: list_hosts(&conn)?, groups: crate::ssh_groups::list(&conn)? })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ssh_host_save(state: State<'_, AppState>, host: SshHostInput) -> Result<SshHost, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let saved = save_host(&tx, &host)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(saved)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ssh_host_remove(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let db = state.db.clone();
    let connections = state.connections.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // 和 terminal_open_ssh 的主机查询、占用登记共用锁，避免在二者之间删除主机。
        let conn = db.lock().map_err(|e| e.to_string())?;
        remove_idle_host(&conn, &connections, id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ssh_host_touch(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        touch_host(&conn, id)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ssh_hosts_reorder(state: State<'_, AppState>, ids: Vec<i64>) -> Result<(), String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = db.lock().map_err(|e| e.to_string())?;
        reorder_hosts(&mut conn, &ids)
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------- ssh 可执行文件 / 参数 / 路径 ----------

/// GUI 从访达启动时 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin；用户若用 Homebrew 的
/// 新版 OpenSSH 必须能找到。顺序与 lsp::command_candidates 一致：PATH → 常见安装目录。
pub fn ssh_binary() -> String {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(paths) = std::env::var_os("PATH") {
        candidates.extend(std::env::split_paths(&paths).map(|p| p.join("ssh")));
    }
    if let Some(home) = std::env::var_os("HOME") {
        candidates.push(PathBuf::from(home).join(".local/bin/ssh"));
    }
    candidates.push(PathBuf::from("/opt/homebrew/bin/ssh"));
    candidates.push(PathBuf::from("/usr/local/bin/ssh"));
    candidates.push(PathBuf::from("/usr/bin/ssh"));
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| "ssh".to_string())
}

pub(crate) fn expand_tilde(path: &str) -> String {
    if path == "~" || path.starts_with("~/") {
        if let Some(home) = std::env::var_os("HOME") {
            return PathBuf::from(home).join(path.trim_start_matches("~/")).to_string_lossy().into_owned();
        }
    }
    path.to_string()
}

/// 所有会话共用一个短 socket：mux 的 ControlPath 有 104 字节（sockaddr_un.sun_path）
/// 硬上限，而 macOS 的 $TMPDIR 本身就有约 50 字节；不要再拼 %C 或主机名。
pub fn control_dir() -> PathBuf {
    std::env::temp_dir().join(format!("ark-ssh-{}", std::process::id()))
}

pub fn control_path(host_id: i64) -> PathBuf {
    control_dir().join(format!("h{host_id}"))
}

pub fn ensure_control_dir() -> Result<PathBuf, String> {
    let dir = control_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建 SSH 控制目录失败：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    if dir.to_string_lossy().len() > 80 {
        return Err("SSH 控制 socket 路径过长".to_string());
    }
    Ok(dir)
}

/// 应用退出时删除本进程的 ControlPath 目录（只删自己的 pid 目录，不影响其它实例）。
pub fn cleanup_control_dir() {
    let _ = std::fs::remove_dir_all(control_dir());
}

/// 给终端 ssh 进程的参数。target 一律放在 `--` 之后：只走 argv 仍然挡不住
/// target 以 `-` 开头被 ssh 当成选项（Command::arg 防的是 shell 注入）。
pub fn terminal_args(host: &SshHost) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-o".into(), "ControlMaster=auto".into(),
        "-o".into(), format!("ControlPath={}", control_path(host.id).to_string_lossy()),
        "-o".into(), "ControlPersist=60".into(),
        "-o".into(), "ServerAliveInterval=30".into(),
        // 首次连接主机只自动记录 key（TOFU），以后 key 变了仍然拒绝；不再卡在 yes/no 提示。
        "-o".into(), "StrictHostKeyChecking=accept-new".into(),
    ];

    if let Some(port) = host.port {
        args.push("-p".into());
        args.push(port.to_string());
    }
    if let Some(key) = host.identity_file.as_deref().map(expand_tilde) {
        args.push("-i".into());
        args.push(key);
    }
    args.push("--".into());
    args.push(host.target.clone());
    args
}

/// 让已认证的 ControlMaster 多一个 mux 客户端（`-N` 不执行远端命令），
/// 这样终端关掉后 socket 不会在 ControlPersist 宽限期后被回收。
pub fn keepalive_args(host: &SshHost) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "-o".into(), "ControlMaster=no".into(),
        "-o".into(), format!("ControlPath={}", control_path(host.id).to_string_lossy()),
        "-o".into(), "BatchMode=yes".into(),
        "-o".into(), "ConnectTimeout=5".into(),
    ];
    if let Some(port) = host.port {
        args.push("-p".into());
        args.push(port.to_string());
    }
    if let Some(key) = host.identity_file.as_deref().map(expand_tilde) {
        args.push("-i".into());
        args.push(key);
    }
    args.push("-N".into());
    args.push("--".into());
    args.push(host.target.clone());
    args
}

/// 通知已存在的 ControlMaster 退出（app_close 用；socket 不存在时直接跳过）。
pub fn exit_control_master(host: &SshHost) -> bool {
    let sock = control_path(host.id);
    if !sock.exists() {
        return false;
    }
    let status = std::process::Command::new(ssh_binary())
        .arg("-S")
        .arg(&sock)
        .arg("-O")
        .arg("exit")
        .arg("--")
        .arg(&host.target)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    matches!(status, Ok(s) if s.success())
}

/// 给 ssh -G 的参数：只关心目标解析，不带 mux 选项。
fn resolve_args(host: &SshHostInput) -> Vec<String> {
    let mut args: Vec<String> = vec!["-G".into()];
    if let Some(port) = host.port {
        args.push("-p".into());
        args.push(port.to_string());
    }
    if let Some(key) = host.identity_file.as_deref().map(str::trim).filter(|v| !v.is_empty()) {
        args.push("-i".into());
        args.push(expand_tilde(key));
    }
    args.push("--".into());
    args.push(host.target.trim().to_string());
    args
}

fn parse_ssh_g_output(out: &str) -> Result<SshResolved, String> {
    let mut user: Option<String> = None;
    let mut hostname: Option<String> = None;
    let mut port: Option<u16> = None;
    let mut identity_files: Vec<String> = Vec::new();
    let mut proxyjump: Option<String> = None;
    for line in out.lines() {
        let mut parts = line.split_whitespace();
        let Some(key) = parts.next() else { continue };
        let value = parts.next().map(str::to_string);
        match (key, value) {
            ("user", Some(v)) => user = Some(v),
            ("hostname", Some(v)) => hostname = Some(v),
            ("port", Some(v)) => port = v.parse().ok(),
            ("identityfile", Some(v)) => identity_files.push(v),
            ("proxyjump", Some(v)) if v != "none" => proxyjump = Some(v),
            _ => {}
        }
    }
    Ok(SshResolved {
        user: user.ok_or_else(|| "ssh -G 输出中缺少 user".to_string())?,
        hostname: hostname.ok_or_else(|| "ssh -G 输出中缺少 hostname".to_string())?,
        port: port.ok_or_else(|| "ssh -G 输出中缺少合法端口".to_string())?,
        identity_files,
        proxyjump,
    })
}

fn resolve_blocking(input: &SshHostInput) -> Result<SshResolved, String> {
    let target = input.target.trim();
    if target.is_empty() {
        return Err("请填写目标地址或别名".to_string());
    }
    if target.contains('\n') || target.contains('\r') {
        return Err("目标不能包含换行".to_string());
    }
    let args = resolve_args(input);
    let out = Command::new(ssh_binary())
        .args(&args)
        .output()
        .map_err(|e| format!("无法运行 ssh：{e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let line = err.lines().find(|l| !l.trim().is_empty()).unwrap_or("ssh -G 失败");
        return Err(line.trim().to_string());
    }
    parse_ssh_g_output(&String::from_utf8_lossy(&out.stdout))
}

/// 解析生效的 user / hostname / port / 密钥 / ProxyJump（ssh -G）；表单保存前预览用。
#[tauri::command]
pub async fn ssh_resolve(host: SshHostInput) -> Result<SshResolved, String> {
    tauri::async_runtime::spawn_blocking(move || resolve_blocking(&host))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(1);

    fn test_db() -> (PathBuf, Connection) {
        let path = std::env::temp_dir().join(format!(
            "ark-ssh-test-{}-{}.db",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_file(&path);
        let conn = crate::storage::init(&path).unwrap();
        (path, conn)
    }

    fn input(label: &str, target: &str) -> SshHostInput {
        SshHostInput {
            label: label.to_string(),
            target: target.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn host_crud_roundtrip_and_trim() {
        let (path, conn) = test_db();
        let mut new_host = input("  web-01  ", " deploy@10.0.1.7 ");
        new_host.port = Some(2222);
        new_host.identity_file = Some("  ~/.ssh/id_ed25519  ".into());
        new_host.group_name = Some("  生产  ".into());
        let saved = save_host(&conn, &new_host).unwrap();
        assert_eq!(saved.label, "web-01");
        assert_eq!(saved.target, "deploy@10.0.1.7");
        assert_eq!(saved.port, Some(2222));
        assert_eq!(saved.identity_file.as_deref(), Some("~/.ssh/id_ed25519"));
        assert_eq!(saved.group_name.as_deref(), Some("生产"));
        assert_eq!(list_hosts(&conn).unwrap(), vec![saved.clone()]);

        let mut edit = new_host.clone();
        edit.id = Some(saved.id);
        edit.label = "db-01".into();
        edit.port = None;
        edit.group_name = Some("  ".into());
        let edited = save_host(&conn, &edit).unwrap();
        assert_eq!(edited.id, saved.id);
        assert_eq!(edited.label, "db-01");
        assert_eq!(edited.port, None);
        assert_eq!(edited.group_name, None);
        assert_eq!(edited.created_at, saved.created_at);

        touch_host(&conn, saved.id).unwrap();
        assert!(get_host(&conn, saved.id).unwrap().last_used.is_some());
        remove_host(&conn, saved.id).unwrap();
        assert!(get_host(&conn, saved.id).is_err());
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn single_host_delete_respects_terminals_and_remote_tabs_across_windows() {
        let db = crate::storage::init(std::path::Path::new(":memory:")).unwrap();
        let other = save_host(&db, &input("other", "other")).unwrap();
        // 控制目录清理测试会创建 h1 占位文件，避免并行测试误判为已建立的连接。
        let host = save_host(&db, &input("remote", "remote")).unwrap();
        let connections = ConnectionRegistry::for_test();
        let second_window = connections.clone();
        second_window.terminal_opened(&host);
        assert_eq!(remove_idle_host(&db, &connections, host.id).unwrap_err(), "hosts.removeBusy");
        remove_idle_host(&db, &connections, other.id).unwrap();
        second_window.hold_opened(host.id).unwrap();
        second_window.terminal_exited(host.id);
        assert_eq!(remove_idle_host(&db, &connections, host.id).unwrap_err(), "hosts.removeBusy");
        assert_eq!(list_hosts(&db).unwrap(), vec![host.clone()]);
        second_window.hold_closed(host.id);
        remove_idle_host(&db, &connections, host.id).unwrap();
        assert!(list_hosts(&db).unwrap().is_empty());
    }

    #[test]
    fn saving_hosts_creates_and_reuses_group_paths() {
        let db = crate::storage::init(std::path::Path::new(":memory:")).unwrap();
        save_host(&db, &input("solo", "solo")).unwrap();
        assert!(crate::ssh_groups::list(&db).unwrap().is_empty());
        for (host, group) in [("web", " 研发 > 测试 "), ("db", "研发>测试")] {
            let mut entry = input(host, host);
            entry.group_name = Some(group.into());
            let saved = save_host(&db, &entry).unwrap();
            assert_eq!(saved.group_name.as_deref(), Some("研发>测试"));
            assert_eq!(
                crate::ssh_groups::list(&db).unwrap(),
                ["研发".to_owned(), "研发>测试".to_owned()].into()
            );
        }
    }

    #[test]
    fn save_rejects_blank_required_fields_and_port_zero() {
        let (path, conn) = test_db();
        assert!(save_host(&conn, &input(" ", "host")).is_err());
        assert!(save_host(&conn, &input("name", "  ")).is_err());
        let mut h = input("name", "host");
        h.port = Some(0);
        assert!(save_host(&conn, &h).is_err());
        assert!(list_hosts(&conn).unwrap().is_empty());
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn reorder_hosts_persists_sort_order_and_rolls_back_unknown_id() {
        let (path, mut conn) = test_db();
        let mut ids = Vec::new();
        for (i, label) in ["a", "b", "c"].iter().enumerate() {
            let mut h = input(label, label);
            h.group_name = Some("g".into());
            h.sort_order = Some(i as i64);
            ids.push(save_host(&conn, &h).unwrap().id);
        }
        reorder_hosts(&mut conn, &[ids[2], ids[0], ids[1]]).unwrap();
        let labels: Vec<_> = list_hosts(&conn).unwrap().into_iter().map(|h| h.label).collect();
        assert_eq!(labels, vec!["c", "a", "b"]);
        assert!(reorder_hosts(&mut conn, &[ids[0], 999_999]).is_err());
        let after_error: Vec<_> = list_hosts(&conn).unwrap().into_iter().map(|h| h.label).collect();
        assert_eq!(after_error, vec!["c", "a", "b"]);
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn terminal_args_put_dash_target_after_option_terminator() {
        let host = SshHost {
            id: 7,
            label: "x".into(),
            target: "-oProxyCommand=touch /tmp/pwned".into(),
            port: Some(2200),
            identity_file: Some("/tmp/key".into()),
            group_name: None,
            last_used: None,
            sort_order: 0,
            created_at: String::new(),
        };
        let args = terminal_args(&host);
        assert_eq!(args[args.len() - 2..], ["--".to_string(), host.target.clone()]);
        assert!(args.contains(&"2200".to_string()));
        assert!(args.contains(&"/tmp/key".to_string()));
        assert!(args.iter().any(|a| a.starts_with("ControlPath=")));
        assert!(args.contains(&"ControlPersist=60".to_string()));
        assert!(args.contains(&"StrictHostKeyChecking=accept-new".to_string()));
        assert!(!args.iter().any(|a| a.contains("SendEnv")));
    }

    #[test]
    fn keepalive_args_reuse_existing_mux_without_authenticating() {
        let host = SshHost {
            id: 7,
            label: "x".into(),
            target: "deploy@10.0.1.7".into(),
            port: Some(2200),
            identity_file: Some("/tmp/key".into()),
            group_name: None,
            last_used: None,
            sort_order: 0,
            created_at: String::new(),
        };
        let args = keepalive_args(&host);
        assert!(args.contains(&"-N".to_string()));
        assert!(args.iter().any(|a| a == "ControlMaster=no"));
        assert!(args.iter().any(|a| a.starts_with("ControlPath=")));
        assert!(args.contains(&"BatchMode=yes".to_string()));
        assert!(args.contains(&"2200".to_string()));
        assert!(args.contains(&"/tmp/key".to_string()));
        assert_eq!(args[args.len() - 2..], ["--".to_string(), host.target.clone()]);
    }

    #[test]
    fn windterm_import_parses_ssh_and_dedupes_existing_hosts() {
        let json = serde_json::json!([
            { "session.protocol": "SSH", "session.target": "10.20.200.14", "session.port": 22, "session.group": "南京", "session.autoLogin": "encrypted-secret" },
            { "session.protocol": "SSH", "session.label": "db-01", "session.target": "deploy@10.0.1.7", "session.port": 2222, "session.group": "生产" },
            { "session.protocol": "SSH", "session.label": "jump", "session.target": "10.0.0.9", "session.port": 22, "session.group": "生产", "session.proxy": "System" },
            { "session.protocol": "TELNET", "session.target": "ignored" }
        ])
        .to_string();
        let sessions = parse_windterm_sessions(&json).unwrap();
        assert_eq!(sessions.len(), 3);
        assert_eq!(sessions[0].label, "10.20.200.14");
        assert_eq!(sessions[1].label, "db-01");
        assert_eq!(sessions[1].port, Some(2222));
        assert!(sessions[2].uses_proxy);

        let (path, conn) = test_db();
        let existing = save_host(&conn, &input("10.20.200.14", "root@10.20.200.14")).unwrap();
        assert_eq!(existing.label, "10.20.200.14");
        let summary = import_windterm_sessions(&conn, &sessions).unwrap();
        assert_eq!(summary, WindtermImportSummary { total: 3, imported: 2, skipped: 1, proxy: 1 });
        let hosts = list_hosts(&conn).unwrap();
        assert_eq!(hosts.len(), 3);
        assert!(hosts.iter().any(|h| h.label == "db-01" && h.port == Some(2222) && h.group_name.as_deref() == Some("生产")));
        assert!(hosts.iter().any(|h| h.label == "jump" && h.target == "root@10.0.0.9"));
        assert!(hosts.iter().any(|h| h.label == "db-01" && h.target == "deploy@10.0.1.7"));

        let again = import_windterm_sessions(&conn, &sessions).unwrap();
        assert_eq!(again, WindtermImportSummary { total: 3, imported: 0, skipped: 3, proxy: 0 });
        assert_eq!(list_hosts(&conn).unwrap().len(), 3);
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn control_path_is_short_enough_for_sun_path() {
        let p = control_path(123_456_789);
        assert!(p.to_string_lossy().len() < 100, "{} too long", p.display());
        assert_eq!(control_dir().file_name().unwrap().to_string_lossy(), format!("ark-ssh-{}", std::process::id()));
    }

    #[test]
    fn cleanup_control_dir_removes_this_process_socket_dir() {
        let dir = control_dir();
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("h1"), b"socket").unwrap();
        cleanup_control_dir();
        assert!(!dir.exists());
    }

    #[test]
    fn parses_ssh_g_fields() {
        let out = "user deploy\nhostname 10.0.1.7\nport 2222\nidentityfile ~/.ssh/id_ed25519\nidentityfile ~/.ssh/id_rsa\nproxyjump bastion\ncompression no\n";
        let r = parse_ssh_g_output(out).unwrap();
        assert_eq!(r.user, "deploy");
        assert_eq!(r.hostname, "10.0.1.7");
        assert_eq!(r.port, 2222);
        assert_eq!(r.identity_files.len(), 2);
        assert_eq!(r.proxyjump.as_deref(), Some("bastion"));
    }

    #[test]
    fn resolve_rejects_empty_target() {
        let mut h = input("x", "x");
        h.target = " ".into();
        assert!(resolve_blocking(&h).is_err());
    }
}
