use serde_json::json;
use tauri::State;

use crate::git::git_diff_staged;
use crate::logger::{self, LoggerState};
use crate::AppState;

/// AI 提交信息默认值（settings 表可覆盖）
pub const DEFAULT_BASE_URL: &str = "https://api.openai.com/v1";
pub const DEFAULT_MODEL: &str = "gpt-4o-mini";

fn get_setting(conn: &rusqlite::Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        [key],
        |r| r.get::<_, String>(0),
    )
    .ok()
}

/// 读取暂存区 diff，调用 OpenAI 兼容接口生成一行提交信息
#[tauri::command]
pub async fn generate_commit_message(
    state: State<'_, AppState>,
    logger: State<'_, LoggerState>,
    path: String,
) -> Result<String, String> {
    logger::log(&logger, "info", "ai", "生成提交信息请求");
    let diff = git_diff_staged(&path)?;
    if diff.trim().is_empty() {
        return Err("没有已暂存的变更，请先暂存文件".into());
    }

    let db = state.db.clone();
    let (base_url, api_key, model) = tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        Ok::<_, String>((
            get_setting(&conn, "ai_base_url").unwrap_or_else(|| DEFAULT_BASE_URL.to_string()),
            get_setting(&conn, "ai_api_key"),
            get_setting(&conn, "ai_model").unwrap_or_else(|| DEFAULT_MODEL.to_string()),
        ))
    })
    .await
    .map_err(|e| e.to_string())??;

    let api_key = api_key.ok_or_else(|| "未配置 AI API Key（设置 → AI 提交信息）".to_string())?;

    let client = reqwest::Client::new();
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let resp = client
        .post(&url)
        .bearer_auth(api_key)
        .json(&json!({
            "model": model,
            "messages": [
                {
                    "role": "system",
                    "content": "你是一名资深软件工程师。根据用户提供的 git diff，生成一条遵循 Conventional Commits 规范的提交信息（格式：type: subject）。用简洁中文描述变更内容，subject 不超过 72 个字符。只输出这一行提交信息，不要任何解释、引号或多余内容。",
                },
                { "role": "user", "content": diff },
            ],
            "temperature": 0.3,
            "max_tokens": 200,
        }))
        .send()
        .await
        .map_err(|e| format!("AI 请求失败：{e}"))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("读取 AI 响应失败：{e}"))?;
    if !status.is_success() {
        return Err(format!(
            "AI 服务返回 {status}：{}",
            body.chars().take(300).collect::<String>()
        ));
    }

    let value: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("AI 响应解析失败：{e}"))?;
    let content = value["choices"][0]["message"]["content"]
        .as_str()
        .ok_or_else(|| "AI 响应缺少提交信息".to_string())?;
    let line = content
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .trim_matches('"')
        .to_string();
    if line.is_empty() {
        Err("AI 生成了空的提交信息".into())
    } else {
        Ok(line)
    }
}
