use std::path::Path;

use objc2::ffi::NSUInteger;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::msg_send;
use objc2_foundation::{NSArray, NSString};

/// 读取系统剪贴板中的文件/文件夹绝对路径（Finder/任意应用复制产生），
/// 非文件剪贴板时返回空数组。
///
/// 兼容两种格式：
/// - 旧式 `NSFilenamesPboardType`（Finder 写入的绝对路径数组）
/// - 现代 UTI `public.file-url`（osascript 等仅写此类型；多文件时为多个 pasteboard item）
#[tauri::command]
pub fn clipboard_file_paths(
    state: tauri::State<'_, crate::logger::LoggerState>,
) -> Result<Vec<String>, String> {
    let (types, paths) = clipboard_paths_inner();
    crate::logger::log(
        &state,
        "info",
        "clipboard",
        &format!("types={types:?} paths={paths:?}"),
    );
    Ok(paths)
}

/// 读取系统剪贴板中的纯文本（⌘V 文本粘贴用）。
///
/// macOS 上 WKWebView 的 ⌘V 文本粘贴依赖菜单中的 Paste 项（tauri #12458），
/// 而本项目菜单拦截 ⌘V 供前端文件树粘贴文件，因此文本粘贴由前端
/// 通过本命令读取剪贴板后手动插入。
#[tauri::command]
pub fn clipboard_text() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        Ok(autoreleasepool(|_pool| {
            let Some(cls) = AnyClass::get(c"NSPasteboard") else {
                return String::new();
            };
            let pb: Retained<AnyObject> = unsafe { msg_send![cls, generalPasteboard] };
            let key = NSString::from_str("public.utf8-plain-text");
            let s: Option<Retained<NSString>> = unsafe { msg_send![&pb, stringForType: &*key] };
            s.map(|s| s.to_string()).unwrap_or_default()
        }))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(String::new())
    }
}

/// 读剪贴板（类型列表 + 文件路径列表），逻辑与命令分离便于单测
fn clipboard_paths_inner() -> (Vec<String>, Vec<String>) {
    autoreleasepool(|_pool| {
        let Some(cls) = AnyClass::get(c"NSPasteboard") else {
            return (Vec::new(), Vec::new());
        };
        let pb: Retained<AnyObject> = unsafe { msg_send![cls, generalPasteboard] };
        // 记录剪贴板现有类型（诊断用）
        let raw_types: Option<Retained<NSArray>> = unsafe { msg_send![&pb, types] };
        let mut types: Vec<String> = Vec::new();
        if let Some(t) = raw_types {
            let count: NSUInteger = unsafe { msg_send![&t, count] };
            for i in 0..count {
                let item: Retained<NSString> = unsafe { msg_send![&t, objectAtIndex: i] };
                types.push(item.to_string());
            }
        }
        let mut out: Vec<String> = Vec::new();

        // Finder 的 file reference URL（com.apple.finder.noderef）：形如
        // "/.file/id=6571367.103727608"，不是磁盘真实路径，混入会导致
        // "源不存在"报错（真实文件其实已复制成功）。统一过滤。
        let is_pseudo_path = |s: &str| s.starts_with("/.file/id=");

        // 1) NSFilenamesPboardType：Finder 复制的绝对路径数组
        let key = NSString::from_str("NSFilenamesPboardType");
        let arr: Option<Retained<NSArray>> = unsafe { msg_send![&pb, propertyListForType: &*key] };
        if let Some(arr) = arr {
            let count: NSUInteger = unsafe { msg_send![&arr, count] };
            for i in 0..count {
                let item: Retained<NSString> = unsafe { msg_send![&arr, objectAtIndex: i] };
                let s = item.to_string();
                if !is_pseudo_path(&s) {
                    out.push(s);
                }
            }
        }

        // 2) public.file-url：每个 pasteboard item 一个 file:// URL
        let url_key = NSString::from_str("public.file-url");
        let items: Option<Retained<NSArray>> = unsafe { msg_send![&pb, pasteboardItems] };
        if let Some(items) = items {
            let count: NSUInteger = unsafe { msg_send![&items, count] };
            for i in 0..count {
                let item: Retained<AnyObject> = unsafe { msg_send![&items, objectAtIndex: i] };
                let url: Option<Retained<NSString>> =
                    unsafe { msg_send![&item, stringForType: &*url_key] };
                if let Some(url) = url {
                    let s = url.to_string();
                    if let Some(path) = file_url_to_path(&s) {
                        if !is_pseudo_path(&path) && !out.contains(&path) {
                            out.push(path);
                        }
                    }
                }
            }
        }
        (types, out)
    })
}

