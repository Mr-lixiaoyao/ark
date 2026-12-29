use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Serialize;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum UploadStart {
    Started,
    Cancelled,
    DirectoryDenied,
    PermissionDenied,
    Unreadable,
}

fn read_error(error: io::Error) -> UploadStart {
    if error.kind() == io::ErrorKind::PermissionDenied {
        UploadStart::PermissionDenied
    } else {
        UploadStart::Unreadable
    }
}

pub enum Contents {
    File(tokio::fs::File),
    Folder { root: PathBuf, entries: Vec<Entry> },
}

pub struct Entry {
    pub relative: String,
    pub directory: bool,
}

pub struct UploadSource {
    pub contents: Contents,
    pub len: u64,
    #[cfg(target_os = "macos")]
    _access: Option<macos::Access>,
}

impl UploadSource {
    // 先打开本地文件再连 SFTP，避免本地拒读时误操作远端临时文件。
    pub fn open(
        path: &Path,
        drag_window: Option<&str>,
        cancel: &AtomicBool,
    ) -> Result<Self, UploadStart> {
        #[cfg(target_os = "macos")]
        let access = drag_window.and_then(|label| macos::take(label, path));
        #[cfg(not(target_os = "macos"))]
        let _ = drag_window;
        let meta = std::fs::symlink_metadata(path).map_err(read_error)?;
        let (contents, len) = if meta.is_dir() {
            folder(path, cancel).map_err(|e| match e {
                UploadStart::PermissionDenied => UploadStart::DirectoryDenied,
                other => other,
            })?
        } else if meta.is_file() {
            use std::os::unix::fs::OpenOptionsExt;
            let file = std::fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(path)
                .map_err(read_error)?;
            let opened = file.metadata().map_err(read_error)?;
            if !opened.is_file() {
                return Err(UploadStart::Unreadable);
            }
            (
                Contents::File(tokio::fs::File::from_std(file)),
                opened.len(),
            )
        } else {
            // FIFO 会阻塞读端，符号链接可能把用户未选择的目录带出去。
            return Err(UploadStart::Unreadable);
        };
        Ok(Self {
            contents,
            len,
            #[cfg(target_os = "macos")]
            _access: access,
        })
    }
}

fn folder(path: &Path, cancel: &AtomicBool) -> Result<(Contents, u64), UploadStart> {
    let root = path.canonicalize().map_err(read_error)?;
    let mut pending = vec![root.clone()];
    let mut entries = Vec::new();
    let mut len = 0u64;
    while let Some(dir) = pending.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err(UploadStart::Cancelled);
        }
        for entry in std::fs::read_dir(dir).map_err(read_error)? {
            if cancel.load(Ordering::Relaxed) {
                return Err(UploadStart::Cancelled);
            }
            let entry = entry.map_err(read_error)?;
            let meta = entry.metadata().map_err(read_error)?;
            if !meta.is_dir() && !meta.is_file() {
                continue;
            }
            let path = entry.path();
            let relative = path
                .strip_prefix(&root)
                .ok()
                .and_then(Path::to_str)
                .ok_or(UploadStart::Unreadable)?
                .to_owned();
            if meta.is_dir() {
                pending.push(path);
            } else {
                len = len.saturating_add(meta.len());
            }
            entries.push(Entry {
                relative,
                directory: meta.is_dir(),
            });
        }
    }
    Ok((Contents::Folder { root, entries }, len))
}

#[cfg(target_os = "macos")]
pub use macos::{capture, clear};

#[cfg(target_os = "macos")]
mod macos {
    use std::collections::HashMap;
    use std::path::{Path, PathBuf};
    use std::sync::{LazyLock, Mutex};

