use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use objc2::ffi::NSUInteger;
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{msg_send, sel};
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

/// 原生 paste:：向按键窗口的第一响应者发送 paste:，由 WKWebView 响应链完成粘贴。
/// 系统据此把剪贴板读取认定为用户发起的粘贴动作，macOS 15.4+ 不再弹
/// 「允许"Ark"粘贴来自其他应用的内容？」确认框（程序化读取剪贴板会触发）。
/// 焦点不在可编辑内容时 paste: 沿响应链无人响应，为 no-op，不影响文件粘贴分支。
pub fn native_paste() {
    #[cfg(target_os = "macos")]
    autoreleasepool(|_pool| unsafe {
        let Some(cls) = AnyClass::get(c"NSApplication") else {
            return;
        };
        let app: Option<Retained<AnyObject>> = msg_send![cls, sharedApplication];
        let Some(app) = app else { return };
        let window: Option<Retained<AnyObject>> = msg_send![&app, keyWindow];
        let Some(window) = window else { return };
        let responder: Option<Retained<AnyObject>> = msg_send![&window, firstResponder];
        let Some(responder) = responder else { return };
        let paste_sel = sel!(paste:);
        let responds: bool = msg_send![&responder, respondsToSelector: paste_sel];
        if responds {
            let _: () = msg_send![&responder, paste: std::ptr::null::<AnyObject>()];
        }
    });
    #[cfg(not(target_os = "macos"))]
    {}
}

/// 读剪贴板（类型列表 + 文件路径列表），逻辑与命令分离便于单测
fn clipboard_paths_inner() -> (Vec<String>, Vec<String>) {
    autoreleasepool(|_pool| {
        let Some(cls) = AnyClass::get(c"NSPasteboard") else {
            return (Vec::new(), Vec::new());
        };
        // 无图形会话或系统剪贴板不可用时，AppKit 可能返回 nil。
        let pb: Option<Retained<AnyObject>> = unsafe { msg_send![cls, generalPasteboard] };
        let Some(pb) = pb else {
            return (Vec::new(), Vec::new());
        };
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

/// 跳过原地移动时 to 和 error 均为空。必须保留来源，部分失败时无法靠数组下标推断映射。
#[derive(serde::Serialize)]
pub struct MoveResult {
    from: String,
    to: Option<String>,
    error: Option<String>,
}

#[tauri::command]
pub async fn move_into(
    window: tauri::WebviewWindow,
    parent: String,
    sources: Vec<String>,
) -> Result<Vec<MoveResult>, String> {
    let results = tauri::async_runtime::spawn_blocking(move || move_into_inner(&parent, &sources))
        .await
        .map_err(|e| e.to_string())??;
    emit_moved(
        &window,
        results.iter().filter_map(|item| Some((item.from.as_str(), item.to.as_deref()?))),
    );
    Ok(results)
}

pub(crate) fn emit_moved<'a>(window: &tauri::WebviewWindow, pairs: impl Iterator<Item = (&'a str, &'a str)>) {
    use serde_json::json;
    use tauri::Emitter;
    let pairs: Vec<_> = pairs.map(|(from, to)| json!({ "from": from, "to": to })).collect();
    if !pairs.is_empty() {
        // 应用内剪切能跨窗口，只有发起窗口会收到 IPC 返回值。
        let _ = window.emit("fs://moved", json!({ "origin": window.label(), "pairs": pairs }));
    }
}

fn move_into_inner(parent: &str, sources: &[String]) -> Result<Vec<MoveResult>, String> {
    let parent = Path::new(parent);
    if !parent.is_dir() {
        return Err("目标目录不存在".to_string());
    }
    let mut results = Vec::with_capacity(sources.len());
    for from in sources {
        let src = Path::new(from);
        let mut item = MoveResult { from: from.clone(), to: None, error: None };
        if src.parent().is_some_and(|dir| crate::git::same_dir(dir, parent)) {
            item.error = fs::symlink_metadata(src).err().map(|e| e.to_string());
        } else {
            match destination(parent, src).and_then(|dst| move_unique(src, &dst)) {
                Ok(path) => item.to = Some(path.to_string_lossy().into_owned()),
                Err(e) => item.error = Some(e.to_string()),
            }
        }
        results.push(item);
    }
    Ok(results)
}

fn destination(parent: &Path, src: &Path) -> io::Result<PathBuf> {
    let name = src.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    Ok(parent.join(name))
}

fn copy_into_inner(parent: &str, sources: &[String]) -> Result<Vec<String>, String> {
    let parent = Path::new(parent);
    if !parent.is_dir() {
        return Err("目标目录不存在".to_string());
    }
    let mut created = Vec::new();
    let mut missing = Vec::new();
    for src in sources {
        let path = Path::new(src);
        // Finder 的多项粘贴允许部分源已被移走；断链本身仍是可以复制的对象。
        if fs::symlink_metadata(path).is_err_and(|e| e.kind() == io::ErrorKind::NotFound) {
            missing.push(src.clone());
            continue;
        }
        let target = destination(parent, path).map_err(|e| e.to_string())?;
        let actual = copy_unique(path, &target, false).map_err(|e| format!("{}：{e}", path.display()))?;
        created.push(actual.to_string_lossy().into_owned());
    }
    if created.is_empty() && !missing.is_empty() {
        return Err(format!("源不存在：{}", missing.join("、")));
    }
    Ok(created)
}

/// exists + rename 存在竞态，两个窗口可能同时把同名项送到同一个废纸篓路径。
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) fn rename_exclusive(src: &Path, dst: &Path) -> io::Result<()> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let from = CString::new(src.as_os_str().as_bytes())?;
    let to = CString::new(dst.as_os_str().as_bytes())?;
    // 两个 CString 都存活到调用结束，路径中的内嵌 NUL 已被拒绝。
    #[cfg(target_os = "macos")]
    let rc = unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) };
    #[cfg(target_os = "linux")]
    let rc = unsafe {
        libc::renameat2(libc::AT_FDCWD, from.as_ptr(), libc::AT_FDCWD, to.as_ptr(), libc::RENAME_NOREPLACE)
    };
    if rc == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(crate) fn rename_exclusive(_src: &Path, _dst: &Path) -> io::Result<()> {
    // 未接入平台的排他改名接口时，不能退回可能覆盖目标的 fs::rename。
    Err(io::ErrorKind::Unsupported.into())
}

