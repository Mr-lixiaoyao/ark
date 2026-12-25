use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use tauri::State;

use crate::logger::{self, LoggerState};
use crate::AppState;

// 整份配置共用一个文件，批量清理 SSH 密码不能覆盖同时写入的其他设置。
static CONFIG_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// 旧版 keychain 服务名：仅用于一次性迁移（未签名 app 每次访问钥匙串都会弹授权窗）
const KEYCHAIN_SERVICE: &str = "com.ark.manager";

/// 用户级配置目录：~/.ark（存放 AI API Key 等本地机密，读写不经过系统钥匙串）
fn ark_dir() -> Result<PathBuf, String> {
    let home = std::env::var(if cfg!(unix) { "HOME" } else { "USERPROFILE" })
        .map_err(|_| "无法定位用户主目录".to_string())?;
    Ok(PathBuf::from(home).join(".ark"))
}

fn config_path() -> Result<PathBuf, String> {
    Ok(ark_dir()?.join("config.json"))
}

/// 读取整个配置文件（不存在/为空返回空表）
fn load_all() -> Result<BTreeMap<String, String>, String> {
    load_all_at(&config_path()?)
}

/// `load_all` 的可测版本。注意「读不到」只有 NotFound 才能当空表：权限/IO/编码
/// 错误必须上抛——否则下一次 secret_set 会拿只含新 key 的空 map 覆盖掉其它机密。
fn load_all_at(p: &std::path::Path) -> Result<BTreeMap<String, String>, String> {
    if let Ok(meta) = fs::symlink_metadata(p) {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err("~/.ark/config.json 必须是普通文件".to_string());
        }
    }
    match fs::read_to_string(p) {
        Ok(s) if s.trim().is_empty() => Ok(BTreeMap::new()),
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("解析 ~/.ark/config.json 失败：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(e) => Err(format!("读取 ~/.ark/config.json 失败：{e}")),
    }
}

/// 写整个配置文件；目录 0700 / 文件 0600，仅当前用户可读
fn store_all(map: &BTreeMap<String, String>) -> Result<(), String> {
    let dir = ark_dir()?;
    create_private_dir(&dir)?;
    restrict_perms(&dir);
    let p = config_path()?;
    if let Ok(meta) = fs::symlink_metadata(&p) {
        if meta.file_type().is_symlink() || !meta.is_file() {
            return Err("~/.ark/config.json 必须是普通文件".to_string());
        }
    }
    let body = serde_json::to_string_pretty(map).map_err(|e| e.to_string())?;
    let nonce = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_nanos())
        .unwrap_or(0);
    let tmp = dir.join(format!(".config.json.{}.{nonce}.tmp", std::process::id()));
    let write_result = (|| -> Result<(), String> {
        let mut file = create_private_file(&tmp)?;
        file.write_all(body.as_bytes())
            .map_err(|e| format!("写入临时配置失败：{e}"))?;
        file.sync_all().map_err(|e| format!("同步临时配置失败：{e}"))?;
        fs::rename(&tmp, &p).map_err(|e| format!("替换 ~/.ark/config.json 失败：{e}"))?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    write_result?;
    restrict_perms(&p);
    Ok(())
}

#[cfg(unix)]
fn create_private_dir(path: &std::path::Path) -> Result<(), String> {
    use std::os::unix::fs::DirBuilderExt;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
        .map_err(|e| format!("创建 ~/.ark 失败：{e}"))
}

#[cfg(not(unix))]
fn create_private_dir(path: &std::path::Path) -> Result<(), String> {
    fs::create_dir_all(path).map_err(|e| format!("创建 ~/.ark 失败：{e}"))
}

#[cfg(unix)]
fn create_private_file(path: &std::path::Path) -> Result<fs::File, String> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| format!("创建临时配置失败：{e}"))
}

#[cfg(not(unix))]
fn create_private_file(path: &std::path::Path) -> Result<fs::File, String> {
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| format!("创建临时配置失败：{e}"))
}

#[cfg(unix)]
fn restrict_perms(p: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let is_file = p.is_file();
    let _ = fs::set_permissions(p, fs::Permissions::from_mode(if is_file { 0o600 } else { 0o700 }));
}
#[cfg(not(unix))]
fn restrict_perms(_p: &std::path::Path) {}

