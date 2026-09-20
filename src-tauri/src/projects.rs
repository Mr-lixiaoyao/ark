use std::path::Path;

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{Manager, State};

use crate::git;
use crate::AppState;

#[derive(Serialize, Clone)]
pub struct ProjectInfo {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub added_at: String,
    pub last_opened: Option<String>,
    pub exists: bool,
    pub is_git: bool,
    pub branch: Option<String>,
    pub dirty_count: usize,
}

/// 数据库行（不含 git 徽标；徽标扫描是重操作，必须在 DB 锁外进行）
struct ProjectRow {
    id: i64,
    path: String,
    name: String,
    added_at: String,
    last_opened: Option<String>,
}

fn query_rows(conn: &Connection) -> Result<Vec<ProjectRow>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, path, name, added_at, last_opened FROM projects \
             ORDER BY COALESCE(last_opened, added_at) DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ProjectRow {
                id: row.get(0)?,
                path: row.get(1)?,
                name: row.get(2)?,
                added_at: row.get(3)?,
                last_opened: row.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
}

fn row_by_id(conn: &Connection, id: i64) -> Result<ProjectRow, String> {
    conn.query_row(
        "SELECT id, path, name, added_at, last_opened FROM projects WHERE id = ?1",
        params![id],
        |row| {
            Ok(ProjectRow {
                id: row.get(0)?,
                path: row.get(1)?,
                name: row.get(2)?,
                added_at: row.get(3)?,
                last_opened: row.get(4)?,
            })
        },
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => "项目不存在".to_string(),
        other => other.to_string(),
    })
}

/// 行 → 前端结构：含 git 徽标扫描（重操作，调用方必须已释放 DB 锁）
fn build_info(row: ProjectRow) -> ProjectInfo {
    let exists = Path::new(&row.path).is_dir();
    let info = git::git_info(&row.path);
    ProjectInfo {
        id: row.id,
        path: row.path,
        name: row.name,
        added_at: row.added_at,
        last_opened: row.last_opened,
        exists,
        is_git: exists && info.is_git,
        branch: if exists { info.branch } else { None },
        dirty_count: if exists { info.dirty_count } else { 0 },
    }
}

#[tauri::command]
pub async fn list_projects(state: State<'_, AppState>) -> Result<Vec<ProjectInfo>, String> {
    let db = state.db.clone();
    let handle = state.handle.clone();
    let infos = tauri::async_runtime::spawn_blocking(move || {
        // 先取行并释放锁，再做 git 扫描：避免持锁跑完整 status 串行化其它 DB 访问
        let rows = {
            let conn = db.lock().map_err(|e| e.to_string())?;
            query_rows(&conn)?
        };
        // 并行扫描：build_info 内是全仓 status（重 IO），串行时 20 个大仓库可阻塞
        // 十几秒；thread::scope 并行各项目互不依赖
        let infos: Vec<ProjectInfo> = std::thread::scope(|s| {
            let handles: Vec<_> = rows
                .into_iter()
                .map(|row| s.spawn(|| build_info(row)))
                .collect();
            handles.into_iter().filter_map(|h| h.join().ok()).collect()
        });
        Ok::<Vec<ProjectInfo>, String>(infos)
    })
    .await
    .map_err(|e| e.to_string())??;
    for project in &infos {
        if project.exists {
            handle
                .asset_protocol_scope()
                .allow_directory(&project.path, true)
                .map_err(|e| format!("无法授权项目预览路径：{e}"))?;
        }
    }
    Ok(infos)
}

#[tauri::command]
pub async fn add_project(state: State<'_, AppState>, path: String) -> Result<ProjectInfo, String> {
    let db = state.db.clone();
    let handle = state.handle.clone();
    let info = tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&path);
        if !p.is_dir() {
            return Err("所选路径不是有效目录".to_string());
        }
        let name = p
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.clone());

        let id = {
            let conn = db.lock().map_err(|e| e.to_string())?;
            // 重复添加同一路径：视为"重新打开"，仅刷新 last_opened
            conn.execute(
                "INSERT INTO projects (path, name, last_opened) VALUES (?1, ?2, datetime('now')) \
                 ON CONFLICT(path) DO UPDATE SET last_opened = datetime('now')",
                params![path, name],
            )
            .map_err(|e| e.to_string())?;
            conn.query_row("SELECT id FROM projects WHERE path = ?1", params![path], |r| r.get(0))
                .map_err(|e| e.to_string())?
        };
        // 锁已释放：单独查行 + git 徽标扫描（重操作不进临界区）
        let row = {
            let conn = db.lock().map_err(|e| e.to_string())?;
            row_by_id(&conn, id)?
        };
        Ok(build_info(row))
    })
    .await
    .map_err(|e| e.to_string())??;
    handle
        .asset_protocol_scope()
        .allow_directory(&info.path, true)
        .map_err(|e| format!("无法授权项目预览路径：{e}"))?;
    Ok(info)
}

#[tauri::command]
pub async fn remove_project(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        conn.execute("DELETE FROM projects WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn touch_project(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE projects SET last_opened = datetime('now') WHERE id = ?1",
            params![id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 仅刷新单个项目的 git 徽标（前端定时轮询用，避免整表重查）
#[tauri::command]
pub async fn get_git_info(path: String) -> Result<git::GitInfo, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(git::git_info(&path)))
        .await
        .map_err(|e| e.to_string())?
}
