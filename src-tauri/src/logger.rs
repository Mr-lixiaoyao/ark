use std::fs::{self, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tauri::State;

/// 应用日志：写入 app 数据目录下的 ark.log（约 1MB 上限，超限保留后半部分）
pub struct LoggerState {
    pub path: PathBuf,
    pub lock: Arc<Mutex<()>>,
    /// 与 path 配套：已写入的字节数。每次写日志都 stat 一次文件、每行都 open/close
    /// 在快捷键监视器（主线程）上代价明显（实测 29 天 353 条 [keys] 记录），
    /// 所以把「当前大小」当状态缓存起来，只在轮转后才重新 stat。
    pub size: Arc<Mutex<u64>>,
}

pub fn init_logger(data_dir: &Path) -> LoggerState {
    let path = data_dir.join("ark.log");
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    LoggerState {
        path,
        lock: Arc::new(Mutex::new(())),
        size: Arc::new(Mutex::new(size)),
    }
}

/// 单个日志文件的上限：超过就裁到后 500KB
const MAX_LOG_BYTES: u64 = 1_000_000;
const KEEP_LOG_BYTES: u64 = 500_000;

fn append_impl(state: &LoggerState, level: &str, source: &str, message: &str) {
    let _guard = state.lock.lock();
    let ts = chrono::Local::now().format("%Y-%m-%d %H:%M:%S");
    let line = format!("{ts} [{level}] [{source}] {message}\n");

    // 追加写入；超限时保留后半部分
    let mut size = state.size.lock().map(|s| *s).unwrap_or(0);
    if size > MAX_LOG_BYTES {
        if let Ok(content) = fs::read_to_string(&state.path) {
            // split_off 以字节为界，偏移若落在多字节 UTF-8 字符中间会 panic（日志含中文），
            // 先向后对齐到字符边界再切
            let mut start = content.len().saturating_sub(KEEP_LOG_BYTES as usize);
            while start < content.len() && !content.is_char_boundary(start) {
                start += 1;
            }
            let keep = &content[start..];
            if let Ok(mut f) = fs::File::create(&state.path) {
                let _ = f.write_all(keep.as_bytes());
                size = keep.len() as u64;
            }
        }
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&state.path) {
        if f.write_all(line.as_bytes()).is_ok() {
            size += line.len() as u64;
        }
    }
    if let Ok(mut cached) = state.size.lock() {
        *cached = size;
    }
}

/// 记录一条日志（内部模块与前端共用）
pub fn log(state: &LoggerState, level: &str, source: &str, message: &str) {
    append_impl(state, level, source, message);
}

/// 供同步回调（如 watcher）使用：用克隆的 path + lock 写入
pub fn write_line(
    path: &Path,
    lock: &Arc<Mutex<()>>,
    size: &Arc<Mutex<u64>>,
    level: &str,
    source: &str,
    message: &str,
) {
    let tmp = LoggerState {
        path: path.to_path_buf(),
        lock: lock.clone(),
        size: size.clone(),
    };
    append_impl(&tmp, level, source, message);
}

/// 前端上报日志（showError、关键操作）
#[tauri::command]
pub async fn log_add(
    state: State<'_, LoggerState>,
    level: String,
    source: String,
    message: String,
) -> Result<(), String> {
    log(&state, &level, &source, &message);
    Ok(())
}

/// 读取日志（末尾最多 2000 行，避免大文件拖慢前端）
#[tauri::command]
pub async fn log_get(state: State<'_, LoggerState>) -> Result<String, String> {
    let path = state.path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut f = OpenOptions::new()
            .read(true)
            .open(&path)
            .map_err(|e| e.to_string())?;
        let mut content = String::new();
        f.read_to_string(&mut content).map_err(|e| e.to_string())?;
        // 实现尾部 2000 行截断（此前注释这么说但实际返回全文件）
        const MAX_LINES: usize = 2000;
        let total = content.lines().count();
        if total > MAX_LINES {
            let keep: Vec<&str> = content
                .lines()
                .skip(total - MAX_LINES)
                .collect();
            let truncated = format!("…（已省略前 {} 行）\n", total - MAX_LINES);
            return Ok(truncated + &keep.join("\n"));
        }
        Ok(content)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 清空日志
#[tauri::command]
pub async fn log_clear(state: State<'_, LoggerState>) -> Result<(), String> {
    let path = state.path.clone();
    let size = state.size.clone();
    tauri::async_runtime::spawn_blocking(move || {
        fs::File::create(&path).map_err(|e| e.to_string())?;
        if let Ok(mut cached) = size.lock() {
            *cached = 0;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
