#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
//! Window, renderer channels, the CLI pipe and process metadata.
mod browser;
mod code;
mod db;
mod flow;
mod log;
mod map;
mod memory;
mod pty;
mod services;
mod store;
mod workflow;

use db::Db;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::ServerOptions;
use tokio::sync::{mpsc, oneshot};

pub type Emit = Arc<dyn Fn(&str, Vec<Value>) + Send + Sync>;

pub struct App {
    pub dir: PathBuf,
    pub db: Arc<Mutex<Db>>,
    pub ptys: Arc<pty::Manager>,
    pub workflows: Arc<workflow::Engine>,
    pub shells: Vec<pty::Shell>,
    pub token: String,
    pub pipe: String,
    pub kill_on_quit: AtomicBool,
    pub store: Arc<store::Store>,
    /// Agent running in each terminal, as last seen by the process watcher.
    pub agents: Mutex<HashMap<String, String>>,
    /// Maps Claude is working on, and a lock so map files have one writer at a time.
    pub mapping: Mutex<HashSet<String>>,
    pub map_files: Mutex<()>,
    /// Ordered background writer, so saving never runs on the window's thread.
    io: std::sync::mpsc::Sender<Save>,
    alive: Vec<String>,
    emit: Emit,
    flushed: AtomicBool,
    pending: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    prs: Mutex<HashMap<String, (Instant, Value)>>,
}

enum Save { Scrollback(Value, Value), Settings(Value), Barrier(std::sync::mpsc::Sender<()>) }

fn s(v: &Value) -> &str { v.as_str().unwrap_or_default() }

fn git_meta(app: &App, cwd: &str) -> Value {
    let Ok(out) = services::git(cwd, &["--no-optional-locks", "status", "--porcelain", "--branch", "--untracked-files=no"]) else { return json!({}) };
    let mut lines = out.lines();
    let head = lines.next().unwrap_or_default().trim_start_matches("## ").trim_start_matches("No commits yet on ");
    let branch = head.split("...").next().unwrap_or_default().trim();
    let branch = if branch.starts_with("HEAD (") { "detached" } else { branch };
    let mut meta = json!({"branch": branch, "dirty": lines.any(|l| !l.trim().is_empty())});
    if ["main", "master", "detached"].contains(&branch) { return meta; }
    let key = format!("{cwd}|{branch}");
    if let Some((at, pr)) = app.prs.lock().unwrap().get(&key) { if at.elapsed() < Duration::from_secs(120) { meta["pr"] = pr.clone(); return meta; } }
    let remote = services::git(cwd, &["remote", "get-url", "origin"]).unwrap_or_default();
    let repo = remote.trim().split_once("github.com").map(|(_, r)| r.trim_start_matches([':', '/']).trim_end_matches(".git").to_string());
    let pr = repo.and_then(|r| Command::new("gh").args(["pr", "view", branch, "--repo", &r, "--json", "number,state,url"]).creation_flags(pty::NO_WINDOW).output().ok())
        .and_then(|o| serde_json::from_slice::<Value>(&o.stdout).ok()).unwrap_or(Value::Null);
    app.prs.lock().unwrap().insert(key, (Instant::now(), pr.clone()));
    meta["pr"] = pr;
    meta
}

/// Listening ports by process. A listening socket has foreign address 0.0.0.0:0 or [::]:0.
fn ports() -> HashMap<u32, Vec<u16>> {
    let mut map: HashMap<u32, Vec<u16>> = HashMap::new();
    let Ok(o) = Command::new("netstat.exe").arg("-ano").creation_flags(pty::NO_WINDOW).output() else { return map };
    for line in String::from_utf8_lossy(&o.stdout).lines() {
        let f: Vec<&str> = line.split_whitespace().collect();
        if f.len() == 5 && f[0] == "TCP" && (f[2] == "0.0.0.0:0" || f[2] == "[::]:0") {
            if let (Some(port), Ok(pid)) = (f[1].rsplit(':').next().and_then(|p| p.parse().ok()), f[4].parse()) { map.entry(pid).or_default().push(port); }
        }
    }
    map
}

