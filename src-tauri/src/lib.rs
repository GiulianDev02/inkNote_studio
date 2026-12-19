use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{ipc::InvokeBody, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const OAUTH_POPUP_LABEL_PREFIX: &str = "oauth-popup-";

#[derive(Default)]
struct DesktopBridgeState {
    approved_save_paths: Mutex<HashSet<String>>,
    oauth_slots: Arc<(Mutex<HashMap<String, OAuthSlot>>, Condvar)>,
    oauth_popup_states: Mutex<HashMap<String, String>>,
    last_main_fullscreen: Mutex<Option<bool>>,
}

#[derive(Default)]
struct OAuthSlot {
    result: Option<DesktopOAuthPayload>,
    cancelled: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct DesktopOAuthPayload {
    #[serde(default)]
    state: String,
    #[serde(default)]
    mode: String,
    #[serde(default)]
    id_token: String,
    #[serde(default)]
    access_token: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    cancelled: bool,
    #[serde(default)]
    error: String,
    #[serde(default)]
    error_message: String,
}

fn is_valid_oauth_state(s: &str) -> bool {
    let len = s.len();
    (16..=128).contains(&len)
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn percent_decode(input: &str, plus_as_space: bool) -> Result<String, String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' if plus_as_space => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                let hex = std::str::from_utf8(&bytes[i + 1..i + 3])
                    .map_err(|_| "Sequenza percent non valida".to_string())?;
                let val = u8::from_str_radix(hex, 16)
                    .map_err(|_| "Esadecimale non valido".to_string())?;
                out.push(val);
                i += 3;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).map_err(|_| "Stringa UTF-8 non valida".to_string())
}

fn parse_form_payload(body: &str) -> DesktopOAuthPayload {
    let mut payload = DesktopOAuthPayload::default();
    for pair in body.split('&') {
        if let Some((raw_k, raw_v)) = pair.split_once('=') {
            let k = percent_decode(raw_k, true).unwrap_or_default();
            let v = percent_decode(raw_v, true).unwrap_or_default();
            match k.as_str() {
                "state" => payload.state = v,
                "mode" => payload.mode = v,
                "idToken" => payload.id_token = v,
                "accessToken" => payload.access_token = v,
                "email" => payload.email = v,
                "cancelled" => payload.cancelled = v == "true" || v == "1",
                "error" => payload.error = v,
                "errorMessage" => payload.error_message = v,
                _ => {}
            }
        }
    }
    payload
}

fn is_allowed_cors_origin(origin: &str) -> bool {
    origin.starts_with("https://")
        || origin.starts_with("http://localhost:")
        || origin == "http://localhost"
        || origin.starts_with("http://127.0.0.1:")
        || origin == "http://127.0.0.1"
}

fn write_http_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    cors_origin: Option<&str>,
    body: &[u8],
) {
    let mut headers = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n",
        body.len()
    );
    if let Some(origin) = cors_origin {
        headers.push_str(&format!(
            "Access-Control-Allow-Origin: {origin}\r\nAccess-Control-Allow-Methods: POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nVary: Origin\r\n"
        ));
    }
    headers.push_str("\r\n");
    let _ = stream.write_all(headers.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn handle_oauth_connection(
    mut stream: TcpStream,
    expected_state: &str,
    slots: &Arc<(Mutex<HashMap<String, OAuthSlot>>, Condvar)>,
) -> bool {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    let mut header_end = None;

    while buf.len() < 65536 {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    break;
                }
            }
            Err(_) => return false,
        }
    }

    let Some(h_end) = header_end else {
        write_http_response(
            &mut stream,
            "400 Bad Request",
            "text/plain",
            None,
            b"Bad Request",
        );
        return false;
    };

    let header_str = String::from_utf8_lossy(&buf[..h_end]);
    let mut lines = header_str.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    let mut content_length: usize = 0;
    let mut content_type = String::new();
    let mut origin = String::new();

    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim();
            match key.as_str() {
                "content-length" => content_length = val.parse::<usize>().unwrap_or(0),
                "content-type" => content_type = val.to_ascii_lowercase(),
                "origin" => origin = val.to_string(),
                _ => {}
            }
        }
    }

    let cors_origin = if is_allowed_cors_origin(&origin) {
        Some(origin.as_str())
    } else {
        None
    };

    if method == "OPTIONS" && path.starts_with("/callback") {
        write_http_response(&mut stream, "204 No Content", "text/plain", cors_origin, b"");
        return false;
    }

    if method != "POST" || !path.starts_with("/callback") {
        write_http_response(
            &mut stream,
            "404 Not Found",
            "text/plain",
            cors_origin,
            b"Not Found",
        );
        return false;
    }

    if content_length > 65536 {
        write_http_response(
            &mut stream,
            "413 Payload Too Large",
            "text/plain",
            cors_origin,
            b"Too Large",
        );
        return false;
    }

    let mut body = buf[h_end..].to_vec();
    while body.len() < content_length {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => body.extend_from_slice(&chunk[..n]),
            Err(_) => break,
        }
    }
    body.truncate(content_length);

    let is_json = content_type.contains("application/json");
    let payload_res: Result<DesktopOAuthPayload, String> = if is_json {
        serde_json::from_slice(&body).map_err(|e| e.to_string())
    } else {
        Ok(parse_form_payload(&String::from_utf8_lossy(&body)))
    };

    let Ok(payload) = payload_res else {
        write_http_response(
            &mut stream,
            "400 Bad Request",
            "text/plain",
            cors_origin,
            b"Invalid payload",
        );
        return false;
    };

    if payload.state != expected_state {
        write_http_response(
            &mut stream,
            "403 Forbidden",
            "text/plain",
            cors_origin,
            b"Invalid state",
        );
        return false;
    }

    {
        let (lock, cvar) = &**slots;
        let mut map = lock.lock().unwrap();
        let entry = map.entry(expected_state.to_string()).or_default();
        entry.result = Some(payload);
        cvar.notify_all();
    }

    if is_json {
        write_http_response(
            &mut stream,
            "200 OK",
            "application/json",
            cors_origin,
            br#"{"ok":true}"#,
        );
    } else {
        let html = br#"<!doctype html><html lang="it"><head><meta charset="utf-8"><title>InkNote Studio</title></head><body style="font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;background:#f8fafc;color:#0f172a"><div style="background:#fff;padding:24px 28px;border-radius:16px;box-shadow:0 10px 30px rgba(0,0,0,.08);text-align:center"><h2 style="margin:0 0 8px">Accesso completato!</h2><p style="margin:0;color:#475569">Puoi chiudere questa scheda e tornare a InkNote Studio.</p></div><script>setTimeout(function(){try{window.close()}catch(e){}},400);</script></body></html>"#;
        write_http_response(
            &mut stream,
            "200 OK",
            "text/html; charset=utf-8",
            cors_origin,
            html,
        );
    }

    true
}

