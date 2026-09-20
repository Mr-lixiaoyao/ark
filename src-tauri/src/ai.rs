use serde_json::json;
use tauri::State;

use crate::git::git_commit_material;
use crate::logger::{self, LoggerState};
use crate::AppState;

/// AI 提交信息默认值（settings 表可覆盖）
pub const DEFAULT_BASE_URL: &str = "https://api.openai.com/v1";
pub const DEFAULT_MODEL: &str = "gpt-4o-mini";

/// 已停用模型名 → 现行替代。DeepSeek 官方 2026-07-24 起停用 deepseek-chat /
/// deepseek-reasoner（现 v4 系列）；老配置自动纠正，避免用户莫名其妙收到报错
fn normalize_model(model: &str) -> String {
    match model {
        "deepseek-chat" | "deepseek-reasoner" => "deepseek-v4-flash".to_string(),
        other => other.to_string(),
    }
}

fn get_setting(conn: &rusqlite::Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM settings WHERE key = ?1",
        [key],
        |r| r.get::<_, String>(0),
    )
    .ok()
}

/// 生成提交信息：完整文件清单 + 暂存 diff 喂给模型，产出 subject(+body) 多行信息
#[tauri::command]
pub async fn generate_commit_message(
    state: State<'_, AppState>,
    logger: State<'_, LoggerState>,
    path: String,
) -> Result<String, String> {
    logger::log(&logger, "info", "ai", "生成提交信息请求");
    // git CLI 是阻塞调用，放入线程池，避免卡住 async 运行时
    let diff_path = path.clone();
    let (files, diff) = tauri::async_runtime::spawn_blocking(move || git_commit_material(&diff_path))
        .await
        .map_err(|e| e.to_string())??;
    if diff.trim().is_empty() {
        return Err("没有已暂存的变更，请先暂存文件".into());
    }
    let user_content = format!(
        "变更文件清单（name-status，完整）：\n{}\n\n暂存区 diff：\n{}",
        if files.trim().is_empty() { "（无）" } else { files.trim() },
        diff
    );

    let db = state.db.clone();
    let (base_url, api_key, model) = tauri::async_runtime::spawn_blocking(move || {
        let conn = db.lock().map_err(|e| e.to_string())?;
        // API Key 优先读 ~/.ark/config.json（设置界面写入的位置；首次运行自动从
        // 旧版钥匙串迁移）；旧版明文存在 DB 时兜底。
        let key = crate::secrets::read_secret("ai_api_key")
            .ok()
            .flatten()
            .or_else(|| get_setting(&conn, "ai_api_key"))
            .filter(|k| !k.trim().is_empty());
        Ok::<_, String>((
            get_setting(&conn, "ai_base_url").unwrap_or_else(|| DEFAULT_BASE_URL.to_string()),
            key,
            get_setting(&conn, "ai_model")
                .map(|m| normalize_model(&m))
                .unwrap_or_else(|| DEFAULT_MODEL.to_string()),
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
                    "content": "你是一名资深软件工程师。根据用户提供的 git 变更素材（完整文件清单 + 暂存 diff），生成一条符合 Conventional Commits 规范的提交信息：\n1. 第一行：type: subject。type 从 feat/fix/docs/style/refactor/perf/test/build/chore 中选最贴切的一个；subject 用简洁中文概括本次变更的核心目的，不超过 50 个字。\n2. 若变更涉及多个方面，第一行之后空一行，用 - 列表列出 3~6 条要点，每条说明具体做了什么，涉及关键文件或函数时点名（如 修复 GitPanel 刷新时机）。\n3. diff 被截断时，结合文件清单推断整体范围，不要遗漏只在清单中出现的文件。\n只输出提交信息本身，不要任何解释、引号或代码块围栏。",
                },
                { "role": "user", "content": user_content },
            ],
            "temperature": 0.3,
            // 推理模型（reasoning_content）会先消耗大量 token 思考；多行信息（含
            // body 要点）也需要更多空间，4096 足够
            "max_tokens": 4096,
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
        "AI 响应缺少提交信息（原始响应已写入日志）".to_string()
    })?;

    // 清理整体首尾的代码块围栏/引号与空行，保留多行结构（subject + body 要点）
    let text = content
        .trim()
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim()
        .to_string();
    if text.is_empty() {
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
    Ok(text)
}

/// 拉取模型列表：GET {base_url}/models（OpenAI 兼容接口，主流提供商均支持），
/// 供设置界面下拉选择；不支持的服务返回错误，前端回落到手动填模型名
#[tauri::command]
pub async fn ai_list_models(base_url: String, api_key: String) -> Result<Vec<String>, String> {
    if base_url.trim().is_empty() {
        return Err("请先填写 Base URL".into());
    }
    if api_key.trim().is_empty() {
        return Err("请先填写 API Key".into());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败：{e}"))?;
    let url = format!("{}/models", base_url.trim_end_matches('/'));
    let resp = client
        .get(&url)
        .bearer_auth(api_key.trim())
        .send()
        .await
        .map_err(|e| format!("请求失败：{e}"))?;
    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("读取响应失败：{e}"))?;
    if !status.is_success() {
        return Err(format!(
            "服务返回 {status}：{}",
            body.chars().take(200).collect::<String>()
        ));
    }
    let v: serde_json::Value =
        serde_json::from_str(&body).map_err(|e| format!("响应解析失败：{e}"))?;
    // OpenAI 兼容形态 {data:[{id}]}；个别服务直接返回数组 [{id}]
    let arr = if v["data"].is_array() {
        v["data"].as_array().unwrap().clone()
    } else if v.is_array() {
        v.as_array().unwrap().clone()
    } else {
        vec![]
    };
    let mut models: Vec<String> = arr
        .iter()
        .filter_map(|m| m.get("id").and_then(|i| i.as_str()).map(String::from))
        .collect();
    models.sort();
    models.dedup();
    if models.is_empty() {
        return Err("响应中没有模型列表（该服务可能不支持 /models，请手动填写模型名）".into());
    }
    Ok(models)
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
