//! Workflow maps: generated from the project on disk and from a session's terminals, optionally enriched by
//! Claude Code, and editable. A user's changes always win over the next generation.
use crate::pty::NO_WINDOW;
use crate::store::{new_id, write_durable, Node as Layout, Project, Session};
use crate::{db::now, services};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

const COL_W: f64 = 300.0;
const ROW_H: f64 = 96.0;
const MAX_FILES: usize = 6000;
const SKIP: [&str; 14] = ["node_modules", "target", "dist", "dist-ui", "build", "release", "out", "vendor", "__pycache__", "venv", "env", "coverage", "bin", "obj"];

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct MapNode {
    pub id: String,
    pub label: String,
    /// project, session, component, file, package, task, terminal, agent or note.
    pub kind: String,
    pub detail: String,
    pub parent: Option<String>,
    pub status: String,
    pub color: Option<String>,
    pub note: String,
    pub x: f64,
    pub y: f64,
    /// "ai" for generated content, "user" for nodes added by hand.
    pub origin: String,
    /// Fields changed by hand; generation leaves them alone.
    pub edited: BTreeSet<String>,
    pub locked: bool,
    pub hidden: bool,
    /// "verified" (read from the files), "inferred" (Claude's reading of them) or "unknown" (not inspected).
    pub confidence: String,
    pub notes: Vec<Note>,
}

/// A short remark attached to one part of the project.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Note {
    pub id: String,
    /// observation, detail, dependency, limitation, decision, attention or investigation.
    pub kind: String,
    pub text: String,
    /// "claude" or "you".
    pub author: String,
    pub time: i64,
}

const NOTE_KINDS: [&str; 7] = ["observation", "detail", "dependency", "limitation", "decision", "attention", "investigation"];
const MAX_NOTES: usize = 20;

fn new_note(kind: &str, text: &str, author: &str) -> Note {
    let kind = if NOTE_KINDS.contains(&kind) { kind } else { "observation" };
    Note { id: new_id(), kind: kind.into(), text: clip(text.trim().to_string(), 600), author: author.into(), time: now() }
}

/// Adds a note unless the node already says the same thing.
fn add_note(notes: &mut Vec<Note>, note: Note) -> bool {
    if note.text.is_empty() || notes.iter().any(|n| n.text == note.text) { return false; }
    notes.push(note);
    if notes.len() > MAX_NOTES { notes.remove(0); }
    true
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Change { pub time: i64, pub by: String, pub summary: String }

/// An update from Claude waiting to be reviewed.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Proposal { pub time: i64, pub changes: Vec<String>, pub layer: Generated }

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct MapEdge {
    pub id: String,
    pub from: String,
    pub to: String,
    pub label: String,
    pub origin: String,
    /// A generated connection the user deleted; kept so it does not come back.
    pub removed: bool,
    pub confidence: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Generated { pub nodes: Vec<MapNode>, pub edges: Vec<MapEdge> }

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Map {
    pub version: u32,
    pub nodes: Vec<MapNode>,
    pub edges: Vec<MapEdge>,
    pub generated_at: i64,
    /// What the map was built from, to tell when something meaningful changed.
    pub fingerprint: String,
    /// The latest layer from Claude, reapplied over later scans.
    pub ai: Option<Generated>,
    pub ai_at: i64,
    pub ai_fingerprint: String,
    pub ai_error: String,
    pub history: Vec<Change>,
    pub proposal: Option<Proposal>,
}

pub fn record(map: &mut Map, by: &str, summary: impl Into<String>) {
    map.history.push(Change { time: now(), by: by.into(), summary: clip(summary.into(), 240) });
    let extra = map.history.len().saturating_sub(200);
    map.history.drain(..extra);
}

fn hash(text: &str) -> String {
    format!("{:016x}", text.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3)))
}

fn node(id: impl Into<String>, label: impl Into<String>, kind: &str, detail: impl Into<String>, parent: Option<&str>) -> MapNode {
    MapNode { id: id.into(), label: label.into(), kind: kind.into(), detail: detail.into(), parent: parent.map(Into::into), origin: "ai".into(), confidence: "verified".into(), ..Default::default() }
}
fn edge(from: &str, to: &str, label: impl Into<String>) -> MapEdge {
    MapEdge { id: format!("{from}>{to}"), from: from.into(), to: to.into(), label: label.into(), origin: "ai".into(), removed: false, confidence: "verified".into() }
}

// ---- scanning a project ----

pub(crate) fn is_source(name: &str) -> bool {
    let ext = name.rsplit('.').next().unwrap_or_default();
    ["rs", "ts", "tsx", "js", "jsx", "mjs", "py", "go", "java", "kt", "c", "h", "cpp", "cs", "rb", "php", "swift", "sh", "ps1", "sql", "ipynb", "r", "jl"].contains(&ext)
}

/// Relative file paths with `/` separators.
pub(crate) fn walk(root: &Path) -> Vec<String> {
    let mut out = vec![];
    let mut queue = std::collections::VecDeque::from([(root.to_path_buf(), 0)]);
    let mut seen = 0;
    while let Some((dir, depth)) = queue.pop_front() {
        let mut entries: Vec<_> = fs::read_dir(dir).into_iter().flatten().flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for f in entries {
            seen += 1;
            if out.len() >= MAX_FILES || seen > MAX_FILES * 3 { return out; }
            let name = f.file_name().to_string_lossy().into_owned();
            // file_type does not follow links, so a link cannot lead the walk in circles.
            let Ok(kind) = f.file_type() else { continue };
            if kind.is_dir() {
                if depth < 6 && !name.starts_with('.') && !SKIP.contains(&name.as_str()) { queue.push_back((f.path(), depth + 1)); }
            } else if kind.is_file() {
                if let Ok(rel) = f.path().strip_prefix(root) { out.push(rel.to_string_lossy().replace('\\', "/")); }
            }
        }
    }
    out
}

const CONTAINERS: [&str; 6] = ["src", "packages", "crates", "apps", "services", "libs"];

/// The component a file belongs to: its top folder, or one level deeper inside `src`, `packages` and the like.
fn component_of(rel: &str) -> Option<String> {
    let parts: Vec<&str> = rel.split('/').collect();
    match parts.len() {
        0 | 1 => None,
        2 => Some(parts[0].into()),
        _ if CONTAINERS.contains(&parts[0]) => Some(format!("{}/{}", parts[0], parts[1])),
        _ => Some(parts[0].into()),
    }
}

