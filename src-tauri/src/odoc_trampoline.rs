//! 「打开方式」接力插件（macOS）：多份 Ark.app 副本注册在 LaunchServices 时
//! （/Applications 安装副本、target/release/bundle 构建产物、安装脚本备份），
//! LS 会把 odoc 打开事件投给它注册的那一份——若那份此刻并未运行，LS 就会
//! 把它拉起成第二个进程。官方 tauri-plugin-single-instance 在第二进程的
//! setup 里直接 exit(0)，odoc AppleEvent 根本没机会进入事件循环 → 文件永远
//! 打不开，用户只看到已有窗口被唤到前台（日志里既无「打开方式转发」也无
//! 「排队」记录）。
//!
//! 本插件必须注册在 single-instance **之前**：发现自己能连上主实例的套接字
//! （= 自己是多余的第二进程）时，先跑一个极简 NSApplication 事件循环，用
//! application:openURLs: 接住 LS 投来的文件路径，按 single-instance 的套接字
//! 协议（`cwd\0\0argv\0…`，argv[0] 为占位符被回调 skip(1)）发给主实例，然后
//! 才退出。主实例的 single-instance 回调收到路径后走 forward_opened 打开。
//!
//! 无 odoc 事件时（例如应用已在运行时又双击了一次 .app），didFinishLaunching
//! 后 0.8s 仍未收到即退出；另有 3s 硬上限兜底，第二进程绝不会挂死。

use std::io::{BufWriter, Write};
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Sel};
use objc2::{class, msg_send, sel};
use objc2_app_kit::NSApplication;
use objc2_foundation::MainThreadMarker;
use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{AppHandle, Runtime};

/// 接住的打开路径（delegate 回调写入，主流程读取）
static OPENED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// 与 tauri-plugin-single-instance（macos 实现）一致的套接字路径
fn socket_path<R: Runtime>(app: &AppHandle<R>) -> PathBuf {
    let id = app.config().identifier.replace(['.', '-'], "_");
    PathBuf::from(format!("/tmp/{id}_si.sock"))
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new("ark-odoc-trampoline")
        .setup(|app, _api| {
            let socket = socket_path(app);
            // 连接失败 = 自己是首个实例（或残留套接字文件），交给 single-instance 处理
            let Ok(mut stream) = UnixStream::connect(&socket) else {
                return Ok(());
            };
            let paths = catch_open_urls();
            // 消息格式与官方插件 notify_singleton 完全一致：
            // cwd + "\0\0" + argv（\0 连接）。argv[0] 为占位符，回调端 skip(1)。
            let cwd = std::env::current_dir()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned();
            let mut args: Vec<String> = vec!["ark-odoc".to_string()];
            args.extend(paths);
            let msg = format!("{cwd}\0\0{}", args.join("\0"));
            {
                let mut w = BufWriter::new(&mut stream);
                let _ = w.write_all(msg.as_bytes());
                let _ = w.flush();
            }
            drop(stream); // 关闭连接，主实例的 read_to_string 才会返回
            std::process::exit(0);
        })
        .build()
}

/// 跑极简 NSApp 循环接住 application:openURLs:
fn catch_open_urls() -> Vec<String> {
    let Some(mtm) = MainThreadMarker::new() else {
        return Vec::new();
    };
    let cls = trampoline_class();
    let obj: Retained<AnyObject> = unsafe { msg_send![cls, new] };
    autoreleasepool(|_pool| unsafe {
        let app = NSApplication::sharedApplication(mtm);
        let _: () = msg_send![&app, setDelegate: &*obj];
        // 硬上限：即使 didFinishLaunching 意外不来也绝不挂死
        let _: () = msg_send![
            class!(NSTimer),
            scheduledTimerWithTimeInterval: 3.0f64,
            target: &*obj,
            selector: sel!(stopNow),
            userInfo: std::ptr::null_mut::<AnyObject>(),
            repeats: false,
        ];
        let _: () = msg_send![&app, run];
    });
    OPENED.lock().map(|v| v.clone()).unwrap_or_default()
}

/// trampoline 类只声明一次；实例随进程退出一起回收（进程马上 exit）
fn trampoline_class() -> &'static AnyClass {
    static CLS: OnceLock<&'static AnyClass> = OnceLock::new();
    *CLS.get_or_init(|| {
        let mut b = ClassBuilder::new(c"ArkOdocTrampoline", class!(NSObject))
            .expect("声明 ArkOdocTrampoline 类失败");
        unsafe {
            b.add_method(
                sel!(stopNow),
                stop_now as unsafe extern "C" fn(*mut AnyObject, Sel),
            );
            b.add_method(
                sel!(applicationDidFinishLaunching:),
                did_finish_launching as unsafe extern "C" fn(*mut AnyObject, Sel, *mut AnyObject),
            );
            b.add_method(
                sel!(application:openURLs:),
                open_urls as unsafe extern "C" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject),
            );
        }
        b.register()
    })
}

/// 停止 NSApp 事件循环（catch_open_urls 的 run 返回）
unsafe extern "C" fn stop_now(_this: *mut AnyObject, _cmd: Sel) {
    if let Some(mtm) = MainThreadMarker::new() {
        let app = NSApplication::sharedApplication(mtm);
        unsafe {
            let _: () = msg_send![&app, stop: std::ptr::null::<AnyObject>()];
        }
    }
}

/// 启动完成：0.8s 内没等到 odoc 就收工（LS 带 odoc 启动时事件几乎立即到达）
unsafe extern "C" fn did_finish_launching(_this: *mut AnyObject, _cmd: Sel, _note: *mut AnyObject) {
    unsafe {
        let _: () = msg_send![
            class!(NSTimer),
            scheduledTimerWithTimeInterval: 0.8f64,
            target: _this,
            selector: sel!(stopNow),
            userInfo: std::ptr::null_mut::<AnyObject>(),
            repeats: false,
        ];
    }
}

/// LS 投递的打开事件：urls 为 NSArray<NSURL *>，记录文件路径后结束循环。
/// 用 performSelectorOnMainThread 延迟到当前事件派发完成后再 stop，
/// 避免在 AppKit 派发过程中终止 run loop
unsafe extern "C" fn open_urls(
    _this: *mut AnyObject,
    _cmd: Sel,
    _app: *mut AnyObject,
    urls: *mut AnyObject,
) {
    let urls = unsafe { urls.as_ref() }.expect("openURLs: urls 非空");
    let count: usize = unsafe { msg_send![urls, count] };
    let mut found: Vec<String> = Vec::new();
    for i in 0..count {
        let url: *mut AnyObject = unsafe { msg_send![urls, objectAtIndex: i] };
        let is_file: bool = unsafe { msg_send![url, isFileURL] };
        if !is_file {
            continue;
        }
        let path: *mut objc2_foundation::NSString = unsafe { msg_send![url, path] };
        if let Some(s) = unsafe { path.as_ref() } {
            let s = s.to_string();
            if !s.is_empty() {
                found.push(s);
            }
        }
    }
    if let Ok(mut v) = OPENED.lock() {
        *v = found;
    }
    unsafe {
        let _: () = msg_send![
            _this,
            performSelectorOnMainThread: sel!(stopNow),
            withObject: std::ptr::null_mut::<AnyObject>(),
            waitUntilDone: false,
        ];
    }
}
