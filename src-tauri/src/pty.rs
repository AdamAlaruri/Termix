//! ConPTY sessions, the background session host that keeps them alive, and shell detection.
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, PtySize};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::sync::mpsc::{sync_channel, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{ClientOptions, ServerOptions};
use tokio::sync::{mpsc, oneshot};

pub const NO_WINDOW: u32 = 0x0800_0000;
const DETACHED: u32 = 0x0000_0008;
const RING: usize = 400_000;

#[derive(Serialize, Deserialize, Clone)]
pub struct Shell { pub id: String, pub name: String, pub path: String, pub args: Vec<String> }

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Launch { pub file: String, pub args: Vec<String>, pub cwd: String, pub env: HashMap<String, String>, pub shell_id: String }

pub enum Output { Data(String, String), Exit(String, i32) }

/// The caller never waits on a console: input is queued for a writer thread and the newest size for a resize
/// thread, which also owns the console handle and so is the one that closes it. A shell that stops reading
/// therefore stalls only itself.
struct Session { size: Arc<Mutex<Option<PtySize>>>, wake: SyncSender<()>, input: SyncSender<Vec<u8>>, killer: Box<dyn ChildKiller + Send + Sync>, pid: u32, serial: u64, ring: String, shell_id: String, cwd: String }

/// Input chunks that may wait for one terminal before more is dropped.
const INPUT_QUEUE: usize = 1024;
pub const OUTPUT_QUEUE: usize = 256;

#[derive(Clone)]
pub struct Ptys { map: Arc<Mutex<(u64, HashMap<String, Session>)>>, out: mpsc::Sender<Output> }

fn trim_front(s: &mut String, max: usize) {
    if s.len() > max {
        let mut cut = s.len() - max;
        while !s.is_char_boundary(cut) { cut += 1; }
        s.drain(..cut);
    }
}

impl Ptys {
    pub fn new(out: mpsc::Sender<Output>) -> Self { Self { map: Default::default(), out } }

    /// Returns {pid, shellId, cwd}, plus attached and replay for a session that is already running.
    pub fn spawn(&self, id: &str, l: &Launch, cols: u16, rows: u16, reattach: bool) -> Result<Value, String> {
        if reattach {
            if let Some(s) = self.map.lock().unwrap().1.get(id) {
                return Ok(json!({"pid": s.pid, "shellId": s.shell_id, "cwd": s.cwd, "attached": true, "replay": s.ring}));
            }
        }
        self.kill(id);
        let err = |e: &dyn std::fmt::Display| e.to_string();
        let pair = native_pty_system().openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| err(&e))?;
        let mut cmd = CommandBuilder::new(&l.file);
        cmd.args(&l.args);
        cmd.env_clear();
        for (k, v) in &l.env { cmd.env(k, v); }
        cmd.cwd(&l.cwd);
        let mut child = pair.slave.spawn_command(cmd).map_err(|e| err(&e))?;
        let mut reader = pair.master.try_clone_reader().map_err(|e| err(&e))?;
        let mut writer = pair.master.take_writer().map_err(|e| err(&e))?;
        let (input, queued) = sync_channel::<Vec<u8>>(INPUT_QUEUE);
        // Ends when the session is removed from the map, which drops the sender.
        std::thread::spawn(move || while let Ok(data) = queued.recv() { if writer.write_all(&data).and_then(|_| writer.flush()).is_err() { break; } });
        let pid = child.process_id().unwrap_or(0);
        let size: Arc<Mutex<Option<PtySize>>> = Default::default();
        let (wake, woken) = sync_channel::<()>(1);
        let (latest, master) = (size.clone(), pair.master);
        std::thread::spawn(move || while woken.recv().is_ok() {
            let next = latest.lock().unwrap().take();
            if let Some(next) = next { let _ = master.resize(next); }
        });
        let serial = {
            let mut m = self.map.lock().unwrap();
            m.0 += 1;
            let serial = m.0;
            m.1.insert(id.into(), Session { size, wake, input, killer: child.clone_killer(), pid, serial, ring: String::new(), shell_id: l.shell_id.clone(), cwd: l.cwd.clone() });
            serial
        };
        let (me, key) = (self.clone(), id.to_string());
        std::thread::spawn(move || {
            let mut buf = [0u8; 16384];
            let mut pending = Vec::new();
            while let Ok(n) = reader.read(&mut buf) {
                if n == 0 { break; }
                pending.extend_from_slice(&buf[..n]);
                // Hold back a UTF-8 sequence that is split across reads.
                let valid = match std::str::from_utf8(&pending) { Ok(_) => pending.len(), Err(e) if e.error_len().is_none() => e.valid_up_to(), Err(_) => pending.len() };
                if valid == 0 { continue; }
                let text = String::from_utf8_lossy(&pending[..valid]).into_owned();
                pending.drain(..valid);
                match me.map.lock().unwrap().1.get_mut(&key) {
                    Some(s) if s.serial == serial => { s.ring.push_str(&text); trim_front(&mut s.ring, RING); }
                    _ => break,
                }
                // Waits when the window is behind, which in turn slows the program down.
                if me.out.blocking_send(Output::Data(key.clone(), text)).is_err() { break; }
            }
        });
        let (me, key) = (self.clone(), id.to_string());
        std::thread::spawn(move || {
            let code = child.wait().map(|s| s.exit_code() as i32).unwrap_or(-1);
            std::thread::sleep(std::time::Duration::from_millis(100)); // let the last output arrive
            let gone = {
                let mut m = me.map.lock().unwrap();
                if m.1.get(&key).is_some_and(|s| s.serial == serial) { m.1.remove(&key) } else { None }
            };
            // Closing the console can wait for its output to drain, so it happens after the lock is released.
            if gone.is_some() { let _ = me.out.blocking_send(Output::Exit(key, code)); }
        });
        Ok(json!({"pid": pid, "shellId": l.shell_id, "cwd": l.cwd}))
    }

    pub fn write(&self, id: &str, data: &str) {
        let Some(input) = self.map.lock().unwrap().1.get(id).map(|s| s.input.clone()) else { return };
        if let Err(TrySendError::Full(_)) = input.try_send(data.as_bytes().to_vec()) { crate::log::warn("pty.input_dropped", json!({"surface": id})); }
    }
    pub fn resize(&self, id: &str, cols: u16, rows: u16) {
        let Some((size, wake)) = self.map.lock().unwrap().1.get(id).map(|s| (s.size.clone(), s.wake.clone())) else { return };
        *size.lock().unwrap() = Some(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
        let _ = wake.try_send(()); // a full queue means a wake-up is already on its way
    }
    /// Ends the shell and everything it started, so agents and dev servers do not linger.
    pub fn kill(&self, id: &str) {
        let s = self.map.lock().unwrap().1.remove(id);
        if let Some(mut s) = s {
            std::thread::spawn(move || {
                if s.pid != 0 { let _ = std::process::Command::new("taskkill").args(["/pid", &s.pid.to_string(), "/t", "/f"]).creation_flags(NO_WINDOW).output(); }
                let _ = s.killer.kill();
            });
        }
    }
    /// For shutdown: waits until the processes are gone.
    pub fn kill_all(&self) {
        let all: Vec<Session> = { let mut m = self.map.lock().unwrap(); std::mem::take(&mut m.1).into_values().collect() };
        for mut s in all {
            if s.pid != 0 { let _ = std::process::Command::new("taskkill").args(["/pid", &s.pid.to_string(), "/t", "/f"]).creation_flags(NO_WINDOW).output(); }
            let _ = s.killer.kill();
        }
    }
    pub fn pids(&self) -> Vec<(String, u32)> { self.map.lock().unwrap().1.iter().map(|(k, s)| (k.clone(), s.pid)).collect() }
}

/// The `--ptyhost` process. One authenticated client at a time; exits after 30 idle seconds.
pub async fn host(pipe: &str, token_file: &str) {
    let token = std::fs::read_to_string(token_file).unwrap_or_default().trim().to_string();
    let (tx, mut rx) = mpsc::channel(OUTPUT_QUEUE);
    let ptys = Ptys::new(tx);
    let client: Arc<Mutex<Option<(u64, mpsc::UnboundedSender<String>)>>> = Default::default();
    let c = client.clone();
    tokio::spawn(async move {
        while let Some(o) = rx.recv().await {
            let msg = match o { Output::Data(id, data) => json!({"type": "data", "id": id, "data": data}), Output::Exit(id, code) => json!({"type": "exit", "id": id, "code": code}) };
            if let Some((_, c)) = c.lock().unwrap().as_ref() { let _ = c.send(msg.to_string()); }
        }
    });
    let Ok(mut server) = ServerOptions::new().first_pipe_instance(true).create(pipe) else { return };
    let mut serial = 0;
    loop {
        let idle = client.lock().unwrap().is_none() && ptys.pids().is_empty();
        tokio::select! {
            r = server.connect() => if r.is_err() { return },
            _ = tokio::time::sleep(std::time::Duration::from_secs(30)) => { if idle && client.lock().unwrap().is_none() { return } continue }
        }
        let conn = server;
        server = match ServerOptions::new().create(pipe) { Ok(s) => s, Err(_) => return };
        serial += 1;
        let (ptys, client, token, serial) = (ptys.clone(), client.clone(), token.clone(), serial);
        tokio::spawn(async move {
            let (read, mut write) = tokio::io::split(conn);
            let mut lines = BufReader::new(read).lines();
            let hello = lines.next_line().await.ok().flatten().and_then(|l| serde_json::from_str::<Value>(&l).ok());
            if hello.and_then(|h| h["token"].as_str().map(|t| t == token)) != Some(true) { return; }
            let (tx, mut rx) = mpsc::unbounded_channel::<String>();
            *client.lock().unwrap() = Some((serial, tx.clone()));
            tokio::spawn(async move { while let Some(l) = rx.recv().await { if write.write_all(format!("{l}\n").as_bytes()).await.is_err() { break; } } });
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(m) = serde_json::from_str::<Value>(&line) else { break };
                let id = m["id"].as_str().unwrap_or_default();
                let size = |k: &str| m[k].as_u64().unwrap_or(1) as u16;
                match m["type"].as_str().unwrap_or_default() {
                    "spawn" => {
                        let r = match serde_json::from_value::<Launch>(m["launch"].clone()) { Ok(l) => ptys.spawn(id, &l, size("cols"), size("rows"), true), Err(e) => Err(e.to_string()) };
                        let _ = tx.send(json!({"type": "reply", "req": m["req"], "value": r.unwrap_or_else(|e| json!({"error": e}))}).to_string());
                    }
                    "write" => ptys.write(id, m["data"].as_str().unwrap_or_default()),
                    "resize" => ptys.resize(id, size("cols"), size("rows")),
                    "kill" => ptys.kill(id),
                    "list" => { let _ = tx.send(json!({"type": "reply", "req": m["req"], "value": ptys.pids()}).to_string()); }
                    "shutdown" => { ptys.kill_all(); std::process::exit(0) }
                    _ => {}
                }
            }
            let mut c = client.lock().unwrap();
            if c.as_ref().is_some_and(|(s, _)| *s == serial) { *c = None; }
        });
    }
}

