//! macOS 应用菜单栏：标准「应用 / 文件 / 编辑 / 显示 / 窗口 / 帮助」菜单。
//!
//! 自定义项（设置 / 切换侧栏 / 切换终端面板 / 粘贴）通过 `menu://action` 事件转发给前端；
//! 其余预定义项（关于 / 退出 / 剪切复制 / 最小化等）由系统自动处理。

use tauri::menu::{AboutMetadata, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Runtime};

/// 自定义菜单项 id（lib.rs 的 on_menu_event 据此分发）
pub const MENU_SETTINGS: &str = "settings";
pub const MENU_TOGGLE_SIDEBAR: &str = "toggle-sidebar";
pub const MENU_TOGGLE_PANEL: &str = "toggle-panel";
pub const MENU_CLOSE_TAB: &str = "close-tab";
pub const MENU_CLOSE_WINDOW: &str = "close-window";
pub const MENU_NEW_WINDOW: &str = "new-window";
pub const MENU_PASTE: &str = "paste";
pub const MENU_SAVE: &str = "save";
pub const MENU_COMMAND_PALETTE: &str = "command-palette";
pub const MENU_VIEW_EXPLORER: &str = "view-explorer";
pub const MENU_VIEW_GIT: &str = "view-git";
pub const MENU_GLOBAL_SEARCH: &str = "global-search";
pub const MENU_SELECT_ALL: &str = "select-all";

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

    // ⌘W 留给"关闭标签页"（前端有标签时关标签，无标签时关窗口）；
    // "关闭窗口"保留 ⌘⇧W，功能不受影响
    let file_menu = SubmenuBuilder::new(app, "文件")
        .item(
            &MenuItemBuilder::with_id(MENU_NEW_WINDOW, "新建窗口")
                .accelerator("CmdOrCtrl+Shift+N")
                .build(app)?,
        )
        .separator()
        .item(
            &MenuItemBuilder::with_id(MENU_SAVE, "保存")
                .accelerator("CmdOrCtrl+S")
                .build(app)?,
        )
        .separator()
        .item(
            &MenuItemBuilder::with_id(MENU_CLOSE_TAB, "关闭标签页")
                .accelerator("CmdOrCtrl+W")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id(MENU_CLOSE_WINDOW, "关闭窗口")
                .accelerator("CmdOrCtrl+Shift+W")
                .build(app)?,
        )
        .build()?;

    // ⌘V 文本粘贴：macOS 上 WKWebView 依赖菜单 Paste 项（tauri #12458），
    // 但原生 paste: 会抢走按键、前端文件树收不到 ⌘V（树内 ⌘V 粘贴文件/文件夹）。
    // 折中：自定义「粘贴」项走 menu://action 路由到前端，由前端决定
    // 文本编辑区（含 Monaco / 终端）手动插入文本、非编辑区触发文件粘贴。
    let edit_menu = SubmenuBuilder::new(app, "编辑")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .item(
            &MenuItemBuilder::with_id(MENU_PASTE, "粘贴")
                .accelerator("CmdOrCtrl+V")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id(MENU_SELECT_ALL, "全选")
                .accelerator("CmdOrCtrl+A")
                .build(app)?,
        )
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "显示")
        .item(
            &MenuItemBuilder::with_id(MENU_COMMAND_PALETTE, "命令面板…")
                .accelerator("CmdOrCtrl+Shift+P")
                .build(app)?,
        )
        .separator()
        .item(
            &MenuItemBuilder::with_id(MENU_VIEW_EXPLORER, "资源管理器")
                .accelerator("CmdOrCtrl+Shift+E")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id(MENU_VIEW_GIT, "源代码管理")
                .accelerator("Ctrl+Shift+G")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id(MENU_GLOBAL_SEARCH, "在文件中查找")
                .accelerator("CmdOrCtrl+Shift+F")
                .build(app)?,
        )
        .separator()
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
