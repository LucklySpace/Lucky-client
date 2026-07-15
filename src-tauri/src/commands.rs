// use tauri::{Manager, ResourceId, Runtime, Webview};
// use tauri::image::JsImage;
// use tauri::tray::TrayIcon;
use crate::AppState;
use base64::{Engine as _, engine::general_purpose};
use enigo::Enigo;
use screenshots::Screen;
use serde::Serialize;
use tauri::AppHandle;
use tauri::Emitter;
use tauri::State;
use tauri::image::Image;
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_clipboard_manager::Error as ClipboardError;
use tauri_plugin_http::reqwest;

use std::{
    sync::Arc,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant},
};

// 参考：https://docs.rs/screenshots/latest/screenshots/struct.Screen.html

// macOS 屏幕录制权限相关 CoreGraphics API。
// 无权限时，系统截图 API 只能截到桌面壁纸与本应用自身窗口，其它应用的窗口
// 会被隐私机制过滤掉（表现为“截图没内容/只有壁纸”）。
#[cfg(target_os = "macos")]
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
}

/// 检查是否已获得屏幕录制权限（仅 macOS；其它平台恒为 true）。
#[tauri::command]
pub fn check_screen_capture_permission() -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        CGPreflightScreenCaptureAccess()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

/// 请求屏幕录制权限：首次调用会弹出系统授权引导对话框（仅 macOS）。
/// 授权后通常需要重启应用才能生效。返回调用后当前是否已有权限。
#[tauri::command]
pub fn request_screen_capture_permission() -> bool {
    #[cfg(target_os = "macos")]
    unsafe {
        CGRequestScreenCaptureAccess()
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

/// 将指定窗口层级提升到菜单栏与 Dock 之上（仅 macOS）。
///
/// 截图覆盖窗口需要铺满整个屏幕并盖住系统 UI，但普通窗口即使 `always_on_top`
/// 其层级（NSFloatingWindowLevel=3）也低于菜单栏(24)/Dock。这里把窗口层级提到
/// NSScreenSaverWindowLevel(1000)，从而实现全屏覆盖，且无需进入原生全屏
/// （macOS 原生全屏会新建独立 Space，导致无法正确截图）。
#[tauri::command]
pub fn set_window_above_menubar(window: tauri::WebviewWindow) -> Result<(), String> {
    // cocoa 0.26 的 NSWindow API 已标记 deprecated（建议迁移 objc2），但功能稳定可用。
    #[cfg(target_os = "macos")]
    #[allow(deprecated)]
    {
        use cocoa::appkit::NSWindow;
        use cocoa::base::id;
        use cocoa::foundation::NSInteger;

        let ns_window = window.ns_window().map_err(|e| e.to_string())? as id;
        // NSScreenSaverWindowLevel = 1000
        let level: NSInteger = 1000;
        unsafe {
            ns_window.setLevel_(level);
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window;
    }
    Ok(())
}

#[tauri::command]
pub fn clipboard_image(app: AppHandle, url: String) -> Result<(), ClipboardError> {
    // 直接用 ? 把 Image::from_path 和 write_image 的错误都向上传递
    let img = Image::from_path(url)?;
    app.clipboard().write_image(&img)?;
    Ok(())
}

#[tauri::command]
pub async fn url_to_rgba(url: String) -> Result<(u32, u32, Vec<u8>), String> {
    // 1. 下载图片二进制
    let resp = reqwest::get(&url)
        .await
        .map_err(|e| format!("request error: {}", e))?;
    let buf = resp
        .bytes()
        .await
        .map_err(|e| format!("bytes error: {}", e))?;

    // 2. 用 image crate 解析
    let dyn_img = image::load_from_memory(&buf)
        .map_err(|e| format!("decode error: {}", e))?
        .to_rgba8();

    let (width, height) = dyn_img.dimensions();
    let rgba = dyn_img.into_vec(); // Vec<u8>，每 4 个一组

    Ok((width, height, rgba))
}

/// media_download 的返回：本地路径 + 字节数 + MIME（供前端写入缓存索引）。
#[derive(Serialize)]
pub struct MediaMeta {
    pub path: String,
    pub size: u64,
    pub mime: Option<String>,
}

/**
 * 下载远程媒体到指定的目标路径（目标路径由前端缓存引擎计算：分用户 + 分类 + 分片 + hash）。
 *
 * 严谨性：
 * - 断点续传：下载写入持久 `*.part`，重启后按其大小发 `Range: bytes=N-` 从断点继续；
 *   服务端不支持 Range（返回 200）时自动从头覆写；416（区间不可满足）视为已完整直接落地。
 * - 原子落地：`*.part` 完成后 rename 到最终路径，杜绝崩溃留下半文件被误判为命中。
 * - 流式写入：边下边写，避免大文件（视频）整包驻留内存。
 * - 幂等：目标已存在则直接返回其元数据，不重复下载。
 * - 返回 size/mime，供前端 LRU 配额与展示使用。
 */
#[tauri::command]
pub async fn media_download(url: String, dest: String) -> Result<MediaMeta, String> {
    use futures_util::StreamExt;
    use reqwest::{Client, StatusCode, header};
    use std::fs;
    use std::path::PathBuf;
    use tokio::fs::OpenOptions;
    use tokio::io::AsyncWriteExt;

    let dest_path = PathBuf::from(&dest);

    // 目标已存在：返回既有元数据（命中，前端也会先查索引，这里是二次保险）
    if dest_path.exists() {
        let size = fs::metadata(&dest_path).map(|m| m.len()).unwrap_or(0);
        return Ok(MediaMeta { path: dest, size, mime: None });
    }

    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir error: {}", e))?;
    }

    // 断点续传：已下载字节数取自持久的 .part 文件
    let part_path = PathBuf::from(format!("{}.part", dest));
    let mut downloaded: u64 = fs::metadata(&part_path).map(|m| m.len()).unwrap_or(0);

    let mut req = Client::new().get(&url);
    if downloaded > 0 {
        req = req.header(header::RANGE, format!("bytes={}-", downloaded));
    }
    let resp = req.send().await.map_err(|e| format!("request error: {}", e))?;
    let status = resp.status();

    // 416：区间不可满足（.part 往往已是完整文件）——直接落地
    if status == StatusCode::RANGE_NOT_SATISFIABLE && downloaded > 0 {
        fs::rename(&part_path, &dest_path).map_err(|e| format!("rename error: {}", e))?;
        return Ok(MediaMeta { path: dest, size: downloaded, mime: None });
    }
    if !status.is_success() {
        return Err(format!("http status: {}", status));
    }

    let mime = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or(s).trim().to_string());

    // 206 且本地有进度才追加；否则（服务端返回 200 忽略 Range）从头覆写
    let append = status == StatusCode::PARTIAL_CONTENT && downloaded > 0;
    if !append {
        downloaded = 0;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .append(append)
        .truncate(!append)
        .open(&part_path)
        .await
        .map_err(|e| format!("open part error: {}", e))?;

    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("stream error: {}", e))?;
        file.write_all(&bytes)
            .await
            .map_err(|e| format!("write error: {}", e))?;
        downloaded += bytes.len() as u64;
    }
    file.flush().await.map_err(|e| format!("flush error: {}", e))?;
    drop(file);

    // 原子落地
    fs::rename(&part_path, &dest_path).map_err(|e| format!("rename error: {}", e))?;

    Ok(MediaMeta { path: dest, size: downloaded, mime })
}