/// The app's view of all sessions: local ones and those in the host.
pub struct Manager {
    local: Ptys,
    out: mpsc::Sender<Output>,
    host: Mutex<Option<mpsc::UnboundedSender<String>>>,
    remote: Mutex<HashMap<String, u32>>,
    waiting: Mutex<(u64, HashMap<u64, oneshot::Sender<Value>>)>,
}

impl Manager {
    pub fn new(out: mpsc::Sender<Output>) -> Arc<Self> {
        Arc::new(Self { local: Ptys::new(out.clone()), out, host: Default::default(), remote: Default::default(), waiting: Default::default() })
    }

    /// Connects to the host, starting it if needed. Returns the sessions that are still alive.
    pub async fn connect(self: &Arc<Self>, pipe: &str, token_file: &Path) -> Vec<String> {
        let mut conn = ClientOptions::new().open(pipe).ok();
        if conn.is_none() {
            let Ok(exe) = std::env::current_exe() else { return vec![] };
            let _ = std::process::Command::new(exe).args(["--ptyhost", pipe]).arg(token_file).creation_flags(DETACHED | NO_WINDOW).spawn();
            for _ in 0..40 {
                tokio::time::sleep(std::time::Duration::from_millis(150)).await;
                conn = ClientOptions::new().open(pipe).ok();
                if conn.is_some() { break; }
            }
        }
        let Some(conn) = conn else { return vec![] };
        let (read, mut write) = tokio::io::split(conn);
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
        tokio::spawn(async move { while let Some(l) = rx.recv().await { if write.write_all(format!("{l}\n").as_bytes()).await.is_err() { break; } } });
        let token = std::fs::read_to_string(token_file).unwrap_or_default();
        let _ = tx.send(json!({"token": token.trim()}).to_string());
        *self.host.lock().unwrap() = Some(tx);
        let me = self.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(read).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(mut m) = serde_json::from_str::<Value>(&line) else { continue };
                let id = m["id"].as_str().unwrap_or_default().to_string();
                match m["type"].as_str() {
                    Some("data") => { let _ = me.out.send(Output::Data(id, m["data"].as_str().unwrap_or_default().into())).await; }
                    Some("exit") => { me.remote.lock().unwrap().remove(&id); let _ = me.out.send(Output::Exit(id, m["code"].as_i64().unwrap_or(-1) as i32)).await; }
                    _ => if let Some(w) = me.waiting.lock().unwrap().1.remove(&m["req"].as_u64().unwrap_or(0)) { let _ = w.send(m["value"].take()); },
                }
            }
            me.host.lock().unwrap().take();
            let lost = std::mem::take(&mut *me.remote.lock().unwrap());
            for (id, _) in lost { let _ = me.out.send(Output::Exit(id, -1)).await; }
        });
        let list = self.ask(json!({"type": "list"})).await;
        let mut remote = self.remote.lock().unwrap();
        for s in list.as_array().into_iter().flatten() {
            if let Some(id) = s[0].as_str() { remote.insert(id.into(), s[1].as_u64().unwrap_or(0) as u32); }
        }
        remote.keys().cloned().collect()
    }

    fn send(&self, m: Value) { if let Some(h) = self.host.lock().unwrap().as_ref() { let _ = h.send(m.to_string()); } }

    async fn ask(&self, mut m: Value) -> Value {
        let (tx, rx) = oneshot::channel();
        {
            let mut w = self.waiting.lock().unwrap();
            w.0 += 1;
            m["req"] = w.0.into();
            let req = w.0;
            w.1.insert(req, tx);
        }
        self.send(m);
        tokio::time::timeout(std::time::Duration::from_secs(10), rx).await.ok().and_then(Result::ok).unwrap_or_else(|| json!({"error": "session host did not answer"}))
    }

    pub async fn spawn(&self, id: &str, l: Launch, cols: u16, rows: u16, persistent: bool) -> Value {
        let (cols, rows) = (cols.max(2), rows.max(1));
        let hosted = self.host.lock().unwrap().is_some() && (persistent || self.remote.lock().unwrap().contains_key(id));
        if !hosted { return self.local.spawn(id, &l, cols, rows, false).unwrap_or_else(|e| json!({"error": e})); }
        let r = self.ask(json!({"type": "spawn", "id": id, "launch": l, "cols": cols, "rows": rows})).await;
        if let Some(pid) = r["pid"].as_u64() { self.remote.lock().unwrap().insert(id.into(), pid as u32); }
        r
    }
    fn hosted(&self, id: &str) -> bool { self.remote.lock().unwrap().contains_key(id) }
    pub fn write(&self, id: &str, data: &str) { if self.hosted(id) { self.send(json!({"type": "write", "id": id, "data": data})) } else { self.local.write(id, data) } }
    pub fn resize(&self, id: &str, c: u16, r: u16) {
        if c < 2 || r < 1 { return; }
        if self.hosted(id) { self.send(json!({"type": "resize", "id": id, "cols": c, "rows": r})) } else { self.local.resize(id, c, r) }
    }
    pub fn kill(&self, id: &str) { if self.remote.lock().unwrap().remove(id).is_some() { self.send(json!({"type": "kill", "id": id})) } else { self.local.kill(id) } }
    pub fn pids(&self) -> Vec<(String, u32)> {
        let mut v = self.local.pids();
        v.extend(self.remote.lock().unwrap().iter().map(|(k, p)| (k.clone(), *p)));
        v
    }
    /// Ends in-process sessions; hosted ones keep running unless `all`.
    pub fn close(&self, all: bool) { self.local.kill_all(); if all { self.send(json!({"type": "shutdown"})); } }
}

