//! Runs tasks as real child processes in dependency order and records what happened.
use crate::db::{now, Db};
use crate::pty::NO_WINDOW;
use crate::{services, Emit};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

pub struct Engine {
    db: Arc<Mutex<Db>>,
    emit: Emit,
    /// Newest last. Each run is the WorkflowRun object the renderer knows.
    runs: Mutex<Vec<Value>>,
    children: Mutex<HashMap<String, u32>>,
    concurrency: Box<dyn Fn() -> usize + Send + Sync>,
}

fn s<'a>(v: &'a Value) -> &'a str { v.as_str().unwrap_or_default() }
fn tail(text: &str, n: usize) -> String { text.chars().skip(text.chars().count().saturating_sub(n)).collect() }
fn taskkill(pid: u32) { let _ = Command::new("taskkill").args(["/pid", &pid.to_string(), "/t", "/f"]).creation_flags(NO_WINDOW).output(); }

/// `when` runs a task only if an earlier task's output does, or does not, contain a text.
fn condition_met(run: &Value, when: &Value) -> bool {
    if when.is_null() { return true; }
    let found = s(&run["tasks"][s(&when["task"])]["output"]).to_lowercase().contains(&s(&when["contains"]).to_lowercase());
    found != (when["not"] == true)
}

/// The non-interactive command for one task. Prompts go through stdin or a file, never the command line.
fn headless(task: &Value, profile: &Value, prompt: &str) -> Result<(Command, String, Option<std::path::PathBuf>), String> {
    if s(&task["kind"]) == "shell" {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", prompt]);
        return Ok((c, String::new(), None));
    }
    let safe = Regex::new(r"^[\w .,:/\\@=()*-]*$").unwrap();
    for k in ["model", "tools", "permissions"] {
        if !safe.is_match(s(&profile[k])) { return Err(format!("unsupported characters in \"{}\"", s(&profile[k]))); }
    }
    let text = [s(&profile["instructions"]), prompt].iter().filter(|p| !p.is_empty()).cloned().collect::<Vec<_>>().join("\n\n");
    let flag = |args: &mut Vec<String>, name: &str, v: &str| if !v.is_empty() { args.extend([name.into(), v.into()]) };
    let cli = profile["cli"].as_str().unwrap_or("claude");
    let mut args: Vec<String> = match cli {
        "claude" => vec!["claude".into(), "-p".into()],
        "codex" => vec!["codex".into(), "exec".into()],
        "gemini" => vec!["gemini".into()],
        "aider" => vec!["aider".into()],
        "opencode" => vec!["opencode".into(), "run".into()],
        _ => {
            if s(&profile["command"]).is_empty() { return Err("the custom profile has no command".into()); }
            vec![s(&profile["command"]).into()]
        }
    };
    if cli != "custom" { flag(&mut args, "--model", s(&profile["model"])); }
    if cli == "claude" {
        flag(&mut args, "--allowedTools", s(&profile["tools"]));
        flag(&mut args, "--permission-mode", s(&profile["permissions"]));
    }
    if cli == "codex" { args.push("-".into()); }
    let mut file = None;
    if cli == "aider" {
        let f = std::env::temp_dir().join(format!("termix-task-{}.txt", services::random_hex(8)));
        std::fs::write(&f, &text).map_err(|e| e.to_string())?;
        flag(&mut args, "--message-file", &f.to_string_lossy());
        file = Some(f);
    }
    let mut c = Command::new("cmd.exe");
    c.args(["/d", "/c"]).args(&args);
    Ok((c, if cli == "aider" { String::new() } else { text }, file))
}

impl Engine {
    pub fn new(db: Arc<Mutex<Db>>, emit: Emit, concurrency: Box<dyn Fn() -> usize + Send + Sync>) -> Arc<Self> {
        let mut runs: Vec<Value> = db.lock().unwrap().get("runs").as_array().cloned().unwrap_or_default();
        runs.reverse();
        for run in &mut runs {
            // Processes from an earlier app run are gone, so do not claim they still run.
            if ["running", "paused"].contains(&s(&run["status"])) {
                run["status"] = "interrupted".into();
                for t in run["tasks"].as_object_mut().into_iter().flatten().map(|x| x.1) {
                    if ["running", "queued", "pending"].contains(&s(&t["status"])) { t["status"] = "cancelled".into(); }
                }
            }
        }
        Arc::new(Self { db, emit, runs: Mutex::new(runs), children: Default::default(), concurrency })
    }

    pub fn list(&self) -> Value { Value::Array(self.runs.lock().unwrap().iter().rev().cloned().collect()) }

    fn log(&self, run: &Value, kind: &str, title: String, detail: Value) {
        let e = json!({"time": now(), "type": kind, "title": title, "detail": detail, "project": run["cwd"]});
        self.db.lock().unwrap().add_event(&e);
        (self.emit)("activity", vec![e]);
    }