/**
 * 弹出系统桌面通知（原生，绕过 webview——后台/最小化时也能弹窗+响系统提示音）。
 * fire-and-forget：另起线程显示，避免阻塞 IPC/主线程。
 * target：会话目标 id（toId/groupId）。macOS 上点击通知→激活主窗口并 emit「notify-open-chat」跳转会话。
 */
#[tauri::command]
pub fn show_notification(app: tauri::AppHandle, title: String, body: String, target: Option<String>) {
    #[cfg(target_os = "macos")]
    {
        std::thread::spawn(move || {
            use mac_notification_sys::{set_application, Notification, NotificationResponse};
            // 归属到本应用（否则默认 Finder：通知显示为 Finder 发、点击也激活 Finder）。Once 保护，重复调用安全。
            let _ = set_application("com.xy.im");
            let resp = Notification::new()
                .title(&title)
                .message(&body)
                .sound("Ping") // 系统提示音（/System/Library/Sounds/Ping.aiff）
                .wait_for_click(true) // 等待 body 点击，返回 Click
                .send();
            if let Ok(NotificationResponse::Click) = resp {
                use tauri::{Emitter, Manager};
                if let Some(win) = app.get_webview_window("main") {
                    let _ = win.unminimize();
                    let _ = win.show();
                    let _ = win.set_focus();
                }
                if let Some(t) = target {
                    let _ = app.emit("notify-open-chat", t);
                }
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (&app, &target);
        std::thread::spawn(move || {
            if let Err(e) = notify_rust::Notification::new()
                .summary(&title)
                .body(&body)
                .show()
            {
                log::warn!("系统通知显示失败: {}", e);
            }
        });
    }
}

/**
 * 获取鼠标位置
 */
#[tauri::command]
pub fn get_mouse_position() -> (i32, i32) {
    let location = Enigo::mouse_location();
    (location.0 as i32, location.1 as i32)
}

#[tauri::command]
pub fn control_mouse_poller(
    app: AppHandle,
    state: State<'_, AppState>,
    start: bool,
    interval_ms: Option<u64>,
    window_label: Option<String>,
    min_move: Option<i32>,    // 新增：最小移动阈值（像素）
    throttle_ms: Option<u64>, // 新增：节流时间（毫秒），合并短时间内的多次变化
) -> Result<String, String> {
    // 获取 mutex guard
    let mut guard = state
        .mouse_poller
        .lock()
        .map_err(|e| format!("lock error: {}", e))?;

    if start {
        if guard.is_some() {
            println!("[mouse_poller] already running");
            return Ok("already running".into());
        }

        // stop flag 控制线程退出
        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_flag_thread = stop_flag.clone();

        // 轮询间隔（默认 80ms）
        let ms = interval_ms.unwrap_or(80);
        let interval = Duration::from_millis(ms);

        // 最小移动阈值（默认 0）
        let min_move_val = min_move.unwrap_or(0).max(0);

        // 节流间隔（None 或 0 表示不做节流）
        let throttle_val = throttle_ms.unwrap_or(0);

        let app_for_thread = app.clone();
        let target_label = window_label.clone();

        let handle = thread::spawn(move || {
            println!(
                "[mouse_poller] thread started (interval {}ms, min_move {}, throttle {}ms)",
                ms, min_move_val, throttle_val
            );

            // last_sent: 上一次真正发送出去的坐标（用于比较阈值）
            let mut last_sent: Option<(i32, i32)> = None;
            // pending: 在节流窗口内，最新的待发送坐标（会覆盖）
            let mut pending: Option<(i32, i32)> = None;
            // 上次发送时间
            let mut last_emit_time = Instant::now() - Duration::from_secs(3600); // 设为很久以前，首次可发送

            // 循环，直到 stop_flag 被置位
            while !stop_flag_thread.load(Ordering::Relaxed) {
                // 获取当前鼠标位置
                let (x, y) = Enigo::mouse_location();
                let cur = (x as i32, y as i32);

                // 判断是否和 last_sent 有足够移动
                let moved_enough = match last_sent {
                    Some((sx, sy)) => {
                        let dx = (cur.0 - sx).abs();
                        let dy = (cur.1 - sy).abs();
                        // 使用 L1 距离作为判定：abs(dx)+abs(dy) >= min_move
                        (dx + dy) >= min_move_val
                    }
                    None => {
                        // 如果还没发送过任何点，认为第一次移动应当发送（除非 min_move > 0 且在 (0,0)）
                        true
                    }
                };

                let now = Instant::now();

                if moved_enough {
                    if throttle_val == 0 {
                        // 不做节流：立即发送
                        let payload = MousePos { x: cur.0, y: cur.1 };
                        let res = if let Some(ref label) = target_label {
                            app_for_thread.emit_to(label.clone(), "mouse:position", payload)
                        } else {
                            app_for_thread.emit("mouse:position", payload)
                        };
                        if res.is_err() {
                            eprintln!("[mouse_poller] emit error: {:?}", res.err());
                        } else {
                            // 更新 last_sent 及 last_emit_time
                            last_sent = Some(cur);
                            last_emit_time = now;
                        }
                        // 清空 pending（已发送）
                        pending = None;
                    } else {
                        // 做节流：保存为 pending（覆盖），并在超过 throttle 时发送
                        pending = Some(cur);

                        // 若距离上次发送已超过 throttle，则发送 pending（最新）
                        if now.duration_since(last_emit_time).as_millis() as u64 >= throttle_val {
                            if let Some(p) = pending.take() {
                                let payload = MousePos { x: p.0, y: p.1 };
                                let res = if let Some(ref label) = target_label {
                                    app_for_thread.emit_to(label.clone(), "mouse:position", payload)
                                } else {
                                    app_for_thread.emit("mouse:position", payload)
                                };
                                if res.is_err() {
                                    eprintln!("[mouse_poller] emit error: {:?}", res.err());
                                } else {
                                    last_sent = Some(p);
                                    last_emit_time = Instant::now();
                                }
                            }
                        }
                    }
                } else {
                    // 没有足够移动：如果存在 pending（由先前较小移动产生），并且已超过 throttle，也可发送 pending
                    if throttle_val > 0 {
                        if let Some(_p) = pending {
                            if now.duration_since(last_emit_time).as_millis() as u64 >= throttle_val
                            {
                                if let Some(p) = pending.take() {
                                    let payload = MousePos { x: p.0, y: p.1 };
                                    let res = if let Some(ref label) = target_label {
                                        app_for_thread.emit_to(
                                            label.clone(),
                                            "mouse:position",
                                            payload,
                                        )
                                    } else {
                                        app_for_thread.emit("mouse:position", payload)
                                    };
                                    if res.is_err() {
                                        eprintln!("[mouse_poller] emit error: {:?}", res.err());
                                    } else {
                                        last_sent = Some(p);
                                        last_emit_time = Instant::now();
                                    }
                                }
                            }
                        }
                    }
                }

                // 睡眠到下一次轮询
                thread::sleep(interval);
            }

            // 线程退出前：若有未发送的 pending，则发送一次（确保不丢最后一条）
            if let Some(p) = pending {
                let payload = MousePos { x: p.0, y: p.1 };
                let res = if let Some(ref label) = target_label {
                    app_for_thread.emit_to(label.clone(), "mouse:position", payload)
                } else {
                    app_for_thread.emit("mouse:position", payload)
                };
                if res.is_err() {
                    eprintln!("[mouse_poller] emit error on shutdown: {:?}", res.err());
                } else {
                    println!(
                        "[mouse_poller] emitted pending on shutdown: ({},{})",
                        p.0, p.1
                    );
                }
            }

            println!("[mouse_poller] thread exiting");
        });

        // 存储 stop_flag 与 handle
        *guard = Some((stop_flag, handle));
        Ok("started".into())
    } else {
        // 停止：取出存储的 (flag, handle)
        match guard.take() {
            Some((flag, handle)) => {
                // 标记停止
                flag.store(true, Ordering::Relaxed);

                // 异步 join（避免阻塞主线程）
                std::thread::spawn(move || match handle.join() {
                    Ok(_) => println!("[mouse_poller] thread joined successfully"),
                    Err(e) => eprintln!("[mouse_poller] thread join error: {:?}", e),
                });

                Ok("stopping".into())
            }
            None => {
                println!("[mouse_poller] not running");
                Ok("not running".into())
            }
        }
    }
}

/**
 * 使用jieba 分词器进行分词
 */
#[tauri::command]
pub fn segment_text(state: State<'_, AppState>, text: String, exact: bool) -> Vec<String> {
    // 读取锁（短时间持有）
    let jieba = state.jieba.read().expect("RwLock poisoned");
    jieba
        .cut(&text, exact)
        .into_iter()
        .map(|s| s.to_string())
        .collect()
}

/// 批量分词，接受一个包含 (id, 文本) 元组的向量，返回 (id, 分词结果) 元组的向量
#[tauri::command]
pub fn batch_segment_text(
    state: State<'_, AppState>,
    inputs: Vec<(String, String)>,
    exact: bool,
) -> Vec<(String, Vec<String>)> {
    let jieba = state.jieba.read().expect("RwLock poisoned");
    inputs
        .into_iter()
        .map(|(id, text)| {
            let words = jieba.cut(&text, exact);
            (id, words.into_iter().map(|s| s.to_string()).collect())
        })
        .collect()
}
/**
 * 获取屏幕信息（优化版）
 * 返回所有屏幕的详细信息，包括虚拟桌面的总尺寸
 */
#[tauri::command]
pub fn get_display_info() -> Result<MultiScreenInfo, String> {
    match Screen::all() {
        Ok(screens) => {
            let mut min_x = i32::MAX;
            let mut min_y = i32::MAX;
            let mut max_x = i32::MIN;
            let mut max_y = i32::MIN;

            let screen_infos: Vec<DisplayInfo> = screens
                .iter()
                .map(|screen| {
                    let d = screen.display_info;
                    // 计算虚拟桌面边界
                    min_x = min_x.min(d.x);
                    min_y = min_y.min(d.y);
                    max_x = max_x.max(d.x + d.width as i32);
                    max_y = max_y.max(d.y + d.height as i32);

                    DisplayInfo {
                        id: d.id,
                        x: d.x,
                        y: d.y,
                        width: d.width,
                        height: d.height,
                        rotation: d.rotation,
                        scale_factor: d.scale_factor,
                        frequency: d.frequency,
                        is_primary: d.is_primary,
                    }
                })
                .collect();

            Ok(MultiScreenInfo {
                screens: screen_infos,
                virtual_x: min_x,
                virtual_y: min_y,
                virtual_width: (max_x - min_x) as u32,
                virtual_height: (max_y - min_y) as u32,
            })
        }
        Err(e) => Err(e.to_string()),
    }
}

/// 单屏幕截图结果
#[derive(Serialize, Clone)]
pub struct ScreenCapture {
    pub id: u32,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f32,
    pub is_primary: bool,
    pub data: Vec<u8>, // PNG 字节数据
}

/// 多屏幕截图结果
#[derive(Serialize)]
pub struct MultiScreenCapture {
    pub screens: Vec<ScreenCapture>,
    pub virtual_x: i32,
    pub virtual_y: i32,
    pub virtual_width: u32,
    pub virtual_height: u32,
}

/**
 * 高性能多屏幕截图（返回PNG字节数组）
 * 并行捕获所有屏幕，避免base64编码开销
 */
#[tauri::command]
pub fn capture_all_screens() -> Result<MultiScreenCapture, String> {
    let screens = Screen::all().map_err(|e| e.to_string())?;

    if screens.is_empty() {
        return Err("No screens found".to_string());
    }

    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;

    for screen in &screens {
        let d = screen.display_info;
        min_x = min_x.min(d.x);
        min_y = min_y.min(d.y);
        max_x = max_x.max(d.x + d.width as i32);
        max_y = max_y.max(d.y + d.height as i32);
    }

    let num_screens = screens.len();
    let screen_infos: Vec<_> = screens.iter().map(|s| s.display_info).collect();
    let results: Vec<std::sync::Mutex<Option<ScreenCapture>>> = (0..num_screens)
        .map(|_| std::sync::Mutex::new(None))
        .collect();

    std::thread::scope(|s| {
        for (i, info) in screen_infos.iter().enumerate() {
            let slot = &results[i];
            s.spawn(move || {
                let screen = Screen::from_point(info.x, info.y).ok();
                let capture = screen
                    .and_then(|sc| sc.capture().ok())
                    .map(|image| ScreenCapture {
                        id: info.id,
                        x: info.x,
                        y: info.y,
                        width: info.width,
                        height: info.height,
                        scale_factor: info.scale_factor,
                        is_primary: info.is_primary,
                        data: image.buffer().to_vec(),
                    });
                *slot.lock().unwrap() = capture;
            });
        }
    });

    let captures: Vec<ScreenCapture> = results
        .into_iter()
        .filter_map(|m| m.into_inner().unwrap())
        .collect();

    if captures.is_empty() {
        return Err("Failed to capture any screen".to_string());
    }

    Ok(MultiScreenCapture {
        screens: captures,
        virtual_x: min_x,
        virtual_y: min_y,
        virtual_width: (max_x - min_x) as u32,
        virtual_height: (max_y - min_y) as u32,
    })
}

/**
 * 单屏幕截图（根据屏幕ID）
 * 返回 PNG 字节数组，避免 base64 开销
 */
#[tauri::command]
pub fn capture_screen_by_id(screen_id: u32) -> Result<ScreenCapture, String> {
    let screens = Screen::all().map_err(|e| e.to_string())?;

    let screen = screens
        .into_iter()
        .find(|s| s.display_info.id == screen_id)
        .ok_or_else(|| format!("Screen {} not found", screen_id))?;

    let d = screen.display_info;
    let image = screen.capture().map_err(|e| e.to_string())?;

    Ok(ScreenCapture {
        id: d.id,
        x: d.x,
        y: d.y,
        width: d.width,
        height: d.height,
        scale_factor: d.scale_factor,
        is_primary: d.is_primary,
        data: image.buffer().to_vec(),
    })
}

/**
 * 根据鼠标位置截取当前屏幕
 * 返回 PNG 字节数组
 */
#[tauri::command]
pub fn capture_screen_at_point(x: i32, y: i32) -> Result<ScreenCapture, String> {
    let screen = Screen::from_point(x, y).map_err(|e| e.to_string())?;
    let d = screen.display_info;
    let image = screen.capture().map_err(|e| e.to_string())?;

    Ok(ScreenCapture {
        id: d.id,
        x: d.x,
        y: d.y,
        width: d.width,
        height: d.height,
        scale_factor: d.scale_factor,
        is_primary: d.is_primary,
        data: image.buffer().to_vec(),
    })
}

/**
 * 截取指定区域（兼容旧API，但返回PNG字节）
 */
#[tauri::command]
pub fn capture_area(x: i32, y: i32, width: u32, height: u32) -> Result<Vec<u8>, String> {
    let screen = Screen::from_point(x, y).map_err(|e| e.to_string())?;
    let d = screen.display_info;

    // 计算相对于屏幕的坐标
    let rel_x = (x - d.x).max(0) as u32;
    let rel_y = (y - d.y).max(0) as u32;

    // 限制区域不超出屏幕边界
    let cap_width = width.min(d.width.saturating_sub(rel_x));
    let cap_height = height.min(d.height.saturating_sub(rel_y));

    let image = screen
        .capture_area(rel_x as i32, rel_y as i32, cap_width, cap_height)
        .map_err(|e| e.to_string())?;

    Ok(image.buffer().to_vec())
}

// === 保留旧API兼容性（标记为deprecated） ===

/**
 * 截取所有屏幕（旧API，返回base64）
 * @deprecated 使用 capture_all_screens 获取更好性能
 */
#[tauri::command]
pub fn get_all_screens() -> Result<Vec<String>, String> {
    let screens = Screen::all().map_err(|e| e.to_string())?;
    let mut list = Vec::with_capacity(screens.len());
    for screen in screens {
        if let Ok(image) = screen.capture() {
            let base64_str = general_purpose::STANDARD_NO_PAD.encode(image.buffer());
            list.push(base64_str);
        }
    }
    Ok(list)
}

/**
 * 截屏（旧API，返回base64）
 * @deprecated 使用 capture_screen_at_point 获取更好性能
 */
#[tauri::command]
pub fn screenshot(x: &str, y: &str, width: &str, height: &str) -> Result<String, String> {
    let px = x.parse::<i32>().map_err(|e| e.to_string())?;
    let py = y.parse::<i32>().map_err(|e| e.to_string())?;
    let pw = width.parse::<u32>().map_err(|e| e.to_string())?;
    let ph = height.parse::<u32>().map_err(|e| e.to_string())?;

    let screen = Screen::from_point(px, py).map_err(|e| e.to_string())?;
    let image = screen
        .capture_area(0, 0, pw, ph)
        .map_err(|e| e.to_string())?;

    Ok(general_purpose::STANDARD_NO_PAD.encode(image.buffer()))
}

#[derive(Serialize, Clone, Copy)]
pub struct DisplayInfo {
    pub id: u32,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub rotation: f32,
    pub scale_factor: f32,
    pub frequency: f32,
    pub is_primary: bool,
}

/// 多屏幕信息（包含虚拟桌面尺寸）
#[derive(Serialize)]
pub struct MultiScreenInfo {
    pub screens: Vec<DisplayInfo>,
    pub virtual_x: i32,
    pub virtual_y: i32,
    pub virtual_width: u32,
    pub virtual_height: u32,
}

/// 鼠标坐标结构，公开以便序列化/使用
#[derive(Serialize, Debug, Clone, Copy)]
pub struct MousePos {
    pub x: i32,
    pub y: i32,
}

//#[tauri::command]
// pub fn flash_icon<R: Runtime>(
//     webview: Webview<R>,
//     rid: ResourceId,
//     icon: Option<JsImage>,
//     //time:u32,
// ) -> tauri::Result<()> {
//     let resources_table = webview.resources_table();
//     let tray = resources_table.get::<TrayIcon<R>>(rid)?;
//     let icon = match icon {
//         Some(i) => Some(i.into_img(&resources_table)?.as_ref(null).clone()),
//         None => None,
//     };
//     tray.set_icon(icon)
// }
