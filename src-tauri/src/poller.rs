use std::path::Path;
use std::sync::{Arc, Mutex};

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_notification::NotificationExt;

use crate::git;
use crate::logger::{self, LoggerState};
use crate::AppState;

/// 默认轮询间隔（秒），settings 表可覆盖
pub const DEFAULT_POLL_INTERVAL_SECS: u64 = 600;

#[derive(Serialize, Clone)]
pub struct RemoteUpdate {
    pub project_id: i64,
    pub name: String,
    pub branch: String,
    pub behind: usize,
}

fn list_projects(db: &Arc<Mutex<Connection>>) -> Result<Vec<(i64, String, String)>, String> {
    let conn = db.lock().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare("SELECT id, path, name FROM projects")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

/// 对单个项目：fetch（CLI）→ 对比落后 → 去重判断 → 通知 + 记录 + emit
async fn check_project(
    db: &Arc<Mutex<Connection>>,
    handle: &AppHandle,
    id: i64,
    path: String,
    name: String,
) -> Result<Option<RemoteUpdate>, String> {
    if !Path::new(&path).join(".git").exists() {
        return Ok(None);
    }
    // 网络 fetch（走系统 git，复用 keychain/SSH 凭据）；失败静默（离线等）
    let fetch_path = path.clone();
    let fetched = tauri::async_runtime::spawn_blocking(move || git::git_fetch(&fetch_path).is_ok())
        .await
        .map_err(|e| e.to_string())?;
    if !fetched {
        let _ = logger::log(
            &handle.state::<LoggerState>(),
            "warn",
            "poller",
            &format!("fetch 失败：{name}（{path}），可能离线"),
        );
        return Ok(None);
    }

    let (branch, behind, upstream, remote_oid) =
        tauri::async_runtime::spawn_blocking(move || git::behind_count(&path))
            .await
            .map_err(|e| e.to_string())??;

    let Some(branch) = branch else {
        return Ok(None);
    };
    let Some(remote_oid) = remote_oid else {
        return Ok(None);
    };
    let upstream = upstream.unwrap_or_else(|| "origin".to_string());

    let conn = db.lock().map_err(|e| e.to_string())?;
    let notified: Option<String> = conn
        .query_row(
            "SELECT notified_oid FROM remote_state WHERE project_id = ?1 AND remote = ?2 AND branch = ?3",
            params![id, upstream, branch],
            |r| r.get(0),
        )
        .ok();

    // 去重：behind > 0 且远程 oid 与已提醒 oid 不同才通知
    let should_notify = behind > 0 && notified.as_deref() != Some(remote_oid.as_str());
    let new_notified = if should_notify {
        Some(remote_oid.clone())
    } else {
        notified
    };
    conn.execute(
        "INSERT OR REPLACE INTO remote_state \
         (project_id, remote, branch, last_fetched_at, remote_oid, notified_oid) \
         VALUES (?1, ?2, ?3, datetime('now'), ?4, ?5)",
        params![id, upstream, branch, remote_oid, new_notified],
    )
    .map_err(|e| e.to_string())?;
    drop(conn);

    if should_notify {
        let _ = logger::log(
            &handle.state::<LoggerState>(),
            "info",
            "poller",
            &format!("{name} 落后远程 {behind} 个提交，已通知"),
        );
        let _ = handle
            .notification()
            .builder()
            .title("Ark · 远程更新")
            .body(format!("{name}：{branch} 落后远程 {behind} 个提交"))
            .show();
    }

    // 通知前端刷新橙色圆点
    let _ = handle.emit(
        "remote://updates",
        serde_json::json!({ "project_id": id, "behind": behind }),
    );

    Ok(Some(RemoteUpdate {
        project_id: id,
        name,
        branch,
        behind,
    }))
}

/// 全量轮询一轮（启动时 + 定时任务 + 手动触发共用）
pub async fn poll_once(db: Arc<Mutex<Connection>>, handle: AppHandle) -> Result<(), String> {
    // 与手动"立即检查"互斥：已有检查在跑时跳过本轮（避免双倍 fetch 与重复通知）
    let Some(_guard) = try_acquire_poll() else {
        return Ok(());
    };
    let projects = list_projects(&db)?;
    for (id, path, name) in projects {
        let _ = check_project(&db, &handle, id, path, name).await;
    }
    Ok(())
}

/// 手动"立即检查远程"命令（项目列表头部按钮）
#[tauri::command]
pub async fn check_remotes_now(state: State<'_, AppState>) -> Result<Vec<RemoteUpdate>, String> {
    let db = state.db.clone();
    let handle = state.handle.clone();
    tauri::async_runtime::spawn(async move {
        let Some(_guard) = try_acquire_poll() else {
            return Err("远程检查正在进行中，请稍后再试".to_string());
        };
        let projects = list_projects(&db)?;
        let mut updates = Vec::new();
        for (id, path, name) in projects {
            if let Ok(Some(update)) = check_project(&db, &handle, id, path, name).await {
                updates.push(update);
            }
        }
        Ok(updates)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 轮询互斥锁：定时任务与手动检查共用一个全局标志
static POLLING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

struct PollGuard;

impl Drop for PollGuard {
    fn drop(&mut self) {
        POLLING.store(false, std::sync::atomic::Ordering::Release);
    }
}

fn try_acquire_poll() -> Option<PollGuard> {
    if POLLING.swap(true, std::sync::atomic::Ordering::AcqRel) {
        None
    } else {
        Some(PollGuard)
    }
}

/// 轮询间隔（settings 表，未配置用默认；钳制到 [60s, 24h]，防止误配 0 秒造成 fetch 风暴）
pub fn poll_interval_secs(db: &Connection) -> u64 {
    db.query_row(
        "SELECT value FROM settings WHERE key = 'poll_interval_secs'",
        [],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .and_then(|v| v.parse().ok())
    .unwrap_or(DEFAULT_POLL_INTERVAL_SECS)
    .clamp(60, 86_400)
}
