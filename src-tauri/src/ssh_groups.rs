use crate::{ssh, AppState};
use rusqlite::{params, Connection};
use serde::Deserialize;
use std::collections::BTreeSet;

pub fn normalize(path: &str) -> String {
    path.split('>')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(">")
}

fn parent(path: &str) -> &str {
    path.rsplit_once('>').map_or("", |(p, _)| p)
}

fn inside(path: &str, root: &str) -> bool {
    path == root
        || path
            .strip_prefix(root)
            .is_some_and(|rest| rest.starts_with('>'))
}

pub fn remember(conn: &Connection, mut path: &str) -> rusqlite::Result<()> {
    if path.is_empty() {
        return Ok(());
    }
    let mut stmt = conn.prepare_cached("INSERT OR IGNORE INTO ssh_groups(path) VALUES (?1)")?;
    while !path.is_empty() {
        stmt.execute([path])?;
        path = parent(path);
    }
    Ok(())
}

pub fn list(conn: &Connection) -> Result<BTreeSet<String>, String> {
    let mut stmt = conn
        .prepare("SELECT path FROM ssh_groups")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|e| e.to_string())
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Change {
    Move {
        source: String,
        target: String,
    },
    Copy {
        source: String,
        target: String,
    },
    Remove {
        source: String,
        ids: Vec<i64>,
        folders: Vec<String>,
    },
    MoveHost {
        id: i64,
        target: String,
    },
}

