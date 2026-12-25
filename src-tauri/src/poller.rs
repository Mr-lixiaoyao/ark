use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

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

/// 单个项目的 fetch 失败退避状态：项目 id -> 下次允许尝试的时刻。
/// 没有退避时，离线/仓库损坏（比如没有凭据的私有仓库）的项目每轮都会被 fetch 一遍，
/// 每轮都等满超时才失败——历史日志里 29 天累计 3747 条「fetch 失败」，全是同一个
/// 项目每 10 分钟撞一次墙。失败一次就把间隔翻倍，最长 1 小时。
struct Backoff {
    retry_at: Instant,
    delay: Duration,
}

fn backoff_state() -> &'static Mutex<HashMap<i64, Backoff>> {
    static STATE: OnceLock<Mutex<HashMap<i64, Backoff>>> = OnceLock::new();
    STATE.get_or_init(Default::default)
}

/// 单次退避上限：再失败也不至于永远不重试
const MAX_BACKOFF: Duration = Duration::from_secs(3600);

fn note_fetch_result(id: i64, ok: bool) {
    let Ok(mut state) = backoff_state().lock() else {
        return;
    };
    if ok {
        state.remove(&id);
        return;
    }
    // 到期才会再试，此时剩余等待已为零，必须保留上一次的完整间隔。
    let delay = state.get(&id)
        .map(|last| (last.delay * 2).min(MAX_BACKOFF))
        .unwrap_or(Duration::from_secs(DEFAULT_POLL_INTERVAL_SECS * 2));
    state.insert(id, Backoff { retry_at: Instant::now() + delay, delay });
}

fn fetch_allowed(id: i64) -> bool {
    backoff_state()
        .lock()
        .map(|state| state.get(&id).is_none_or(|last| last.retry_at <= Instant::now()))
        .unwrap_or(true)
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
    // 上一轮失败过、退避时间还没到：直接跳过，不碰网络
    if !fetch_allowed(id) {
        return Ok(None);
    }
    // 网络 fetch（走系统 git，复用 keychain/SSH 凭据）；失败静默（离线等）
    let fetch_path = path.clone();
    let fetched = tauri::async_runtime::spawn_blocking(move || git::git_fetch(&fetch_path).is_ok())
        .await
        .map_err(|e| e.to_string())?;
    note_fetch_result(id, fetched);
    if !fetched {
        logger::log(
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
        logger::log(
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

/// 并行检查全部项目（有界并发 4）：串行 fetch 时单个项目最多 120s 超时，
/// N 个项目最坏 N×2min，期间互斥锁被占、手动检查被拒。失败项目记日志不中断。
async fn check_all(db: Arc<Mutex<Connection>>, handle: AppHandle) -> Vec<RemoteUpdate> {
    let projects = match list_projects(&db) {
        Ok(p) => p,
        Err(e) => {
            logger::log(&handle.state::<LoggerState>(), "error", "poller", &format!("读取项目列表失败：{e}"));
            return Vec::new();
        }
    };
    const CONCURRENCY: usize = 4;
    let mut updates = Vec::new();
    for chunk in projects.chunks(CONCURRENCY) {
        let mut handles = Vec::new();
        for (id, path, name) in chunk.iter().cloned() {
            let db = db.clone();
            let h = handle.clone();
            let name_for_log = name.clone();
            handles.push(tauri::async_runtime::spawn(
                async move { (name_for_log, check_project(&db, &h, id, path, name).await) },
            ));
        }
        for h in handles {
            match h.await {
                Ok((_, Ok(Some(u)))) => updates.push(u),
                Ok((name, Err(e))) => logger::log(
                    &handle.state::<LoggerState>(),
                    "warn",
                    "poller",
                    &format!("检查失败：{name}：{e}"),
                ),
                Ok(_) => {} // Ok(None)：该项目无远程更新，正常
                Err(e) => logger::log(
                    &handle.state::<LoggerState>(),
                    "warn",
                    "poller",
                    &format!("检查任务异常：{e}"),
                ),
            }
        }
    }
    updates
}

/// 全量轮询一轮（启动时 + 定时任务 + 手动触发共用）
pub async fn poll_once(db: Arc<Mutex<Connection>>, handle: AppHandle) -> Result<(), String> {
    // 与手动"立即检查"互斥：已有检查在跑时跳过本轮（避免双倍 fetch 与重复通知）
    let Some(_guard) = try_acquire_poll() else {
        return Ok(());
    };
    check_all(db, handle).await;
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
        Ok(check_all(db, handle).await)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_backoff_still_doubles_and_success_resets_it() {
        let id = -1;
        for secs in [1200, 2400, 3600, 3600] {
            note_fetch_result(id, false);
            assert!(!fetch_allowed(id));
            let mut state = backoff_state().lock().unwrap();
            let last = state.get_mut(&id).unwrap();
            assert_eq!(last.delay, Duration::from_secs(secs));
            last.retry_at = Instant::now();
        }
        note_fetch_result(id, true);
        assert!(fetch_allowed(id));
        assert!(!backoff_state().lock().unwrap().contains_key(&id));
    }
}