/// 读取机密（同步，供内部模块复用）；不存在返回 None。
/// 存储在 ~/.ark/config.json；首次运行时从旧版钥匙串一次性迁移（最多弹一次
/// 授权窗），迁移后不再访问钥匙串。文件已存在但没有该键 = 迁移阶段已结束，
/// 直接返回 None，避免每次启动都去碰钥匙串弹窗。
pub fn read_secret(key: &str) -> Result<Option<String>, String> {
    let _guard = CONFIG_WRITE.lock().map_err(|e| e.to_string())?;
    let map = load_all()?;
    if let Some(v) = map.get(key).filter(|v| !v.trim().is_empty()) {
        return Ok(Some(v.clone()));
    }
    if config_path()?.exists() {
        return Ok(None);
    }
    // 首次运行：尝试从钥匙串迁移
    let from_keychain = (|| {
        let entry = keyring::Entry::new(KEYCHAIN_SERVICE, key).ok()?;
        entry.get_password().ok().filter(|v| !v.trim().is_empty())
    })();
    let out = match from_keychain {
        Some(v) => {
            let mut next = map.clone();
            next.insert(key.to_string(), v.clone());
            store_all(&next)?;
            Some(v)
            // 旧钥匙串条目刻意保留：删除它也要弹授权窗且可能要求输入登录密码；
            // 只要本应用不再读取它就不会再弹窗
        }
        None => {
            store_all(&BTreeMap::new())?; // 写入空文件作为"迁移已完成"标记
            None
        }
    };
    Ok(out)
}

/// 读取机密（如 AI API Key）；不存在返回 None
#[tauri::command]
pub async fn secret_get(_state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || read_secret(&key))
        .await
        .map_err(|e| e.to_string())?
}

/// 写入机密（记录结果日志，只记长度不记内容）
#[tauri::command]
pub async fn secret_set(
    _state: State<'_, AppState>,
    logger: State<'_, LoggerState>,
    key: String,
    value: String,
) -> Result<(), String> {
    let len = value.chars().count();
    let key_for_log = key.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let _guard = CONFIG_WRITE.lock().map_err(|e| e.to_string())?;
        let mut map = load_all()?;
        map.insert(key, value);
        store_all(&map)
    })
    .await
    .map_err(|e| e.to_string())?;
    match &res {
        Ok(()) => logger::log(&logger, "info", "secrets", &format!("已写入 ~/.ark/config.json {key_for_log}（{len} 字符）")),
        Err(e) => logger::log(&logger, "error", "secrets", &format!("写入 ~/.ark/config.json {key_for_log} 失败：{e}")),
    }
    res
}

pub fn delete_ssh_passwords(ids: &[i64]) -> Result<(), String> {
    if ids.is_empty() {
        return Ok(());
    }
    let _guard = CONFIG_WRITE.lock().map_err(|e| e.to_string())?;
    let mut map = load_all()?;
    let before = map.len();
    for id in ids {
        map.remove(&format!("ssh_password_{id}"));
    }
    if map.len() != before {
        store_all(&map)?;
    }
    Ok(())
}

/// 删除机密
#[tauri::command]
pub async fn secret_delete(
    _state: State<'_, AppState>,
    logger: State<'_, LoggerState>,
    key: String,
) -> Result<(), String> {
    let key_for_log = key.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let _guard = CONFIG_WRITE.lock().map_err(|e| e.to_string())?;
        let mut map = load_all()?;
        if map.remove(&key).is_some() {
            store_all(&map)?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?;
    match &res {
        Ok(()) => logger::log(&logger, "info", "secrets", &format!("已从 ~/.ark/config.json 删除 {key_for_log}")),
        Err(e) => logger::log(&logger, "error", "secrets", &format!("删除 {key_for_log} 失败：{e}")),
    }
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 读取失败（权限等）绝不能当「空配置」：下一次 secret_set 会把其它 key 覆盖没。
    #[cfg(unix)]
    #[test]
    fn unreadable_config_is_an_error_not_an_empty_map() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("ark-secrets-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("config.json");
        fs::write(&p, "{\"aiApiKey\":\"old-secret\"}").unwrap();
        fs::set_permissions(&p, fs::Permissions::from_mode(0o000)).unwrap();
        let got = load_all_at(&p);
        let _ = fs::set_permissions(&p, fs::Permissions::from_mode(0o600));
        let _ = fs::remove_dir_all(&dir);
        assert!(got.is_err(), "读不到配置必须报错，不能返回空 map 让下一次写入覆盖其它机密");
    }

    #[test]
    fn missing_config_is_an_empty_map() {
        let dir = std::env::temp_dir().join(format!("ark-secrets-missing-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let p = dir.join("nope.json");
        assert!(load_all_at(&p).unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }
}
