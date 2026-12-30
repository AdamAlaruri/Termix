//! Settings and session files, explorer, Git, and the handlers behind the `svc` channel.
use crate::pty::{Launch, NO_WINDOW};
use crate::{db::now, App};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::fs;
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::UNIX_EPOCH;
use tauri::Manager as _;
use windows_sys::Win32::Security::Cryptography as crypt;

type R = Result<Value, String>;
fn e<E: std::fmt::Display>(x: E) -> String { x.to_string() }
fn s(v: &Value) -> &str { v.as_str().unwrap_or_default() }

pub fn random_hex(bytes: usize) -> String {
    let mut b = vec![0u8; bytes];
    unsafe { crypt::BCryptGenRandom(std::ptr::null_mut(), b.as_mut_ptr(), b.len() as u32, crypt::BCRYPT_USE_SYSTEM_PREFERRED_RNG) };
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Windows data protection: only this user account can decrypt.
fn dpapi(data: &[u8], protect: bool) -> Option<Vec<u8>> {
    let input = crypt::CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 };
    let mut out = crypt::CRYPT_INTEGER_BLOB { cbData: 0, pbData: std::ptr::null_mut() };
    unsafe {
        let ok = if protect {
            crypt::CryptProtectData(&input, std::ptr::null(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut out)
        } else {
            crypt::CryptUnprotectData(&input, std::ptr::null_mut(), std::ptr::null(), std::ptr::null(), std::ptr::null(), 0, &mut out)
        };
        if ok == 0 { return None; }
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        windows_sys::Win32::Foundation::LocalFree(out.pbData as _);
        Some(v)
    }
}

pub fn profile_env(secrets: &Value, profile: &Value) -> HashMap<String, String> {
    let mut out: HashMap<String, String> = profile["env"].as_object().into_iter().flatten().map(|(k, v)| (k.clone(), s(v).into())).collect();
    for (name, v) in secrets[s(&profile["id"])].as_object().into_iter().flatten() {
        if let Some(plain) = B64.decode(s(v)).ok().and_then(|c| dpapi(&c, false)).and_then(|p| String::from_utf8(p).ok()) { out.insert(name.clone(), plain); }
    }
    out
}

/// Terminal profile for a spawn request: saved terminal profile, SSH host, or agent profile environment.
pub fn spawn_profile(app: &App, o: &Value) -> R {
    let db = app.db.lock().unwrap();
    let find = |key: &str, id: &str| db.get(key).as_array().into_iter().flatten().find(|p| p["id"] == id).cloned();
    let id = s(&o["profileId"]);
    if let Some(host_id) = id.strip_prefix("ssh:") {
        let Some(h) = find("hosts", host_id) else { return Ok(Value::Null) };
        for k in ["host", "user", "identity"] { if s(&h[k]).starts_with('-') || s(&h[k]).contains('"') { return Err("invalid SSH host settings".into()); } }
        let mut args = "-t".to_string();
        if let Some(p) = h["port"].as_u64() { args += &format!(" -p {p}"); }
        if !s(&h["identity"]).is_empty() { args += &format!(" -i \"{}\"", s(&h["identity"])); }
        let user = if s(&h["user"]).is_empty() { String::new() } else { format!("{}@", s(&h["user"])) };
        args += &format!(" \"{user}{}\"", s(&h["host"]));
        if !s(&h["remoteDir"]).is_empty() { args += &format!(" \"cd '{}' && exec $SHELL -l\"", s(&h["remoteDir"]).replace(['\'', '"'], "")); }
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        return Ok(json!({"id": id, "name": h["name"], "path": format!("{root}\\System32\\OpenSSH\\ssh.exe"), "args": args}));
    }
    let mut saved = find("terminalProfiles", id).unwrap_or(Value::Null);
    if let Some(agent) = find("profiles", s(&o["agentProfileId"])) {
        let mut env = saved["env"].as_object().cloned().unwrap_or_default();
        for (k, v) in profile_env(&db.get("secrets"), &agent) { env.insert(k, v.into()); }
        if saved.is_null() { saved = json!({"id": agent["id"], "name": agent["name"]}); }
        saved["env"] = Value::Object(env);
    }
    Ok(saved)
}

const DEFAULTS: &str = r##"{"theme":"dark","fontFamily":"'Cascadia Mono', 'JetBrains Mono', Consolas, monospace","fontSize":13,"defaultShell":"","scrollback":10000,"desktopNotifications":true,"resumeAgents":true,"reorderOnNotification":false,"sidebarWidth":220,"accentColor":"#3478f6","persistentSessions":true,"historyEnabled":true,"historyDays":30,"searchUrl":"https://duckduckgo.com/?q=%s","autoSnapshotMinutes":15,"workflowConcurrency":3,"externalEditor":"code","keybindings":{}}"##;

pub fn write_atomic(file: &Path, data: &str) {
    let tmp = file.with_extension("tmp");
    if fs::write(&tmp, data).and_then(|_| fs::rename(&tmp, file)).is_err() { eprintln!("cannot save {}", file.display()); }
}

/// Keeps an unreadable file aside so a later save does not destroy it.
fn read_json(file: &Path) -> Value {
    let Ok(text) = fs::read_to_string(file) else { return Value::Null };
    serde_json::from_str(text.trim_start_matches('\u{feff}')).unwrap_or_else(|_| { let _ = fs::copy(file, file.with_extension("broken")); Value::Null })
}

pub fn settings(dir: &Path) -> Value {
    let mut all: Value = serde_json::from_str(DEFAULTS).unwrap();
    for (k, v) in read_json(&dir.join("settings.json")).as_object().into_iter().flatten() { all[k.as_str()] = v.clone(); }
    all
}

pub fn scrollback(dir: &Path) -> Value {
    let files = fs::read_dir(dir.join("scrollback")).into_iter().flatten().flatten();
    Value::Object(files.filter_map(|f| Some((f.file_name().to_str()?.strip_suffix(".txt")?.to_string(), fs::read_to_string(f.path()).ok()?.into()))).collect())
}

pub fn save_scrollback(dir: &Path, map: &Value, keep: &Value) {
    let folder = dir.join("scrollback");
    let wanted: Vec<String> = keep.as_array().into_iter().flatten().map(|id| format!("{}.txt", s(id))).collect();
    for f in fs::read_dir(&folder).into_iter().flatten().flatten() {
        if !wanted.iter().any(|w| f.file_name() == w.as_str()) { let _ = fs::remove_file(f.path()); }
    }
    for (id, text) in map.as_object().into_iter().flatten() {
        if id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') { write_atomic(&folder.join(format!("{id}.txt")), s(text)); }
    }
}

fn absolute(base: &str, p: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for c in Path::new(base).join(p).components() {
        match c { Component::ParentDir => { out.pop(); } Component::CurDir => {} other => out.push(other) }
    }
    out
}

fn entry(name: String, path: &Path, dir: bool) -> Value { json!({"name": name, "path": path.to_string_lossy(), "dir": dir}) }

fn list(dir: &str) -> R {
    let mut v: Vec<(bool, String, PathBuf)> = fs::read_dir(dir).map_err(e)?.flatten().filter(|f| f.file_name() != ".git")
        .map(|f| (f.file_type().is_ok_and(|t| t.is_dir()), f.file_name().to_string_lossy().into_owned(), f.path())).collect();
    v.sort_by_key(|x| (!x.0, x.1.to_lowercase()));
    Ok(v.into_iter().map(|(d, n, p)| entry(n, &p, d)).collect())
}

fn mtime(p: &str) -> Result<f64, String> {
    Ok(fs::metadata(p).and_then(|m| m.modified()).map_err(e)?.duration_since(UNIX_EPOCH).map_err(e)?.as_secs_f64() * 1000.0)
}

fn read(file: &str) -> R {
    let meta = fs::metadata(file).map_err(e)?;
    let time = mtime(file)?;
    if meta.len() > 5_000_000 { return Ok(json!({"kind": "large", "mtime": time})); }
    let data = fs::read(file).map_err(e)?;
    let ext = Path::new(file).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
    if ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "svg"].contains(&ext.as_str()) {
        let kind = match ext.as_str() { "svg" => "svg+xml", "jpg" => "jpeg", x => x };
        return Ok(json!({"kind": "image", "text": format!("data:image/{kind};base64,{}", B64.encode(&data)), "mtime": time}));
    }
    if data.iter().take(8000).any(|b| *b == 0) { return Ok(json!({"kind": "binary", "mtime": time})); }
    Ok(json!({"kind": "text", "text": String::from_utf8_lossy(&data), "mtime": time}))
}

