use keyring::{Entry, Error};
use tauri::State;

use crate::AppState;

/// keychain 服务名（macOS Keychain / Windows Credential Manager / Linux secret-service）
const SERVICE: &str = "com.ark.manager";

fn entry_for(key: &str) -> Result<Entry, String> {
    Entry::new(SERVICE, key).map_err(|e| e.to_string())
}

/// 读取机密（如 AI API Key）；不存在返回 None
#[tauri::command]
pub async fn secret_get(_state: State<'_, AppState>, key: String) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || match entry_for(&key)?.get_password() {
        Ok(v) => Ok(Some(v)),
        Err(Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 写入机密
#[tauri::command]
pub async fn secret_set(_state: State<'_, AppState>, key: String, value: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || entry_for(&key)?.set_password(&value).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// 删除机密
#[tauri::command]
pub async fn secret_delete(_state: State<'_, AppState>, key: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || match entry_for(&key)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    })
    .await
    .map_err(|e| e.to_string())?
}
