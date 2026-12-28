//! SSH 连接注册表：按主机跟踪终端与远端标签的 lease，负责 keepalive 与退出清理。
//!
//! 连接仍由终端里的系统 ssh 建立（ControlMaster=auto）；SFTP 每次操作还是新起一个
//! `ssh -T -s ... sftp` 子进程（持久控制通道后续再做）。这里解决的是生命周期：
//! - 终端退出后若还有远端标签（hold），用一个 `ssh -N` mux client 把 ControlMaster 留住；
//! - 最后一个 lease 释放后停掉 keepalive，让 ControlMaster 走 60s 宽限；
//! - 退出时清理 keepalive 并通知 master 退出。

use std::collections::HashMap;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::{AppHandle, Emitter, State};

use crate::ssh::{self, SshHost};
use crate::AppState;

const WAIT_TIMEOUT: Duration = Duration::from_secs(120);
const OFFLINE_GRACE: Duration = Duration::from_millis(1500);
const POLL_INTERVAL: Duration = Duration::from_millis(100);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SshState {
    Connecting,
    Online,
    Offline,
}

impl SshState {
    fn as_str(self) -> &'static str {
        match self {
            SshState::Connecting => "connecting",
            SshState::Online => "online",
            SshState::Offline => "offline",
        }
    }
}

struct HostConnection {
    host: SshHost,
    terminals: usize,
    holds: usize,
    state: SshState,
    reason: Option<String>,
    keepalive: Option<Child>,
}

enum OutEvent {
    Ssh { host_id: i64, state: SshState, reason: Option<String> },
    Sftp { host_id: i64, state: &'static str, reason: Option<String> },
}

/// 连接注册表。Clone 共享同一份状态；AppState 持有它，终端与 SFTP 命令共用。
#[derive(Clone)]
pub struct ConnectionRegistry {
    handle: Option<AppHandle>,
    inner: Arc<Mutex<HashMap<i64, HostConnection>>>,
}

impl ConnectionRegistry {
    pub fn new(handle: AppHandle) -> Self {
        Self { handle: Some(handle), inner: Arc::new(Mutex::new(HashMap::new())) }
    }

    #[cfg(test)]
    pub(crate) fn for_test() -> Self {
        Self { handle: None, inner: Arc::new(Mutex::new(HashMap::new())) }
    }

    pub fn in_use(&self, ids: &[i64]) -> bool {
        let map = self.lock();
        ids.iter().any(|id| map.get(id).is_some_and(|c| c.terminals > 0 || c.holds > 0))
    }

