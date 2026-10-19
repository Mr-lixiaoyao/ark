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
        -- WAL 下 synchronous=NORMAL 才是标准搭配：FULL 会在每次 commit 都 fsync，
        -- 而本库写的都是设置项/轮询状态这类可重建数据，掉电丢最后一条不致命。
        -- 不设的话每个 setSetting 都是一次落盘等待（拖拽松手、开关设置都能感知到）。
        PRAGMA synchronous = NORMAL;
        -- 连接是 Arc<Mutex<>> 共享的，正常不会撞锁；但外部工具（备份/迁移脚本）
        -- 短暂持有写锁时，默认 0 超时会立刻返回 database is locked。给 5s 让它等。
        PRAGMA busy_timeout = 5000;
        -- 默认页缓存 2MB，本项目表都很小，给到 8MB 只是减少重复读页
        PRAGMA cache_size = -8000;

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