fn watch_processes(app: Arc<App>) {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let agents: Vec<(regex::Regex, &str)> = [
        (r"(?i)claude-code|\\claude(\.exe|\.cmd)?\b|@anthropic-ai", "Claude Code"),
        (r"(?i)\bcodex\b|@openai[\\/]codex", "Codex"),
        (r"(?i)opencode", "OpenCode"),
        (r"(?i)gemini-cli|\\gemini(\.cmd)?\b", "Gemini"),
        (r"(?i)\baider\b", "Aider"),
    ].into_iter().map(|(r, n)| (regex::Regex::new(r).unwrap(), n)).collect();
    std::thread::spawn(move || {
        let mut sys = System::new();
        let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as f64;
        loop {
            sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_cpu().with_memory().with_cmd(UpdateKind::OnlyIfNotSet));
            let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
            for (pid, p) in sys.processes() { if let Some(parent) = p.parent() { children.entry(parent.as_u32()).or_default().push(pid.as_u32()); } }
            let listening = ports();
            let mut out = serde_json::Map::new();
            for (surface, root) in app.ptys.pids() {
                let (mut list, mut found, mut agent, mut busy, mut cpu, mut mem) = (vec![], vec![], None, false, 0.0, 0u64);
                let (mut seen, mut queue) = (HashSet::new(), VecDeque::from([root]));
                while let Some(pid) = queue.pop_front() {
                    if !seen.insert(pid) { continue; }
                    queue.extend(children.get(&pid).into_iter().flatten());
                    found.extend(listening.get(&pid).into_iter().flatten().copied());
                    let Some(p) = sys.process(sysinfo::Pid::from_u32(pid)) else { continue };
                    let name = p.name().to_string_lossy().into_owned();
                    let cmd: String = p.cmd().iter().map(|a| a.to_string_lossy()).collect::<Vec<_>>().join(" ");
                    if pid != root {
                        busy |= !["conhost.exe", "openconsole.exe"].contains(&name.to_lowercase().as_str());
                        if agent.is_none() { let line = format!("\\{name} {cmd}"); agent = agents.iter().find(|a| a.0.is_match(&line)).map(|a| a.1); }
                    }
                    let used = p.cpu_usage() as f64 / cores;
                    cpu += used;
                    mem += p.memory();
                    list.push(json!({"pid": pid, "ppid": p.parent().map_or(0, |x| x.as_u32()), "name": name, "cmd": cmd.chars().take(300).collect::<String>(), "cpu": used, "mem": p.memory()}));
                }
                found.sort();
                found.dedup();
                found.truncate(6);
                out.insert(surface, json!({"agent": agent, "busy": busy, "ports": found, "procs": list, "cpu": cpu, "mem": mem}));
            }
            *app.agents.lock().unwrap() = out.iter().filter_map(|(k, v)| Some((k.clone(), v["agent"].as_str()?.to_string()))).collect();
            (app.emit)("meta", vec![Value::Object(out)]);
            std::thread::sleep(Duration::from_secs(3));
        }
    });
}

/// CLI pipe: one JSON request per line, answered by the renderer, which owns the state.
async fn serve_cli(app: Arc<App>) {
    let Ok(mut server) = ServerOptions::new().first_pipe_instance(true).create(&app.pipe) else { eprintln!("CLI pipe is taken"); return };
    while server.connect().await.is_ok() {
        let conn = server;
        server = match ServerOptions::new().create(&app.pipe) { Ok(s) => s, Err(_) => return };
        let app = app.clone();
        tokio::spawn(async move {
            let (read, mut write) = tokio::io::split(conn);
            let mut lines = BufReader::new(read).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.len() > 1_000_000 { break; }
                let reply = match serde_json::from_str::<Value>(&line) {
                    Err(_) => json!({"error": "invalid JSON"}),
                    Ok(q) if s(&q["token"]) != app.token => json!({"error": "bad token"}),
                    // Shared memory and messages are answered here; the window only hears that something changed.
                    Ok(q) if services::is_shared(&q["method"]) => match services::shared(&app, &s(&q["method"]), &q["params"]) {
                        Ok(v) => json!({"result": v}),
                        Err(e) => json!({"error": e}),
                    },
                    Ok(q) => {
                        let context = if q["method"] == "claude-hook" { services::hook_context(&app, &q["params"]) } else { None };
                        let id = services::random_hex(16);
                        let (tx, rx) = oneshot::channel();
                        app.pending.lock().unwrap().insert(id.clone(), tx);
                        // A permission request waits for a person, so it gets longer than an ordinary call.
                        let hook = q["method"] == "claude-hook" && q["params"]["event"]["hook_event_name"] == "PermissionRequest";
                        (app.emit)("api", vec![id.clone().into(), q["method"].clone(), if q["params"].is_null() { json!({}) } else { q["params"].clone() }]);
                        let r = tokio::time::timeout(Duration::from_secs(if hook { 600 } else { 8 }), rx).await;
                        app.pending.lock().unwrap().remove(&id);
                        let reply = r.ok().and_then(Result::ok).unwrap_or_else(|| json!({"error": "timeout"}));
                        match context { Some(context) if reply["result"].is_null() => json!({"result": context}), _ => reply }
                    }
                };
                if write.write_all(format!("{reply}\n").as_bytes()).await.is_err() { break; }
            }
        });
    }
}