fn on_path(exe: &str) -> Option<String> {
    // symlink_metadata: Store-installed pwsh is an alias that metadata() cannot follow.
    std::env::split_paths(&std::env::var_os("PATH")?).map(|d| d.join(exe)).find(|p| p.symlink_metadata().is_ok()).map(|p| p.to_string_lossy().into_owned())
}

pub fn detect_shells() -> Vec<Shell> {
    let var = |k: &str| std::env::var(k).unwrap_or_default();
    let sys = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    let shell = |id: &str, name: &str, path: String, args: &[&str]| Shell { id: id.into(), name: name.into(), path, args: args.iter().map(|a| a.to_string()).collect() };
    let mut out = vec![];
    let pwsh7 = format!("{}\\PowerShell\\7\\pwsh.exe", var("ProgramFiles"));
    if let Some(p) = on_path("pwsh.exe").or_else(|| Path::new(&pwsh7).exists().then_some(pwsh7)) { out.push(shell("pwsh", "PowerShell 7", p, &["-NoLogo"])); }
    out.push(shell("powershell", "Windows PowerShell", format!("{sys}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"), &["-NoLogo"]));
    out.push(shell("cmd", "Command Prompt", format!("{sys}\\System32\\cmd.exe"), &[]));
    let git = on_path("git.exe").and_then(|g| Path::new(&g).parent()?.parent().map(|p| p.to_string_lossy().into_owned()));
    let roots = [git.unwrap_or_default(), format!("{}\\Git", var("ProgramFiles")), format!("{}\\Programs\\Git", var("LOCALAPPDATA"))];
    if let Some(b) = roots.iter().filter(|r| !r.is_empty()).map(|r| format!("{r}\\bin\\bash.exe")).find(|p| Path::new(p).exists()) {
        out.push(shell("gitbash", "Git Bash", b, &["--login", "-i"]));
    }
    let wsl = format!("{sys}\\System32\\wsl.exe");
    if let Ok(o) = std::process::Command::new(&wsl).args(["-l", "-q"]).creation_flags(NO_WINDOW).output() {
        if o.status.success() {
            let wide: Vec<u16> = o.stdout.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
            for d in String::from_utf16_lossy(&wide).lines().map(|l| l.trim_matches(['\0', ' ', '\r'])).filter(|d| !d.is_empty() && !d.starts_with("docker-desktop")) {
                out.push(shell(&format!("wsl:{d}"), &format!("WSL: {d}"), wsl.clone(), &["-d", d]));
            }
        }
    }
    out
}