#[tauri::command]
async fn desktop_pick_save_path(
    app: tauri::AppHandle,
    bridge: State<'_, DesktopBridgeState>,
    default_path: String,
    filter_name: String,
    extensions: Vec<String>,
) -> Result<Option<String>, String> {
    let mut dialog = app.dialog().file().set_file_name(&default_path);
    let ext_refs: Vec<&str> = extensions.iter().map(|s| s.as_str()).collect();
    if !ext_refs.is_empty() {
        dialog = dialog.add_filter(&filter_name, &ext_refs);
    }

    let picked = tauri::async_runtime::spawn_blocking(move || dialog.blocking_save_file())
        .await
        .map_err(|e| e.to_string())?;

    let Some(file_path) = picked else {
        return Ok(None);
    };

    let path = file_path.into_path().map_err(|e| e.to_string())?;
    let path_str = path.to_string_lossy().into_owned();
    bridge
        .approved_save_paths
        .lock()
        .unwrap()
        .insert(path_str.clone());
    Ok(Some(path_str))
}

#[tauri::command]
fn desktop_write_file(
    request: tauri::ipc::Request<'_>,
    bridge: State<'_, DesktopBridgeState>,
) -> Result<(), String> {
    let raw_path = request
        .headers()
        .get("x-file-path")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| "Header x-file-path mancante".to_string())?;

    let decoded_path = percent_decode(raw_path, false)?;
    let approved = bridge
        .approved_save_paths
        .lock()
        .unwrap()
        .remove(&decoded_path);
    if !approved {
        return Err("Percorso di destinazione non autorizzato".to_string());
    }

    match request.body() {
        InvokeBody::Raw(bytes) => std::fs::write(&decoded_path, bytes).map_err(|e| e.to_string()),
        InvokeBody::Json(_) => Err("Payload binario richiesto".to_string()),
    }
}