pub(crate) fn resolve(from: &str, import: &str) -> String {
    let mut parts: Vec<&str> = from.split('/').collect();
    parts.pop();
    for p in import.split('/') {
        match p { "." | "" => {} ".." => { parts.pop(); } other => parts.push(other) }
    }
    parts.join("/")
}

pub(crate) fn read_small(file: &Path) -> String {
    if fs::metadata(file).map_or(true, |m| m.len() > 400_000) { return String::new(); }
    fs::read_to_string(file).unwrap_or_default()
}

fn manifest(root: &Path, rel: &str) -> Option<(String, Vec<String>)> {
    let name = rel.rsplit('/').next().unwrap_or(rel);
    let text = || read_small(&root.join(rel));
    match name {
        "package.json" => {
            let v: Value = serde_json::from_str(&text()).ok()?;
            let deps = ["dependencies", "devDependencies"].iter().flat_map(|k| v[*k].as_object().into_iter().flatten().map(|(n, _)| n.clone())).collect();
            Some(("Node package".into(), deps))
        }
        "Cargo.toml" => {
            let (mut deps, mut inside) = (vec![], false);
            for line in text().lines() {
                let line = line.trim();
                if line.starts_with('[') { inside = line.ends_with("dependencies]"); continue; }
                if inside { if let Some((n, _)) = line.split_once('=') { deps.push(n.trim().to_string()); } }
            }
            Some(("Rust crate".into(), deps))
        }
        "requirements.txt" => Some(("Python".into(), text().lines().map(|l| l.split(['=', '<', '>', '~', '[', ';', ' ']).next().unwrap_or_default().to_string()).filter(|d| !d.is_empty() && !d.starts_with(['#', '-'])).collect())),
        "pyproject.toml" => Some(("Python project".into(), vec![])),
        "go.mod" => Some(("Go module".into(), vec![])),
        _ => None,
    }
}

/// Changed files per component, from Git.
fn changes(root: &Path) -> (String, Vec<String>) {
    let dir = root.to_string_lossy();
    let branch = services::git(&dir, &["--no-optional-locks", "rev-parse", "--abbrev-ref", "HEAD"]).map(|b| b.trim().to_string()).unwrap_or_default();
    let prefix = services::git(&dir, &["rev-parse", "--show-prefix"]).map(|p| p.trim().to_string()).unwrap_or_default();
    let status = services::git(&dir, &["--no-optional-locks", "status", "--porcelain", "-uall", "--", "."]).unwrap_or_default();
    let files = status.lines().filter(|l| l.len() > 3).map(|l| l[3..].split(" -> ").last().unwrap_or_default().trim_matches('"'))
        .filter_map(|p| p.strip_prefix(&prefix).map(str::to_string)).take(500).collect();
    (branch, files)
}

