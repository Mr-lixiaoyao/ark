//! Hot exit：退出时把未保存的文本缓冲写盘，下次启动恢复。
//!
//! 只存「与磁盘内容不同」的本地文本标签；不处理远端标签与 diff 标签。
//! 存在 app_data_dir/hot-exit.json（0600），只在用户确认关闭（或保存时）覆盖。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::State;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct HotExitDraft {
    pub path: String,
    pub name: String,
    pub content: String,
    /// 保存草稿时标签的 diskStamp：重启后与磁盘当前戳比较，不一致则提示外部修改
    pub disk_stamp: String,
}

pub struct HotExitState {
    pub path: PathBuf,
}

// 所有窗口共用一个文件和临时路径；锁住完整的读、合并、替换过程。
static DRAFT_LOCK: Mutex<()> = Mutex::new(());

fn update_at(path: &Path, drafts: Vec<HotExitDraft>, consumed: &[HotExitDraft]) -> Result<(), String> {
    if drafts.is_empty() && consumed.is_empty() {
        return Ok(());
    }
    let _guard = DRAFT_LOCK.lock().map_err(|e| e.to_string())?;
    let mut pending = load_at(path)?;
    // 恢复期间其他窗口可能刚写入同一路径的新草稿，只清除本次实际读到的版本。
    pending.retain(|d| !consumed.contains(d) && !drafts.iter().any(|new| new.path == d.path));
    pending.extend(drafts);
    save_at(path, &pending)
}

fn save_at(path: &Path, drafts: &[HotExitDraft]) -> Result<(), String> {
    if drafts.is_empty() {
        return clear_at(path);
    }
    let body = serde_json::to_string(drafts).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, body.as_bytes()).map_err(|e| format!("写入 hot-exit 草稿失败：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    fs::rename(&tmp, path).map_err(|e| format!("替换 hot-exit 草稿失败：{e}"))?;
    Ok(())
}

fn load_at(path: &Path) -> Result<Vec<HotExitDraft>, String> {
    match fs::read_to_string(path) {
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("解析 hot-exit 草稿失败：{e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(format!("读取 hot-exit 草稿失败：{e}")),
    }
}

fn clear_at(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("清理 hot-exit 草稿失败：{e}")),
    }
}

#[tauri::command]
pub async fn hot_exit_save(
    state: State<'_, HotExitState>,
    drafts: Vec<HotExitDraft>,
    consumed: Option<Vec<HotExitDraft>>,
) -> Result<(), String> {
    let path = state.path.clone();
    tauri::async_runtime::spawn_blocking(move || update_at(&path, drafts, &consumed.unwrap_or_default()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn hot_exit_load(state: State<'_, HotExitState>) -> Result<Vec<HotExitDraft>, String> {
    let path = state.path.clone();
    tauri::async_runtime::spawn_blocking(move || load_at(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn hot_exit_clear(state: State<'_, HotExitState>) -> Result<(), String> {
    let path = state.path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = DRAFT_LOCK.lock().map_err(|e| e.to_string())?;
        clear_at(&path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_path(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("ark-hot-exit-test-{}-{tag}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir.join("hot-exit.json")
    }

    fn draft(content: &str) -> HotExitDraft {
        HotExitDraft {
            path: "/repo/a.ts".into(),
            name: "a.ts".into(),
            content: content.into(),
            disk_stamp: "10:1".into(),
        }
    }

    #[test]
    fn windows_merge_drafts_and_only_consume_matching_snapshots() {
        let p = temp_path("windows");
        let mut other = draft("other");
        other.path = "/repo/b.ts".into();
        update_at(&p, vec![draft("old")], &[]).unwrap();
        update_at(&p, vec![other.clone()], &[]).unwrap();
        assert_eq!(load_at(&p).unwrap(), vec![draft("old"), other.clone()]);
        update_at(&p, vec![draft("new")], &[]).unwrap();
        update_at(&p, vec![], &[draft("old"), other]).unwrap();
        update_at(&p, vec![], &[]).unwrap();
        assert_eq!(load_at(&p).unwrap(), vec![draft("new")]);
        update_at(&p, vec![], &[draft("new")]).unwrap();
        assert!(!p.exists());
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn save_load_clear_roundtrip() {
        let p = temp_path("roundtrip");
        save_at(&p, &[draft("draft text")]).unwrap();
        let loaded = load_at(&p).unwrap();
        assert_eq!(loaded, vec![draft("draft text")]);
        clear_at(&p).unwrap();
        assert!(load_at(&p).unwrap().is_empty());
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn missing_is_empty_and_corrupt_is_an_error() {
        let p = temp_path("corrupt");
        assert!(load_at(&p).unwrap().is_empty());
        fs::write(&p, "not json").unwrap();
        assert!(load_at(&p).is_err());
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn saving_empty_drafts_removes_existing_file() {
        let p = temp_path("empty");
        save_at(&p, &[draft("x")]).unwrap();
        save_at(&p, &[]).unwrap();
        assert!(!p.exists());
        assert!(load_at(&p).unwrap().is_empty());
        let _ = fs::remove_dir_all(p.parent().unwrap());
    }
}