fn rename_unique(src: &Path, dst: &Path) -> io::Result<PathBuf> {
    let mut candidate = dst.to_path_buf();
    let mut n = 2;
    loop {
        match rename_exclusive(src, &candidate) {
            Ok(()) => return Ok(candidate),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                let mut name = dst.file_stem().ok_or(io::ErrorKind::InvalidInput)?.to_owned();
                name.push(format!(" {n}"));
                if let Some(ext) = dst.extension() {
                    name.push(".");
                    name.push(ext);
                }
                candidate.set_file_name(name);
                n += 1;
            }
            Err(e) => return Err(e),
        }
    }
}

pub(crate) fn move_unique(src: &Path, dst: &Path) -> io::Result<PathBuf> {
    match rename_unique(src, dst) {
        // 仅跨卷需要复制，权限不足或源消失时不能把半成品留在目标目录。
        #[cfg(unix)]
        Err(e) if e.kind() == io::ErrorKind::CrossesDevices => copy_unique(src, dst, true),
        result => result,
    }
}

fn copy_unique(src: &Path, dst: &Path, remove_source: bool) -> io::Result<PathBuf> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let parent = dst.parent().ok_or(io::ErrorKind::InvalidInput)?;
    // 只判定真实目录，符号链接要原样搬运。父路径可能经由符号链接绕回源目录。
    if fs::symlink_metadata(src)?.is_dir() && parent.canonicalize()?.starts_with(src.canonicalize()?) {
        return Err(io::Error::other(format!("不能把「{}」复制到自身内部", src.display())));
    }
    // 先在目标卷的独占目录里复制，成功后一次性发布，撞名重试时也不必重新拷贝大文件。
    let builder = &mut fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(builder, 0o700);
    let stage = loop {
        let seq = NEXT.fetch_add(1, Ordering::Relaxed);
        let path = parent.join(format!(".ark-copy-{}-{seq}", std::process::id()));
        match builder.create(&path) {
            Ok(()) => break path,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    };
    let tmp = stage.join("item");
    let mut sources = remove_source.then(Vec::new);
    let result = copy_recursive(src, &tmp, &mut sources).and_then(|()| rename_unique(&tmp, dst));
    let _ = fs::remove_dir_all(stage);
    let actual = result?;
    #[cfg(unix)]
    if let Some(sources) = sources {
        remove_copied(&sources).map_err(|e| {
            io::Error::other(format!("副本已创建于 {}，删除源失败：{e}", actual.display()))
        })?;
    }
    Ok(actual)
}

