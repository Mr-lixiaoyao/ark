//! 主题化 Dock 图标（macOS）：深底白帆 / 浅底深帆。
//!
//! macOS 的 bundle 图标（ArkTwinSailLight.icns）不会随外观改变；运行期 Dock / ⌘Tab 显示的是
//! NSApplication.applicationIconImage。前端在 effectiveTheme 变化时调用本命令替换它
//! （主题设为「跟随系统」时自然随系统明暗切换）。
//! 只影响当前进程的显示，不写 bundle；退出后回到 bundle 默认的白底深帆。

use tauri::AppHandle;

/// theme = Some("light" | "dark") 时设对应主题图标；None（设置里关闭了开关）
/// 调 setApplicationIconImage(None) 回到 bundle 默认图标。
#[cfg(target_os = "macos")]
fn apply(theme: Option<&str>) -> bool {
    use std::ffi::c_void;
    use objc2::rc::autoreleasepool;
    use objc2::AnyThread;
    use objc2_app_kit::{NSApplication, NSImage};
    use objc2_foundation::{MainThreadMarker, NSData};

    let bytes: Option<&'static [u8]> = if theme == Some("light") {
        Some(include_bytes!("../icons/theme/light.png"))
    } else if theme == Some("dark") {
        Some(include_bytes!("../icons/theme/dark.png"))
    } else {
        None
    };
    autoreleasepool(|_| {
        let Some(mtm) = MainThreadMarker::new() else { return false };
        let app = NSApplication::sharedApplication(mtm);
        match bytes {
            Some(bytes) => {
                let data = unsafe { NSData::dataWithBytes_length(bytes.as_ptr().cast::<c_void>(), bytes.len() as _) };
                let Some(image) = NSImage::initWithData(NSImage::alloc(), &data) else { return false };
                unsafe { app.setApplicationIconImage(Some(&image)) };
            }
            None => unsafe { app.setApplicationIconImage(None) },
        }
        true
    })
}

#[cfg(not(target_os = "macos"))]
fn apply(_theme: Option<&str>) -> bool {
    false
}

/// 由前端在 effectiveTheme / 开关变化时调用：`light` → 浅底深帆，`dark` → 深底白帆，
/// null → 恢复默认图标（设置里的「Dock 图标跟随主题」关闭）。
#[tauri::command]
pub async fn set_app_icon(
    app: AppHandle,
    logger: tauri::State<'_, crate::logger::LoggerState>,
    theme: Option<String>,
) -> Result<(), String> {
    let log_path = logger.path.clone();
    let log_lock = logger.lock.clone();
    let log_size = logger.size.clone();
    let log_theme = theme.clone().unwrap_or_else(|| "default".to_string());
    app.run_on_main_thread(move || {
        let ok = apply(theme.as_deref());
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
    use ico::{IconDir, IconImage};
    use std::io::Cursor;

    const LIGHT: &[u8] = include_bytes!("../icons/theme/light.png");
    const DARK: &[u8] = include_bytes!("../icons/theme/dark.png");

    // 帆和底板的亮度顺序能识别深浅图反接，单查尺寸识别不出来。
    fn is_light(image: &IconImage) -> bool {
        let w = image.width() as usize;
        let red = |x: usize| image.rgba_data()[4 * (w / 2 * w + x)];
        red(w / 5) > red(w * 2 / 5)
    }

    // 只量非透明底板，PNG 宽高相同也可能在 Dock 或应用列表中显得明显偏大。
    fn check_frame(image: &IconImage, size: u32, inset: u32) {
        assert_eq!((image.width(), image.height()), (size, size));
        let mut bounds = [size, size, 0, 0];
        let (pixels, remainder) = image.rgba_data().as_chunks::<4>();
        assert!(remainder.is_empty());
        for (i, pixel) in pixels.iter().enumerate() {
            if pixel[3] < 128 {
                continue;
            }
            let (x, y) = (i as u32 % size, i as u32 / size);
            bounds[0] = bounds[0].min(x);
            bounds[1] = bounds[1].min(y);
            bounds[2] = bounds[2].max(x + 1);
            bounds[3] = bounds[3].max(y + 1);
        }
        assert_eq!(bounds, [inset, inset, size - inset, size - inset]);
    }

    #[test]
    fn mac_dock_and_bundle_have_the_same_insets() {
        for (bytes, light) in [(LIGHT, true), (DARK, false)] {
            let image = IconImage::read_png(bytes).unwrap();
            check_frame(&image, 512, 50);
            assert_eq!(is_light(&image), light);
        }
        assert_ne!(LIGHT, DARK, "浅色与深色必须是两张不同的图");
        let icns = include_bytes!("../icons/ArkTwinSailLight.icns");
        assert_eq!(&icns[..4], b"icns");
        let mut body = &icns[8..];
        let mut frames = Vec::new();
        while !body.is_empty() {
            let len = u32::from_be_bytes(body[4..8].try_into().unwrap()) as usize;
            assert!(len >= 8);
            if let Some((size, inset)) = match &body[..4] {
                b"ic08" => Some((256, 25)),
                b"ic09" => Some((512, 50)),
                b"ic10" => Some((1024, 100)),
                _ => None,
            } {
                let image = IconImage::read_png(&body[8..len]).unwrap();
                check_frame(&image, size, inset);
                assert!(is_light(&image));
                frames.push(size);
            }
            body = &body[len..];
        }
        frames.sort_unstable();
        assert_eq!(frames, [256, 512, 1024]);
    }

    #[test]
    fn windows_ico_covers_titlebar_taskbar_and_start_scales() {
        let dir = IconDir::read(Cursor::new(include_bytes!("../icons/icon.ico"))).unwrap();
        assert_eq!(dir.entries()[0].width(), 32);
        let mut sizes = Vec::new();
        for entry in dir.entries() {
            let size = entry.width();
            let image = entry.decode().unwrap();
            assert!(is_light(&image));
            // 1/16 留白在奇数半像素处允许抗锯齿向外取整。
            check_frame(&image, size, (size + 7) / 16);
            sizes.push(size);
        }
        sizes.sort_unstable();
        assert_eq!(sizes, [16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 128, 256]);
    }
}
