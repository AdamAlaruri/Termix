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
use tauri_plugin_dialog::DialogExt;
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

const DEFAULTS: &str = r##"{"theme":"dark","fontFamily":"'Cascadia Mono', 'JetBrains Mono', Consolas, monospace","fontSize":13,"defaultShell":"","scrollback":10000,"desktopNotifications":true,"resumeAgents":true,"reorderOnNotification":false,"sidebarWidth":220,"accentColor":"#3478f6","persistentSessions":true,"historyEnabled":true,"historyDays":30,"searchUrl":"https://duckduckgo.com/?q=%s","inboxApprovals":false,"approvalTimeout":60,"autoSnapshotMinutes":15,"workflowConcurrency":3,"externalEditor":"code","keybindings":{}}"##;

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
            for id in gone.projects.iter().map(|p| &p.id).filter(|id| !now.projects.iter().any(|p| &p.id == *id)) { crate::map::remove(&app.dir, id); }
            Ok(next)
        }
        "mapGet" => map_get(app, text(0), arg(1) == true),
        "mapEdit" => {
            let change: crate::map::Edit = serde_json::from_value(arg(1)).map_err(|x| format!("invalid edit: {x}"))?;
            let _files = app.map_files.lock().unwrap_or_else(|p| p.into_inner());
            let mut map = crate::map::load(&app.dir, text(0));
            crate::map::edit(&mut map, change)?;
            crate::map::save(&app.dir, text(0), &map)?;
            Ok(map_reply(app, text(0), &map))
        }
        "mapAi" => map_ai(app, text(0)),
        "mapImport" => {
            // An agent working in a terminal may hand in what it has learned.
            let layer = crate::map::parse_reply(text(1))?;
            let _files = app.map_files.lock().unwrap_or_else(|p| p.into_inner());
            let mut map = crate::map::load(&app.dir, text(0));
            map.ai = Some(layer);
            map.ai_at = now();
            map.fingerprint.clear();
            crate::map::save(&app.dir, text(0), &map)?;
            drop(_files);
            map_get(app, text(0), true)
        }
        "kvSet" => { if !["secrets", "runs"].contains(&text(0)) { db().set(text(0), &arg(1)); } none }
        "log" => { crate::log::error("ui", json!({"where": text(0), "message": text(1).chars().take(2000).collect::<String>()})); none }
        "event" => { db().add_event(&arg(0)); none }
        "events" => Ok(db().rows("SELECT * FROM events ORDER BY time DESC, id DESC LIMIT ?", &[a.first().and_then(Value::as_i64).unwrap_or(500).into()])),
        "inboxPut" => { let i = arg(0); db().run("INSERT OR REPLACE INTO inbox(id, time, data) VALUES(?,?,?)", &[i["id"].clone(), i["time"].clone(), i.to_string().into()]); none }
        "inbox" => Ok(db().rows("SELECT data FROM inbox ORDER BY time DESC LIMIT 500", &[]).as_array().unwrap().iter().filter_map(|r| serde_json::from_str::<Value>(s(&r["data"])).ok()).collect()),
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
        "exportJson" => {
            let file = handle.dialog().file().set_file_name(text(0)).add_filter("JSON", &["json"]).blocking_save_file();
            match file { Some(f) => { fs::write(f.to_string(), serde_json::to_string_pretty(&arg(1)).map_err(e)?).map_err(e)?; Ok(true.into()) } None => Ok(false.into()) }
        }
        "importJson" => match handle.dialog().file().add_filter("JSON", &["json"]).blocking_pick_file() {
            Some(f) => serde_json::from_str(&fs::read_to_string(f.to_string()).map_err(e)?).map_err(e),
            None => none,
        },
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
    let Some(session) = session else { return crate::map::scan_project(project) };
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
    let mut reply = map_reply(app, owner, &map);
    // Automatic refresh by Claude: only where switched on, after a real change, at most every ten minutes.
    reply["aiDue"] = (project.ai_maps && map.ai_fingerprint != print && now() - map.ai_at > 600_000).into();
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
    let outcome = map_scan(app, &project, session.as_ref()).and_then(|(scan, print)| {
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
                Ok(layer) => { map.ai = Some(layer); map.ai_error.clear(); map.fingerprint.clear(); }
                Err(e) => { crate::log::warn("map.ai_failed", json!({"owner": owner, "error": e})); map.ai_error = e; }
            }
            crate::map::save(&app.dir, owner, &map)
        })
    };
    app.mapping.lock().unwrap().remove(owner);
    result?;
    map_get(app, owner, false)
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