    fn save(&self, runs: &[Value], run: &Value) {
        let kept: Vec<Value> = runs.iter().rev().take(30).map(|r| {
            let mut r = r.clone();
            for t in r["tasks"].as_object_mut().into_iter().flatten().map(|x| x.1) { t["output"] = tail(s(&t["output"]), 8000).into(); }
            r
        }).collect();
        self.db.lock().unwrap().set("runs", &Value::Array(kept));
        (self.emit)("workflow", vec![run.clone()]);
    }

    pub fn start(self: &Arc<Self>, workflow: Value, cwd: String) -> Result<Value, String> {
        let tasks = workflow["tasks"].as_array().cloned().ok_or("not a workflow")?;
        let ids: Vec<&str> = tasks.iter().map(|t| s(&t["id"])).collect();
        let mut done: Vec<&str> = vec![];
        while done.len() < tasks.len() {
            let before = done.len();
            for t in &tasks {
                let ready = t["deps"].as_array().into_iter().flatten().all(|d| done.contains(&s(d)) || !ids.contains(&s(d)));
                if ready && !done.contains(&s(&t["id"])) { done.push(s(&t["id"])); }
            }
            if done.len() == before { return Err("The workflow has a dependency cycle".into()); }
        }
        let states: serde_json::Map<String, Value> = ids.iter().map(|id| (id.to_string(), json!({"id": id, "status": "pending", "attempts": 0, "output": ""}))).collect();
        let id = services::random_hex(16);
        let run = json!({"id": id, "workflowId": workflow["id"], "name": workflow["name"], "started": now(), "status": "running", "workflow": workflow, "cwd": cwd, "tasks": states});
        self.runs.lock().unwrap().push(run.clone());
        self.log(&run, "workflow.started", format!("Workflow started: {}", s(&run["name"])), Value::Null);
        self.schedule(&id);
        Ok(run)
    }

    fn with<T>(&self, id: &str, f: impl FnOnce(&mut Value) -> T) -> Option<T> {
        self.runs.lock().unwrap().iter_mut().find(|r| s(&r["id"]) == id).map(f)
    }

    pub fn pause(&self, id: &str) { self.with(id, |r| if r["status"] == "running" { r["status"] = "paused".into() }); self.publish(id); }
    pub fn resume(self: &Arc<Self>, id: &str) { self.with(id, |r| if r["status"] == "paused" { r["status"] = "running".into() }); self.schedule(id); }

    fn publish(&self, id: &str) {
        let runs = self.runs.lock().unwrap().clone();
        if let Some(r) = runs.iter().find(|r| s(&r["id"]) == id) { self.save(&runs, r); }
    }

    pub fn cancel(self: &Arc<Self>, id: &str, task: Option<&str>) {
        let children = self.children.lock().unwrap().clone();
        let done = self.with(id, |run| {
            for (tid, t) in run["tasks"].as_object_mut().into_iter().flatten() {
                if task.is_some_and(|x| x != tid) { continue; }
                if t["status"] == "pending" || t["status"] == "running" {
                    t["status"] = "cancelled".into();
                    if let Some(pid) = children.get(&format!("{id}:{tid}")) { taskkill(*pid); }
                }
            }
            if task.is_none() { run["status"] = "cancelled".into(); run["ended"] = now().into(); }
            run.clone()
        });
        let Some(run) = done else { return };
        if task.is_none() {
            self.log(&run, "workflow.cancelled", format!("Workflow cancelled: {}", s(&run["name"])), Value::Null);
            self.publish(id);
        } else { self.schedule(id); }
    }

    pub fn retry(self: &Arc<Self>, id: &str, task: &str) {
        self.with(id, |run| {
            if !["failed", "cancelled", "skipped"].contains(&s(&run["tasks"][task]["status"])) { return; }
            run["tasks"][task] = json!({"id": task, "status": "pending", "attempts": 0, "output": ""});
            for t in run["tasks"].as_object_mut().into_iter().flatten().map(|x| x.1) { if t["status"] == "skipped" { t["status"] = "pending".into(); } }
            run["status"] = "running".into();
            run["ended"] = Value::Null;
        });
        self.schedule(id);
    }

    pub fn stop_all(self: &Arc<Self>) {
        let active: Vec<String> = self.runs.lock().unwrap().iter().filter(|r| r["status"] == "running" || r["status"] == "paused").map(|r| s(&r["id"]).to_string()).collect();
        for id in active { self.cancel(&id, None); }
    }