#[tauri::command]
fn desktop_open_external_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let valid = url.starts_with("https://")
        || url.starts_with("http://localhost:")
        || url.starts_with("http://127.0.0.1:");
    if !valid {
        return Err("URL esterno non consentito".to_string());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

fn format_native_fullscreen_event_script(is_fullscreen: bool) -> String {
    format!(
        "if (typeof window.__INKNOTE_ON_NATIVE_FULLSCREEN__ === 'function') {{ window.__INKNOTE_ON_NATIVE_FULLSCREEN__({}); }}",
        if is_fullscreen { "true" } else { "false" }
    )
}

fn sync_main_window_fullscreen_state(window: &tauri::Window) {
    if window.label() != "main" {
        return;
    }
    let Ok(is_fs) = window.is_fullscreen() else {
        return;
    };
    let changed = {
        let bridge = window.state::<DesktopBridgeState>();
        let mut last = bridge.last_main_fullscreen.lock().unwrap();
        if *last == Some(is_fs) {
            false
        } else {
            *last = Some(is_fs);
            true
        }
    };
    if changed {
        if let Some(wv) = window.app_handle().get_webview_window("main") {
            let _ = wv.eval(format_native_fullscreen_event_script(is_fs));
        }
    }
}

#[tauri::command]
fn desktop_get_window_fullscreen(
    app: tauri::AppHandle,
    bridge: State<'_, DesktopBridgeState>,
) -> Result<bool, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "Finestra principale non disponibile".to_string())?;
    let is_fs = win.is_fullscreen().map_err(|e| e.to_string())?;
    *bridge.last_main_fullscreen.lock().unwrap() = Some(is_fs);
    Ok(is_fs)
}

#[tauri::command]
fn desktop_set_window_fullscreen(
    app: tauri::AppHandle,
    bridge: State<'_, DesktopBridgeState>,
    fullscreen: bool,
) -> Result<bool, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "Finestra principale non disponibile".to_string())?;
    let current = win.is_fullscreen().unwrap_or(false);
    if current != fullscreen {
        win.set_fullscreen(fullscreen).map_err(|e| e.to_string())?;
    }
    let actual = win.is_fullscreen().unwrap_or(fullscreen);
    if actual == fullscreen {
        *bridge.last_main_fullscreen.lock().unwrap() = Some(actual);
    }
    // Su macOS la transizione dello Space nativo (toggleFullScreen) è asincrona:
    // restituire lo stato richiesto evita falsi rollback prima che termini l'animazione.
    Ok(if cfg!(target_os = "macos") {
        fullscreen
    } else {
        actual
    })
}

fn close_oauth_popup_windows(app: &tauri::AppHandle, bridge: &DesktopBridgeState) {
    let labels: Vec<String> = {
        let mut popups = bridge.oauth_popup_states.lock().unwrap();
        popups.drain().map(|(label, _)| label).collect()
    };
    for label in labels {
        if let Some(win) = app.get_webview_window(&label) {
            let _ = win.destroy();
        }
    }
    for (label, win) in app.webview_windows() {
        if label.starts_with(OAUTH_POPUP_LABEL_PREFIX) {
            let _ = win.destroy();
        }
    }
}

fn is_allowed_oauth_popup_url(url: &str) -> bool {
    url.starts_with("https://")
        || url.starts_with("http://localhost:")
        || url.starts_with("http://127.0.0.1:")
}