fn copy_recursive(src: &Path, dst: &Path, sources: &mut Option<Vec<(PathBuf, fs::Metadata)>>) -> io::Result<()> {
    let meta = fs::symlink_metadata(src)?;
    if meta.is_symlink() {
        #[cfg(unix)]
        std::os::unix::fs::symlink(fs::read_link(src)?, dst)?;
        #[cfg(not(unix))]
        return Err(io::ErrorKind::Unsupported.into());
    } else if meta.is_dir() {
        fs::create_dir(dst)?;
        for entry in fs::read_dir(src)? {
            let entry = entry?;
            copy_recursive(&entry.path(), &dst.join(entry.file_name()), sources)?;
        }
        fs::set_permissions(dst, meta.permissions())?;
    } else if meta.is_file() {
        // 大小写敏感卷移到不敏感卷时，两个源文件名可能映射到同一个目标。
        match fs::symlink_metadata(dst) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(e),
            Ok(_) => return Err(io::Error::new(io::ErrorKind::AlreadyExists, dst.display().to_string())),
        }
        fs::copy(src, dst)?;
    } else {
        return Err(io::Error::new(io::ErrorKind::Unsupported, src.display().to_string()));
    }
    if let Some(list) = sources {
        list.push((src.to_path_buf(), meta));
    }
    Ok(())
}

#[cfg(unix)]
fn verify_copied(path: &Path, before: &fs::Metadata, check_size_and_time: bool) -> io::Result<()> {
    use std::os::unix::fs::MetadataExt;
    let now = fs::symlink_metadata(path)?;
    if now.dev() != before.dev()
        || now.ino() != before.ino()
        || (check_size_and_time && (now.len() != before.len() || now.modified()? != before.modified()?))
    {
        return Err(io::Error::other(format!("复制期间源已变更：{}", path.display())));
    }
    Ok(())
}

#[cfg(unix)]
fn remove_copied_entry(path: &Path, before: &fs::Metadata) -> io::Result<()> {
    // 整批预检后源还可能被替换。删除子项会改变目录大小和时间，目录只复核身份。
    verify_copied(path, before, !before.is_dir())?;
    if before.is_dir() {
        fs::remove_dir(path)
    } else {
        fs::remove_file(path)
    }
}

#[cfg(unix)]
fn remove_copied(sources: &[(PathBuf, fs::Metadata)]) -> io::Result<()> {
    // 跨卷复制可能持续数分钟，先核对整个快照，再按子项优先顺序逐项删除；
    // remove_dir_all 会误删复制期间才出现、在目标中没有副本的文件。
    for (path, before) in sources {
        verify_copied(path, before, true)?;
    }
    for (path, meta) in sources {
        remove_copied_entry(path, meta)?;
    }
    Ok(())
}

/// 应用内文件剪贴板（⌘C/⌘X）：路径 + 是否剪切 + 写入时的系统剪贴板
/// changeCount。放 Rust 侧而非前端模块——多窗口各自有独立 JS 上下文，
/// 跨窗口复制粘贴必须共享状态。
#[derive(Clone, serde::Serialize)]
pub struct InternalClipboard {
    pub paths: Vec<String>,
    /// true = 剪切（⌘X），粘贴时移动而非复制
    pub cut: bool,
    /// 写入系统剪贴板时的 changeCount：粘贴时对比当前值，不一致说明系统
    /// 剪贴板已被其他来源覆盖（Finder 又复制了别的文件 / 复制了文本），
    /// 快照过期应回退读系统剪贴板，否则会把旧文件再粘一份。
    /// 仅后端使用，不序列化给前端
    #[serde(skip)]
    pub change_count: i64,
}