const PS_HOOK: &str = r#"
$global:__termixPrompt = $function:prompt
$global:__termixLast = -1
function global:prompt {
  $ok = $?
  $code = if ($ok) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }
  $e = [char]27; $b = [char]7
  $out = ''
  $h = Get-History -Count 1
  if ($h -and $h.Id -ne $global:__termixLast) {
    $global:__termixLast = $h.Id
    $out += "$e]633;E;$([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($h.CommandLine)))$b"
  }
  $out += "$e]133;D;$code$b"
  $loc = $executionContext.SessionState.Path.CurrentLocation
  if ($loc.Provider.Name -eq 'FileSystem') { $out += "$e]9;9;$($loc.ProviderPath)$b" }
  $out + (& $global:__termixPrompt)
}
"#;

fn bash_hook(to_win: &str) -> String {
    format!(r#"__tx=$?; printf "\033]633;E;%s\007\033]133;D;%s\007\033]9;9;%s\007" "$(HISTTIMEFORMAT= history 1 | sed 's/^ *[0-9]* *//' | base64 -w0)" "$__tx" "$({to_win} -w "$PWD")""#)
}

pub fn split_args(text: &str) -> Vec<String> {
    let re = regex::Regex::new(r#""([^"]*)"|(\S+)"#).unwrap();
    re.captures_iter(text).map(|c| c.get(1).or(c.get(2)).unwrap().as_str().to_string()).collect()
}

/// Builds the process to start for a terminal tab. `o` is SpawnOptions, `profile` a TerminalProfile or null.
pub fn launch_spec(shells: &[Shell], o: &Value, profile: &Value, extra: Vec<(&str, String)>) -> Launch {
    let text = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(str::to_string);
    let wanted = text(&profile["shellId"]).or_else(|| text(&o["shellId"]));
    let shell = shells.iter().find(|s| Some(&s.id) == wanted.as_ref()).unwrap_or(&shells[0]);
    let custom = text(&profile["path"]);
    let cwd = text(&o["cwd"]).or_else(|| text(&profile["cwd"])).filter(|c| Path::new(c).is_dir()).unwrap_or_else(|| std::env::var("USERPROFILE").unwrap_or_default());
    let mut env: HashMap<String, String> = std::env::vars().collect();
    let set = |env: &mut HashMap<String, String>, k: &str, v: String| {
        env.retain(|key, _| !key.eq_ignore_ascii_case(k)); // Windows variable names ignore case
        env.insert(k.into(), v);
    };
    for (k, v) in profile["env"].as_object().into_iter().flatten() { set(&mut env, k, v.as_str().unwrap_or_default().into()); }
    for (k, v) in extra { set(&mut env, k, v); }
    set(&mut env, "TERM_PROGRAM", "termix".into());
    set(&mut env, "COLORTERM", "truecolor".into());
    let mut args = if custom.is_some() { vec![] } else { shell.args.clone() };
    args.extend(split_args(profile["args"].as_str().unwrap_or_default()));
    let id = if custom.is_some() { "custom".to_string() } else { shell.id.clone() };
    if id == "pwsh" || id == "powershell" {
        let wide: Vec<u8> = PS_HOOK.encode_utf16().flat_map(u16::to_le_bytes).collect();
        args.extend(["-NoExit".into(), "-EncodedCommand".into(), base64::Engine::encode(&base64::engine::general_purpose::STANDARD, wide)]);
        if id == "powershell" { env.retain(|k, _| !k.eq_ignore_ascii_case("PSModulePath")); }
    } else if id == "cmd" {
        let prompt = env.get("PROMPT").cloned().unwrap_or_else(|| "$P$G".into());
        set(&mut env, "PROMPT", format!("$e]9;9;$P$e\\{prompt}"));
    } else if id == "gitbash" {
        set(&mut env, "CHERE_INVOKING", "1".into());
        set(&mut env, "PROMPT_COMMAND", bash_hook("cygpath"));
    } else if id.starts_with("wsl:") {
        set(&mut env, "PROMPT_COMMAND", bash_hook("wslpath"));
        let forward = "PROMPT_COMMAND:TERM_PROGRAM:COLORTERM:TERMIX_SURFACE_ID:TERMIX_WORKSPACE_ID";
        let list = env.get("WSLENV").map_or(forward.to_string(), |w| format!("{w}:{forward}"));
        set(&mut env, "WSLENV", list);
        args.extend(["--cd".into(), cwd.clone()]);
    }
    Launch { file: custom.unwrap_or_else(|| shell.path.clone()), args, cwd, env, shell_id: shell.id.clone() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn cmd() -> Launch {
        let root = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        Launch { file: format!("{root}\\System32\\cmd.exe"), args: vec![], cwd: std::env::temp_dir().to_string_lossy().into_owned(), env: std::env::vars().collect(), shell_id: "cmd".into() }
    }

    /// Reads output, answering the cursor query ConPTY sends at start, until `want` appears.
    fn until(ptys: &Ptys, rx: &mut mpsc::Receiver<Output>, id: &str, want: &str) -> bool {
        let start = Instant::now();
        let mut seen = String::new();
        while start.elapsed() < Duration::from_secs(20) {
            match rx.try_recv() {
                Ok(Output::Data(who, data)) if who == id => {
                    if data.contains("\x1b[6n") { ptys.write(id, "\x1b[1;1R"); }
                    seen.push_str(&data);
                    if seen.contains(want) { return true; }
                }
                Ok(_) => {}
                Err(_) => std::thread::sleep(Duration::from_millis(10)),
            }
        }
        false
    }

    #[test]
    fn spawn_write_reattach_and_kill() {
        let (tx, mut rx) = mpsc::channel(OUTPUT_QUEUE);
        let ptys = Ptys::new(tx);
        ptys.spawn("a", &cmd(), 80, 24, false).unwrap();
        ptys.write("a", "echo termix-%RANDOM%-ok\r");
        assert!(until(&ptys, &mut rx, "a", "-ok"));
        let again = ptys.spawn("a", &cmd(), 80, 24, true).unwrap();
        assert_eq!(again["attached"], true);
        ptys.kill("a");
        assert!(ptys.pids().is_empty());
    }

    /// Every shell the menu offers must start, take input and be cleaned up.
    #[test]
    fn every_installed_shell_runs() {
        for found in detect_shells() {
            let (tx, mut rx) = mpsc::channel(OUTPUT_QUEUE);
            let ptys = Ptys::new(tx);
            let launch = Launch { file: found.path.clone(), args: found.args.clone(), shell_id: found.id.clone(), ..cmd() };
            ptys.spawn("s", &launch, 120, 24, false).unwrap_or_else(|e| panic!("{}: {e}", found.name));
            // The quotes are removed by the shell, so the echoed command line does not match.
            ptys.write("s", "echo ter''mix-ran\r");
            let want = if found.id == "cmd" { "ter''mix-ran" } else { "termix-ran" };
            assert!(until(&ptys, &mut rx, "s", want), "{} did not answer", found.name);
            println!("shell ok: {}", found.name);
            ptys.kill("s");
            assert!(ptys.pids().is_empty());
        }
    }

    #[test]
    fn a_flooded_terminal_never_blocks_the_caller() {
        let (tx, mut rx) = mpsc::channel(OUTPUT_QUEUE);
        let ptys = Ptys::new(tx);
        ptys.spawn("busy", &cmd(), 80, 24, false).unwrap();
        ptys.spawn("other", &cmd(), 80, 24, false).unwrap();
        ptys.write("busy", "ping -n 30 127.0.0.1 > nul\r");
        let big = "x".repeat(64 * 1024);
        let start = Instant::now();
        for i in 0..2000 { ptys.write("busy", &big); ptys.resize("busy", 80 + (i % 5), 24); }
        assert!(start.elapsed() < Duration::from_secs(10), "took {:?}", start.elapsed());
        ptys.write("other", "echo still-%OS%\r");
        assert!(until(&ptys, &mut rx, "other", "still-Windows_NT"));
        ptys.kill_all();
        assert!(ptys.pids().is_empty());
    }
}