pub fn scan_project(project: &Project) -> Result<(Generated, String), String> {
    let root = Path::new(&project.dir);
    if !root.is_dir() { return Err(format!("The project folder \"{}\" does not exist", project.dir)); }
    let files = walk(root);
    let mut nodes = vec![];
    let mut edges = vec![];

    let mut components: BTreeMap<String, Vec<&String>> = BTreeMap::new();
    for f in &files { if let Some(c) = component_of(f) { components.entry(c).or_default().push(f); } }
    // Folders of assets or documents with no code are noise unless they are all there is.
    let has_code = components.values().any(|v| v.iter().any(|f| is_source(f)));
    if has_code { components.retain(|_, v| v.iter().any(|f| is_source(f) || manifest(root, f).is_some())); }
    let mut ranked: Vec<(&String, usize)> = components.iter().map(|(k, v)| (k, v.len())).collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    let kept: BTreeSet<String> = ranked.into_iter().take(24).map(|x| x.0.clone()).collect();

    let (branch, changed) = changes(root);
    let root_detail = [format!("{} files", files.len()), if branch.is_empty() { String::new() } else { format!("branch {branch}") }].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
    nodes.push(node("root", &project.name, "project", root_detail, None));

    for c in &kept {
        let list = &components[c];
        let mut kinds: BTreeMap<&str, usize> = BTreeMap::new();
        for f in list { if is_source(f) { *kinds.entry(f.rsplit('.').next().unwrap_or_default()).or_default() += 1; } }
        let mix = kinds.iter().map(|(e, n)| format!("{n} .{e}")).collect::<Vec<_>>().join(", ");
        nodes.push(node(format!("c:{c}"), c, "component", if mix.is_empty() { format!("{} files", list.len()) } else { mix }, Some("root")));
    }

    let left: BTreeSet<String> = files.iter().filter_map(|f| component_of(f)).filter(|c| !kept.contains(c)).collect();
    if !left.is_empty() {
        let mut n = node("g:other", format!("{} other folder{}", left.len(), if left.len() == 1 { "" } else { "s" }), "group", left.iter().take(8).cloned().collect::<Vec<_>>().join(", "), Some("root"));
        n.confidence = "unknown".into();
        nodes.push(n);
    }

    let owner = |f: &str| component_of(f).filter(|c| kept.contains(c)).map_or("root".to_string(), |c| format!("c:{c}"));
    let entry = ["main.rs", "lib.rs", "main.ts", "main.tsx", "index.ts", "index.tsx", "app.py", "main.py", "__main__.py", "main.go", "App.tsx", "server.ts", "server.js"];
    let mut shown: HashMap<String, usize> = HashMap::new();
    for f in &files {
        let name = f.rsplit('/').next().unwrap_or(f);
        let parent = owner(f);
        let found = manifest(root, f);
        let important = found.is_some() || entry.contains(&name) || (name.eq_ignore_ascii_case("README.md") && !f.contains('/'));
        if !important || (f.matches('/').count() > 2 && found.is_none()) { continue; }
        let count = shown.entry(parent.clone()).or_default();
        if *count >= 4 { continue; }
        *count += 1;
        let what = found.as_ref().map_or_else(|| if entry.contains(&name) { "entry point".into() } else { "documentation".into() }, |m| m.0.clone());
        nodes.push(node(format!("f:{f}"), name, "file", what, Some(&parent)));
        if let Some((_, deps)) = found.filter(|m| !m.1.is_empty()) {
            let sample = deps.iter().take(6).cloned().collect::<Vec<_>>().join(", ");
            let id = format!("d:{f}");
            nodes.push(node(&id, format!("{} {}", deps.len(), if deps.len() == 1 { "dependency" } else { "dependencies" }), "package", sample, Some(&parent)));
            edges.push(edge(&format!("f:{f}"), &id, "declares"));
        }
    }

    // Which component imports which, from relative imports in JavaScript and TypeScript.
    let import = Regex::new(r#"(?:from\s+|import\s*\(\s*|require\s*\(\s*|^\s*import\s+)['"](\.{1,2}/[^'"]+)['"]"#).map_err(|e| e.to_string())?;
    let mut uses: BTreeMap<(String, String), usize> = BTreeMap::new();
    for f in files.iter().filter(|f| [".ts", ".tsx", ".js", ".jsx", ".mjs"].iter().any(|e| f.ends_with(e))).take(1500) {
        let from = owner(f);
        for line in read_small(&root.join(f)).lines() {
            for c in import.captures_iter(line) {
                // A trailing segment stands in for the file name, so `../shared/types` lands in `shared`.
                let to = owner(&format!("{}/_", resolve(f, &c[1]).rsplit_once('/').map_or("", |x| x.0)));
                if to != from && to != "root" && from != "root" { *uses.entry((from.clone(), to)).or_default() += 1; }
            }
        }
    }
    for ((from, to), n) in uses.iter() { edges.push(edge(from, to, format!("imports {n}"))); }

    let mut active: BTreeMap<String, Vec<&str>> = BTreeMap::new();
    for f in &changed { active.entry(owner(f)).or_default().push(f.rsplit('/').next().unwrap_or(f)); }
    for (parent, list) in &active {
        let id = format!("t:{parent}");
        let mut n = node(&id, format!("{} uncommitted", list.len()), "task", list.iter().take(5).copied().collect::<Vec<_>>().join(", "), Some(parent));
        n.status = "active".into();
        nodes.push(n);
    }

    let print = hash(&format!("{}|{}|{}|{}", project.name, files.join("\n"), changed.join("\n"), serde_json::to_string(&(&nodes, &edges)).unwrap_or_default()));
    Ok((Generated { nodes, edges }, print))
}

/// What a session or workflow is doing, as the project map shows it.
pub struct Work { pub id: String, pub name: String, pub detail: String, pub active: bool }

/// Sessions, workflow runs and recent commits: the work going on around the code.
pub fn add_work(out: &mut Generated, dir: &str, sessions: &[Work], workflows: &[Work]) {
    let commits = services::git(dir, &["log", "-6", "--pretty=%h%x09%ad%x09%s", "--date=short"]).unwrap_or_default();
    let milestones: Vec<Work> = commits.lines().filter_map(|l| {
        let mut p = l.splitn(3, '\t');
        let (hash, date, subject) = (p.next()?, p.next()?, p.next()?);
        Some(Work { id: hash.into(), name: clip(subject.into(), 80), detail: format!("{date} · {hash}"), active: false })
    }).collect();
    for (group, title, prefix, kind, list) in [("g:sessions", "Sessions", "s:", "session", sessions), ("g:flows", "Workflows", "w:", "workflow", workflows), ("g:milestones", "Milestones", "m:", "milestone", &milestones[..])] {
        if list.is_empty() { continue; }
        out.nodes.push(node(group, title, "group", format!("{}", list.len()), Some("root")));
        for w in list {
            let mut n = node(format!("{prefix}{}", w.id), &w.name, kind, &w.detail, Some(group));
            if w.active { n.status = "active".into(); }
            out.nodes.push(n);
        }
    }
}

// ---- the session map ----

pub fn surfaces_in_order(layout: &Layout, out: &mut Vec<String>) {
    match layout {
        Layout::Pane { surfaces, .. } => out.extend(surfaces.iter().cloned()),
        Layout::Split { a, b, .. } => { surfaces_in_order(a, out); surfaces_in_order(b, out); }
    }
}

/// Terminals, the agents running in them, and the parts of the project they are working in.
pub fn scan_session(project: &Project, session: &Session, agents: &HashMap<String, String>, project_map: &Map) -> (Generated, String) {
    let name = session.name.clone().unwrap_or_else(|| "Session".into());
    let mut nodes = vec![node("root", &name, "session", format!("in {}", project.name), None)];
    let mut edges = vec![];
    let mut order = vec![];
    surfaces_in_order(&session.root, &mut order);
    let base = project.dir.trim_end_matches(['\\', '/']).replace('\\', "/").to_lowercase();
    let mut linked = HashSet::new();
    for id in order {
        let Some(s) = session.surfaces.get(&id) else { continue };
        let text = |k: &str| s.extra.get(k).and_then(Value::as_str).unwrap_or_default();
        if s.kind != "terminal" {
            let n = format!("w:{id}");
            nodes.push(node(&n, "Browser", "file", text("url"), Some("root")));
            continue;
        }
        let cwd = text("cwd").replace('\\', "/");
        let folder = cwd.trim_end_matches('/').rsplit('/').next().unwrap_or("terminal");
        let label = [text("customTitle"), folder].into_iter().find(|t| !t.is_empty()).unwrap_or("Terminal");
        let term = format!("s:{id}");
        nodes.push(node(&term, label, "terminal", [text("shellId"), &cwd].into_iter().filter(|t| !t.is_empty()).collect::<Vec<_>>().join(" · "), Some("root")));
        if let Some(agent) = agents.get(&id) {
            let a = format!("a:{id}");
            let mut n = node(&a, agent, "agent", format!("running in {label}"), Some(&term));
            n.status = "active".into();
            nodes.push(n);
        }
        // The deepest component of the project that contains the terminal's folder.
        let lower = cwd.to_lowercase();
        let Some(rel) = lower.strip_prefix(&base) else { continue };
        let rel = rel.trim_matches('/');
        let part = project_map.nodes.iter().filter(|n| n.kind == "component")
            .filter(|n| { let c = n.id.trim_start_matches("c:").to_lowercase(); rel == c || rel.starts_with(&format!("{c}/")) })
            .max_by_key(|n| n.id.len());
        if let Some(part) = part {
            if linked.insert(part.id.clone()) { nodes.push(node(&part.id, &part.label, "component", part.detail.clone(), None)); }
            edges.push(edge(&term, &part.id, "works in"));
        }
    }
    let print = hash(&serde_json::to_string(&(&nodes, &edges)).unwrap_or_default());
    (Generated { nodes, edges }, print)
}

// ---- merging ----

fn column(n: &MapNode) -> f64 {
    if n.id == "root" { return 0.0; }
    match n.kind.as_str() { "project" => 0.0, "component" | "terminal" | "group" => 1.0, "file" | "package" | "agent" | "session" | "workflow" | "milestone" => 2.0, _ => 3.0 }
}

/// Puts nodes that have no position yet at the bottom of their column, keeping children near their parent.
fn place(map: &mut Map, fresh: &HashSet<String>) {
    let session = map.nodes.iter().any(|n| n.id == "root" && n.kind == "session");
    let mut bottom: HashMap<i64, f64> = HashMap::new();
    for n in map.nodes.iter().filter(|n| !fresh.contains(&n.id)) {
        let b = bottom.entry((n.x / COL_W).round() as i64).or_insert(f64::MIN);
        *b = b.max(n.y);
    }
    // Where nodes already are, including ones moved by hand to somewhere between columns.
    let mut taken: Vec<(f64, f64)> = map.nodes.iter().filter(|n| !fresh.contains(&n.id)).map(|n| (n.x, n.y)).collect();
    let mut order: Vec<usize> = (0..map.nodes.len()).filter(|i| fresh.contains(&map.nodes[*i].id)).collect();
    order.sort_by(|a, b| column(&map.nodes[*a]).total_cmp(&column(&map.nodes[*b])));
    for i in order {
        let n = &map.nodes[i];
        // A component on a session map is what terminals point at, so it sits to their right.
        let col = if session && n.kind == "component" { 3.0 } else { column(n) };
        let parent_y = n.parent.as_ref().and_then(|p| map.nodes.iter().find(|x| &x.id == p)).map(|p| p.y);
        let floor = bottom.get(&(col as i64)).map_or(0.0, |b| b + ROW_H);
        let mut y = if n.parent.as_deref() == Some("root") || n.parent.is_none() { floor } else { floor.max(parent_y.unwrap_or(0.0)) };
        // A node is drawn 232 by 66; keep a gap around each.
        while taken.iter().any(|t| (t.0 - col * COL_W).abs() < 252.0 && (t.1 - y).abs() < 86.0) { y += ROW_H; }
        taken.push((col * COL_W, y));
        bottom.insert(col as i64, y);
        map.nodes[i].x = col * COL_W;
        map.nodes[i].y = y;
    }
    // Centre a new root against the column beside it.
    let ys: Vec<f64> = map.nodes.iter().filter(|n| n.parent.as_deref() == Some("root") && !n.hidden).map(|n| n.y).collect();
    if let (Some(root), false) = (map.nodes.iter_mut().find(|n| n.id == "root" && fresh.contains("root")), ys.is_empty()) {
        root.y = ((ys.iter().sum::<f64>() / ys.len() as f64) / 20.0).round() * 20.0;
    }
}

/// Applies a new generation to a map. Locked nodes, hand-edited fields, hidden flags, notes, positions,
/// user-added nodes and deleted connections all survive.
pub fn merge(map: &mut Map, next: &Generated) {
    let old: HashMap<String, MapNode> = map.nodes.drain(..).map(|n| (n.id.clone(), n)).collect();
    let mut fresh = HashSet::new();
    let mut ids = HashSet::new();
    let mut nodes: Vec<MapNode> = vec![];
    for g in &next.nodes {
        if !ids.insert(g.id.clone()) { continue; }
        let Some(o) = old.get(&g.id) else { fresh.insert(g.id.clone()); nodes.push(g.clone()); continue };
        if o.locked || o.origin == "user" {
            let mut kept = o.clone();
            for note in &g.notes { add_note(&mut kept.notes, note.clone()); }
            nodes.push(kept);
            continue;
        }
        let mut n = g.clone();
        (n.x, n.y, n.color, n.note, n.hidden, n.edited) = (o.x, o.y, o.color.clone(), o.note.clone(), o.hidden, o.edited.clone());
        n.notes = o.notes.clone();
        for note in &g.notes { add_note(&mut n.notes, note.clone()); }
        if o.edited.contains("label") { n.label = o.label.clone(); }
        if o.edited.contains("detail") { n.detail = o.detail.clone(); }
        if o.edited.contains("parent") { n.parent = o.parent.clone(); }
        nodes.push(n);
    }
    let mut leftover: Vec<&MapNode> = old.values().filter(|o| !ids.contains(&o.id) && (o.origin == "user" || o.locked || o.hidden || !o.edited.is_empty() || !o.note.is_empty() || o.notes.iter().any(|n| n.author == "you"))).collect();
    leftover.sort_by(|a, b| a.id.cmp(&b.id));
    for o in leftover { ids.insert(o.id.clone()); nodes.push(o.clone()); }
    for n in &mut nodes { if n.parent.as_ref().is_some_and(|p| !ids.contains(p) || *p == n.id) { n.parent = None; } }

    let previous = std::mem::take(&mut map.edges);
    let mut edges: Vec<MapEdge> = vec![];
    let mut seen = HashSet::new();
    for e in previous.iter().filter(|e| e.origin == "user" || e.removed) {
        if seen.insert(e.id.clone()) { edges.push(e.clone()); }
    }
    for e in &next.edges { if seen.insert(e.id.clone()) { edges.push(e.clone()); } }
    edges.retain(|e| e.removed || (ids.contains(&e.from) && ids.contains(&e.to) && e.from != e.to));
    if !old.is_empty() {
        // Work comes and goes all day; history is about the shape of the project.
        let part = |n: &MapNode| !["task", "terminal", "agent", "milestone", "session", "workflow", "group"].contains(&n.kind.as_str());
        let added: Vec<&str> = nodes.iter().filter(|n| part(n) && !old.contains_key(&n.id)).map(|n| n.label.as_str()).collect();
        let mut gone: Vec<&str> = old.values().filter(|o| part(o) && !ids.contains(&o.id)).map(|o| o.label.as_str()).collect();
        gone.sort_unstable();
        for (verb, names) in [("Appeared", added), ("Removed", gone)] {
            if !names.is_empty() { record(map, "scan", format!("{verb}: {}{}", names.iter().take(6).copied().collect::<Vec<_>>().join(", "), if names.len() > 6 { format!(" and {} more", names.len() - 6) } else { String::new() })); }
        }
    }
    map.nodes = nodes;
    map.edges = edges;
    map.version = 1;
    map.generated_at = now();
    place(map, &fresh);
}

/// The scan with Claude's layer on top: it may rename and describe scanned nodes and add its own.
pub fn compose(scan: Generated, ai: Option<&Generated>) -> Generated {
    let Some(ai) = ai else { return scan };
    let mut out = scan;
    for n in &ai.nodes {
        match out.nodes.iter_mut().find(|x| x.id == n.id) {
            Some(x) => {
                if x.kind != "project" && x.kind != "session" && !n.label.is_empty() { x.label = n.label.clone(); }
                if !n.detail.is_empty() { x.detail = n.detail.clone(); }
                if !n.status.is_empty() { x.status = n.status.clone(); }
                for note in &n.notes { add_note(&mut x.notes, note.clone()); }
            }
            None => out.nodes.push(n.clone()),
        }
    }
    for e in &ai.edges {
        match out.edges.iter_mut().find(|x| x.id == e.id) { Some(x) => x.label = e.label.clone(), None => out.edges.push(e.clone()) }
    }
    out
}

// ---- hand edits ----

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Edit {
    Move { id: String, x: f64, y: f64 },
    Change { id: String, label: Option<String>, detail: Option<String>, note: Option<String>, color: Option<String>, parent: Option<String> },
    Lock { id: String, locked: bool },
    Hide { id: String, hidden: bool },
    Add { label: String, x: f64, y: f64, parent: Option<String> },
    Delete { id: String },
    Connect { from: String, to: String, label: Option<String> },
    Disconnect { id: String },
    /// Hands a node back to generation.
    Reset { id: String },
    ShowAll,
    Note { id: String, kind: String, text: String, author: Option<String> },
    Unnote { id: String, note: String },
    /// Takes, or discards, the waiting proposal.
    Accept,
    Reject,
}

fn clip(s: String, n: usize) -> String { s.chars().take(n).collect() }

/// Keeps what was written by hand in an old per-session map: there is one map per project now.
pub fn absorb(map: &mut Map, old: &Map) {
    for n in &old.nodes {
        let present = map.nodes.iter().any(|m| m.id == n.id);
        if n.origin == "user" && !present {
            let mut mine = n.clone();
            if !mine.parent.as_ref().is_some_and(|p| map.nodes.iter().chain(&old.nodes).any(|m| &m.id == p && (m.origin == "user" || map.nodes.iter().any(|k| &k.id == p)))) { mine.parent = Some("root".into()); }
            map.nodes.push(mine);
            continue;
        }
        // Notes follow their part; if the part has no place in this map, they move to the project.
        let at = map.nodes.iter().position(|m| m.id == n.id).or_else(|| map.nodes.iter().position(|m| m.id == "root"));
        let Some(at) = at else { continue };
        for note in &n.notes { add_note(&mut map.nodes[at].notes, note.clone()); }
    }
    for e in &old.edges {
        let has = |id: &str| map.nodes.iter().any(|n| n.id == id);
        if e.origin == "user" && !e.removed && has(&e.from) && has(&e.to) && !map.edges.iter().any(|m| m.id == e.id) { map.edges.push(e.clone()); }
    }
}

pub fn edit(map: &mut Map, change: Edit) -> Result<(), String> {
    fn find<'a>(map: &'a mut Map, id: &str) -> Result<&'a mut MapNode, String> { map.nodes.iter_mut().find(|n| n.id == id).ok_or_else(|| "That node no longer exists".into()) }
    match change {
        Edit::Move { id, x, y } => {
            let n = find(map, &id)?;
            if x.is_finite() && y.is_finite() { n.x = x; n.y = y; n.edited.insert("position".into()); }
        }
        Edit::Change { id, label, detail, note, color, parent } => {
            if let Some(p) = parent.as_deref().filter(|p| !p.is_empty()) {
                // A node cannot be placed under itself or under one of its own descendants.
                let mut at = Some(p.to_string());
                for _ in 0..map.nodes.len() + 1 {
                    let Some(current) = at else { break };
                    if current == id { return Err("That would make the node its own parent".into()); }
                    at = map.nodes.iter().find(|n| n.id == current).and_then(|n| n.parent.clone());
                }
                find(map, p)?;
            }
            let n = find(map, &id)?;
            if let Some(v) = label.filter(|v| !v.trim().is_empty()) { n.label = clip(v, 200); n.edited.insert("label".into()); }
            if let Some(v) = detail { n.detail = clip(v, 1000); n.edited.insert("detail".into()); }
            if let Some(v) = note { n.note = clip(v, 4000); n.edited.insert("note".into()); }
            if let Some(v) = color { n.color = Some(v).filter(|c| !c.is_empty()); n.edited.insert("color".into()); }
            if let Some(v) = parent { n.parent = Some(v).filter(|p| !p.is_empty()); n.edited.insert("parent".into()); }
        }
        Edit::Lock { id, locked } => find(map, &id)?.locked = locked,
        Edit::Hide { id, hidden } => find(map, &id)?.hidden = hidden,
        Edit::Add { label, x, y, parent } => {
            let mut n = node(format!("u:{}", new_id()), clip(label, 200), "note", "", parent.as_deref());
            (n.origin, n.x, n.y) = ("user".into(), x, y);
            record(map, "you", format!("Added {}", n.label));
            map.nodes.push(n);
        }
        Edit::Delete { id } => {
            // Generated nodes are hidden instead, or the next generation would bring them back.
            if find(map, &id)?.origin != "user" { find(map, &id)?.hidden = true; return Ok(()); }
            map.nodes.retain(|n| n.id != id);
            map.edges.retain(|e| e.from != id && e.to != id);
            for n in &mut map.nodes { if n.parent.as_deref() == Some(&id) { n.parent = None; } }
        }
        Edit::Connect { from, to, label } => {
            if from == to { return Ok(()); }
            find(map, &from)?;
            find(map, &to)?;
            let id = format!("{from}>{to}");
            map.edges.retain(|e| e.id != id);
            map.edges.push(MapEdge { id, from, to, label: clip(label.unwrap_or_default(), 100), origin: "user".into(), removed: false, confidence: "verified".into() });
        }
        Edit::Disconnect { id } => {
            let Some(e) = map.edges.iter_mut().find(|e| e.id == id) else { return Ok(()) };
            if e.origin == "user" { map.edges.retain(|e| e.id != id); } else { e.removed = true; }
        }
        Edit::Reset { id } => {
            let n = find(map, &id)?;
            n.edited.clear();
            (n.locked, n.hidden, n.color) = (false, false, None);
            // The next generation restores the generated text.
            map.fingerprint.clear();
        }
        Edit::ShowAll => for n in &mut map.nodes { n.hidden = false; },
        Edit::Note { id, kind, text, author } => {
            let by = if author.as_deref() == Some("claude") { "claude" } else { "you" };
            let n = find(map, &id)?;
            let label = n.label.clone();
            let note = new_note(&kind, &text, by);
            let kind = note.kind.clone();
            if add_note(&mut n.notes, note) { record(map, by, format!("Noted a {kind} on {label}")); }
        }
        Edit::Unnote { id, note } => {
            let n = find(map, &id)?;
            let text = n.notes.iter().find(|x| x.id == note).map(|x| x.text.clone());
            n.notes.retain(|x| x.id != note);
            // Or the next generation would write it straight back.
            if let (Some(text), Some(layer)) = (text, map.ai.as_mut()) {
                for x in layer.nodes.iter_mut().filter(|x| x.id == id) { x.notes.retain(|y| y.text != text); }
            }
        }
        Edit::Accept => {
            let p = map.proposal.take().ok_or("There is no proposal to accept")?;
            record(map, "you", format!("Accepted Claude's update: {}", p.changes.join("; ")));
            map.ai = Some(p.layer);
            map.ai_at = p.time;
            map.fingerprint.clear();
        }
        Edit::Reject => { if map.proposal.take().is_some() { record(map, "you", "Rejected Claude's update"); } }
    }
    Ok(())
}