fn search(root: &str, query: &str) -> Value {
    let skip = [".git", "node_modules", "__pycache__", ".venv", "target", "dist", "release"];
    let (q, mut out, mut seen) = (query.to_lowercase(), vec![], 0);
    let mut queue = std::collections::VecDeque::from([PathBuf::from(root)]);
    while let Some(dir) = queue.pop_front() {
        if out.len() >= 200 || seen >= 30_000 { break; }
        for f in fs::read_dir(dir).into_iter().flatten().flatten() {
            seen += 1;
            let (name, is_dir, full) = (f.file_name().to_string_lossy().into_owned(), f.file_type().is_ok_and(|t| t.is_dir()), f.path());
            if name.to_lowercase().contains(&q) { out.push(entry(full.strip_prefix(root).unwrap_or(&full).to_string_lossy().into_owned(), &full, is_dir)); }
            if is_dir && !skip.contains(&name.as_str()) { queue.push_back(full); }
        }
    }
    Value::Array(out)
}

pub fn git(cwd: &str, args: &[&str]) -> Result<String, String> {
    // -C rather than a working directory: Windows would otherwise look for git.exe inside the repository.
    let o = Command::new("git").args(["-c", "core.quotepath=false", "-C", cwd]).args(args).env("GIT_TERMINAL_PROMPT", "0").creation_flags(NO_WINDOW).output().map_err(e)?;
    let (out, err) = (String::from_utf8_lossy(&o.stdout).into_owned(), String::from_utf8_lossy(&o.stderr).into_owned());
    if !o.status.success() { return Err(err.trim().to_string()); }
    Ok(if out.is_empty() { err } else { out })
}

fn git_status(cwd: &str) -> R {
    let root = git(cwd, &["rev-parse", "--show-toplevel"])?.trim().to_string();
    let status = git(&root, &["status", "--porcelain=v1", "--branch", "-uall"])?;
    let log = git(&root, &["log", "-30", "--pretty=%h%x09%an%x09%ar%x09%s"]).unwrap_or_default();
    let branches = git(&root, &["branch", "--format=%(refname:short)"])?;
    let mut lines = status.lines();
    let head = lines.next().unwrap_or_default().trim_start_matches("## ").to_string();
    let files: Vec<Value> = lines.filter(|l| l.len() > 3).map(|l| json!({"index": &l[0..1], "work": &l[1..2], "path": l[3..].split(" -> ").last().unwrap_or_default().trim_matches('"')})).collect();
    let commits: Vec<Value> = log.lines().filter_map(|l| { let p: Vec<&str> = l.splitn(4, '\t').collect(); (p.len() == 4).then(|| json!({"hash": p[0], "author": p[1], "when": p[2], "subject": p[3]})) }).collect();
    Ok(json!({"root": root.replace('/', "\\"), "head": head, "files": files, "commits": commits, "branches": branches.lines().filter(|l| !l.is_empty()).collect::<Vec<_>>()}))
}

fn git_run(cwd: &str, action: &str, arg: &str) -> Result<String, String> {
    if arg.starts_with('-') { return Err("invalid argument".into()); }
    let args: Vec<&str> = match action {
        "diff" => vec!["diff", "--", arg],
        "diffStaged" => vec!["diff", "--cached", "--", arg],
        "show" => vec!["show", "--stat", "--patch", arg],
        "stage" => vec!["add", "-A", "--", arg],
        "unstage" => return git(cwd, &["restore", "--staged", "--", arg]).or_else(|_| git(cwd, &["rm", "--cached", "-r", "--", arg])),
        "discard" => vec!["restore", "--", arg],
        "commit" => vec!["commit", "-m", arg],
        "switch" => vec!["switch", arg],
        "newBranch" => vec!["switch", "-c", arg],
        "fetch" => vec!["fetch", "--prune"],
        "pull" => vec!["pull", "--ff-only"],
        "push" => vec!["push"],
        _ => return Err(format!("unknown git action {action}")),
    };
    git(cwd, &args)
}

/// Sums the token counts Claude Code wrote to a session transcript.
fn usage(file: &str) -> Value {
    let base = absolute(&std::env::var("USERPROFILE").unwrap_or_default(), ".claude").to_string_lossy().to_lowercase() + "\\";
    let full = absolute(".", file).to_string_lossy().into_owned();
    if !full.to_lowercase().starts_with(&base) || !full.ends_with(".jsonl") { return Value::Null; }
    let mut seen = HashMap::new();
    for line in fs::read_to_string(&full).unwrap_or_default().lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if let (Some(id), true) = (v["message"]["id"].as_str(), v["message"]["usage"].is_object()) { seen.insert(id.to_string(), v["message"]["usage"].clone()); }
    }
    if seen.is_empty() { return Value::Null; }
    let sum = |k: &str| seen.values().map(|u| u[k].as_u64().unwrap_or(0)).sum::<u64>();
    json!({"input": sum("input_tokens"), "output": sum("output_tokens"), "cacheRead": sum("cache_read_input_tokens")})
}

