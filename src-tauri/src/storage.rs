use rusqlite::Connection;
use std::path::Path;

/// 初始化 SQLite：建表 + 基础 PRAGMA。
/// 数据库位置：AppDataDir/ark.db（macOS: ~/Library/Application Support/com.ark.manager/ark.db）
pub fn init(db_path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(db_path)?;
    conn.execute_batch(
        r#"
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS projects (
            id          INTEGER PRIMARY KEY AUTOINCREMENT,
            path        TEXT NOT NULL UNIQUE,
            name        TEXT NOT NULL,
            added_at    TEXT NOT NULL DEFAULT (datetime('now')),
            last_opened TEXT
        );

        CREATE TABLE IF NOT EXISTS remote_state (
            project_id      INTEGER NOT NULL,
            remote          TEXT NOT NULL,
            branch          TEXT NOT NULL,
            last_fetched_at TEXT,
            remote_oid      TEXT,
            notified_oid    TEXT,
            PRIMARY KEY (project_id, remote, branch),
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS settings (
            key   TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        "#,
    )?;
    Ok(conn)
}