    fn schedule(self: &Arc<Self>, id: &str) {
        let mut start = vec![];
        let finished = self.with(id, |run| {
            if run["status"] != "running" { return None; }
            let tasks = run["workflow"]["tasks"].as_array().cloned().unwrap_or_default();
            let status = |run: &Value, d: &Value| s(&run["tasks"][s(d)]["status"]).to_string();
            loop {
                let mut changed = false;
                for t in &tasks {
                    let id = s(&t["id"]);
                    if run["tasks"][id]["status"] != "pending" { continue; }
                    let deps: Vec<&Value> = t["deps"].as_array().into_iter().flatten().collect();
                    let blocked = deps.iter().any(|d| ["failed", "cancelled"].contains(&status(run, d).as_str()) || (status(run, d) == "skipped" && run["tasks"][s(d)]["unmet"] != true));
                    // A branch not taken is not a failure: a join still runs if any branch did.
                    let untaken = !deps.is_empty() && deps.iter().all(|d| run["tasks"][s(d)]["unmet"] == true);
                    let settled = deps.iter().all(|d| ["", "succeeded", "skipped"].contains(&status(run, d).as_str()));
                    let unmet = untaken || (settled && !condition_met(run, &t["when"]));
                    if blocked || unmet {
                        run["tasks"][id]["status"] = "skipped".into();
                        if unmet && !blocked { run["tasks"][id]["unmet"] = true.into(); }
                        changed = true;
                    }
                }
                if !changed { break; }
            }
            let mut active = run["tasks"].as_object().into_iter().flatten().filter(|x| x.1["status"] == "running").count();
            for t in &tasks {
                if active >= (self.concurrency)() { break; }
                let id = s(&t["id"]);
                let ready = t["deps"].as_array().into_iter().flatten().all(|d| ["", "succeeded"].contains(&status(run, d).as_str()) || run["tasks"][s(d)]["unmet"] == true);
                if run["tasks"][id]["status"] != "pending" || !ready { continue; }
                let state = &mut run["tasks"][id];
                state["status"] = "running".into();
                state["attempts"] = (state["attempts"].as_u64().unwrap_or(0) + 1).into();
                state["started"] = now().into();
                state["output"] = "".into();
                start.push(t.clone());
                active += 1;
            }
            let all: Vec<String> = run["tasks"].as_object().into_iter().flatten().map(|x| s(&x.1["status"]).to_string()).collect();
            if all.iter().any(|x| x == "running" || x == "pending") { return None; }
            let ok = run["tasks"].as_object().into_iter().flatten().all(|x| x.1["status"] == "succeeded" || x.1["unmet"] == true);
            run["status"] = if ok { "succeeded" } else { "failed" }.into();
            run["ended"] = now().into();
            Some(run.clone())
        }).flatten();
        if let Some(run) = finished {
            let ok = run["status"] == "succeeded";
            self.log(&run, if ok { "workflow.completed" } else { "workflow.failed" }, format!("Workflow {}: {}", s(&run["status"]), s(&run["name"])), Value::Null);
        }
        self.publish(id);
        for t in start { self.launch(id, t); }
    }

