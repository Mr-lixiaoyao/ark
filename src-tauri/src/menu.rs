//! macOS 应用菜单栏：标准「应用 / 文件 / 编辑 / 显示 / 窗口 / 帮助」菜单。
//!
//! 自定义项（设置 / 切换侧栏 / 切换终端面板）通过 `menu://action` 事件转发给前端；
//! 其余预定义项（关于 / 退出 / 剪切复制粘贴 / 最小化等）由系统自动处理。

use tauri::menu::{AboutMetadata, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Runtime};

/// 自定义菜单项 id（lib.rs 的 on_menu_event 据此分发）
pub const MENU_SETTINGS: &str = "settings";
pub const MENU_TOGGLE_SIDEBAR: &str = "toggle-sidebar";
pub const MENU_TOGGLE_PANEL: &str = "toggle-panel";

/// 菜单动作事件名（payload 为上述 id 字符串）
pub const MENU_EVENT: &str = "menu://action";

pub fn build<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    let pkg = app.package_info();
    let product_name = app
        .config()
        .product_name
        .clone()
        .unwrap_or_else(|| "Ark".to_string());
    let about = AboutMetadata {
        name: Some(product_name.clone()),
        version: Some(pkg.version.to_string()),
        ..Default::default()
    };

    let app_menu = SubmenuBuilder::new(app, &product_name)
        .about(Some(about))
        .separator()
        .item(
            &MenuItemBuilder::with_id(MENU_SETTINGS, "设置…")
                .accelerator("CmdOrCtrl+,")
                .build(app)?,
        )
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let file_menu = SubmenuBuilder::new(app, "文件").close_window().build()?;

    let edit_menu = SubmenuBuilder::new(app, "编辑")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "显示")
        .item(
            &MenuItemBuilder::with_id(MENU_TOGGLE_SIDEBAR, "切换侧栏")
                .accelerator("CmdOrCtrl+B")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id(MENU_TOGGLE_PANEL, "切换终端面板")
                .accelerator("CmdOrCtrl+J")
                .build(app)?,
        )
        .separator()
        .fullscreen()
        .build()?;

    let window_menu = SubmenuBuilder::new(app, "窗口")
        .minimize()
        .maximize()
        .separator()
        .bring_all_to_front()
        .build()?;

    let help_menu = SubmenuBuilder::new(app, "帮助").build()?;

    MenuBuilder::new(app)
        .items(&[
            &app_menu,
            &file_menu,
            &edit_menu,
            &view_menu,
            &window_menu,
            &help_menu,
        ])
        .build()
}
