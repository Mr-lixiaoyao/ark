use std::path::Path;

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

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

fn query_projects(conn: &Connection) -> Result<Vec<ProjectInfo>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, path, name, added_at, last_opened FROM projects \
             ORDER BY COALESCE(last_opened, added_at) DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    for row in rows {
        let (id, path, name, added_at, last_opened) = row.map_err(|e| e.to_string())?;
        let exists = Path::new(&path).is_dir();
        let info = git::git_info(&path);
        out.push(ProjectInfo {
            id,
            path,
            name,
            added_at,
            last_opened,
            exists,
            is_git: exists && info.is_git,
            branch: if exists { info.branch } else { None },
            dirty_count: if exists { info.dirty_count } else { 0 },
        });
    }
    Ok(out)
}

fn find_by_id(conn: &Connection, id: i64) -> Result<ProjectInfo, String> {
    query_projects(conn)?
        .into_iter()
        .find(|p| p.id == id)
        .ok_or_else(|| "项目不存在".to_string())
}

#[tauri::command]
pub async fn list_projects(state: State<'_, AppState>) -> Result<Vec<ProjectInfo>, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        query_projects(&conn)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn add_project(state: State<'_, AppState>, path: String) -> Result<ProjectInfo, String> {
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let p = Path::new(&path);
        if !p.is_dir() {
            return Err("所选路径不是有效目录".to_string());
        }
        let name = p
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.clone());

        let conn = db.lock().map_err(|e| e.to_string())?;
        // 重复添加同一路径：视为"重新打开"，仅刷新 last_opened
        conn.execute(
            "INSERT INTO projects (path, name, last_opened) VALUES (?1, ?2, datetime('now')) \
             ON CONFLICT(path) DO UPDATE SET last_opened = datetime('now')",
            params![path, name],
        )
        .map_err(|e| e.to_string())?;

        let id: i64 = conn
            .query_row("SELECT id FROM projects WHERE path = ?1", params![path], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        find_by_id(&conn, id)
    })
    .await
    .map_err(|e| e.to_string())?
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