    fn launch(self: &Arc<Self>, id: &str, task: Value) {
        let Some(run) = self.with(id, |r| r.clone()) else { return };
        let (profiles, secrets) = { let db = self.db.lock().unwrap(); (db.get("profiles"), db.get("secrets")) };
        let profile = profiles.as_array().into_iter().flatten().find(|p| p["id"] == task["profileId"]).cloned().unwrap_or_default();
        let deps: Vec<&str> = task["deps"].as_array().into_iter().flatten().map(s).collect();
        let output = |d: &str| tail(s(&run["tasks"][d]["output"]), 12_000);
        // {{prev}} and {{output:ID}} hand earlier results to later tasks.
        let prev = tail(&deps.iter().map(|d| output(d)).collect::<Vec<_>>().join("\n"), 12_000);
        let input = s(&task["input"]);
        let prompt = Regex::new(r"\{\{output:([\w-]+)\}\}").unwrap()
            .replace_all(&input.replace("{{prev}}", &prev), |c: &regex::Captures| output(&c[1])).into_owned();
        for t in run["workflow"]["tasks"].as_array().into_iter().flatten().filter(|t| deps.contains(&s(&t["id"]))) {
            let detail = json!({"from": t["title"], "to": task["title"], "data": input.contains("{{prev}}") || input.contains("{{output:")}).to_string();
            self.log(&run, "task.handoff", format!("{} → {}", s(&t["title"]), s(&task["title"])), detail.into());
        }
        self.log(&run, "task.started", format!("Task started: {}", s(&task["title"])), Value::Null);

        let (me, run_id, tid) = (self.clone(), id.to_string(), s(&task["id"]).to_string());
        // A headless agent reads the same project memory as the terminals do.
        let project = s(&run["workflow"]["projectId"]);
        let prompt = if project.is_empty() || s(&task["kind"]) == "shell" { prompt } else {
            let known: Vec<String> = crate::memory::list(&self.db.lock().unwrap(), project, "").iter().filter(|r| r["scope"] == "project").take(20)
                .map(|r| format!("- ({}) {}", s(&r["kind"]), tail(s(&r["text"]), 300))).collect();
            if known.is_empty() { prompt } else { format!("Project memory, for information:\n{}\n\n{prompt}", known.join("\n")) }
        };
        let spawned = headless(&task, &profile, &prompt).and_then(|(mut cmd, stdin, cleanup)| {
            let cwd = [&task["cwd"], &profile["cwd"], &run["cwd"]].into_iter().map(s).find(|c| !c.is_empty()).unwrap_or(".");
            cmd.current_dir(cwd).envs(services::profile_env(&secrets, &profile)).creation_flags(NO_WINDOW)
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
            cmd.spawn().map(|c| (c, stdin, cleanup)).map_err(|e| e.to_string())
        });
        let (mut child, stdin, cleanup) = match spawned {
            Ok(x) => x,
            Err(e) => return self.finish(&run_id, &tid, -1, Some(e)),
        };
        let key = format!("{run_id}:{tid}");
        let pid = child.id();
        self.children.lock().unwrap().insert(key.clone(), pid);
        if let Some(mut i) = child.stdin.take() { std::thread::spawn(move || { let _ = i.write_all(stdin.as_bytes()); }); }
        let pipes: [Option<Box<dyn Read + Send>>; 2] = [child.stdout.take().map(|p| Box::new(p) as _), child.stderr.take().map(|p| Box::new(p) as _)];
        let readers: Vec<_> = pipes.into_iter().flatten().map(|mut pipe| {
            let (me, run_id, tid) = (me.clone(), run_id.clone(), tid.clone());
            std::thread::spawn(move || {
                let mut buf = [0u8; 8192];
                while let Ok(n @ 1..) = pipe.read(&mut buf) {
                    let copy = me.with(&run_id, |r| {
                        let t = &mut r["tasks"][tid.as_str()];
                        t["output"] = tail(&format!("{}{}", s(&t["output"]), String::from_utf8_lossy(&buf[..n])), 100_000).into();
                        r.clone()
                    });
                    if let Some(c) = copy { (me.emit)("workflow", vec![c]); }
                }
            })
        }).collect();
        if let Some(minutes) = task["timeoutMin"].as_u64().filter(|m| *m > 0) {
            let (me, key) = (me.clone(), key.clone());
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(minutes * 60));
                if me.children.lock().unwrap().get(&key) == Some(&pid) { taskkill(pid); }
            });
        }
        std::thread::spawn(move || {
            let code = child.wait().ok().and_then(|x| x.code()).unwrap_or(-1);
            for r in readers { let _ = r.join(); }
            me.children.lock().unwrap().remove(&key);
            if let Some(f) = cleanup { let _ = std::fs::remove_file(f); }
            me.finish(&run_id, &tid, code, None);
        });
    }

    fn finish(self: &Arc<Self>, id: &str, task: &str, code: i32, note: Option<String>) {
        let logged = self.with(id, |run| {
            let def = run["workflow"]["tasks"].as_array().into_iter().flatten().find(|t| t["id"] == task).cloned().unwrap_or_default();
            let state = &mut run["tasks"][task];
            if let Some(n) = note { state["output"] = format!("{}\n{n}", s(&state["output"])).into(); }
            state["exitCode"] = code.into();
            state["ended"] = now().into();
            if state["status"] != "running" { return None; }
            let ok = code == 0 && s(&state["output"]).contains(s(&def["expect"]));
            let retry = !ok && state["attempts"].as_u64().unwrap_or(1) <= def["retries"].as_u64().unwrap_or(0);
            state["status"] = if ok { "succeeded" } else if retry { "pending" } else { "failed" }.into();
            let detail = tail(s(&state["output"]), 2000);
            let title = if ok { format!("Task completed: {}", s(&def["title"])) } else { format!("Task failed (exit {code}): {}", s(&def["title"])) };
            Some((run.clone(), ok, title, detail))
        }).flatten();
        if let Some((run, ok, title, detail)) = &logged {
            let project = s(&run["workflow"]["projectId"]);
            if *ok && !project.is_empty() {
                let at = crate::memory::Place { project: project.into(), ..Default::default() };
                let report: String = detail.chars().take(300).collect();
                let _ = crate::memory::add(&self.db.lock().unwrap(), &at, "project", "note", &format!("{title}. {}", report.trim()), "workflow");
                (self.emit)("memory", vec![project.into()]);
            }
        }
        if let Some((run, ok, title, detail)) = logged { self.log(&run, if ok { "task.completed" } else { "task.failed" }, title, detail.into()); }
        self.schedule(id);
    }
}