fn plugins(dir: &Path) -> Value {
    let root = dir.join("plugins");
    let _ = fs::create_dir_all(&root);
    fs::read_dir(&root).into_iter().flatten().flatten().filter(|f| f.path().is_dir()).map(|f| {
        let folder = f.path();
        let load = || -> R {
            let m: Value = serde_json::from_str(&fs::read_to_string(folder.join("plugin.json")).map_err(e)?).map_err(e)?;
            if m["apiVersion"] != 1 { return Err("unsupported apiVersion".into()); }
            let main = absolute(&folder.to_string_lossy(), m["main"].as_str().unwrap_or("index.js"));
            if !main.starts_with(&folder) { return Err("main must be inside the plugin folder".into()); }
            Ok(json!({"name": m["name"], "version": m["version"], "description": m["description"], "permissions": m["permissions"].as_array().cloned().unwrap_or_default(), "dir": folder.to_string_lossy(), "code": fs::read_to_string(main).map_err(e)?}))
        };
        load().unwrap_or_else(|err| json!({"name": f.file_name().to_string_lossy(), "version": "", "permissions": [], "dir": folder.to_string_lossy(), "code": "", "error": err}))
    }).collect()
}

const SYNCED: [&str; 8] = ["profiles", "terminalProfiles", "templates", "diagrams", "workflows", "hosts", "roots", "dashboard"];

/// CPU and memory of this app's own processes (window, webviews, session host).
fn app_stats() -> Value {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};
    let mut sys = System::new();
    let what = ProcessRefreshKind::nothing().with_cpu().with_memory().with_cmd(sysinfo::UpdateKind::OnlyIfNotSet).with_exe(sysinfo::UpdateKind::OnlyIfNotSet);
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, what);
    std::thread::sleep(sysinfo::MINIMUM_CPU_UPDATE_INTERVAL);
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, what);
    let cores = std::thread::available_parallelism().map_or(1, |n| n.get()) as f64;
    let exe = std::env::current_exe().ok();
    let mut queue: Vec<_> = sys.processes().iter().filter(|(_, p)| Some(p.name()) == exe.as_deref().and_then(|e| e.file_name())).map(|(id, _)| *id).collect();
    let mut seen = std::collections::HashSet::new();
    let mut out = vec![];
    while let Some(pid) = queue.pop() {
        let Some(p) = sys.process(pid) else { continue };
        if !seen.insert(pid) { continue; }
        let cmd = p.cmd().iter().map(|a| a.to_string_lossy()).collect::<Vec<_>>().join(" ");
        let name = p.name().to_string_lossy().to_lowercase();
        let kind = if cmd.contains("--ptyhost") { "Session host" } else if name.starts_with("termix") { "Browser" } else if cmd.contains("--type=renderer") { "Tab" } else if cmd.contains("--type=gpu") { "GPU" } else { "Utility" };
        // Shells started by the session host are terminals, not part of the app.
        if name.starts_with("termix") || name == "msedgewebview2.exe" {
            out.push(json!({"type": kind, "pid": pid.as_u32(), "cpu": p.cpu_usage() as f64 / cores, "mem": p.memory()}));
            queue.extend(sys.processes().iter().filter(|(_, c)| c.parent() == Some(pid)).map(|(id, _)| *id));
        }
    }
    Value::Array(out)
}

/// The machine-wide sampler: a PowerShell loop that answers one line per line written to it.
static SAMPLER: std::sync::Mutex<Option<(std::process::Child, std::io::BufReader<std::process::ChildStdout>)>> = std::sync::Mutex::new(None);

fn system_stats() -> Value {
    use base64::Engine;
    use std::io::{BufRead, Write};
    let mut slot = SAMPLER.lock().unwrap();
    if let Some((child, _)) = slot.as_mut() {
        if child.stdin.as_mut().map_or(true, |i| i.write_all(b"\n").is_err()) { *slot = None; }
    }
    if slot.is_none() {
        let script: Vec<u8> = include_str!("../../src/shared/sysstats.ps1").encode_utf16().flat_map(u16::to_le_bytes).collect();
        let spawned = Command::new("powershell.exe")
            .args(["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", &base64::engine::general_purpose::STANDARD.encode(script)])
            .stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null())
            .creation_flags(NO_WINDOW).spawn();
        let Ok(mut child) = spawned else { return Value::Null };
        let Some(out) = child.stdout.take() else { return Value::Null };
        *slot = Some((child, std::io::BufReader::new(out)));
    }
    let mut line = String::new();
    let read = slot.as_mut().map_or(0, |(_, out)| out.read_line(&mut line).unwrap_or(0));
    if read == 0 { *slot = None; return Value::Null; }
    serde_json::from_str(&line).unwrap_or(Value::Null)
}

fn stop_system_stats() {
    if let Some((mut child, _)) = SAMPLER.lock().unwrap().take() { let _ = child.kill(); let _ = child.wait(); }
}

