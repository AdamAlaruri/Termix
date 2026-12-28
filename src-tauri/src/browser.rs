//! Browser panes: native child webviews that the UI keeps positioned over a placeholder element.
use serde_json::{json, Value};
use std::time::Duration;
use tauri::webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, Url, Webview, WebviewUrl};

/// Web pages only: never the app's own origins or local files.
fn allowed(url: &Url) -> bool {
    url.as_str() == "about:blank" || (["http", "https"].contains(&url.scheme()) && !matches!(url.host_str(), Some("tauri.localhost" | "ipc.localhost")))
}

fn parse(text: &str) -> Result<Url, String> {
    Url::parse(text).ok().filter(allowed).ok_or_else(|| format!("cannot open {text}"))
}

fn place(view: &Webview, a: &Value) {
    let n = |k: &str| a[k].as_f64().unwrap_or(0.0);
    let _ = view.set_position(LogicalPosition::new(n("x"), n("y")));
    let _ = view.set_size(LogicalSize::new(n("width").max(1.0), n("height").max(1.0)));
}

fn open(handle: &AppHandle, label: &str, a: &Value) -> Result<(), String> {
    let window = handle.get_window("main").ok_or("no window")?;
    let (load, title, popup) = (handle.clone(), handle.clone(), handle.clone());
    let (l1, l2) = (label.to_string(), label.to_string());
    let builder = WebviewBuilder::new(label, WebviewUrl::External(parse(a["url"].as_str().unwrap_or("about:blank"))?))
        .on_navigation(allowed)
        .on_page_load(move |_, p| {
            let kind = if matches!(p.event(), PageLoadEvent::Started) { "start" } else { "stop" };
            let _ = load.emit("browser:event", json!([l1, kind, p.url().as_str()]));
        })
        .on_document_title_changed(move |_, text| { let _ = title.emit("browser:event", json!([l2, "title", text])); })
        .on_new_window(move |url, _| {
            if allowed(&url) { let _ = popup.emit("browser:open", json!([url.as_str()])); }
            NewWindowResponse::Deny
        });
    let n = |k: &str| a[k].as_f64().unwrap_or(0.0);
    window.add_child(builder, LogicalPosition::new(n("x"), n("y")), LogicalSize::new(n("width").max(1.0), n("height").max(1.0))).map_err(|e| e.to_string())?;
    Ok(())
}

/// Async on purpose: creating a webview from a synchronous command deadlocks on Windows.
#[tauri::command]
pub async fn browser(handle: AppHandle, webview: Webview, label: String, action: String, arg: Value) -> Result<Value, String> {
    if webview.label() != "main" { return Err("not allowed".into()); }
    if action == "closeAll" {
        for (name, view) in handle.webviews() { if name.starts_with("browser-") { let _ = view.close(); } }
        return Ok(Value::Null);
    }
    if !label.starts_with("browser-") { return Err("not a browser pane".into()); }
    if action == "open" { return open(&handle, &label, &arg).map(|_| Value::Null); }
    let Some(view) = handle.get_webview(&label) else { return Ok(Value::Null) };
    let done = |r: tauri::Result<()>| r.map(|_| Value::Null).map_err(|e| e.to_string());
    match action.as_str() {
        "show" => { place(&view, &arg); done(view.show()) }
        "hide" => done(view.hide()),
        "close" => done(view.close()),
        "focus" => done(view.set_focus()),
        "navigate" => done(view.navigate(parse(arg.as_str().unwrap_or_default())?)),
        "back" => done(view.eval("history.back()")),
        "forward" => done(view.eval("history.forward()")),
        "reload" => done(view.eval("location.reload()")),
        "stop" => done(view.eval("window.stop()")),
        "devtools" => { view.open_devtools(); Ok(Value::Null) }
        "eval" => {
            let (tx, rx) = tokio::sync::oneshot::channel();
            let tx = std::sync::Mutex::new(Some(tx));
            view.eval_with_callback(arg.as_str().unwrap_or_default(), move |r| { if let Some(tx) = tx.lock().unwrap().take() { let _ = tx.send(r); } }).map_err(|e| e.to_string())?;
            let text = tokio::time::timeout(Duration::from_secs(7), rx).await.map_err(|_| "the page did not answer")?.map_err(|e| e.to_string())?;
            Ok(serde_json::from_str(&text).unwrap_or(Value::Null))
        }
        _ => Err(format!("unknown browser action {action}")),
    }
}