/// One-way messages. Synchronous so keystrokes keep their order.
#[tauri::command]
fn send(handle: AppHandle, webview: tauri::Webview, app: tauri::State<'_, Arc<App>>, channel: String, args: Vec<Value>) {
    if webview.label() != "main" { return; }
    let arg = |i: usize| args.get(i).cloned().unwrap_or(Value::Null);
    let text = |i: usize| args.get(i).and_then(Value::as_str).unwrap_or_default();
    let num = |i: usize| args.get(i).and_then(Value::as_u64).unwrap_or(0).min(1000) as u16;
    let window = handle.get_window("main");
    match channel.as_str() {
        "pty:write" => app.ptys.write(text(0), text(1)),
        "pty:resize" => app.ptys.resize(text(0), num(1), num(2)),
        "pty:kill" => app.ptys.kill(text(0)),
        // Updates memory only; the saver thread writes it out.
        "session:save" => app.store.sync(&arg(0)),
        "scrollback:save" => { let _ = app.io.send(Save::Scrollback(arg(0), arg(1))); }
        "settings:save" => {
            let conf = arg(0);
            let _ = app.io.send(Save::Settings(conf.clone()));
            if let Some(w) = window { let _ = w.set_theme(match s(&conf["theme"]) { "dark" => Some(tauri::Theme::Dark), "light" => Some(tauri::Theme::Light), _ => None }); }
        }
        "clipboard:write" => { let _ = arboard::Clipboard::new().and_then(|mut c| c.set_text(text(0))); }
        "open:external" => { if text(0).starts_with("http://") || text(0).starts_with("https://") { let _ = open::that(text(0)); } }
        "open:folder" => { if std::path::Path::new(text(0)).is_dir() { let _ = open::that(text(0)); } }
        "notify" => if let Some(w) = window.filter(|w| !w.is_focused().unwrap_or(true)) {
            let _ = w.request_user_attention(Some(tauri::UserAttentionType::Informational));
            let n = arg(0);
            let _ = handle.notification().builder().title(s(&n["title"])).body(s(&n["body"])).show();
        },
        "api:reply" => { if let Some(tx) = app.pending.lock().unwrap().remove(text(0)) { let _ = tx.send(arg(1)); } }
        "flushed" => { app.flushed.store(true, Relaxed); if let Some(w) = window { let _ = w.close(); } }
        _ => eprintln!("blocked channel {channel}"),
    }
}