#[tauri::command]
fn desktop_oauth_start(
    app: tauri::AppHandle,
    bridge: State<'_, DesktopBridgeState>,
    state: String,
) -> Result<u16, String> {
    if !is_valid_oauth_state(&state) {
        return Err("Parametro state non valido".to_string());
    }

    // Chiudi eventuali popup/slot residui da tentativi precedenti per evitare thread o socket appesi.
    close_oauth_popup_windows(&app, &bridge);
    {
        let (lock, cvar) = &*bridge.oauth_slots;
        let mut map = lock.lock().unwrap();
        for slot in map.values_mut() {
            if !slot.cancelled && slot.result.is_none() {
                slot.cancelled = true;
            }
        }
        map.insert(state.clone(), OAuthSlot::default());
        cvar.notify_all();
    }

    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;

    let slots = Arc::clone(&bridge.oauth_slots);
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(200);
        while Instant::now() < deadline {
            {
                let (lock, _) = &*slots;
                let map = lock.lock().unwrap();
                match map.get(&state) {
                    Some(slot) if !slot.cancelled && slot.result.is_none() => {}
                    _ => break,
                }
            }

            match listener.accept() {
                Ok((stream, _)) => {
                    if handle_oauth_connection(stream, &state, &slots) {
                        break;
                    }
                }
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(_) => break,
            }
        }
    });

    Ok(port)
}

#[tauri::command]
async fn desktop_oauth_open_popup(
    app: tauri::AppHandle,
    bridge: State<'_, DesktopBridgeState>,
    url: String,
    state: String,
) -> Result<(), String> {
    if !is_valid_oauth_state(&state) {
        return Err("Parametro state non valido".to_string());
    }
    if !is_allowed_oauth_popup_url(&url) {
        return Err("URL popup non consentito".to_string());
    }

    let parsed_url = url
        .parse()
        .map_err(|_| "URL popup non valido".to_string())?;

    close_oauth_popup_windows(&app, &bridge);

    let suffix_len = state.len().min(16);
    let label = format!("{OAUTH_POPUP_LABEL_PREFIX}{}", &state[..suffix_len]);
    bridge
        .oauth_popup_states
        .lock()
        .unwrap()
        .insert(label.clone(), state);

    let mut builder =
        WebviewWindowBuilder::new(&app, &label, WebviewUrl::External(parsed_url))
            .title("Accedi con Google — InkNote Studio")
            .inner_size(480.0, 680.0)
            .min_inner_size(380.0, 520.0)
            .center()
            .resizable(true)
            .focused(true)
            .initialization_script("window.__INKNOTE_OAUTH_POPUP__ = true;");

    #[cfg(target_os = "macos")]
    {
        builder = builder.user_agent(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15",
        );
    }

    if let Err(err) = builder.build() {
        bridge.oauth_popup_states.lock().unwrap().remove(&label);
        return Err(err.to_string());
    }

    Ok(())
}

#[tauri::command]
async fn desktop_oauth_wait(
    app: tauri::AppHandle,
    bridge: State<'_, DesktopBridgeState>,
    state: String,
    timeout_ms: Option<u64>,
) -> Result<DesktopOAuthPayload, String> {
    let slots = Arc::clone(&bridge.oauth_slots);
    let wait_duration =
        Duration::from_millis(timeout_ms.unwrap_or(180_000).clamp(15_000, 300_000));

    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let (lock, cvar) = &*slots;
        let deadline = Instant::now() + wait_duration;
        let mut map = lock.lock().unwrap();

        loop {
            if let Some(slot) = map.get_mut(&state) {
                if let Some(res) = slot.result.take() {
                    map.remove(&state);
                    return Ok(res);
                }
                if slot.cancelled {
                    map.remove(&state);
                    return Ok(DesktopOAuthPayload {
                        state,
                        cancelled: true,
                        ..Default::default()
                    });
                }
            } else {
                return Ok(DesktopOAuthPayload {
                    state,
                    cancelled: true,
                    ..Default::default()
                });
            }

            let now = Instant::now();
            if now >= deadline {
                map.remove(&state);
                return Ok(DesktopOAuthPayload {
                    state,
                    error: "auth/desktop-oauth-timeout".to_string(),
                    error_message: "Tempo scaduto per l'accesso Google".to_string(),
                    ..Default::default()
                });
            }

            let (next_map, _) = cvar.wait_timeout(map, deadline - now).unwrap();
            map = next_map;
        }
    })
    .await
    .map_err(|e| e.to_string())?;

    close_oauth_popup_windows(&app, &bridge);
    outcome
}

