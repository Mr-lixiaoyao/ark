use keyring::{Entry, Error};
use tauri::State;

use crate::logger::{self, LoggerState};
use crate::AppState;

/// keychain 服务名（macOS Keychain / Windows Credential Manager / Linux secret-service）
const SERVICE: &str = "com.ark.manager";

fn entry_for(key: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, key).map_err(|e| e.to_string())
}

/// 读取机密（同步，供内部模块复用）；不存在返回 None
pub fn read_secret(key: &str) -> Result<Option<String>, String> {
    match entry_for(key)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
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
        entry_for(&key)?.set_password(&value).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?;
    match &res {
        Ok(()) => logger::log(&logger, "info", "secrets", &format!("已写入钥匙串 {key_for_log}（{len} 字符）")),
        Err(e) => logger::log(&logger, "error", "secrets", &format!("写入钥匙串 {key_for_log} 失败：{e}")),
    }
    res
}

/// 删除机密
#[tauri::command]
pub async fn secret_delete(
    _state: State<'_, AppState>,
    logger: State<'_, LoggerState>,
    key: String,
) -> Result<(), String> {
    let key_for_log = key.clone();
    let res = tauri::async_runtime::spawn_blocking(move || match entry_for(&key)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    })
    .await
    .map_err(|e| e.to_string())?;
    match &res {
        Ok(()) => logger::log(&logger, "info", "secrets", &format!("已删除钥匙串 {key_for_log}")),
        Err(e) => logger::log(&logger, "error", "secrets", &format!("删除钥匙串 {key_for_log} 失败：{e}")),
    }
    res
}