    #[cfg(test)]
    fn test_snapshot(&self, host_id: i64) -> Option<(SshState, usize, usize)> {
        let map = self.lock();
        map.get(&host_id).map(|c| (c.state, c.terminals, c.holds))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<i64, HostConnection>> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn flush(&self, events: Vec<OutEvent>) {
        let Some(handle) = &self.handle else { return; };
        for event in events {
            match event {
                OutEvent::Ssh { host_id, state, reason } => {
                    let _ = handle.emit("ssh://state", json!({
                        "hostId": host_id, "state": state.as_str(), "reason": reason
                    }));
                }
                OutEvent::Sftp { host_id, state, reason } => {
                    let _ = handle.emit("sftp://state", json!({
                        "hostId": host_id, "state": state, "reason": reason
                    }));
                }
            }
        }
    }

    fn ensure_keepalive(conn: &mut HostConnection) {
        if conn.holds == 0 || conn.state != SshState::Online { return; }
        if !ssh::control_path(conn.host.id).exists() { return; }
        if let Some(child) = conn.keepalive.as_mut() {
            if matches!(child.try_wait(), Ok(None)) { return; }
        }
        match spawn_keepalive(&conn.host) {
            Ok(child) => conn.keepalive = Some(child),
            Err(error) => conn.reason = Some(error),
        }
    }

    /// 终端 ssh 已 spawn：记录一个 terminal lease，并把连接标成 connecting。
    pub fn terminal_opened(&self, host: &SshHost) {
        let mut events = Vec::new();
        {
            let mut map = self.lock();
            let conn = map.entry(host.id).or_insert_with(|| HostConnection {
                host: host.clone(),
                terminals: 0,
                holds: 0,
                state: SshState::Offline,
                reason: None,
                keepalive: None,
            });
            conn.host = host.clone();
            conn.terminals += 1;
            let online = conn.state == SshState::Online && ssh::control_path(host.id).exists();
            if !online {
                if conn.state != SshState::Connecting {
                    conn.state = SshState::Connecting;
                    conn.reason = None;
                    events.push(OutEvent::Ssh { host_id: host.id, state: SshState::Connecting, reason: None });
                }
                stop_keepalive(conn);
            }
        }
        self.flush(events);
    }

    /// 终端 ssh 退出（EOF 或显式关闭）：释放 terminal lease；仍有 hold 时用 keepalive 保住 mux。
    pub fn terminal_exited(&self, host_id: i64) {
        let mut events = Vec::new();
        {
            let mut map = self.lock();
            let Some(conn) = map.get_mut(&host_id) else { return; };
            conn.terminals = conn.terminals.saturating_sub(1);
            if conn.terminals > 0 { return; }
            let socket_alive = ssh::control_path(host_id).exists();
            if conn.holds > 0 && socket_alive {
                if conn.state != SshState::Online {
                    conn.state = SshState::Online;
                    conn.reason = None;
                    events.push(OutEvent::Ssh { host_id, state: SshState::Online, reason: None });
                }
                Self::ensure_keepalive(conn);
                events.push(OutEvent::Sftp { host_id, state: "ready", reason: None });
            } else if conn.holds > 0 {
                stop_keepalive(conn);
                if conn.state != SshState::Offline {
                    conn.state = SshState::Offline;
                    conn.reason = Some("SSH 会话已结束".to_string());
                    events.push(OutEvent::Ssh { host_id, state: SshState::Offline, reason: conn.reason.clone() });
                }
                events.push(OutEvent::Sftp { host_id, state: "broken", reason: conn.reason.clone() });
            } else {
                stop_keepalive(conn);
                if conn.state != SshState::Offline {
                    conn.state = SshState::Offline;
                    conn.reason = None;
                    events.push(OutEvent::Ssh { host_id, state: SshState::Offline, reason: None });
                }
            }
        }
        self.flush(events);
    }

    /// 打开远端文件标签：持有一个 hold lease，必要时起 keepalive。
    pub fn hold_opened(&self, host_id: i64) -> Result<(), String> {
        let mut events = Vec::new();
        {
            let mut map = self.lock();
            let Some(conn) = map.get_mut(&host_id) else {
                return Err("SSH 连接尚未建立".to_string());
            };
            conn.holds += 1;
            if ssh::control_path(host_id).exists() {
                if conn.state != SshState::Online {
                    conn.state = SshState::Online;
                    conn.reason = None;
                    events.push(OutEvent::Ssh { host_id, state: SshState::Online, reason: None });
                }
                Self::ensure_keepalive(conn);
                events.push(OutEvent::Sftp { host_id, state: "ready", reason: None });
            } else if conn.state == SshState::Offline {
                events.push(OutEvent::Sftp { host_id, state: "broken", reason: conn.reason.clone() });
            }
        }
        self.flush(events);
        Ok(())
    }

    /// 关闭远端标签：释放 hold lease；最后一个 lease 释放后停 keepalive。
    pub fn hold_closed(&self, host_id: i64) {
        let mut events = Vec::new();
        {
            let mut map = self.lock();
            let Some(conn) = map.get_mut(&host_id) else { return; };
            if conn.holds == 0 { return; }
            conn.holds -= 1;
            if conn.holds == 0 {
                stop_keepalive(conn);
                events.push(OutEvent::Sftp { host_id, state: "idle", reason: None });
                if conn.terminals == 0 && conn.state != SshState::Offline {
                    conn.state = SshState::Offline;
                    conn.reason = None;
                    events.push(OutEvent::Ssh { host_id, state: SshState::Offline, reason: None });
                }
            }
        }
        self.flush(events);
    }

    fn mark_online(&self, host_id: i64) {
        let mut events = Vec::new();
        {
            let mut map = self.lock();
            let Some(conn) = map.get_mut(&host_id) else { return; };
            if conn.state != SshState::Online {
                conn.state = SshState::Online;
                conn.reason = None;
                events.push(OutEvent::Ssh { host_id, state: SshState::Online, reason: None });
            }
            if conn.holds > 0 {
                Self::ensure_keepalive(conn);
                events.push(OutEvent::Sftp { host_id, state: "ready", reason: None });
            }
        }
        self.flush(events);
    }

    fn mark_offline(&self, host_id: i64, reason: &str) {
        let mut events = Vec::new();
        {
            let mut map = self.lock();
            let Some(conn) = map.get_mut(&host_id) else { return; };
            stop_keepalive(conn);
            if conn.state != SshState::Offline {
                conn.state = SshState::Offline;
                conn.reason = Some(reason.to_string());
                events.push(OutEvent::Ssh { host_id, state: SshState::Offline, reason: conn.reason.clone() });
            }
            if conn.holds > 0 {
                events.push(OutEvent::Sftp { host_id, state: "broken", reason: conn.reason.clone() });
            }
        }
        self.flush(events);
    }

    /// 等终端把 ControlPath socket 建出来（登录/2FA 期间会一直等）；
    /// 终端已退出则带原因失败，不再由前端轮询 SFTP。
    pub async fn wait_online(&self, host_id: i64) -> Result<(), String> {
        let deadline = Instant::now() + WAIT_TIMEOUT;
        let mut offline_since: Option<Instant> = None;
        loop {
            let (state, reason) = {
                let map = self.lock();
                match map.get(&host_id) {
                    Some(conn) => (conn.state, conn.reason.clone()),
                    None => (SshState::Connecting, None),
                }
            };
            if ssh::control_path(host_id).exists() {
                self.mark_online(host_id);
                return Ok(());
            }
            if state == SshState::Online {
                self.mark_offline(host_id, "SSH 连接已断开");
                offline_since = Some(Instant::now());
            } else if state == SshState::Offline {
                // 刚断开的 terminal 与新的 terminal_open_ssh 之间有一小段竞态：
                // 先给一点宽限，避免新会话还没注册就被旧 Offline 状态直接判死。
                let since = *offline_since.get_or_insert_with(Instant::now);
                if since.elapsed() >= OFFLINE_GRACE {
                    return Err(reason.unwrap_or_else(|| "SSH 连接已断开".to_string()));
                }
            } else {
                offline_since = None;
            }
            if Instant::now() >= deadline {
                return Err("等待 SSH 连接超时（请确认终端已完成登录）".to_string());
            }
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    /// app_close：杀 keepalive、通知 master 退出（socket 不存在时跳过）。
    pub fn shutdown_all(&self) {
        let mut hosts = Vec::new();
        {
            let mut map = self.lock();
            for (_, mut conn) in map.drain() {
                stop_keepalive(&mut conn);
                hosts.push(conn.host);
            }
        }
        for host in hosts {
            ssh::exit_control_master(&host);
        }
    }
}

fn spawn_keepalive(host: &SshHost) -> Result<Child, String> {
    Command::new(ssh::ssh_binary())
        .args(ssh::keepalive_args(host))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动 SSH keepalive 失败：{e}"))
}

fn stop_keepalive(conn: &mut HostConnection) {
    if let Some(mut child) = conn.keepalive.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// 等终端把 ControlPath 建出来（登录/2FA 期间阻塞在 Rust 里）；失败带原因。
#[tauri::command]
pub async fn ssh_wait_online(state: State<'_, AppState>, host_id: i64) -> Result<(), String> {
    state.connections.wait_online(host_id).await
}

/// 远端标签打开时持有的 lease（由 App 按当前打开的 remote 标签调用）。
#[tauri::command]
pub fn sftp_hold(state: State<'_, AppState>, host_id: i64) -> Result<(), String> {
    state.connections.hold_opened(host_id)
}

/// 远端标签关闭时释放 lease。
#[tauri::command]
pub fn sftp_release(state: State<'_, AppState>, host_id: i64) {
    state.connections.hold_closed(host_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn host() -> SshHost {
        SshHost {
            id: 4242,
            label: "web-01".into(),
            target: "deploy@10.0.1.7".into(),
            port: None,
            identity_file: None,
            group_name: None,
            last_used: None,
            sort_order: 0,
            created_at: String::new(),
        }
    }

    #[test]
    fn lease_lifecycle_transitions_state_without_socket() {
        let reg = ConnectionRegistry::for_test();
        let h = host();
        reg.terminal_opened(&h);
        assert!(reg.in_use(&[h.id]));
        assert_eq!(reg.test_snapshot(h.id), Some((SshState::Connecting, 1, 0)));
        reg.hold_opened(h.id).unwrap();
        assert_eq!(reg.test_snapshot(h.id), Some((SshState::Connecting, 1, 1)));
        reg.terminal_exited(h.id);
        assert!(reg.in_use(&[h.id]));
        assert_eq!(reg.test_snapshot(h.id), Some((SshState::Offline, 0, 1)));
        reg.hold_closed(h.id);
        assert!(!reg.in_use(&[h.id]));
        assert_eq!(reg.test_snapshot(h.id), Some((SshState::Offline, 0, 0)));
    }

    #[test]
    fn hold_requires_an_established_registry_entry() {
        let reg = ConnectionRegistry::for_test();
        assert!(reg.hold_opened(999).is_err());
    }

    #[test]
    fn second_terminal_keeps_connection_connecting_until_socket() {
        let reg = ConnectionRegistry::for_test();
        let h = host();
        reg.terminal_opened(&h);
        reg.terminal_opened(&h);
        assert_eq!(reg.test_snapshot(h.id).map(|s| s.0), Some(SshState::Connecting));
        reg.terminal_exited(h.id);
        assert_eq!(reg.test_snapshot(h.id).map(|s| (s.0, s.1)), Some((SshState::Connecting, 1)));
        reg.terminal_exited(h.id);
        assert_eq!(reg.test_snapshot(h.id).map(|s| s.0), Some(SshState::Offline));
        reg.terminal_opened(&h);
        assert_eq!(reg.test_snapshot(h.id).map(|s| s.0), Some(SshState::Connecting));
    }
}