pub fn svc(app: &App, handle: &tauri::AppHandle, method: &str, a: &[Value]) -> R {
    let arg = |i: usize| a.get(i).cloned().unwrap_or(Value::Null);
    let text = |i: usize| a.get(i).and_then(Value::as_str).unwrap_or_default();
    let db = || app.db.lock().unwrap();
    let none = Ok(Value::Null);
    let done = |r: std::io::Result<()>| r.map(|_| Value::Null).map_err(e);
    match method {
        "ws" => {
            let gone = app.store.snapshot();
            let next = app.store.apply(arg(0))?;
            // Maps of deleted projects and sessions have no owner any more.
            let now = app.store.snapshot();
            for id in gone.sessions.iter().map(|s| &s.id).filter(|id| !now.sessions.iter().any(|s| &s.id == *id)) { crate::map::remove(&app.dir, id); }
            for id in gone.projects.iter().map(|p| &p.id).filter(|id| !now.projects.iter().any(|p| &p.id == *id)) {
                db().run("DELETE FROM memory WHERE project=?", &[id.clone().into()]);
                db().run("DELETE FROM messages WHERE project=?", &[id.clone().into()]);
                db().run("DELETE FROM docs WHERE project=?", &[id.clone().into()]);
            }
            for id in gone.projects.iter().map(|p| &p.id).filter(|id| !now.projects.iter().any(|p| &p.id == *id)) { crate::map::remove(&app.dir, id); }
            Ok(next)
        }
        "memoryList" => Ok(crate::memory::list(&db(), text(0), text(1)).into()),
        "memoryAdd" => {
            // project, scope, kind, text, and the session or terminal it belongs to.
            let at = crate::memory::Place { project: text(0).into(), session: text(4).into(), surface: text(4).into() };
            let id = crate::memory::add(&db(), &at, text(1), text(2), text(3), "you")?;
            changed(app, text(0));
            Ok(id.into())
        }
        "memoryRemove" => { crate::memory::remove(&db(), text(0), text(1)); changed(app, text(0)); none }
        "messages" => Ok(crate::memory::recent(&db(), text(0), 100).into()),
        "messageSend" => {
            // project, target, type, text, and the terminal it comes from (the user when none)
            let state = app.store.snapshot();
            let from = if text(4).is_empty() { "you" } else { text(4) };
            let at = crate::memory::Place { project: text(0).into(), session: String::new(), surface: from.into() };
            let id = crate::memory::send(&db(), &state, &at, text(1), text(2), text(3), "")?;
            changed(app, text(0));
            Ok(id.into())
        }
        "flow" => Ok(serde_json::to_value(crate::flow::load(&db(), text(0))).unwrap_or_default()),
        "flowAdjust" => {
            // project, then the same words as `termix flow`; claim takes the terminal last.
            let words: Vec<&str> = a.get(1).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
            let surface = words.get(2).copied().filter(|_| words.first() == Some(&"claim")).unwrap_or_default();
            // `plan` takes its JSON where the CLI would read stdin.
            let data = words.get(1).copied().filter(|_| words.first() == Some(&"plan")).unwrap_or_default();
            crate::flow::command(&db(), text(0), surface, &words, data)?;
            changed(app, text(0));
            none
        }
        "memoryStatus" => Ok(json!({"hooks": hooks_connected(), "cli": std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.join("termix.exe").is_file())).unwrap_or(false)})),
        "connectHooks" => {
            let exe = std::env::current_exe().map_err(e)?.with_file_name("termix.exe");
            let out = Command::new(exe).args(["hooks", "setup"]).creation_flags(NO_WINDOW).output().map_err(e)?;
            if !out.status.success() { return Err(String::from_utf8_lossy(&out.stderr).trim().to_string()); }
            Ok(hooks_connected().into())
        }
        "mapGet" => map_get(app, text(0), arg(1) == true),
        "mapEdit" => {
            let change: crate::map::Edit = serde_json::from_value(arg(1)).map_err(|x| format!("invalid edit: {x}"))?;
            let accepted = matches!(change, crate::map::Edit::Accept);
            let _files = app.map_files.lock().unwrap_or_else(|p| p.into_inner());
            let mut map = crate::map::load(&app.dir, text(0));
            crate::map::edit(&mut map, change)?;
            crate::map::save(&app.dir, text(0), &map)?;
            if accepted { drop(_files); return map_get(app, text(0), true); }
            Ok(map_reply(app, text(0), &map))
        }
        "mapAi" => map_ai(app, text(0)),
        // The orchestrator's planning step: read-only, and only inside a project folder.
        "askClaude" => {
            if !app.store.snapshot().projects.iter().any(|p| p.dir == text(0)) { return Err("That is not a project folder".into()); }
            if text(1).len() > 60_000 { return Err("The request is too long".into()); }
            crate::map::run_claude(text(0), text(1).into()).map(Value::String)
        }
        "mapImport" => {
            // An agent working in a terminal may hand in what it has learned.
            let layer = crate::map::parse_reply(text(1))?;
            let _files = app.map_files.lock().unwrap_or_else(|p| p.into_inner());
            let mut map = crate::map::load(&app.dir, text(0));
            take_layer(&mut map, layer);
            crate::map::save(&app.dir, text(0), &map)?;
            drop(_files);
            map_get(app, text(0), true)
        }
        "kvSet" => { if !["secrets", "runs"].contains(&text(0)) { db().set(text(0), &arg(1)); } none }
        "log" => { crate::log::error("ui", json!({"where": text(0), "message": text(1).chars().take(2000).collect::<String>()})); none }
        "event" => { db().add_event(&arg(0)); none }
        "events" => Ok(db().rows("SELECT * FROM events ORDER BY time DESC, id DESC LIMIT ?", &[a.first().and_then(Value::as_i64).unwrap_or(500).into()])),
        "historyCommand" => { db().command(text(0), text(1)); none }
        "historyDescribe" => { db().describe(text(0), arg(1)); none }
        "search" => Ok(db().search(&arg(0))),
        "bookmark" => { db().run("UPDATE history SET bookmarked = ? WHERE id = ?", &[arg(1), arg(0)]); none }
        "clearHistory" => { db().run("DELETE FROM history", &[]); none }
        "snapshots" => Ok(db().rows("SELECT id, time, name, description, auto FROM snapshots ORDER BY time DESC", &[])),
        "snapshot" => Ok(db().rows("SELECT * FROM snapshots WHERE id = ?", &[arg(0)])[0].clone()),
        "snapshotAdd" => {
            let n = arg(0);
            let db = db();
            db.run("INSERT OR REPLACE INTO snapshots(id, time, name, description, auto, data) VALUES(?,?,?,?,?,?)", &["id", "time", "name", "description", "auto", "data"].map(|k| n[k].clone()));
            db.run("DELETE FROM snapshots WHERE auto = 1 AND id NOT IN (SELECT id FROM snapshots WHERE auto = 1 ORDER BY time DESC LIMIT 50)", &[]);
            none
        }
        "snapshotDelete" => { db().run("DELETE FROM snapshots WHERE id = ?", &[arg(0)]); none }
        "list" => list(text(0)),
        "read" => read(text(0)),
        "write" => {
            if let Some(want) = a.get(2).and_then(Value::as_f64).filter(|w| *w > 0.0) {
                if Path::new(text(0)).exists() && (mtime(text(0))? - want).abs() > 1.0 { return Err("The file changed on disk. Reopen it before saving.".into()); }
            }
            fs::write(text(0), text(1)).map_err(e)?;
            Ok(mtime(text(0))?.into())
        }
        "create" => done(if arg(1) == true { fs::create_dir(text(0)) } else { fs::OpenOptions::new().write(true).create_new(true).open(text(0)).map(drop) }),
        "rename" => {
            if Path::new(text(1)).exists() && text(0).to_lowercase() != text(1).to_lowercase() { return Err("That name already exists".into()); }
            done(fs::rename(text(0), text(1)))
        }
        "trash" => trash::delete(absolute(".", text(0))).map(|_| Value::Null).map_err(e),
        "fileSearch" => Ok(search(text(0), text(1))),
        "projectRoot" => Ok(Path::new(text(0)).ancestors().find(|d| d.join(".git").exists()).map_or(text(0).into(), |d| d.to_string_lossy().into_owned().into())),
        "resolveFile" => {
            let base = if text(0).is_empty() { std::env::var("USERPROFILE").unwrap_or_default() } else { text(0).into() };
            let full = absolute(&base, text(1));
            Ok(if full.is_file() { full.to_string_lossy().into_owned().into() } else { Value::Null })
        }
        "reveal" => done(Command::new("explorer.exe").raw_arg(format!("/select,\"{}\"", absolute(".", text(0)).display())).spawn().map(drop)),
        "openInEditor" => {
            let conf = settings(&app.dir);
            let editor = conf["externalEditor"].as_str().filter(|x| !x.is_empty()).unwrap_or("code");
            if text(0).contains(|c| "&|<>^%\"!".contains(c)) || !editor.chars().all(|c| c.is_alphanumeric() || "._-".contains(c)) { return Err("cannot pass this path to an external editor".into()); }
            let target = format!("{}:{}", text(0), a.get(1).and_then(Value::as_u64).unwrap_or(1));
            done(Command::new("cmd.exe").args(["/d", "/c", editor, "-g", &target]).creation_flags(NO_WINDOW).spawn().map(drop))
        }
        "gitStatus" => git_status(text(0)),
        "git" => git_run(text(0), text(1), text(2)).map(Value::from),
        "workflowStart" => app.workflows.start(arg(0), text(1).into()),
        "codeIndex" => {
            let dir = app.store.snapshot().projects.iter().find(|p| p.id == text(0)).map(|p| p.dir.clone()).ok_or("No such project")?;
            crate::code::index(&dir)
        }
        "codeEdits" => { let state = app.store.snapshot(); Ok(Value::Array(crate::memory::edits(&db(), &state, text(0)))) }
        "workflowRuns" => Ok(app.workflows.list()),
        "workflowPause" => { app.workflows.pause(text(0)); none }
        "workflowResume" => { app.workflows.resume(text(0)); none }
        "workflowCancel" => { app.workflows.cancel(text(0), a.get(1).and_then(Value::as_str)); none }
        "workflowRetry" => { app.workflows.retry(text(0), text(1)); none }
        "secretSet" => {
            let db = db();
            let mut all = db.get("secrets").as_object().cloned().unwrap_or_default();
            let entry = all.entry(text(0).to_string()).or_insert_with(|| json!({}));
            if text(2).is_empty() { if let Some(o) = entry.as_object_mut() { o.remove(text(1)); } }
            else { entry[text(1)] = B64.encode(dpapi(text(2).as_bytes(), true).ok_or("Windows encryption is not available")?).into(); }
            db.set("secrets", &Value::Object(all));
            none
        }
        "usage" => Ok(usage(text(0))),
        "killProcess" => {
            let pid = a.first().and_then(Value::as_u64).ok_or("no process")?;
            if !a.get(1).and_then(Value::as_array).is_some_and(|o| o.iter().any(|p| p.as_u64() == Some(pid))) { return Err("not a Termix process".into()); }
            done(Command::new("taskkill").args(["/pid", &pid.to_string(), "/t", "/f"]).creation_flags(NO_WINDOW).output().map(drop))
        }
        "appStats" => Ok(app_stats()),
        "systemStats" => Ok(system_stats()),
        "systemStatsStop" => { stop_system_stats(); none }
        "plugins" => Ok(plugins(&app.dir)),
        "pluginsFolder" => open::that(app.dir.join("plugins")).map(|_| Value::Null).map_err(e),
        "syncPush" => {
            let kv = db().public_kv();
            let kept: Map<String, Value> = SYNCED.iter().filter_map(|k| Some((k.to_string(), kv.get(*k)?.clone()))).collect();
            // Names and layout only: no terminal output, scrollback or credentials.
            let mut spaces = app.store.value()["sessions"].clone();
            for w in spaces.as_array_mut().into_iter().flatten() {
                w["status"] = json!([]);
                if let Some(o) = w.as_object_mut() { o.remove("log"); o.remove("progress"); }
            }
            let data = json!({"version": 1, "exported": now(), "settings": settings(&app.dir), "kv": kept, "workspaces": spaces});
            done(fs::write(Path::new(text(0)).join("termix-sync.json"), serde_json::to_string_pretty(&data).map_err(e)?))
        }
        "syncPull" => {
            let data: Value = serde_json::from_str(&fs::read_to_string(Path::new(text(0)).join("termix-sync.json")).map_err(e)?).map_err(e)?;
            if data["version"] != 1 { return Err("unsupported sync file".into()); }
            let db = db();
            for (k, v) in data["kv"].as_object().into_iter().flatten() { if !v.is_null() && SYNCED.contains(&k.as_str()) { db.set(k, v); } }
            Ok(json!({"settings": data["settings"], "kv": db.public_kv(), "workspaces": data["workspaces"]}))
        }
        "newToken" => Ok(random_hex(16).into()),
        "quitAll" => {
            app.kill_on_quit.store(true, std::sync::atomic::Ordering::Relaxed);
            if let Some(w) = handle.get_window("main") { let _ = w.close(); }
            none
        }
        _ => Err("unknown method".into()),
    }
}