/// Requests that return a value.
#[tauri::command]
async fn call(handle: AppHandle, webview: tauri::Webview, app: tauri::State<'_, Arc<App>>, channel: String, args: Vec<Value>) -> Result<Value, String> {
    if webview.label() != "main" { return Err("not allowed".into()); }
    let app = app.inner().clone();
    let first = args.first().cloned().unwrap_or(Value::Null);
    if channel == "pty:spawn" {
        let size = |k: &str| first[k].as_u64().unwrap_or(80).min(1000) as u16;
        return Ok(match services::launch(&app, &first) {
            Ok(l) => app.ptys.spawn(s(&first["surfaceId"]), l, size("cols"), size("rows"), services::settings(&app.dir)["persistentSessions"] != false).await,
            Err(e) => json!({"error": e}),
        });
    }
    // Everything else may block on disk, git or a dialog.
    tauri::async_runtime::spawn_blocking(move || match channel.as_str() {
        "boot" => Ok(json!({
            "settings": services::settings(&app.dir), "workspace": app.store.value(), "notice": app.store.notice, "scrollback": services::scrollback(&app.dir),
            "shells": app.shells, "home": std::env::var("USERPROFILE").unwrap_or_default(),
            "windowsBuild": sysinfo::System::kernel_version().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0),
            "alive": app.alive, "kv": app.db.lock().unwrap().public_kv(), "version": env!("CARGO_PKG_VERSION"),
        })),
        "svc" => {
            let method = s(&first).to_string();
            Ok(match services::svc(&app, &handle, &method, args.get(1..).unwrap_or_default()) { Ok(r) => json!({"result": r}), Err(e) => json!({"error": e}) })
        }
        "git" => Ok(git_meta(&app, s(&first))),
        "clipboard:read" => Ok(arboard::Clipboard::new().and_then(|mut c| c.get_text()).unwrap_or_default().into()),
        "settings:open" => {
            let file = app.dir.join("settings.json");
            if !file.exists() { services::write_atomic(&file, &services::settings(&app.dir).to_string()); }
            let _ = open::that(file);
            Ok(Value::Null)
        }
        "dialog:folder" => Ok(handle.dialog().file().blocking_pick_folder().map_or(Value::Null, |f| f.to_string().into())),
        "project:commands" => {
            let file = std::fs::read_to_string(std::path::Path::new(s(&first)).join("termix.json")).unwrap_or_default();
            let v: Value = serde_json::from_str(&file).unwrap_or_default();
            Ok(v["commands"].as_array().into_iter().flatten().filter(|c| c["name"].is_string() && c["command"].is_string()).cloned().collect())
        }
        _ => Err(format!("blocked channel {channel}")),
    }).await.map_err(|e| e.to_string())?
}

