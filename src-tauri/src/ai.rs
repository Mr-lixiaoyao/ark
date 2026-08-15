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
    // git CLI 是阻塞调用，放入线程池，避免卡住 async 运行时
    let diff_path = path.clone();
    let diff = tauri::async_runtime::spawn_blocking(move || git_diff_staged(&diff_path))
        .await
        .map_err(|e| e.to_string())??;
    if diff.trim().is_empty() {
        return Err("没有已暂存的变更，请先暂存文件".into());
    }

    let db = state.db.clone();
    let (base_url, api_key, model) = tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        // API Key 优先读系统钥匙串（设置界面写入的位置）；旧版明文存在 DB 时兜底。
        // 钥匙串读取失败也回落 DB，与前端"keychain 不可用继续用 DB"的策略保持一致。
        let key = crate::secrets::read_secret("ai_api_key")
            .ok()
            .flatten()
            .or_else(|| get_setting(&conn, "ai_api_key"))
            .filter(|k| !k.trim().is_empty());
        Ok::<_, String>((
            get_setting(&conn, "ai_base_url").unwrap_or_else(|| DEFAULT_BASE_URL.to_string()),
            key,
            get_setting(&conn, "ai_model").unwrap_or_else(|| DEFAULT_MODEL.to_string()),
        ))
    })
    .await
    .map_err(|e| e.to_string())??;

    if let Some(k) = &api_key {
        logger::log(&logger, "info", "ai", &format!("已找到 API Key（{} 字符）", k.chars().count()));
    } else {
        logger::log(&logger, "error", "ai", "钥匙串与数据库均未找到 ai_api_key");
    }
    let api_key = api_key.ok_or_else(|| "未配置 AI API Key（设置 → AI 提交信息）".to_string())?;

    // 超时保护：AI 服务挂死时不能让 ✨ 按钮永久 busy
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let url = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let resp = client
        .post(&url)
        .bearer_auth(api_key)
        .json(&json!({
            "model": model,
            "messages": [
                {
                    "role": "system",
                    "content": "你是一名资深软件工程师。根据用户提供的 git diff，生成一条符合 Conventional Commits 规范的提交信息，格式为 type: subject。type 必须从以下常用模板中选择最合适的一个：\n- feat：新功能\n- fix：修复缺陷\n- docs：文档变更\n- style：代码格式调整（不影响逻辑）\n- refactor：重构（不改变行为）\n- perf：性能优化\n- test：测试相关变更\n- build：构建系统或依赖变更\n- chore：杂项维护\nsubject 用简洁中文描述变更内容，不超过 72 个字符。只输出这一行提交信息，不要任何解释、引号或多余内容。",
                },
                { "role": "user", "content": diff },
            ],
            "temperature": 0.3,
            // 推理模型（reasoning_content）会先消耗大量 token 思考，200 太小会导致
            // 最终 content 为空；2048 足够思考 + 输出一行提交信息
            "max_tokens": 2048,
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
    let msg = &value["choices"][0]["message"];

    // 兼容两种返回形态：字符串 content；分段数组 content（GLM 等新接口返回
    // [{type:"text", text:...}]）。二者都拿不到时给出含原始响应的报错。
    let content = extract_content(msg).ok_or_else(|| {
        let snippet = body.chars().take(300).collect::<String>();
        logger::log(&logger, "error", "ai", &format!("AI 响应缺少提交信息，原始响应：{snippet}"));
        format!("AI 响应缺少提交信息（原始响应已写入日志）")
    })?;

    // 取第一行非空内容（模型常以空行或代码块围栏开头），去掉引号/反引号围栏
    let line = content
        .lines()
        .map(|l| l.trim().trim_matches(['"', '\'', '`']))
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_string();
    if line.is_empty() {
        let snippet = body.chars().take(300).collect::<String>();
        logger::log(&logger, "error", "ai", &format!("AI 返回空提交信息，原始响应：{snippet}"));
        let has_reasoning = msg
            .get("reasoning_content")
            .and_then(|r| r.as_str())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        if has_reasoning {
            return Err(
                "AI 模型只输出了思考过程，没有生成最终内容：请重试，或换用非推理模型（如 deepseek-chat）"
                    .into(),
            );
        }
        return Err("AI 生成了空的提交信息（原始响应已写入日志，可在日志面板查看）".into());
    }
    Ok(line)
}

/// 从 message 提取文本：字符串 content 或分段数组 content
fn extract_content(msg: &serde_json::Value) -> Option<String> {
    let c = msg.get("content")?;
    if let Some(s) = c.as_str() {
        return Some(s.to_string());
    }
    if let Some(parts) = c.as_array() {
        let mut out = String::new();
        for p in parts {
            if let Some(t) = p.get("text").and_then(|t| t.as_str()) {
                if !out.is_empty() {
                    out.push('\n');
                }
                out.push_str(t);
            }
        }
        if !out.is_empty() {
            return Some(out);
        }
    }
    None
}