fn apply(conn: &mut Connection, change: &Change) -> Result<(), String> {
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let groups = list(&tx)?;
    let (source, target) = match change {
        Change::Move { source, target } | Change::Copy { source, target } => {
            (source.as_str(), target.as_str())
        }
        Change::Remove {
            source,
            ids,
            folders,
        } => {
            // 以确认时的完整子树为准。搜索过滤、另一窗口增删或同名重建都不能误删新主机。
            let paths: BTreeSet<_> = groups.iter().filter(|p| inside(p, source)).collect();
            let actual: BTreeSet<_> = ssh::list_hosts(&tx)?
                .into_iter()
                .filter(|h| {
                    inside(
                        &normalize(h.group_name.as_deref().unwrap_or_default()),
                        source,
                    )
                })
                .map(|h| h.id)
                .collect();
            if source.is_empty()
                || !groups.contains(source)
                || paths != folders.iter().collect()
                || actual != ids.iter().copied().collect()
            {
                return Err("groups.changed".into());
            }
            for id in actual {
                ssh::remove_host(&tx, id)?;
            }
            for path in paths {
                tx.execute("DELETE FROM ssh_groups WHERE path=?1", [path])
                    .map_err(|e| e.to_string())?;
            }
            return tx.commit().map_err(|e| e.to_string());
        }
        Change::MoveHost { id, target } => {
            if !target.is_empty() && !groups.contains(target) {
                return Err("groups.missing".into());
            }
            let changed = tx
                .execute(
                    "UPDATE ssh_hosts SET group_name=NULLIF(?1,'') WHERE id=?2",
                    params![target, id],
                )
                .map_err(|e| e.to_string())?;
            if changed == 0 {
                return Err("groups.missing".into());
            }
            return tx.commit().map_err(|e| e.to_string());
        }
    };
    if source.is_empty() || !groups.contains(source) {
        return Err("groups.missing".into());
    }
    if target.is_empty() || target != normalize(target) || target.chars().any(char::is_control) {
        return Err("groups.invalid".into());
    }
    if groups.contains(target) {
        return Err("groups.exists".into());
    }
    if inside(target, source) {
        return Err("groups.cycle".into());
    }
    if !parent(target).is_empty() && !groups.contains(parent(target)) {
        return Err("groups.missing".into());
    }

    let copy = matches!(change, Change::Copy { .. });
    // 分组名允许 %、_ 等字符，不能用 LIKE 匹配子树。始终按完整路径段匹配。
    for path in groups.iter().filter(|p| inside(p, source)) {
        let next = format!("{}{}", target, &path[source.len()..]);
        remember(&tx, &next).map_err(|e| e.to_string())?;
        if !copy {
            tx.execute("DELETE FROM ssh_groups WHERE path=?1", [path])
                .map_err(|e| e.to_string())?;
        }
    }
    for host in ssh::list_hosts(&tx)? {
        let path = normalize(host.group_name.as_deref().unwrap_or_default());
        if !inside(&path, source) {
            continue;
        }
        let next = format!("{}{}", target, &path[source.len()..]);
        if copy {
            // 新 ID 不继承原主机的密码、连接和最近使用时间。
            tx.execute("INSERT INTO ssh_hosts(label,target,port,identity_file,group_name,sort_order)
                    SELECT label,target,port,identity_file,?1,sort_order FROM ssh_hosts WHERE id=?2",
                    params![next,host.id]).map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "UPDATE ssh_hosts SET group_name=NULLIF(?1,'') WHERE id=?2",
                params![next, host.id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ssh_group_change(
    state: tauri::State<'_, AppState>,
    change: Change,
) -> Result<Option<String>, String> {
    let db = state.db.clone();
    let connections = state.connections.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = db.lock().map_err(|e| e.to_string())?;
        if let Change::Remove { ids, .. } = &change {
            if connections.in_use(ids) {
                return Err("groups.busy".into());
            }
        }
        apply(&mut conn, &change)?;
        drop(conn);
        // 密码在独立配置文件中，数据库提交后才清理，清理失败也必须让前端刷新。
        if let Change::Remove { ids, .. } = &change {
            return Ok(crate::secrets::delete_ssh_passwords(ids).err());
        }
        Ok(None)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage;

    fn setup() -> Connection {
        let db = storage::init(std::path::Path::new(":memory:")).unwrap();
        for name in ["产%_ > 南京", "产%_>南京>内网", "产%_>南京站", "产AB>南京"] {
            ssh::save_host(
                &db,
                &ssh::SshHostInput {
                    label: name.to_owned(),
                    target: "example".to_owned(),
                    port: Some(2222),
                    group_name: Some(name.to_owned()),
                    identity_file: Some("test-key".to_owned()),
                    ..Default::default()
                },
            )
            .unwrap();
        }
        db
    }

    #[test]
    fn rename_move_copy_and_remove_handle_exact_subtrees() {
        let mut db = setup();
        let source = "产%_>南京";
        remember(&db, &format!("{source}>空")).unwrap();
        apply(
            &mut db,
            &Change::Move {
                source: source.into(),
                target: "华东".into(),
            },
        )
        .unwrap();
        let path = |id| ssh::get_host(&db, id).unwrap().group_name.unwrap();
        assert_eq!(path(1), "华东");
        assert_eq!(path(2), "华东>内网");
        assert_eq!(path(3), "产%_>南京站");
        assert_eq!(path(4), "产AB>南京");
        assert!(list(&db).unwrap().contains("华东>空"));

        ssh::touch_host(&db, 1).unwrap();
        apply(
            &mut db,
            &Change::Copy {
                source: "华东".into(),
                target: "产AB>副本".into(),
            },
        )
        .unwrap();
        assert!(list(&db).unwrap().contains("产AB>副本>空"));
        let hosts = ssh::list_hosts(&db).unwrap();
        assert_eq!(hosts.len(), 6);
        let copy = hosts
            .iter()
            .find(|h| h.group_name.as_deref() == Some("产AB>副本"))
            .unwrap();
        assert_ne!(copy.id, 1);
        assert_eq!(copy.last_used, None);
        assert_eq!(copy.port, Some(2222));
        assert_eq!(copy.identity_file.as_deref(), Some("test-key"));

        let remove = Change::Remove {
            source: "产AB>副本".into(),
            ids: hosts.iter().filter(|h| h.id > 4).map(|h| h.id).collect(),
            folders: vec![
                "产AB>副本".into(),
                "产AB>副本>内网".into(),
                "产AB>副本>空".into(),
            ],
        };
        apply(&mut db, &remove).unwrap();
        assert!(ssh::get_host(&db, copy.id).is_err());
        assert_eq!(ssh::list_hosts(&db).unwrap().len(), 4);
        assert!(!list(&db).unwrap().contains("产AB>副本>空"));
        assert!(list(&db).unwrap().contains("产AB"));
        let before = ssh::get_host(&db, 1).unwrap();
        apply(
            &mut db,
            &Change::MoveHost {
                id: 1,
                target: "产AB".into(),
            },
        )
        .unwrap();
        assert_eq!(
            ssh::get_host(&db, 1).unwrap(),
            ssh::SshHost {
                group_name: Some("产AB".into()),
                ..before
            }
        );
    }

    #[test]
    fn deleting_requires_exact_confirmation_and_rolls_back_as_a_unit() {
        let mut db = setup();
        let delete = |ids| Change::Remove {
            source: "产%_>南京".into(),
            ids,
            folders: vec!["产%_>南京".into(), "产%_>南京>内网".into()],
        };
        assert_eq!(
            apply(&mut db, &delete(vec![1])).unwrap_err(),
            "groups.changed"
        );
        assert_eq!(
            apply(&mut db, &delete(vec![1, 3])).unwrap_err(),
            "groups.changed"
        );
        db.execute_batch(
            "CREATE TRIGGER fail BEFORE DELETE ON ssh_hosts WHEN OLD.id=2
              BEGIN SELECT RAISE(ABORT, 'failure'); END;",
        )
        .unwrap();
        assert!(apply(&mut db, &delete(vec![1, 2])).is_err());
        assert_eq!(ssh::list_hosts(&db).unwrap().len(), 4);
        assert!(list(&db).unwrap().contains("产%_>南京>内网"));
        db.execute_batch("DROP TRIGGER fail").unwrap();
        apply(&mut db, &delete(vec![1, 2])).unwrap();
        assert_eq!(ssh::list_hosts(&db).unwrap().len(), 2);
        assert!(ssh::get_host(&db, 3).is_ok());
        assert!(ssh::get_host(&db, 4).is_ok());
    }

    #[test]
    fn rejects_collisions_cycles_and_rolls_back_failed_updates() {
        let mut db = setup();
        let hosts = ssh::list_hosts(&db).unwrap();
        let groups = list(&db).unwrap();
        for (target, error) in [
            ("产AB", "groups.exists"),
            ("产%_>南京>test", "groups.cycle"),
            ("不存在>test", "groups.missing"),
            ("", "groups.invalid"),
        ] {
            assert_eq!(
                apply(
                    &mut db,
                    &Change::Move {
                        source: "产%_".into(),
                        target: target.into()
                    }
                )
                .unwrap_err(),
                error
            );
        }
        db.execute_batch(
            "CREATE TRIGGER fail BEFORE UPDATE ON ssh_hosts WHEN OLD.id=2
              BEGIN SELECT RAISE(ABORT, 'failure'); END;",
        )
        .unwrap();
        assert!(apply(
            &mut db,
            &Change::Move {
                source: "产%_".into(),
                target: "新区".into()
            }
        )
        .is_err());
        assert_eq!(list(&db).unwrap(), groups);
        assert_eq!(ssh::list_hosts(&db).unwrap(), hosts);
    }
}