/// "file:///Users/a/b.txt" → "/Users/a/b.txt"（含百分号解码）；非 file:// 返回 None
fn file_url_to_path(url: &str) -> Option<String> {
    let rest = url.strip_prefix("file://")?;
    let raw = if rest.starts_with("localhost") {
        rest.trim_start_matches("localhost")
    } else {
        rest
    };
    // 百分号解码（"%20" → 空格 等）；失败则退回原样
    let decoded = percent_decode(raw);
    Some(decoded)
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let decoded = std::str::from_utf8(&bytes[i + 1..i + 3])
                .ok()
                .and_then(|h| u8::from_str_radix(h, 16).ok());
            if let Some(v) = decoded {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 把文件/文件夹复制进目标目录（递归），
/// 重名时按 Finder 习惯自动追加 " 2"/" 3" 序号，返回实际创建路径。
#[tauri::command]
pub async fn copy_into(parent: String, sources: Vec<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || copy_into_inner(&parent, &sources))
        .await
        .map_err(|e| e.to_string())?
}

fn copy_into_inner(parent: &str, sources: &[String]) -> Result<Vec<String>, String> {
    let parent = Path::new(parent);
    if !parent.is_dir() {
        return Err("目标目录不存在".to_string());
    }
    let mut created = Vec::new();
    let mut missing = Vec::new();
    for src in sources {
        let src_path = Path::new(src);
        if !src_path.exists() {
            // 缺失的源跳过而非整体失败：其余文件照常复制，
            // 只有全部缺失才视为错误（Finder 粘贴部分丢失文件也是跳过）
            missing.push(src.clone());
            continue;
        }
        // 防止把目录复制进自身内部（无限递归）
        if src_path.is_dir() && parent.starts_with(src_path) {
            return Err(format!("不能把「{}」复制到自身内部", src_path.display()));
        }
        let Some(name) = src_path.file_name().map(|n| n.to_string_lossy().into_owned()) else {
            continue;
        };
        // Finder 式重名处理："name 2.txt"（序号插在扩展名之前）
        let (stem, ext) = match name.rsplit_once('.') {
            Some((s, e)) if !e.is_empty() => (s.to_string(), format!(".{e}")),
            _ => (name.clone(), String::new()),
        };
        let mut target = parent.join(&name);
        let mut i = 2;
        while target.exists() {
            target = parent.join(format!("{stem} {i}{ext}"));
            i += 1;
        }
        copy_recursive(src_path, &target)?;
        created.push(target.to_string_lossy().into_owned());
    }
    if created.is_empty() && !missing.is_empty() {
        return Err(format!("源不存在：{}", missing.join("、")));
    }
    Ok(created)
}

pub(crate) fn copy_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    if src.is_dir() {
        std::fs::create_dir_all(dst).map_err(|e| format!("创建目录失败：{e}"))?;
        for entry in std::fs::read_dir(src).map_err(|e| format!("读取目录失败：{e}"))? {
            let entry = entry.map_err(|e| e.to_string())?;
            copy_recursive(&entry.path(), &dst.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(src, dst)
            .map(|_| ())
            .map_err(|e| format!("复制文件失败：{e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_url_parsing() {
        assert_eq!(
            file_url_to_path("file:///Users/mortal/a.txt"),
            Some("/Users/mortal/a.txt".to_string())
        );
        assert_eq!(
            file_url_to_path("file:///Users/mortal/my%20dir/b%2Bc.txt"),
            Some("/Users/mortal/my dir/b+c.txt".to_string())
        );
        assert_eq!(file_url_to_path("https://x/y"), None);
        assert_eq!(file_url_to_path(""), None);
    }

    /// 端到端验证：osascript 写入剪贴板（public.file-url）→ 读取路径。
    /// 依赖本机剪贴板，平时跳过（cargo test -- --ignored 手动跑）
    #[test]
    #[ignore]
    fn clipboard_roundtrip_via_osascript() {
        let tmp = std::env::temp_dir().join("ark-clip-roundtrip.txt");
        std::fs::write(&tmp, "hi").unwrap();
        let script = format!("set the clipboard to POSIX file \"{}\"", tmp.display());
        let out = std::process::Command::new("osascript")
            .arg("-e")
            .arg(&script)
            .output()
            .unwrap();
        assert!(out.status.success(), "osascript failed: {out:?}");
        let (_types, paths) = clipboard_paths_inner();
        let expect = tmp.to_string_lossy().into_owned();
        assert!(paths.iter().any(|p| *p == expect), "expect {expect} in {paths:?}");
        let _ = std::fs::remove_file(&tmp);
    }

    fn tmp_dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("ark-copy-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn copy_file_and_dir_with_conflict_rename() {
        let root = tmp_dir("root");
        std::fs::write(root.join("a.txt"), "hello").unwrap();
        let src_dir = tmp_dir("srcdir");
        std::fs::write(src_dir.join("a.txt"), "hello").unwrap();
        std::fs::write(src_dir.join("inner.txt"), "inner").unwrap();
        std::fs::write(root.join("a.txt"), "hello").unwrap();

        // 目标已有 a.txt → 自动命名 a 2.txt；目录整体复制
        let created = copy_into_inner(root.to_str().unwrap(), &[
            src_dir.join("a.txt").to_str().unwrap().to_string(),
            src_dir.to_str().unwrap().to_string(),
        ])
        .unwrap();
        assert_eq!(created.len(), 2);
        assert!(created[0].ends_with("a 2.txt"));
        assert_eq!(std::fs::read_to_string(&created[0]).unwrap(), "hello");
        let copied_dir = Path::new(&created[1]);
        assert!(copied_dir.join("inner.txt").exists());
        assert!(copied_dir.join("a.txt").exists());

        std::fs::remove_dir_all(&root).unwrap();
        std::fs::remove_dir_all(&src_dir).unwrap();
    }

    #[test]
    fn reject_copy_into_self() {
        let root = tmp_dir("self");
        let err = copy_into_inner(root.to_str().unwrap(), &[root.to_str().unwrap().to_string()]);
        assert!(err.is_err());
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn missing_source_skipped_partial_success() {
        let root = tmp_dir("partial");
        let src = tmp_dir("partial-src");
        std::fs::write(src.join("ok.txt"), "hi").unwrap();
        // 一个存在 + 一个不存在：存在者复制成功，不整体报错
        let created = copy_into_inner(
            root.to_str().unwrap(),
            &[src.join("ok.txt").to_str().unwrap().to_string(), "/no/such/file.txt".to_string()],
        )
        .unwrap();
        assert_eq!(created.len(), 1);
        // 全部缺失：报错
        let err = copy_into_inner(root.to_str().unwrap(), &["/no/a.txt".to_string(), "/no/b.txt".to_string()]);
        assert!(err.is_err());
        std::fs::remove_dir_all(&root).unwrap();
        std::fs::remove_dir_all(&src).unwrap();
    }

    #[test]
    fn pseudo_finder_noderef_path_filtered() {
        let (_, paths) = clipboard_paths_inner();
        // 仅验证过滤器逻辑本身（剪贴板内容依环境而定）：伪路径永不出现
        assert!(paths.iter().all(|p| !p.starts_with("/.file/id=")));
    }
}