//! 主题化 Dock 图标（macOS）：深色 →「折光帆」，浅色 →「浅色纸帆」。
//!
//! macOS 的 bundle 图标（icon.icns）不会随外观改变；运行期 Dock / ⌘Tab 显示的是
//! NSApplication.applicationIconImage。前端在 effectiveTheme 变化时调用本命令替换它
//! （主题设为「跟随系统」时自然随系统明暗切换）。
//! 只影响当前进程的显示，不写 bundle；退出后回到 bundle 默认的「折光帆」。

use tauri::AppHandle;

#[cfg(target_os = "macos")]
fn apply(theme: &str) -> bool {
    use std::ffi::c_void;
    use objc2::rc::autoreleasepool;
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::{MainThreadMarker, NSData};

    let bytes: &'static [u8] = if theme == "light" {
        include_bytes!("../icons/theme/light.png")
    } else {
        include_bytes!("../icons/theme/dark.png")
    };
    autoreleasepool(|_| {
        let Some(mtm) = MainThreadMarker::new() else { return false };
        let app = NSApplication::sharedApplication(mtm);
        let data = unsafe { NSData::dataWithBytes_length(bytes.as_ptr().cast::<c_void>(), bytes.len() as _) };
        let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else { return false };
        unsafe { app.setApplicationIconImage(Some(&image)) };
        true
    })
}

#[cfg(not(target_os = "macos"))]
fn apply(_theme: &str) -> bool {
    false
}

/// 由前端在 effectiveTheme 变化时调用：`light` → 浅色纸帆，其余 → 折光帆。
#[tauri::command]
pub async fn set_app_icon(
    app: AppHandle,
    logger: tauri::State<'_, crate::logger::LoggerState>,
    theme: String,
) -> Result<(), String> {
    let log_path = logger.path.clone();
    let log_lock = logger.lock.clone();
    let log_size = logger.size.clone();
    let log_theme = theme.clone();
    app.run_on_main_thread(move || {
        let ok = apply(&theme);
        crate::logger::write_line(
            &log_path,
            &log_lock,
            &log_size,
            "info",
            "icon",
            &format!("主题图标：{log_theme}（{}）", if ok { "ok" } else { "图片加载失败" }),
        );
    })
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    const LIGHT: &[u8] = include_bytes!("../icons/theme/light.png");
    const DARK: &[u8] = include_bytes!("../icons/theme/dark.png");

    fn png_size(bytes: &[u8]) -> (u32, u32) {
        let w = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
        let h = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
        (w, h)
    }

    #[test]
    fn theme_icons_are_512_pngs() {
        for bytes in [LIGHT, DARK] {
            assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
            assert_eq!(png_size(bytes), (512, 512));
        }
        assert_ne!(LIGHT, DARK, "浅色与深色必须是两张不同的图");
    }
}