fn setup(handle: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    // A separate folder from the Electron build, so trying this one cannot damage that one's data.
    let dir = std::env::var_os("TERMIX_USER_DATA").map(PathBuf::from).unwrap_or_else(|| PathBuf::from(std::env::var_os("APPDATA").unwrap_or_default()).join("Termix-rs"));
    std::fs::create_dir_all(dir.join("scrollback"))?;
    let token_file = dir.join("token");
    if !token_file.exists() { services::write_atomic(&token_file, &services::random_hex(24)); }
    let token = std::fs::read_to_string(&token_file)?.trim().to_string();
    let hash = dir.to_string_lossy().bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3));
    let pipe = format!(r"\\.\pipe\termix-rs-{hash:012x}");
    services::write_atomic(&dir.join("cli.json"), &json!({"pipe": pipe, "token": token}).to_string());

    let h = handle.clone();
    let emit: Emit = Arc::new(move |channel: &str, args: Vec<Value>| { let _ = h.emit(channel, args); });
    let conf = services::settings(&dir);
    let mut db = Db::open(&dir)?;
    db.history_on = conf["historyEnabled"] != false;
    db.prune(conf["historyDays"].as_i64().unwrap_or(30));
    let db = Arc::new(Mutex::new(db));
    log::init(&dir);
    log::info("start", json!({"version": env!("CARGO_PKG_VERSION")}));
    let store = Arc::new(store::Store::open(&dir));
    let (io, saves) = std::sync::mpsc::channel::<Save>();
    let (tx, mut rx) = mpsc::channel(pty::OUTPUT_QUEUE);
    let ptys = pty::Manager::new(tx);
    let alive = tauri::async_runtime::block_on(ptys.connect(&format!("{pipe}-host"), &token_file));
    let conf_dir = dir.clone();
    let workflows = workflow::Engine::new(db.clone(), emit.clone(), Box::new(move || services::settings(&conf_dir)["workflowConcurrency"].as_u64().unwrap_or(3) as usize));

    let app = Arc::new(App {
        dir, db, ptys, workflows, shells: pty::detect_shells(), token, pipe, alive, emit,
        store: store.clone(), agents: Default::default(), mapping: Default::default(), map_files: Default::default(), io,
        kill_on_quit: AtomicBool::new(false), flushed: AtomicBool::new(false), pending: Default::default(), prs: Default::default(),
    });
    handle.manage(app.clone());

    // Coalesce output into one message per terminal every few milliseconds.
    let out = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(first) = rx.recv().await {
            tokio::time::sleep(Duration::from_millis(8)).await;
            let mut batch = vec![first];
            // Bounded per message, so one busy terminal cannot stall the window.
            while batch.len() < 16 { let Ok(more) = rx.try_recv() else { break }; batch.push(more); }
            let mut data: Vec<(String, String)> = vec![];
            let flush = |data: &mut Vec<(String, String)>| for (id, text) in data.drain(..) {
                out.db.lock().unwrap().output(&id, &text);
                (out.emit)("pty:data", vec![id.into(), text.into()]);
            };
            for o in batch {
                match o {
                    pty::Output::Data(id, text) => match data.iter_mut().find(|d| d.0 == id) { Some(d) => d.1.push_str(&text), None => data.push((id, text)) },
                    pty::Output::Exit(id, code) => { flush(&mut data); (out.emit)("pty:exit", vec![id.into(), code.into()]); }
                }
            }
            flush(&mut data);
        }
    });
    let writer = app.clone();
    std::thread::spawn(move || while let Ok(save) = saves.recv() {
        match save {
            Save::Scrollback(map, keep) => services::save_scrollback(&writer.dir, &map, &keep),
            Save::Settings(conf) => {
                services::write_atomic(&writer.dir.join("settings.json"), &serde_json::to_string_pretty(&conf).unwrap_or_default());
                writer.db.lock().unwrap().history_on = conf["historyEnabled"] != false;
            }
            Save::Barrier(done) => { let _ = done.send(()); }
        }
    });
    std::thread::spawn(move || loop { std::thread::sleep(Duration::from_millis(500)); store.flush(); });
    let history = app.clone();
    std::thread::spawn(move || loop { std::thread::sleep(Duration::from_millis(1500)); history.db.lock().unwrap().flush(); });
    tauri::async_runtime::spawn(serve_cli(app.clone()));
    watch_processes(app);
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() == 4 && args[1] == "--ptyhost" {
        tokio::runtime::Runtime::new().expect("runtime").block_on(pty::host(&args[2], &args[3]));
        return;
    }
    let mut builder = tauri::Builder::default();
    if std::env::var_os("TERMIX_USER_DATA").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|handle, _, _| { if let Some(w) = handle.get_window("main") { let _ = w.unminimize(); let _ = w.set_focus(); } }));
    }
    builder
        // The app draws its own title bar: never restore a saved Windows one on top of it.
        .plugin(tauri_plugin_window_state::Builder::default().with_state_flags(tauri_plugin_window_state::StateFlags::all() - tauri_plugin_window_state::StateFlags::DECORATIONS).build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| setup(app.handle()))
        .invoke_handler(tauri::generate_handler![send, call, browser::browser])
        .on_window_event(|window, event| {
            let Some(app) = window.try_state::<Arc<App>>() else { return };
            match event {
                // Let the renderer save layout and scrollback before the window goes away.
                WindowEvent::CloseRequested { api, .. } if !app.flushed.load(Relaxed) => {
                    api.prevent_close();
                    (app.emit)("flush", vec![]);
                    let window = window.clone();
                    std::thread::spawn(move || { std::thread::sleep(Duration::from_millis(2500)); let _ = window.destroy(); });
                }
                WindowEvent::Focused(on) => (app.emit)("window:focus", vec![(*on).into()]),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to start")
        .run(|handle, event| {
            if let RunEvent::Exit = event {
                let Some(app) = handle.try_state::<Arc<App>>() else { return };
                app.workflows.stop_all();
                app.store.flush();
                let (done, wait) = std::sync::mpsc::channel();
                if app.io.send(Save::Barrier(done)).is_ok() { let _ = wait.recv_timeout(Duration::from_secs(3)); }
                app.db.lock().unwrap().flush();
                app.ptys.close(app.kill_on_quit.load(Relaxed) || services::settings(&app.dir)["persistentSessions"] == false);
            }
        });
}