fn map_reply(app: &App, owner: &str, map: &crate::map::Map) -> Value {
    let mut v = serde_json::to_value(map).unwrap_or_default();
    if let Some(o) = v.as_object_mut() { o.remove("ai"); }
    if let Some(p) = v["proposal"].as_object_mut() { p.remove("layer"); }
    v["busy"] = app.mapping.lock().unwrap().contains(owner).into();
    v
}

/// What a map is about: its project, and the session when it is a session map.
fn map_owner(app: &App, owner: &str) -> Result<(crate::store::Project, Option<crate::store::Session>), String> {
    let state = app.store.snapshot();
    let session = state.sessions.iter().find(|s| s.id == owner).cloned();
    let project = session.as_ref().map_or(owner, |s| s.project_id.as_str());
    let project = state.projects.iter().find(|p| p.id == project).cloned().ok_or("That project no longer exists")?;
    Ok((project, session))
}

fn map_scan(app: &App, project: &crate::store::Project, session: Option<&crate::store::Session>) -> Result<(crate::map::Generated, String), String> {
    let Some(session) = session else {
        let (mut scan, code) = crate::map::scan_project(project)?;
        let state = app.store.snapshot();
        let agents = app.agents.lock().unwrap().clone();
        let sessions: Vec<_> = state.sessions.iter().filter(|s| s.project_id == project.id && !s.archived).map(|s| {
            let mut surfaces = vec![];
            crate::map::surfaces_in_order(&s.root, &mut surfaces);
            let working = surfaces.iter().filter(|id| agents.contains_key(*id)).count();
            crate::map::Work {
                id: s.id.clone(),
                name: s.name.clone().unwrap_or_else(|| s.cwd.rsplit(['/', '\\']).next().unwrap_or("Session").to_string()),
                detail: if working > 0 { format!("Claude Code or another agent in {working} terminal{}", if working == 1 { "" } else { "s" }) } else { format!("{} surfaces", surfaces.len()) },
                active: working > 0,
            }
        }).collect();
        let inside = |cwd: &str| cwd.replace('\\', "/").to_lowercase().starts_with(&project.dir.replace('\\', "/").to_lowercase());
        let mut seen = std::collections::HashSet::new();
        let flows: Vec<_> = app.workflows.list().as_array().into_iter().flatten()
            .filter(|r| inside(r["cwd"].as_str().unwrap_or_default()) && seen.insert(r["workflowId"].as_str().unwrap_or_default().to_string()))
            .take(8)
            .map(|r| {
                let tasks = r["tasks"].as_object().map(|t| (t.values().filter(|t| t["status"] == "succeeded").count(), t.len())).unwrap_or_default();
                let status = r["status"].as_str().unwrap_or_default();
                crate::map::Work { id: r["workflowId"].as_str().unwrap_or_default().into(), name: r["name"].as_str().unwrap_or("Workflow").into(), detail: format!("{status} · {}/{} tasks", tasks.0, tasks.1), active: status == "running" }
            }).collect();
        crate::map::add_work(&mut scan, &project.dir, &sessions, &flows);
        let print = format!("{code}:{}", serde_json::to_string(&scan.nodes.iter().filter(|n| n.id.starts_with("s:") || n.id.starts_with("w:") || n.id.starts_with("m:")).map(|n| (&n.id, &n.label, &n.detail, &n.status)).collect::<Vec<_>>()).unwrap_or_default());
        return Ok((scan, print));
    };
    let mut whole = crate::map::load(&app.dir, &project.id);
    if whole.nodes.is_empty() { crate::map::merge(&mut whole, &crate::map::scan_project(project)?.0); }
    let agents = app.agents.lock().unwrap().clone();
    Ok(crate::map::scan_session(project, session, &agents, &whole))
}

