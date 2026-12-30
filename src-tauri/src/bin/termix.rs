//! `termix` command line: talks to the running app over its named pipe.
use serde_json::{json, Map, Value};
use std::env::var;
use std::io::{BufRead, BufReader, Read, Write};

const HELP: &str = "termix <command> [options]

  list-workspaces                     new-workspace [--name N] [--cwd DIR] [--shell ID] [--command C]
  select-workspace --workspace ID     close-workspace --workspace ID
  current-workspace                   rename-workspace NAME
  new-split <left|right|up|down> [--command C]
  new-surface [--shell ID] [--command C]  list-surfaces
  focus-surface --surface ID          close-surface [--surface ID]
  send [--surface ID] TEXT            send-key [--surface ID] <enter|tab|escape|backspace|up|down|left|right|ctrl-c>
  read-screen [--surface ID]
  notify --title T [--subtitle S] [--body B]
  list-notifications                  clear-notifications
  set-status KEY VALUE [--color #hex] clear-status KEY
  set-progress 0..1 [--label L]       clear-progress
  log [--level info|success|warning|error] MESSAGE
  open-browser URL                    browser eval JAVASCRIPT [--surface ID]
  workspace list|create|switch|close  terminal list|create|split|send|read
  agent list|status                   agent launch PROFILE [TASK]
  agent send --to ID TEXT             file open PATH[:LINE]
  workflow list|runs|cancel RUN       browser open URL
  map show                            print the project workflow map
  map import                          hand a map to Termix: JSON {nodes,edges} on stdin
  flow                                the project's live agent map
  flow plan                           publish or reorganize it: JSON {goal,agents:[{id,name,role,task,parent,deps}]} on stdin
  flow set ID planned|working|blocked|done|failed [NOTE]
  flow claim ID | remove ID | clear   take a planned agent for this terminal, drop one, start over
  brief                               shared project context for this terminal
  peers                               other terminals in this project and what they do
  memory [list] | search WORDS        memory add [--scope project|session|terminal]
                                      [--kind decision|discovery|architecture|convention|objective|blocker|note] TEXT
  msg send --to ID|all|session:NAME [--type info|discovery|done|blocker|request|task] TEXT
  msg [inbox]                         msg done ID [RESULT]
  code [PATH]                         what a file declares, imports and who uses it
  docs [WORDS|PATH]                   what the project's agents recorded about files, out-of-date ones marked
  docs set PATH [--rev N] TEXT        record what a file does now (--rev to replace another terminal's entry)
  team                                the agentic workflow of this project: agents, tasks, state
  team plan                           the orchestrator records its execution plan (text on stdin)
  team spawn ID TASK                  the orchestrator opens a terminal for an agent and gives it a task
  team wait [SECONDS]                 wait for new messages (default 100)
  claude-hook                         (reads a Claude Code hook event on stdin)
  hooks setup                         add Claude Code hooks to ~/.claude/settings.json

  --json                              raw JSON output";

fn request(method: &str, params: Value) -> Result<Value, String> {
    let (pipe, token) = match (var("TERMIX_PIPE"), var("TERMIX_TOKEN")) {
        (Ok(p), Ok(t)) if !p.is_empty() && !t.is_empty() => (p, t),
        _ => {
            let file = var("TERMIX_CLI_CONFIG").unwrap_or_else(|_| format!("{}\\Termix-rs\\cli.json", var("APPDATA").unwrap_or_default()));
            let v: Value = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str(&t).ok()).ok_or("Termix is not running")?;
            (v["pipe"].as_str().unwrap_or_default().into(), v["token"].as_str().unwrap_or_default().into())
        }
    };
    let mut socket = std::fs::OpenOptions::new().read(true).write(true).open(pipe).map_err(|_| "cannot connect to Termix")?;
    writeln!(socket, "{}", json!({"token": token, "method": method, "params": params})).map_err(|e| e.to_string())?;
    let mut line = String::new();
    BufReader::new(socket).read_line(&mut line).map_err(|e| e.to_string())?;
    let reply: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    match reply["error"].as_str() { Some(e) => Err(e.into()), None => Ok(reply["result"].clone()) }
}

fn setup_hooks() -> Result<(), String> {
    let file = std::path::PathBuf::from(var("USERPROFILE").unwrap_or_default()).join(".claude").join("settings.json");
    let mut settings = json!({});
    if file.exists() {
        // Fails rather than overwrite a file we cannot read.
        settings = serde_json::from_str(&std::fs::read_to_string(&file).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        std::fs::copy(&file, file.with_extension("json.termix-backup")).map_err(|e| e.to_string())?;
    }
    let command = "command -v termix >/dev/null 2>&1 && termix claude-hook || true";
    for event in ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "Notification", "Stop", "StopFailure", "SessionEnd"] {
        if !settings["hooks"][event].is_array() { settings["hooks"][event] = json!([]); }
        let list = settings["hooks"][event].as_array_mut().unwrap();
        if !list.iter().any(|m| m["hooks"].as_array().is_some_and(|h| h.iter().any(|x| x["command"] == command))) {
            list.push(json!({"hooks": [{"type": "command", "command": command}]}));
        }
    }
    std::fs::create_dir_all(file.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(&file, serde_json::to_string_pretty(&settings).unwrap() + "\n").map_err(|e| e.to_string())?;
    println!("Claude Code hooks added to {}", file.display());
    Ok(())
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(command) = args.first().map(String::as_str) else { println!("{HELP}"); return Ok(()) };
    if command == "help" || command == "--help" { println!("{HELP}"); return Ok(()) }
    if command == "hooks" && args.get(1).is_some_and(|a| a == "setup") { return setup_hooks(); }
    let (mut params, mut words) = (Map::new(), vec![]);
    let mut rest = args[1..].iter();
    while let Some(a) = rest.next() {
        if a == "--" { words.extend(rest.by_ref().cloned()); }
        else if a == "--json" { params.insert("json".into(), "1".into()); }
        else if let (Some(flag), true) = (a.strip_prefix("--"), rest.len() > 0) { params.insert(flag.into(), rest.next().unwrap().clone().into()); }
        else { words.push(a.clone()); }
    }
    params.insert("words".into(), words.into());
    if command == "file" && !params.contains_key("cwd") { params.insert("cwd".into(), std::env::current_dir().map_err(|e| e.to_string())?.to_string_lossy().into_owned().into()); }
    // Commands act on the calling terminal unless told otherwise.
    for (k, name) in [("surface", "TERMIX_SURFACE_ID"), ("workspace", "TERMIX_WORKSPACE_ID")] {
        if let (false, Ok(v)) = (params.contains_key(k), var(name)) { params.insert(k.into(), v.into()); }
    }
    if (command == "map" && params["words"][0] == "import") || (command == "flow" && params["words"][0] == "plan") {
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).map_err(|e| e.to_string())?;
        params.insert("data".into(), input.into());
    }
    if command == "team" && params["words"][0] == "plan" && params["words"].as_array().is_some_and(|w| w.len() == 1) {
        let mut input = String::new();
        std::io::stdin().read_to_string(&mut input).map_err(|e| e.to_string())?;
        params.insert("data".into(), input.into());
    }
    if command == "team" && params["words"][0] == "wait" {
        let seconds: u64 = params["words"][1].as_str().and_then(|x| x.parse().ok()).unwrap_or(100);
        let until = std::time::Instant::now() + std::time::Duration::from_secs(seconds.min(3600));
        params.insert("words".into(), json!(["inbox"]));
        loop {
            let out = request("msg", Value::Object(params.clone()))?;
            if out.as_str().is_some_and(|t| t != "No messages.") { println!("{}", out.as_str().unwrap()); return Ok(()); }
            if std::time::Instant::now() >= until { println!("No new messages yet; run termix team wait again."); return Ok(()); }
            std::thread::sleep(std::time::Duration::from_secs(2));
        }
    }
    if command == "claude-hook" {
        if var("TERMIX_SURFACE_ID").is_err() { return Ok(()); }
        let mut input = String::new();
        let _ = std::io::stdin().read_to_string(&mut input);
        let Ok(event) = serde_json::from_str::<Value>(&input) else { return Ok(()) };
        params.insert("event".into(), event);
        // Never break the agent.
        if let Ok(out) = request(command, Value::Object(params)) { if out.is_object() { println!("{out}"); } }
        return Ok(());
    }
    let json_out = params.contains_key("json");
    let result = request(command, Value::Object(params))?;
    let plain = |v: &Value| v.as_str().map_or_else(|| v.to_string(), str::to_string);
    match &result {
        _ if json_out => println!("{}", serde_json::to_string_pretty(&result).unwrap()),
        Value::Array(rows) => for r in rows { println!("{}", r.as_object().map_or_else(|| plain(r), |o| o.values().map(plain).collect::<Vec<_>>().join("  "))) },
        Value::Null => {}
        v => println!("{}", plain(v)),
    }
    Ok(())
}

fn main() {
    if let Err(e) = run() {
        eprintln!("termix: {e}");
        std::process::exit(1);
    }
}