/// 写入应用内文件剪贴板（⌘C 复制 / ⌘X 剪切）：
/// · 存进 AppState（跨窗口共享，粘贴优先于系统剪贴板）
/// · 同步写系统剪贴板 NSFilenamesPboardType —— 之后可直接去 Finder ⌘V，
///   且读回自己写入的内容不触发 macOS 15.4+ 跨应用剪贴板隐私确认框
/// · 传空数组 = 清空（剪切粘贴完成后调用），同时清掉系统剪贴板里失效的
///   旧路径，避免再按一次 ⌘V 时对着已移走的源报「源不存在」
#[tauri::command]
pub fn clipboard_set_files(
    paths: Vec<String>,
    cut: bool,
    state: tauri::State<'_, crate::AppState>,
    log: tauri::State<'_, crate::logger::LoggerState>,
) -> Result<(), String> {
    if paths.is_empty() {
        clear_pasteboard();
    }
    let wrote = write_filenames_pasteboard(&paths);
    let stored = if paths.is_empty() {
        None
    } else {
        Some(InternalClipboard {
            paths: paths.clone(),
            cut,
            change_count: pasteboard_change_count(),
        })
    };
    *state
        .clipboard
        .lock()
        .map_err(|e| e.to_string())? = stored;
    crate::logger::log(
        &log,
        "info",
        "clipboard",
        &format!("应用内{} {} 个文件（系统剪贴板写入: {wrote}）", if cut { "剪切" } else { "复制" }, paths.len()),
    );
    Ok(())
}