/// The map, regenerated first when what it describes has changed (or `force`).
fn map_get(app: &App, owner: &str, force: bool) -> R {
    let (project, session) = map_owner(app, owner)?;
    let (scan, print) = map_scan(app, &project, session.as_ref())?;
    let _files = app.map_files.lock().unwrap_or_else(|p| p.into_inner());
    let mut map = crate::map::load(&app.dir, owner);
    if force || map.fingerprint != print {
        let next = crate::map::compose(scan, map.ai.as_ref());
        crate::map::merge(&mut map, &next);
        map.fingerprint = print.clone();
        crate::map::save(&app.dir, owner, &map)?;
    }
    if session.is_none() {
        // Maps used to exist per session too. Their hand-written parts move here, once.
        let olds: Vec<_> = app.store.snapshot().sessions.iter().filter(|s| s.project_id == project.id)
            .map(|s| (s.id.clone(), crate::map::load(&app.dir, &s.id))).filter(|(_, m)| !m.nodes.is_empty()).collect();
        if !olds.is_empty() {
            for (_, old) in &olds { crate::map::absorb(&mut map, old); }
            crate::map::save(&app.dir, owner, &map)?;
            for (id, _) in &olds { crate::map::remove(&app.dir, id); }
        }
    }
    let mut reply = map_reply(app, owner, &map);
    // Automatic documentation by Claude: unless switched off, after a real change, at most every ten minutes.
    // Only the code counts here: a session opening is no reason to read the project again.
    reply["aiDue"] = (project.auto_docs && map.proposal.is_none() && code_print(&map.ai_fingerprint) != code_print(&print) && now() - map.ai_at > 600_000).into();
    Ok(reply)
}

/// Blocks while Claude reads the project; the caller is already off the window's thread.
fn map_ai(app: &App, owner: &str) -> R {
    let (project, session) = map_owner(app, owner)?;
    {
        let mut busy = app.mapping.lock().unwrap();
        // One run at a time: each costs tokens and reads the whole project.
        if !busy.is_empty() { return Err("Claude is already updating a map".into()); }
        busy.insert(owner.into());
    }
    let layer = crate::map::load(&app.dir, owner).ai;
    let outcome = map_scan(app, &project, session.as_ref()).and_then(|(scan, print)| {
        let scan = crate::map::compose(scan, layer.as_ref());
        let purpose = match &session {
            None => format!("This is the map of the whole project \"{}\": its architecture, important files, dependencies and active work.", project.name),
            Some(s) => format!("This is the map of the working session \"{}\" in project \"{}\": what each terminal and agent is responsible for and the parts of the code involved.", s.name.clone().unwrap_or_else(|| "Session".into()), project.name),
        };
        Ok((crate::map::ask_claude(&project.dir, &purpose, &scan), print))
    });
    let result = {
        let _files = app.map_files.lock().unwrap_or_else(|p| p.into_inner());
        let mut map = crate::map::load(&app.dir, owner);
        outcome.and_then(|(answer, print)| {
            // Failures are recorded too, so an automatic run is not retried in a loop.
            map.ai_at = now();
            map.ai_fingerprint = print;
            match answer {
                Ok(layer) => { map.ai_error.clear(); take_layer(&mut map, layer); }
                Err(e) => { crate::log::warn("map.ai_failed", json!({"owner": owner, "error": e})); map.ai_error = e; }
            }
            crate::map::save(&app.dir, owner, &map)
        })
    };
    app.mapping.lock().unwrap().remove(owner);
    result?;
    map_get(app, owner, false)
}

fn code_print(print: &str) -> &str { print.split(':').next().unwrap_or_default() }

/// The first map is applied as it comes; later ones wait for review.
fn take_layer(map: &mut crate::map::Map, layer: crate::map::Generated) {
    if map.ai.is_none() {
        crate::map::record(map, "claude", format!("First map by Claude: {} parts", layer.nodes.len()));
        map.ai = Some(layer);
        map.ai_at = now();
        map.fingerprint.clear();
    } else {
        map.ai_at = now();
        if let Some(p) = crate::map::propose(map, layer) {
            // Documentation applies itself; notes people or agents left are kept by the merge.
            crate::map::record(map, "claude", format!("Updated the documentation: {}", p.changes.join("; ")));
            map.ai = Some(p.layer);
            map.fingerprint.clear();
        }
    }
}