// ---- storage ----

fn file(dir: &Path, owner: &str) -> Result<PathBuf, String> {
    if owner.is_empty() || !owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') { return Err("invalid map".into()); }
    Ok(dir.join("maps").join(format!("{owner}.json")))
}

pub fn load(dir: &Path, owner: &str) -> Map {
    let Ok(path) = file(dir, owner) else { return Map::default() };
    let Ok(text) = fs::read_to_string(&path) else { return Map::default() };
    serde_json::from_str(&text).unwrap_or_else(|e| {
        let _ = fs::copy(&path, path.with_extension("broken"));
        crate::log::error("map.unreadable", json!({"owner": owner, "error": e.to_string()}));
        Map::default()
    })
}

pub fn save(dir: &Path, owner: &str, map: &Map) -> Result<(), String> {
    let path = file(dir, owner)?;
    fs::create_dir_all(dir.join("maps")).map_err(|e| e.to_string())?;
    write_durable(&path, &serde_json::to_vec(map).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

pub fn remove(dir: &Path, owner: &str) { if let Ok(p) = file(dir, owner) { let _ = fs::remove_file(p); } }

// ---- Claude Code ----

/// Reads the first JSON object in a reply, which may be wrapped in prose or a code fence.
pub fn parse_reply(text: &str) -> Result<Generated, String> {
    let start = text.find('{').ok_or("Claude did not answer with a map")?;
    let value: Value = serde_json::Deserializer::from_str(&text[start..]).into_iter::<Value>().next().ok_or("Claude did not answer with a map")?.map_err(|e| format!("Claude's map was not valid JSON: {e}"))?;
    let s = |v: &Value, n: usize| clip(v.as_str().unwrap_or_default().to_string(), n);
    let mut out = Generated::default();
    for n in value["nodes"].as_array().into_iter().flatten().take(80) {
        let (id, label) = (s(&n["id"], 200), s(&n["label"], 200));
        if id.is_empty() { continue; }
        let kind = s(&n["kind"], 20);
        let kind = if ["component", "file", "package", "task", "agent", "note"].contains(&kind.as_str()) { kind } else { "component".into() };
        let mut made = node(id, label, &kind, s(&n["detail"], 600), n["parent"].as_str());
        made.status = if n["status"] == "active" { "active".into() } else { String::new() };
        // Only an explicit claim counts as verified; everything else is Claude's reading.
        made.confidence = match n["confidence"].as_str() { Some("verified") => "verified", Some("unknown") => "unknown", _ => "inferred" }.into();
        for x in n["notes"].as_array().into_iter().flatten().take(5) {
            add_note(&mut made.notes, new_note(x["kind"].as_str().unwrap_or_default(), x["text"].as_str().unwrap_or_default(), "claude"));
        }
        out.nodes.push(made);
    }
    for e in value["edges"].as_array().into_iter().flatten().take(150) {
        let (from, to) = (s(&e["from"], 200), s(&e["to"], 200));
        if from.is_empty() || to.is_empty() { continue; }
        let mut made = edge(&from, &to, s(&e["label"], 100));
        made.confidence = if e["confidence"] == "verified" { "verified".into() } else { "inferred".into() };
        out.edges.push(made);
    }
    if out.nodes.is_empty() { return Err("Claude's map had no nodes".into()); }
    Ok(out)
}

/// Folds a reply into the accepted layer, so what Claude did not mention stays, and says what would change.
pub fn propose(map: &Map, reply: Generated) -> Option<Proposal> {
    let mut layer = map.ai.clone().unwrap_or_default();
    let mut changes = vec![];
    for n in reply.nodes {
        let shown = map.nodes.iter().find(|x| x.id == n.id);
        for note in &n.notes {
            if !shown.is_some_and(|x| x.notes.iter().any(|y| y.text == note.text)) { changes.push(format!("Note on {}: {}", shown.map_or(n.label.as_str(), |x| x.label.as_str()), clip(note.text.clone(), 80))); }
        }
        match shown {
            None => changes.push(format!("Add {} {}", n.kind, n.label)),
            Some(x) => {
                if !n.label.is_empty() && x.label != n.label && x.kind != "project" { changes.push(format!("Rename {} to {}", x.label, n.label)); }
                if !n.detail.is_empty() && x.detail != n.detail { changes.push(format!("Describe {}", x.label)); }
            }
        }
        match layer.nodes.iter_mut().find(|x| x.id == n.id) {
            Some(x) => {
                let mut notes = std::mem::take(&mut x.notes);
                for note in n.notes.clone() { add_note(&mut notes, note); }
                *x = MapNode { notes, ..n };
            }
            None => layer.nodes.push(n),
        }
    }
    let name = |id: &str| map.nodes.iter().chain(layer.nodes.iter()).find(|n| n.id == id).map_or_else(|| id.to_string(), |n| n.label.clone());
    let mut links = vec![];
    for e in reply.edges {
        if !map.edges.iter().any(|x| x.id == e.id) { links.push(format!("Connect {} to {}", name(&e.from), name(&e.to))); }
        match layer.edges.iter_mut().find(|x| x.id == e.id) { Some(x) => *x = e, None => layer.edges.push(e) }
    }
    changes.extend(links);
    if changes.is_empty() { return None; }
    Some(Proposal { time: now(), changes, layer })
}

fn prompt(purpose: &str, current: &Generated) -> String {
    format!(
        "You maintain the workflow map of a development environment. Explore the current folder with Read, Glob and Grep. Do not change anything.\n\
         {purpose}\n\
         This is the map scanned automatically:\n{}\n\
         Reply with only a JSON object: {{\"nodes\":[{{\"id\",\"label\",\"kind\",\"parent\",\"detail\",\"status\",\"confidence\",\"notes\":[{{\"kind\",\"text\"}}]}}],\"edges\":[{{\"from\",\"to\",\"label\",\"confidence\"}}]}}.\n\
         Reuse the ids above to rename or describe those nodes. New ids start with \"x:\". kind is component, file, package, task or note. \
         parent is a node id. status is \"active\" for work in progress, otherwise empty. detail is one sentence on what the part does. \
         Edges show real dependencies or data flow, labelled in a few words. At most 40 nodes. confidence is \"verified\" only when you read the files that show it, \"inferred\" when you are reasoning from names or structure, and \"unknown\" for a part you did not open. \
         notes are optional, at most three per node, one sentence each, only where they help: kind is observation, detail, dependency, limitation, decision, attention or investigation. \
         Never invent architecture.",
        serde_json::to_string(&json!({"nodes": current.nodes.iter().map(|n| json!({"id": n.id, "label": n.label, "kind": n.kind, "detail": n.detail})).collect::<Vec<_>>()})).unwrap_or_default()
    )
}

/// Runs `claude -p` read-only in the project folder. Blocking; at most five minutes.
pub fn ask_claude(dir: &str, purpose: &str, current: &Generated) -> Result<Generated, String> {
    parse_reply(&run_claude(dir, prompt(purpose, current))?)
}

/// One read-only question to Claude Code in a folder.
pub fn run_claude(dir: &str, text: String) -> Result<String, String> {
    let mut child = Command::new("cmd.exe")
        .args(["/d", "/c", "claude", "-p", "--output-format", "text", "--allowedTools", "Read,Glob,Grep", "--disallowedTools", "Bash,Edit,Write,WebFetch,WebSearch"])
        .current_dir(dir).creation_flags(NO_WINDOW).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped())
        .spawn().map_err(|e| format!("Could not start Claude Code: {e}"))?;
    if let Some(mut i) = child.stdin.take() { std::thread::spawn(move || { let _ = i.write_all(text.as_bytes()); }); }
    let drain = |pipe: Option<Box<dyn Read + Send>>| std::thread::spawn(move || { let mut s = String::new(); if let Some(mut p) = pipe { let _ = p.read_to_string(&mut s); } s });
    let out = drain(child.stdout.take().map(|p| Box::new(p) as _));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as _));
    let started = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? { break s; }
        if started.elapsed() > Duration::from_secs(300) {
            let _ = Command::new("taskkill").args(["/pid", &child.id().to_string(), "/t", "/f"]).creation_flags(NO_WINDOW).output();
            let _ = child.wait();
            return Err("Claude Code did not finish within five minutes".into());
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    let (out, err) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    if !status.success() {
        let why = if err.trim().is_empty() { out } else { err };
        return Err(format!("Claude Code failed: {}", clip(why.trim().to_string(), 300)));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_map_leaves_its_hand_work_in_the_project_map() {
        let root = MapNode { id: "root".into(), ..Default::default() };
        let mut project = Map { nodes: vec![root], ..Default::default() };
        let mine = MapNode { id: "u:1".into(), origin: "user".into(), parent: Some("s:gone".into()), ..Default::default() };
        let part = MapNode { id: "s:gone".into(), notes: vec![new_note("decision", "keep it", "you")], ..Default::default() };
        let old = Map { nodes: vec![part, mine], ..Default::default() };
        absorb(&mut project, &old);
        absorb(&mut project, &old);
        assert_eq!(project.nodes.len(), 2);
        assert_eq!(project.nodes[1].parent.as_deref(), Some("root"));
        assert_eq!(project.nodes[0].notes.len(), 1);
    }

    #[test]
    fn new_nodes_never_cover_one_placed_by_hand() {
        let mine = MapNode { id: "u:1".into(), kind: "note".into(), origin: "user".into(), x: 450.0, y: 0.0, ..Default::default() };
        let mut map = Map { nodes: vec![mine], ..Default::default() };
        let next = Generated { nodes: (0..4).map(|i| node(&format!("f:{i}"), "f", "file", "", Some("root"))).collect(), edges: vec![] };
        merge(&mut map, &next);
        let at: Vec<(f64, f64)> = map.nodes.iter().map(|n| (n.x, n.y)).collect();
        for (i, a) in at.iter().enumerate() {
            for b in &at[i + 1..] { assert!((a.0 - b.0).abs() >= 232.0 || (a.1 - b.1).abs() >= 66.0, "{a:?} covers {b:?}"); }
        }
    }

    fn project(dir: &Path) -> Project {
        serde_json::from_value(json!({"id": "p", "name": "Demo", "dir": dir.to_string_lossy()})).unwrap()
    }
    fn demo() -> PathBuf {
        let d = std::env::temp_dir().join(format!("termix-map-{}", new_id()));
        fs::create_dir_all(d.join("src/ui")).unwrap();
        fs::create_dir_all(d.join("src/core")).unwrap();
        fs::create_dir_all(d.join("node_modules/x")).unwrap();
        fs::write(d.join("package.json"), r#"{"dependencies":{"react":"1"}}"#).unwrap();
        fs::write(d.join("src/ui/index.ts"), "import { a } from '../core/model';\n").unwrap();
        fs::write(d.join("src/core/model.ts"), "export const a = 1;\n").unwrap();
        fs::write(d.join("node_modules/x/index.js"), "").unwrap();
        d
    }
    fn get<'a>(m: &'a Map, id: &str) -> &'a MapNode { m.nodes.iter().find(|n| n.id == id).unwrap() }

    #[test]
    fn scans_components_and_their_imports() {
        let d = demo();
        let (g, print) = scan_project(&project(&d)).unwrap();
        let ids: Vec<&str> = g.nodes.iter().map(|n| n.id.as_str()).collect();
        assert!(ids.contains(&"c:src/ui") && ids.contains(&"c:src/core") && ids.contains(&"f:package.json") && ids.contains(&"d:package.json"), "{ids:?}");
        assert!(!ids.iter().any(|i| i.contains("node_modules")));
        assert!(g.edges.iter().any(|e| e.from == "c:src/ui" && e.to == "c:src/core"), "{:?}", g.edges);
        assert_eq!(scan_project(&project(&d)).unwrap().1, print, "an unchanged project keeps its fingerprint");
        fs::write(d.join("src/core/new.ts"), "").unwrap();
        assert_ne!(scan_project(&project(&d)).unwrap().1, print);
    }

    #[test]
    fn regeneration_respects_hand_changes() {
        let d = demo();
        let (g, _) = scan_project(&project(&d)).unwrap();
        let mut m = Map::default();
        merge(&mut m, &g);
        edit(&mut m, Edit::Move { id: "c:src/ui".into(), x: 999.0, y: 555.0 }).unwrap();
        edit(&mut m, Edit::Change { id: "c:src/core".into(), label: Some("Engine".into()), detail: None, note: Some("keep".into()), color: Some("#f00".into()), parent: None }).unwrap();
        edit(&mut m, Edit::Lock { id: "f:package.json".into(), locked: true }).unwrap();
        edit(&mut m, Edit::Delete { id: "d:package.json".into() }).unwrap();
        edit(&mut m, Edit::Add { label: "Mine".into(), x: 1.0, y: 2.0, parent: None }).unwrap();
        edit(&mut m, Edit::Disconnect { id: "c:src/ui>c:src/core".into() }).unwrap();
        let mine = m.nodes.iter().find(|n| n.origin == "user").unwrap().id.clone();
        edit(&mut m, Edit::Connect { from: mine.clone(), to: "root".into(), label: None }).unwrap();

        let mut changed = g.clone();
        for n in &mut changed.nodes { n.label = format!("new {}", n.label); }
        merge(&mut m, &changed);
        assert_eq!((get(&m, "c:src/ui").x, get(&m, "c:src/ui").y), (999.0, 555.0));
        assert_eq!(get(&m, "c:src/ui").label, "new src/ui", "unedited text still updates");
        assert_eq!(get(&m, "c:src/core").label, "Engine");
        assert_eq!(get(&m, "c:src/core").note, "keep");
        assert_eq!(get(&m, "f:package.json").label, "package.json", "locked nodes do not change");
        assert!(get(&m, "d:package.json").hidden, "a deleted node stays gone");
        assert!(m.edges.iter().any(|e| e.id == "c:src/ui>c:src/core" && e.removed), "a deleted connection stays gone");
        assert_eq!(get(&m, &mine).label, "Mine");
        assert!(m.edges.iter().any(|e| e.from == mine));
    }

    #[test]
    fn the_hierarchy_cannot_loop() {
        let mut m = Map::default();
        merge(&mut m, &Generated { nodes: vec![node("a", "a", "component", "", None), node("b", "b", "component", "", Some("a"))], edges: vec![] });
        assert!(edit(&mut m, Edit::Change { id: "a".into(), label: None, detail: None, note: None, color: None, parent: Some("b".into()) }).is_err());
    }

    #[test]
    fn session_map_links_terminals_agents_and_components() {
        let d = demo();
        let p = project(&d);
        let mut pm = Map::default();
        merge(&mut pm, &scan_project(&p).unwrap().0);
        let mut s = Session::fresh("p", &d.join("src").join("ui").to_string_lossy(), None);
        s.name = Some("Frontend".into());
        let term = s.surfaces.keys().next().unwrap().clone();
        let (g, _) = scan_session(&p, &s, &HashMap::from([(term.clone(), "Claude Code".to_string())]), &pm);
        assert!(g.nodes.iter().any(|n| n.id == format!("a:{term}") && n.status == "active"));
        assert!(g.edges.iter().any(|e| e.from == format!("s:{term}") && e.to == "c:src/ui"));
    }

    #[test]
    fn later_updates_wait_for_review_and_keep_notes() {
        let mut map = Map::default();
        let first = parse_reply(r#"{"nodes":[{"id":"x:a","label":"Store","notes":[{"kind":"decision","text":"One writer."}]}],"edges":[]}"#).unwrap();
        assert_eq!(first.nodes[0].confidence, "inferred");
        map.ai = Some(first.clone());
        merge(&mut map, &first);
        assert!(propose(&map, first).is_none(), "nothing new, nothing to review");
        let next = parse_reply(r#"{"nodes":[{"id":"x:b","label":"Queue","confidence":"verified"}],"edges":[{"from":"x:a","to":"x:b"}]}"#).unwrap();
        map.proposal = propose(&map, next);
        assert_eq!(map.proposal.as_ref().unwrap().changes, ["Add component Queue", "Connect Store to Queue"]);
        assert_eq!(map.nodes.len(), 1, "not applied before it is accepted");
        edit(&mut map, Edit::Accept).unwrap();
        assert_eq!(map.ai.as_ref().unwrap().nodes.len(), 2, "what was not mentioned stays");
        assert!(map.history.last().unwrap().summary.starts_with("Accepted"));
        let note = map.nodes[0].notes[0].id.clone();
        edit(&mut map, Edit::Unnote { id: "x:a".into(), note }).unwrap();
        assert!(map.ai.as_ref().unwrap().nodes.iter().all(|n| n.notes.is_empty()), "a removed note does not come back");
    }

    #[test]
    fn reads_a_fenced_reply() {
        let g = parse_reply("Here:\n```json\n{\"nodes\":[{\"id\":\"x:db\",\"label\":\"DB\",\"kind\":\"weird\"}],\"edges\":[{\"from\":\"x:db\",\"to\":\"root\"}]}\n```").unwrap();
        assert_eq!((g.nodes[0].kind.as_str(), g.edges.len()), ("component", 1));
        assert!(parse_reply("I could not do it").is_err());
    }
}