    use objc2::rc::{autoreleasepool, Retained};
    use objc2::ClassType;
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardNameDrag, NSPasteboardURLReadingFileURLsOnlyKey,
    };
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSURL};

    pub struct Access(Retained<NSURL>);

    impl Drop for Access {
        fn drop(&mut self) {
            // 仅在 start 成功时构造，失败、取消和正常结束都要配对释放。
            unsafe { self.0.stopAccessingSecurityScopedResource() };
        }
    }

    type FileUrls = HashMap<PathBuf, Retained<NSURL>>;
    #[derive(Default)]
    struct Drag {
        pending: FileUrls,
        active: HashMap<PathBuf, Access>,
    }
    static DRAGS: LazyLock<Mutex<HashMap<String, Drag>>> = LazyLock::new(Default::default);

    // wry 只给前端传路径。等 SFTP IPC 回来再读拖放板，源应用可能已经清空它。
    fn file_urls(board: &NSPasteboard) -> FileUrls {
        let classes = NSArray::from_slice(&[NSURL::class()]);
        let files_only = NSNumber::new_bool(true);
        // NSURL 实现 NSPasteboardReading，文件过滤选项要求 NSNumber 布尔值。
        let urls = unsafe {
            let options = NSDictionary::from_slices(
                &[NSPasteboardURLReadingFileURLsOnlyKey],
                &[files_only.as_ref()],
            );
            board.readObjectsForClasses_options(&classes, Some(&options))
        };
        urls.into_iter()
            .flatten()
            .filter_map(|obj| obj.downcast::<NSURL>().ok())
            .filter_map(|url| Some((url.to_file_path()?, url)))
            .collect()
    }

    pub fn capture(label: &str, event: &tauri::DragDropEvent) {
        use tauri::DragDropEvent::*;
        if matches!(event, Over { .. }) {
            return;
        }
        if matches!(event, Leave) {
            if let Ok(mut drags) = DRAGS.lock() {
                if let Some(drag) = drags.get_mut(label) {
                    drag.pending.clear();
                }
            }
            return;
        }
        let current = autoreleasepool(|_| {
            let board = NSPasteboard::pasteboardWithName(unsafe { NSPasteboardNameDrag });
            file_urls(&board)
        });
        let Ok(mut drags) = DRAGS.lock() else { return };
        let drag = drags.entry(label.to_owned()).or_default();
        match event {
            Enter { .. } => drag.pending = current,
            Drop { paths, .. } => {
                drag.pending.extend(current);
                drag.active.clear();
                // 悬停只保留 URL，松手后才对实际交付的路径取得授权。
                for path in paths {
                    if let Some(url) = drag.pending.remove(path) {
                        if unsafe { url.startAccessingSecurityScopedResource() } {
                            drag.active.insert(path.clone(), Access(url));
                        }
                    }
                }
                drag.pending.clear();
            }
            _ => {}
        }
    }

    pub fn clear(label: &str) {
        if let Ok(mut drags) = DRAGS.lock() {
            drags.remove(label);
        }
    }

    pub fn take(label: &str, path: &Path) -> Option<Access> {
        DRAGS.lock().ok()?.get_mut(label)?.active.remove(path)
    }

    #[test]
    fn only_the_dropped_url_with_the_requested_path_matches() {
        use objc2::runtime::ProtocolObject;
        use objc2_app_kit::NSPasteboardWriting;

        autoreleasepool(|_| {
            let board = NSPasteboard::pasteboardWithUniqueName();
            let path = Path::new("/tmp/微信 文件(2).zip");
            let url = NSURL::from_file_path(path).unwrap();
            let object: &ProtocolObject<dyn NSPasteboardWriting> = ProtocolObject::from_ref(&*url);
            assert!(board.writeObjects(&NSArray::from_slice(&[object])));
            assert!(file_urls(&board).contains_key(path));
            assert!(!file_urls(&board).contains_key(Path::new("/other/微信 文件(2).zip")));
            unsafe {
                let _: () = objc2::msg_send![&board, releaseGlobally];
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_errors_are_distinct_from_missing_files() {
        assert_eq!(
            read_error(io::Error::from_raw_os_error(libc::EPERM)),
            UploadStart::PermissionDenied
        );
        assert_eq!(
            read_error(io::Error::from_raw_os_error(libc::EACCES)),
            UploadStart::PermissionDenied
        );
        assert_eq!(
            read_error(io::ErrorKind::NotFound.into()),
            UploadStart::Unreadable
        );
        assert_eq!(
            serde_json::to_string(&UploadStart::PermissionDenied).unwrap(),
            r#""permissionDenied""#
        );
    }

    #[test]
    fn upload_opens_regular_files_and_honors_cancel() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(matches!(
            UploadSource::open(dir, None, &AtomicBool::new(true)),
            Err(UploadStart::Cancelled)
        ));
        let source =
            UploadSource::open(&dir.join("Cargo.toml"), None, &AtomicBool::new(false)).unwrap();
        assert!(source.len > 0);
    }
}