// ---- shared project memory and terminal messages ----

pub fn is_shared(method: &Value) -> bool { matches!(s(method), "memory" | "msg" | "peers" | "brief" | "code" | "flow" | "docs") }

fn changed(app: &App, project: &str) { (app.emit)("memory", vec![project.into()]); }

/// What one file (or the whole project) holds, for an agent that asks.
fn code_report(db: &crate::db::Db, state: &crate::store::State, project: &str, path: &str) -> Result<String, String> {
    let dir = state.projects.iter().find(|p| p.id == project).map(|p| p.dir.clone()).ok_or("No such project")?;
    let index = crate::code::index(&dir)?;
    let files = index["files"].as_array().cloned().unwrap_or_default();
    let path = path.replace('\\', "/");
    let path = path.trim_start_matches("./");
    let list = |v: Vec<String>| if v.is_empty() { "none".into() } else { v.join(", ") };
    let Some(f) = files.iter().find(|f| s(&f["path"]) == path) else {
        let found: Vec<String> = files.iter().filter(|f| s(&f["path"]).contains(path)).take(200).map(|f| format!("{}  ({} lines)", s(&f["path"]), f["lines"])).collect();
        return Ok(if found.is_empty() { "No file matches.".into() } else { found.join("\n") });
    };
    let used: Vec<String> = files.iter().filter(|o| o["imports"].as_array().is_some_and(|i| i.iter().any(|x| s(x) == path))).map(|o| s(&o["path"]).to_string()).collect();
    let notes: Vec<String> = crate::memory::list(db, project, path).iter().map(|r| format!("- ({}) {}", s(&r["kind"]), s(&r["text"]))).collect();
    let edits: Vec<String> = crate::memory::edits(db, state, project).iter().filter(|e| s(&e["path"]) == path).take(5).map(|e| s(&e["who"]).to_string()).collect();
    Ok(format!("{path} ({} lines)\ndeclares: {}\nimports: {}\nimported by: {}\nrecently changed by: {}\n{}", f["lines"],
        list(f["symbols"].as_array().into_iter().flatten().map(|x| format!("{} {}", s(&x["kind"]), s(&x["name"]))).collect()),
        list(f["imports"].as_array().into_iter().flatten().map(|x| s(x).to_string()).collect()), list(used), list(edits), notes.join("\n")))
}