/// 读取应用内文件剪贴板；空时返回 None（前端回退读系统剪贴板 = Finder 复制的文件）。
/// 系统剪贴板 changeCount 已变（其他来源覆盖过）时同样返回 None——快照过期
#[tauri::command]
pub fn clipboard_get_files(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Option<crate::InternalClipboard>, String> {
    let guard = state.clipboard.lock().map_err(|e| e.to_string())?;
    if let Some(clip) = guard.as_ref() {
        if pasteboard_change_count() != clip.change_count {
            return Ok(None);
        }
    }
    Ok(guard.clone())
}

/// 当前系统剪贴板的 changeCount（每次任何来源写入都会自增）。
/// 只读计数值不读内容，不触发剪贴板隐私确认；获取失败返回 -1
fn pasteboard_change_count() -> i64 {
    autoreleasepool(|_pool| unsafe {
        let Some(cls) = AnyClass::get(c"NSPasteboard") else {
            return -1;
        };
        let pb: Option<Retained<AnyObject>> = msg_send![cls, generalPasteboard];
        let Some(pb) = pb else { return -1 };
        let cc: isize = msg_send![&pb, changeCount];
        cc as i64
    })
}

/// 清空系统剪贴板（剪切粘贴完成后调用，Finder 同语义）
fn clear_pasteboard() {
    autoreleasepool(|_pool| unsafe {
        if let Some(cls) = AnyClass::get(c"NSPasteboard") {
            let pb: Option<Retained<AnyObject>> = msg_send![cls, generalPasteboard];
            if let Some(pb) = pb {
                let _: () = msg_send![&pb, clearContents];
            }
        }
    });
}

/// 把绝对路径数组写成系统剪贴板的 NSFilenamesPboardType（Finder/编辑器可识别）。
/// 返回是否成功。旧式类型 Finder 至今原生支持（我们自己的读取也优先认它）。
fn write_filenames_pasteboard(paths: &[String]) -> bool {
    #[cfg(target_os = "macos")]
    return autoreleasepool(|_pool| unsafe {
        if paths.is_empty() {
            return false;
        }
        let Some(cls) = AnyClass::get(c"NSPasteboard") else {
            return false;
        };
        let pb: Option<Retained<AnyObject>> = msg_send![cls, generalPasteboard];
        let Some(pb) = pb else { return false };
        let items: Vec<Retained<NSString>> =
            paths.iter().map(|p| NSString::from_str(p)).collect();
        let arr = NSArray::from_retained_slice(&items);
        let type_key = NSString::from_str("NSFilenamesPboardType");
        // setPropertyList:forType: 是 legacy API，内部会先清空旧内容再声明新类型
        let _: () = msg_send![&pb, setPropertyList: &*arr, forType: &*type_key];
        true
    });
    #[cfg(not(target_os = "macos"))]
    {
        let _ = paths;
        false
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
        assert!(paths.contains(&expect), "expect {expect} in {paths:?}");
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

    #[cfg(unix)]
    #[test]
    fn move_reports_skips_failures_and_actual_targets() {
        use std::os::unix::fs::{symlink, MetadataExt};
        let root = tmp_dir("mixed-move");
        let dst = root.join("dst");
        let alias = root.join("alias");
        fs::create_dir(&dst).unwrap();
        symlink(&dst, &alias).unwrap();
        let old = dst.join("a.txt");
        let src = root.join("a.txt");
        fs::write(&old, "existing").unwrap();
        fs::write(&src, "new").unwrap();
        let ino = src.metadata().unwrap().ino();
        let sources = [root.join("missing"), alias.join("a.txt"), src]
            .map(|path| path.to_string_lossy().into_owned());
        let result = move_into_inner(dst.to_str().unwrap(), &sources).unwrap();
        assert_eq!(result.len(), 3);
        assert_eq!(result[0].from, sources[0]);
        assert!(result[0].error.is_some() && result[0].to.is_none());
        assert!(result[1].error.is_none() && result[1].to.is_none());
        let actual = dst.join("a 2.txt");
        assert_eq!(result[2].from, sources[2]);
        assert_eq!(result[2].to.as_deref(), actual.to_str());
        assert!(result[2].error.is_none());
        assert_eq!(actual.metadata().unwrap().ino(), ino);
        assert_eq!(fs::read_to_string(&old).unwrap(), "existing");
        assert_eq!(fs::read_to_string(&actual).unwrap(), "new");
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn copy_and_move_preserve_links_and_skip_dangling_destinations() {
        use std::os::unix::fs::symlink;
        let root = tmp_dir("links");
        let src = root.join("src");
        fs::create_dir(&src).unwrap();
        symlink(".", src.join("self")).unwrap();
        symlink("../missing", src.join("broken")).unwrap();
        symlink("src", root.join("alias")).unwrap();
        assert!(copy_unique(&src, &root.join("alias/sub"), false).is_err());

        let occupied = root.join("occupied");
        symlink("missing", &occupied).unwrap();
        let copy = copy_unique(&src, &occupied, false).unwrap();
        assert_eq!(copy, root.join("occupied 2"));
        assert_eq!(fs::read_link(&occupied).unwrap(), Path::new("missing"));
        assert_eq!(fs::read_link(copy.join("self")).unwrap(), Path::new("."));
        assert_eq!(fs::read_link(copy.join("broken")).unwrap(), Path::new("../missing"));

        // 不依赖外置磁盘，直接覆盖 EXDEV 时执行的复制删除分支。
        let moved = copy_unique(&src, &root.join("other"), true).unwrap();
        assert!(!src.exists());
        assert_eq!(fs::read_link(moved.join("self")).unwrap(), Path::new("."));
        assert_eq!(fs::read_link(moved.join("broken")).unwrap(), Path::new("../missing"));
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn delete_rechecks_files_and_directories_after_batch_verification() {
        let root = tmp_dir("recheck");
        let file = root.join("file");
        let dir = root.join("dir");
        fs::write(&file, "old").unwrap();
        fs::create_dir(&dir).unwrap();
        let old_file = file.symlink_metadata().unwrap();
        let old_dir = dir.symlink_metadata().unwrap();
        verify_copied(&file, &old_file, true).unwrap();
        verify_copied(&dir, &old_dir, true).unwrap();

        // 精确模拟预检后发生同长度改写、同名目录被替换，不依赖线程调度。
        fs::write(&file, "new").unwrap();
        fs::File::open(&file).unwrap().set_modified(std::time::UNIX_EPOCH).unwrap();
        fs::rename(&dir, root.join("original")).unwrap();
        fs::create_dir(&dir).unwrap();
        assert!(remove_copied_entry(&file, &old_file).is_err());
        assert!(remove_copied_entry(&dir, &old_dir).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "new");
        assert!(dir.is_dir());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn failed_publish_or_stale_copy_never_removes_source() {
        let root = tmp_dir("changed");
        let src = root.join("src");
        fs::create_dir(&src).unwrap();
        let original = src.join("file");
        fs::write(&original, "before").unwrap();
        let mut sources = Some(Vec::new());
        copy_recursive(&src, &root.join("dst"), &mut sources).unwrap();
        fs::write(&original, "after edit").unwrap();
        assert!(remove_copied(sources.as_deref().unwrap()).is_err());
        assert_eq!(fs::read_to_string(&original).unwrap(), "after edit");

        // 超长文件名只在最终发布时失败，不能误删源或残留中间文件。
        assert!(copy_unique(&src, &root.join("x".repeat(4096)), true).is_err());
        assert!(original.exists());
        assert_eq!(fs::read_dir(&root).unwrap().count(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn pseudo_finder_noderef_path_filtered() {
        let (_, paths) = clipboard_paths_inner();
        // 仅验证过滤器逻辑本身（剪贴板内容依环境而定）：伪路径永不出现
        assert!(paths.iter().all(|p| !p.starts_with("/.file/id=")));
    }
}
