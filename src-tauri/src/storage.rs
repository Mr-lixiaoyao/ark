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

    // 起源：Ark 以前只有 CREATE TABLE IF NOT EXISTS，没有版本号。ssh_hosts 是第一张
    // 已有用户升级时也必须补建的表；用 user_version 做一次性迁移，后续加表沿用这里。
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version < 1 {
        conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS ssh_hosts (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                label         TEXT NOT NULL,
                target        TEXT NOT NULL,
                port          INTEGER,
                identity_file TEXT,
                group_name    TEXT,
                last_used     TEXT,
                sort_order    INTEGER NOT NULL DEFAULT 0,
                created_at    TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_ssh_hosts_group
                ON ssh_hosts(group_name, sort_order);
            "#,
        )?;
        conn.pragma_update(None, "user_version", 1)?;
    }

    if version < 2 {
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS ssh_groups(path TEXT PRIMARY KEY NOT NULL)")?;
        {
            let mut stmt = tx.prepare("SELECT DISTINCT group_name FROM ssh_hosts WHERE group_name IS NOT NULL")?;
            for path in stmt.query_map([], |r| r.get::<_, String>(0))? {
                crate::ssh_groups::remember(&tx, &crate::ssh_groups::normalize(&path?))?;
            }
        }
        tx.pragma_update(None, "user_version", 2)?;
        tx.commit()?;
    }

    Ok(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(1);

    fn path_for(tag: &str) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!(
            "ark-storage-test-{}-{}-{}.db",
            tag,
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_file(&p);
        p
    }

    #[test]
    fn init_adds_ssh_hosts_table_and_user_version_once() {
        let path = path_for("fresh");
        let conn = init(&path).unwrap();
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 2);
        let table: i64 = conn
            .query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='ssh_hosts'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(table, 1);
        drop(conn);
        // 第二次打开（已经迁移过）不能再碰 schema 或把表删掉
        let conn = init(&path).unwrap();
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 2);
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn migrates_nested_groups_and_keeps_empty_folders_after_restart() {
        let path = path_for("ssh-v1");
        let conn = init(&path).unwrap();
        conn.execute_batch("DROP TABLE ssh_groups; PRAGMA user_version=1;
            INSERT INTO ssh_hosts (label,target,group_name) VALUES ('test','web','研发 > 测试')").unwrap();
        drop(conn);
        let conn = init(&path).unwrap();
        assert!(crate::ssh_groups::list(&conn).unwrap().contains("研发"));
        crate::ssh::remove_host(&conn, 1).unwrap();
        drop(conn);
        let conn = init(&path).unwrap();
        assert!(crate::ssh_groups::list(&conn).unwrap().contains("研发>测试"));
        drop(conn);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn init_migrates_a_legacy_db_without_losing_existing_settings() {
        let path = path_for("legacy");
        {
            let legacy = Connection::open(&path).unwrap();
            legacy
                .execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO settings VALUES ('theme', 'dark');")
                .unwrap();
        }
        let conn = init(&path).unwrap();
        let theme: String = conn
            .query_row("SELECT value FROM settings WHERE key = 'theme'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(theme, "dark");
        let table: i64 = conn
            .query_row("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='ssh_hosts'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(table, 1);
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        assert_eq!(version, 2);
        drop(conn);
        let _ = std::fs::remove_file(path);
    }
}