/// The `termix memory|msg|peers|brief|code` commands.
pub fn shared(app: &App, method: &str, p: &Value) -> R {
    use crate::memory;
    let state = app.store.snapshot();
    let at = memory::place(&state, s(&p["surface"]), s(&p["workspace"]))?;
    let words: Vec<&str> = p["words"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let sub = words.first().copied().unwrap_or_default();
    let rest = words.get(1..).unwrap_or_default().join(" ");
    let json_out = !p["json"].is_null();
    let agents = app.agents.lock().unwrap().clone();
    let db = app.db.lock().unwrap();
    let author = agents.get(&at.surface).cloned().unwrap_or_else(|| "terminal".into());
    let lines = |v: Vec<String>, empty: &str| if v.is_empty() { empty.to_string() } else { v.join("\n") };
    let row = |r: &Value| format!("[{}] {} {}: {}", s(&r["id"]), s(&r["scope"]), s(&r["kind"]), s(&r["text"]));
    let mut wrote = false;
    let out: Value = match (method, sub) {
        ("flow", _) => {
            let (out, changed) = crate::flow::command(&db, &at.project, &at.surface, &words, s(&p["data"]))?;
            wrote = changed;
            out
        }
        ("docs", _) => {
            let dir = state.projects.iter().find(|p| p.id == at.project).map(|p| p.dir.clone()).ok_or("No such project")?;
            if sub == "set" {
                wrote = true;
                let path = words.get(1).ok_or("usage: termix docs set PATH [--rev N] TEXT")?;
                let rev = s(&p["rev"]).parse().ok();
                format!("documented, revision {}", memory::document(&db, &at, &dir, path, &words.get(2..).unwrap_or_default().join(" "), rev)?).into()
            } else {
                let found = memory::documented(&db, &at.project, &dir, &words.join(" "));
                if json_out { found.into() } else {
                    lines(found.iter().map(|r| format!("{} (rev {}{})\n  {}", s(&r["path"]), r["time"], if r["stale"] == true { ", OUT OF DATE: the file changed since, read it" } else { "" }, s(&r["text"]))).collect(), "Nothing documented matches.").into()
                }
            }
        }
        ("code", _) => code_report(&db, &state, &at.project, sub)?.into(),
        ("brief", _) => memory::brief(&db, &state, &at, &agents).into(),
        ("peers", _) => {
            let list = memory::peers(&db, &state, &at, &agents);
            if json_out { list.into() } else {
                lines(list.iter().map(|x| format!("{}  {}{}{}{}", s(&x["id"]), s(&x["name"]), x["agent"].as_str().map_or(String::new(), |a| format!("  [{a}]")),
                    if s(&x["task"]).is_empty() { String::new() } else { format!("\n    task: {}", s(&x["task"])) },
                    if s(&x["activity"]).is_empty() { String::new() } else { format!("\n    last report: {}", s(&x["activity"])) })).collect(), "No other terminals in this project.").into()
            }
        }
        ("memory", "add") => { wrote = true; memory::add(&db, &at, s(&p["scope"]), s(&p["kind"]), &rest, &author)?.into() }
        ("memory", "remove") => { wrote = true; memory::remove(&db, &at.project, &rest); Value::Null }
        ("memory", "" | "list" | "search") => {
            let found = memory::list(&db, &at.project, &rest);
            // Other sessions' and terminals' own notes are searchable but not listed unprompted.
            let found: Vec<Value> = found.into_iter().filter(|r| sub == "search" || r["scope"] == "project" || r["owner"] == at.session.as_str() || r["owner"] == at.surface.as_str()).collect();
            if json_out { found.into() } else { lines(found.iter().map(row).collect(), "Nothing remembered yet.").into() }
        }
        ("msg", "send") => {
            wrote = true;
            let to = s(&p["to"]);
            if to.is_empty() { return Err("say who it is for: --to ID, --to all or --to session:NAME".into()); }
            memory::send(&db, &state, &at, to, s(&p["type"]), &rest, "")?.into()
        }
        ("msg", "" | "inbox") => {
            let new = memory::inbox(&db, &at, false);
            memory::mark_read(&db, &at, &new);
            wrote = !new.is_empty();
            if json_out { new.into() } else { lines(new.iter().map(|m| memory::describe(&state, m)).collect(), "No messages.").into() }
        }
        ("msg", "done") => {
            wrote = true;
            let id = words.get(1).ok_or("say which message: termix msg done ID [result]")?;
            memory::done(&db, &state, &at, id, &words.get(2..).unwrap_or_default().join(" "))?;
            Value::Null
        }
        _ => return Err("unknown command; see termix help".into()),
    };
    drop(db);
    if wrote { changed(app, &at.project); }
    Ok(out)
}

/// What Claude Code is told through its own hooks, and what Termix notes down from them.
pub fn hook_context(app: &App, p: &Value) -> Option<Value> {
    use crate::memory;
    let event = &p["event"];
    let kind = s(&event["hook_event_name"]);
    let state = app.store.snapshot();
    let at = memory::place(&state, s(&p["surface"]), s(&p["workspace"])).ok()?;
    let agents = app.agents.lock().unwrap().clone();
    let db = app.db.lock().unwrap();
    let note = |scope_kind: &str, text: &str| {
        let short: String = text.chars().take(400).collect();
        if !short.trim().is_empty() { let _ = memory::add(&db, &at, "terminal", scope_kind, &short, "Claude Code"); }
    };
    // A team takes its instructions from its own briefing, not from the agent map.
    let mine = |v: &Value| v["surface"] == at.surface.as_str();
    let member = db.get("teams").as_array().is_some_and(|t| t.iter().any(|t| mine(t) || t["agents"].as_array().is_some_and(|a| a.iter().any(mine))));
    // The map follows what agents really do, whether or not they report it.
    let mut flow = crate::flow::load(&db, &at.project);
    let before = serde_json::to_value(&flow).unwrap_or_default();
    let tool = s(&event["tool_name"]);
    let call = s(&event["tool_use_id"]);
    match kind {
        "SessionStart" => { flow.attach(&at.surface, "Claude Code"); }
        "UserPromptSubmit" => {
            let id = flow.attach(&at.surface, "Claude Code");
            let short: String = s(&event["prompt"]).chars().take(400).collect();
            if let Some(a) = flow.agents.iter_mut().find(|a| a.id == id) {
                a.status = "working".into();
                if a.task.is_empty() { a.task = short; }
            }
        }
        "PreToolUse" if matches!(tool, "Task" | "Agent") => {
            let input = &event["tool_input"];
            flow.spawned(&at.surface, call, s(&input["subagent_type"]), &format!("{} {}", s(&input["description"]), s(&input["prompt"])));
        }
        // A background agent returns at once while it is still working.
        "PostToolUse" if matches!(tool, "Task" | "Agent") && event["tool_input"]["run_in_background"] != true => flow.returned(call),
        _ => {}
    }
    if serde_json::to_value(&flow).unwrap_or_default() != before {
        crate::flow::save(&db, &at.project, &mut flow);
        changed(app, &at.project);
    }
    let text = match kind {
        "SessionStart" => format!("{}{}", memory::brief(&db, &state, &at, &agents), if member { String::new() } else { crate::flow::guidance(&flow, &at.surface) }),
        "UserPromptSubmit" => { note("task", s(&event["prompt"])); format!("{}{}", memory::unread_text(&db, &state, &at), if member { String::new() } else { crate::flow::guidance(&flow, &at.surface) }) }
        "PostToolUse" => {
            let mut text = memory::unread_text(&db, &state, &at);
            let edited = matches!(s(&event["tool_name"]), "Edit" | "Write" | "MultiEdit" | "NotebookEdit");
            let root = state.projects.iter().find(|p| p.id == at.project).map(|p| p.dir.replace('\\', "/"));
            let input = &event["tool_input"];
            let file = [&input["file_path"], &input["notebook_path"]].into_iter().map(s).find(|f| !f.is_empty()).unwrap_or_default().replace('\\', "/");
            if let (true, Some(root)) = (edited, root) {
                let prefix = format!("{}/", root.trim_end_matches('/'));
                // Windows paths compare without case; what is stored keeps the file's own.
                if file.len() > prefix.len() && file.get(..prefix.len()).is_some_and(|x| x.eq_ignore_ascii_case(&prefix)) {
                    if let Some(warning) = memory::touched(&db, &state, &at, &file[prefix.len()..]) { text = format!("{text}\n{warning}"); }
                    changed(app, &at.project);
                }
            }
            text
        }
        "Stop" => {
            note("activity", s(&event["last_assistant_message"]));
            // A workflow agent may not finish while what it changed is undescribed. Asked once per turn.
            let dir = state.projects.iter().find(|p| p.id == at.project).map(|p| p.dir.clone()).unwrap_or_default();
            let missing = if member && event["stop_hook_active"] != true { memory::undocumented(&db, &at, &dir) } else { vec![] };
            if !missing.is_empty() {
                drop(db);
                changed(app, &at.project);
                return Some(json!({"decision": "block", "reason": format!("Before you finish, record in the shared project docs what you changed, one file at a time: termix docs set PATH \"what it does now and why it changed\". Files: {}", missing.join(", "))}));
            }
            String::new()
        }
        _ => return None,
    };
    drop(db);
    if matches!(kind, "UserPromptSubmit" | "Stop") || !text.is_empty() { changed(app, &at.project); }
    if text.trim().is_empty() { return None; }
    Some(json!({"hookSpecificOutput": {"hookEventName": kind, "additionalContext": text.trim()}}))
}

/// Whether Claude Code is set up to read and report on its own.
fn hooks_connected() -> bool {
    std::env::var("USERPROFILE").ok().and_then(|home| fs::read_to_string(Path::new(&home).join(".claude").join("settings.json")).ok()).is_some_and(|t| t.contains("termix claude-hook"))
}

/// Environment every terminal gets so `termix` works inside it.
pub fn terminal_env(app: &App, o: &Value) -> Vec<(&'static str, String)> {
    let bin = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_string_lossy().into_owned())).unwrap_or_default();
    vec![
        ("PATH", format!("{bin};{}", std::env::var("PATH").unwrap_or_default())),
        ("TERMIX_SURFACE_ID", s(&o["surfaceId"]).into()),
        ("TERMIX_WORKSPACE_ID", s(&o["workspaceId"]).into()),
        ("TERMIX_PIPE", app.pipe.clone()),
        ("TERMIX_TOKEN", app.token.clone()),
    ]
}

pub fn launch(app: &App, o: &Value) -> Result<Launch, String> {
    let profile = spawn_profile(app, o)?;
    Ok(crate::pty::launch_spec(&app.shells, o, &profile, terminal_env(app, o)))
}