#[tauri::command]
fn desktop_oauth_cancel(
    app: tauri::AppHandle,
    bridge: State<'_, DesktopBridgeState>,
    state: String,
) -> Result<(), String> {
    {
        let (lock, cvar) = &*bridge.oauth_slots;
        let mut map = lock.lock().unwrap();
        if let Some(slot) = map.get_mut(&state) {
            slot.cancelled = true;
        }
        cvar.notify_all();
    }
    close_oauth_popup_windows(&app, &bridge);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(DesktopBridgeState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .on_window_event(|window, event| {
            let label = window.label();
            if label == "main" {
                if matches!(
                    event,
                    WindowEvent::Resized(_)
                        | WindowEvent::Moved(_)
                        | WindowEvent::ScaleFactorChanged { .. }
                        | WindowEvent::Focused(_)
                ) {
                    sync_main_window_fullscreen_state(window);
                }
                return;
            }
            if !label.starts_with(OAUTH_POPUP_LABEL_PREFIX) {
                return;
            }
            if matches!(event, WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed) {
                let bridge = window.state::<DesktopBridgeState>();
                let target_state = {
                    let mut popups = bridge.oauth_popup_states.lock().unwrap();
                    popups.remove(label)
                };
                if let Some(state_id) = target_state {
                    let (lock, cvar) = &*bridge.oauth_slots;
                    let mut map = lock.lock().unwrap();
                    if let Some(slot) = map.get_mut(&state_id) {
                        if !slot.cancelled && slot.result.is_none() {
                            slot.cancelled = true;
                            cvar.notify_all();
                        }
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            desktop_pick_save_path,
            desktop_write_file,
            desktop_open_external_url,
            desktop_get_window_fullscreen,
            desktop_set_window_fullscreen,
            desktop_oauth_start,
            desktop_oauth_open_popup,
            desktop_oauth_wait,
            desktop_oauth_cancel,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_oauth_state_strictly() {
        assert!(is_valid_oauth_state("abcDEF123456_789-0"));
        assert!(!is_valid_oauth_state("short"));
        assert!(!is_valid_oauth_state("invalid space 1234567890"));
    }

    #[test]
    fn decodes_percent_and_form_payloads() {
        assert_eq!(
            percent_decode("%2FUsers%2Ftest%2FAppunti%201.pdf", false).unwrap(),
            "/Users/test/Appunti 1.pdf"
        );
        let parsed = parse_form_payload(
            "state=abc_12345678901234&mode=contacts&idToken=id-1&accessToken=acc%2B2&email=u%40example.com&cancelled=false",
        );
        assert_eq!(parsed.state, "abc_12345678901234");
        assert_eq!(parsed.mode, "contacts");
        assert_eq!(parsed.id_token, "id-1");
        assert_eq!(parsed.access_token, "acc+2");
        assert_eq!(parsed.email, "u@example.com");
        assert!(!parsed.cancelled);
    }

    #[test]
    fn enforces_safe_cors_origins() {
        assert!(is_allowed_cors_origin("https://inknote-studio.web.app"));
        assert!(is_allowed_cors_origin("http://localhost:3000"));
        assert!(is_allowed_cors_origin("http://127.0.0.1:5173"));
        assert!(!is_allowed_cors_origin("http://evil.example.com"));
        assert!(!is_allowed_cors_origin("file://"));
    }

    #[test]
    fn formats_native_fullscreen_event_script_safely() {
        assert_eq!(
            format_native_fullscreen_event_script(true),
            "if (typeof window.__INKNOTE_ON_NATIVE_FULLSCREEN__ === 'function') { window.__INKNOTE_ON_NATIVE_FULLSCREEN__(true); }"
        );
        assert_eq!(
            format_native_fullscreen_event_script(false),
            "if (typeof window.__INKNOTE_ON_NATIVE_FULLSCREEN__ === 'function') { window.__INKNOTE_ON_NATIVE_FULLSCREEN__(false); }"
        );
    }
}
