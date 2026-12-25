use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use tauri::{Manager, State};

use crate::{ssh, AppState};

const READ_ERROR: &str = "hosts.configReadError";
const LIMIT_ERROR: &str = "hosts.configLimit";

#[derive(Default)]
struct Config {
    files: HashSet<PathBuf>,
    bytes: usize,
    seen: HashSet<String>,
    aliases: Vec<String>,
}

impl Config {
    // 只枚举 Host，不用 ssh -G，避免预览时执行配置中的 Match exec。
    fn read(&mut self, home: &Path, path: &Path, depth: usize) -> Result<(), String> {
        let canonical = path.canonicalize().map_err(|_| READ_ERROR)?;
        if !self.files.insert(canonical) {
            return Ok(());
        }
        // 限制循环引用、过宽的 Include 及误匹配到的大文件。
        if depth > 16 || self.files.len() > 1024 {
            return Err(LIMIT_ERROR.into());
        }
        let budget = 8 * 1024 * 1024 - self.bytes;
        if !path.is_file() {
            return Err(READ_ERROR.into());
        }
        let mut text = String::new();
        std::fs::File::open(path)
            .and_then(|f| f.take(budget as u64 + 1).read_to_string(&mut text))
            .map_err(|_| READ_ERROR)?;
        if text.len() > budget {
            return Err(LIMIT_ERROR.into());
        }
        self.bytes += text.len();
        for line in text.trim_start_matches('\u{feff}').lines() {
            let line = line.trim();
            let Some((key, args)) = line.split_once([' ', '\t', '=']) else {
                continue;
            };
            let args = args.trim_start().trim_start_matches('=').trim_start();
            if key.eq_ignore_ascii_case("host") {
                for name in shlex::split(args).ok_or(READ_ERROR)? {
                    if !name.is_empty()
                        && !name.starts_with('-')
                        && name
                            .chars()
                            .all(|c| c.is_alphanumeric() || ".-_:+%".contains(c))
                        && self.seen.insert(name.to_ascii_lowercase())
                    {
                        self.aliases.push(name);
                    }
                }
            } else if key.eq_ignore_ascii_case("include") {
                let args = if cfg!(windows) {
                    args.replace('\\', "/")
                } else {
                    args.to_owned()
                };
                for pattern in shlex::split(&args).ok_or(READ_ERROR)? {
                    // OpenSSH 用户配置的相对路径始终相对于 ~/.ssh，包括嵌套引用。
                    let (base, suffix) = match pattern.strip_prefix("~/") {
                        Some(rest) => (home.to_path_buf(), rest),
                        None => (home.join(".ssh"), pattern.as_str()),
                    };
                    let base = glob::Pattern::escape(base.to_str().ok_or(READ_ERROR)?);
                    let pattern = Path::new(&base).join(suffix);
                    let mut pattern = pattern.to_str().ok_or(READ_ERROR)?.to_owned();
                    // OpenSSH 的 ** 不做递归遍历。
                    while pattern.contains("**") {
                        pattern = pattern.replace("**", "*");
                    }
                    let options = glob::MatchOptions {
                        case_sensitive: !cfg!(windows),
                        require_literal_leading_dot: true,
                        ..Default::default()
                    };
                    for entry in glob::glob_with(&pattern, options).map_err(|_| READ_ERROR)? {
                        let entry = entry.map_err(|_| READ_ERROR)?;
                        if entry.is_file() {
                            self.read(home, &entry, depth + 1)?;
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

fn aliases(home: &Path) -> Result<Vec<String>, String> {
    let path = home.join(".ssh/config");
    if !path.try_exists().map_err(|_| READ_ERROR)? {
        return Err("hosts.configMissing".into());
    }
    let mut config = Config::default();
    config.read(home, &path, 0)?;
    Ok(config.aliases)
}

fn new_aliases(conn: &Connection, mut names: Vec<String>) -> Result<Vec<String>, String> {
    // 显式指定了用户名、端口或私钥的主机可以与同名的系统别名并存。
    let existing: HashSet<_> = ssh::list_hosts(conn)?
        .into_iter()
        .filter(|host| host.port.is_none() && host.identity_file.is_none())
        .map(|host| host.target.to_ascii_lowercase())
        .collect();
    names.retain(|name| !existing.contains(&name.to_ascii_lowercase()));
    Ok(names)
}

fn import(
    conn: &mut Connection,
    mut names: Vec<String>,
    selected: Vec<String>,
    group: Option<String>,
) -> Result<usize, String> {
    let selected: HashSet<_> = selected.into_iter().collect();
    names.retain(|name| selected.contains(name));
    if names.len() != selected.len() {
        return Err("hosts.configChanged".into());
    }
    // 其他窗口可能在预览后已导入部分主机，写入前重新去重。
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let names = new_aliases(&tx, names)?;
    let mut order: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(sort_order), -1) FROM ssh_hosts WHERE group_name IS ?1",
            [&group],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    for name in &names {
        order = order.saturating_add(1);
        ssh::save_host(
            &tx,
            &ssh::SshHostInput {
                label: name.clone(),
                target: name.clone(),
                group_name: group.clone(),
                sort_order: Some(order),
                ..Default::default()
            },
        )?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(names.len())
}

#[tauri::command]
pub async fn ssh_config_preview(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let home = state.handle.path().home_dir().map_err(|_| READ_ERROR)?;
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let names = aliases(&home)?;
        if names.is_empty() {
            return Err("hosts.configEmpty".to_string());
        }
        let conn = db.lock().map_err(|e| e.to_string())?;
        new_aliases(&conn, names)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn ssh_import_config(
    state: State<'_, AppState>,
    selected: Vec<String>,
    group: Option<String>,
) -> Result<usize, String> {
    let home = state.handle.path().home_dir().map_err(|_| READ_ERROR)?;
    let db = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let names = aliases(&home)?;
        let mut conn = db.lock().map_err(|e| e.to_string())?;
        import(&mut conn, names, selected, group)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn reads_concrete_aliases_and_nested_includes_only_once() {
        let home = std::env::temp_dir().join(format!("ark-config-[{}]", std::process::id()));
        let dir = home.join(".ssh");
        fs::create_dir_all(dir.join("conf d")).unwrap();
        assert_eq!(aliases(&home).unwrap_err(), "hosts.configMissing");
        let original =
            "\u{feff} # Host hidden\r\nHoSt = web WEB db *.test !skip foo? -flag # comment\r\n\
            HostName example.com\nUser deploy\nIdentityFile ~/.ssh/private\n\
            Include \"conf d/*.conf\" missing/*.conf\nMatch exec \"false\"\nHost *\n";
        fs::write(dir.join("config"), original).unwrap();
        fs::write(
            dir.join("conf d/1.conf"),
            "Host='qa'\nInclude ~/.ssh/more\n",
        )
        .unwrap();
        fs::write(dir.join("more"), "Include config\nHost deploy\n").unwrap();
        assert_eq!(aliases(&home).unwrap(), ["web", "db", "qa", "deploy"]);
        assert_eq!(fs::read_to_string(dir.join("config")).unwrap(), original);
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn imports_only_selected_aliases_and_preserves_ssh_defaults() {
        let mut conn = crate::storage::init(Path::new(":memory:")).unwrap();
        let names = vec!["web".to_string(), "db".to_string()];
        assert_eq!(
            import(
                &mut conn,
                names.clone(),
                vec!["db".into()],
                Some("测试".into())
            )
            .unwrap(),
            1
        );
        let hosts = ssh::list_hosts(&conn).unwrap();
        assert_eq!(hosts.len(), 1);
        let db = &hosts[0];
        assert_eq!(db.group_name.as_deref(), Some("测试"));
        assert_eq!((db.label.as_str(), db.target.as_str()), ("db", "db"));
        assert_eq!((db.port, &db.identity_file), (None, &None));
        assert_eq!(new_aliases(&conn, names.clone()).unwrap(), ["web"]);
        assert_eq!(
            import(
                &mut conn,
                names.clone(),
                vec!["db".into()],
                Some("测试".into())
            )
            .unwrap(),
            0
        );
        assert_eq!(
            import(&mut conn, names, vec!["web".into(), "removed".into()], None).unwrap_err(),
            "hosts.configChanged"
        );
        assert_eq!(ssh::list_hosts(&conn).unwrap(), hosts);
    }

    #[test]
    fn failed_import_rolls_back_all_selected_hosts() {
        let mut conn = crate::storage::init(Path::new(":memory:")).unwrap();
        conn.execute_batch(
            "CREATE TRIGGER fail BEFORE INSERT ON ssh_hosts WHEN NEW.target = 'db'
            BEGIN SELECT RAISE(ABORT, 'test'); END;",
        )
        .unwrap();
        let names = vec!["web".to_string(), "db".to_string()];
        assert!(import(&mut conn, names.clone(), names, None).is_err());
        assert!(ssh::list_hosts(&conn).unwrap().is_empty());
    }
}
