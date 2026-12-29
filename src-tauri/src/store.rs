//! Projects and sessions: the typed model, every structural change to it, and how it is kept on disk.
//!
//! Rust owns which projects and sessions exist, their order, and their starred and archived flags.
//! The renderer owns the live layout of an open session and hands it back through [`Store::sync`].
use crate::db::now;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::Mutex;

pub const SCHEMA: u32 = 3;
const FILE: &str = "workspace.json";
const BACKUPS: usize = 3;
const MAX_CLOSED: usize = 20;
const MAX_DELETED: usize = 500;

pub fn new_id() -> String { crate::services::random_hex(6) }

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Node {
    Pane { id: String, surfaces: Vec<String>, active: String },
    Split { id: String, dir: String, ratio: f64, a: Box<Node>, b: Box<Node> },
}

impl Node {
    pub fn pane_ids(&self, out: &mut Vec<String>) {
        match self {
            Node::Pane { id, .. } => out.push(id.clone()),
            Node::Split { a, b, .. } => { a.pane_ids(out); b.pane_ids(out); }
        }
    }
    /// Drops tabs that are unknown or listed twice, and the panes and splits this leaves empty.
    fn clean(self, known: &HashSet<String>, seen: &mut HashSet<String>) -> Option<Node> {
        match self {
            Node::Pane { id, mut surfaces, mut active } => {
                surfaces.retain(|s| known.contains(s) && seen.insert(s.clone()));
                if surfaces.is_empty() { return None; }
                if !surfaces.contains(&active) { active = surfaces[0].clone(); }
                Some(Node::Pane { id, surfaces, active })
            }
            Node::Split { id, dir, ratio, a, b } => match (a.clean(known, seen), b.clean(known, seen)) {
                (Some(a), Some(b)) => {
                    let ratio = if ratio.is_finite() { ratio.clamp(0.1, 0.9) } else { 0.5 };
                    let dir = if dir == "col" { "col".into() } else { "row".into() };
                    Some(Node::Split { id, dir, ratio, a: Box::new(a), b: Box::new(b) })
                }
                (x, y) => x.or(y),
            },
        }
    }
    fn remap(&mut self, ids: &BTreeMap<String, String>) {
        match self {
            Node::Pane { id, surfaces, active } => {
                *id = new_id();
                for s in surfaces.iter_mut() { if let Some(n) = ids.get(s) { *s = n.clone(); } }
                if let Some(n) = ids.get(active) { *active = n.clone(); }
            }
            Node::Split { id, a, b, .. } => { *id = new_id(); a.remap(ids); b.remap(ids); }
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Surface {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub title: String,
    /// Working directory, shell, custom title, resume command and the like.
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default)]
    pub starred: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell_id: Option<String>,
    pub root: Node,
    #[serde(default)]
    pub focused_pane: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zoomed_pane: Option<String>,
    pub surfaces: BTreeMap<String, Surface>,
    /// The panel this session was left on, restored when it is selected again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<String>,
    /// Closed tabs that can be reopened, newest last.
    #[serde(default)]
    pub closed: Vec<Value>,
}

impl Session {
    pub fn fresh(project_id: &str, cwd: &str, shell: Option<String>) -> Session {
        let surface = new_id();
        let pane = new_id();
        let mut extra = Map::new();
        extra.insert("cwd".into(), cwd.into());
        if let Some(s) = &shell { extra.insert("shellId".into(), s.clone().into()); }
        Session {
            id: new_id(), project_id: project_id.into(), name: None, color: None, starred: false, archived: false, pinned: false,
            cwd: cwd.into(), shell_id: shell,
            root: Node::Pane { id: pane.clone(), surfaces: vec![surface.clone()], active: surface.clone() },
            focused_pane: pane, zoomed_pane: None, view: None,
            surfaces: BTreeMap::from([(surface.clone(), Surface { id: surface, kind: "terminal".into(), title: String::new(), extra })]),
            closed: vec![],
        }
    }

    /// Makes the layout consistent with its tabs. A session is never left without a terminal.
    fn repair(&mut self) {
        let known: HashSet<String> = self.surfaces.keys().cloned().collect();
        let mut seen = HashSet::new();
        match self.root.clone().clean(&known, &mut seen) {
            Some(root) => {
                self.root = root;
                self.surfaces.retain(|id, _| seen.contains(id));
            }
            None => {
                let f = Session::fresh(&self.project_id, &self.cwd, self.shell_id.clone());
                self.root = f.root;
                self.surfaces = f.surfaces;
                self.focused_pane = f.focused_pane;
            }
        }
        let mut panes = vec![];
        self.root.pane_ids(&mut panes);
        if !panes.contains(&self.focused_pane) { self.focused_pane = panes[0].clone(); }
        if self.zoomed_pane.as_ref().is_some_and(|z| !panes.contains(z)) { self.zoomed_pane = None; }
        if self.closed.len() > MAX_CLOSED { self.closed.drain(..self.closed.len() - MAX_CLOSED); }
    }

    /// The same layout with new ids, so the copy starts its own processes.
    fn duplicate(&self) -> Session {
        let ids: BTreeMap<String, String> = self.surfaces.keys().map(|k| (k.clone(), new_id())).collect();
        let mut copy = self.clone();
        copy.id = new_id();
        copy.starred = false;
        copy.closed = vec![];
        copy.zoomed_pane = None;
        copy.surfaces = self.surfaces.values().map(|s| {
            let mut s = s.clone();
            s.id = ids[&s.id].clone();
            // A resume command belongs to the original's agent conversation.
            s.extra.remove("resume");
            s.extra.remove("exitCode");
            (s.id.clone(), s)
        }).collect();
        copy.root.remap(&ids);
        copy.focused_pane = String::new();
        copy
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    #[serde(default = "default_icon")]
    pub icon: String,
    /// Accent color as `#rrggbb`; empty uses the app's accent.
    #[serde(default)]
    pub color: String,
    #[serde(default)]
    pub dir: String,
    #[serde(default)]
    pub starred: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default = "yes")]
    pub expanded: bool,
    /// Claude Code keeps this project's documentation current. On unless switched off.
    #[serde(default = "yes")]
    pub auto_docs: bool,
}
fn default_icon() -> String { "folder".into() }
fn yes() -> bool { true }

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub schema: u32,
    #[serde(default)]
    pub projects: Vec<Project>,
    /// Display order within a project is the order here.
    #[serde(default)]
    pub sessions: Vec<Session>,
    #[serde(default)]
    pub active_session: String,
    #[serde(default = "yes")]
    pub sidebar_visible: bool,
    /// Ids that a late save from the renderer must not bring back.
    #[serde(default)]
    pub deleted: Vec<String>,
}

#[derive(Deserialize, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Patch {
    pub name: Option<String>,
    pub icon: Option<String>,
    pub dir: Option<String>,
    pub color: Option<String>,
    pub starred: Option<bool>,
    pub archived: Option<bool>,
    pub expanded: Option<bool>,
    pub auto_docs: Option<bool>,
}

#[derive(Deserialize, Debug)]
#[serde(tag = "op", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Op {
    ProjectCreate { name: Option<String>, dir: String, icon: Option<String>, color: Option<String>, shell_id: Option<String> },
    ProjectUpdate { id: String, patch: Patch },
    ProjectDelete { id: String },
    ProjectMove { id: String, to: usize },
    SessionCreate { project_id: String, name: Option<String>, shell_id: Option<String> },
    SessionUpdate { id: String, patch: Patch },
    SessionDuplicate { id: String },
    SessionDelete { id: String },
    SessionMove { id: String, to: usize },
    SessionSelect { id: String },
    /// A restored snapshot may bring back sessions that had been deleted.
    Revive { ids: Vec<String> },
}

fn folder_name(dir: &str) -> String {
    let t = dir.trim_end_matches(['\\', '/']);
    t.rsplit(['\\', '/']).next().filter(|n| !n.is_empty()).unwrap_or("Project").to_string()
}

fn name_of(text: Option<String>) -> Option<String> {
    text.map(|t| t.trim().chars().take(120).collect::<String>()).filter(|t| !t.is_empty())
}

impl State {
    pub fn empty() -> State { State { schema: SCHEMA, projects: vec![], sessions: vec![], active_session: String::new(), sidebar_visible: true, deleted: vec![] } }

    fn project_mut(&mut self, id: &str) -> Result<&mut Project, String> {
        self.projects.iter_mut().find(|p| p.id == id).ok_or_else(|| "That project no longer exists".into())
    }
    fn session_at(&self, id: &str) -> Result<usize, String> {
        self.sessions.iter().position(|s| s.id == id).ok_or_else(|| "That session no longer exists".into())
    }
    fn open_session(&self, project: &str) -> Option<String> {
        self.sessions.iter().find(|s| s.project_id == project && !s.archived).map(|s| s.id.clone())
    }
    fn forget(&mut self, id: String) {
        self.deleted.push(id);
        if self.deleted.len() > MAX_DELETED { self.deleted.drain(..self.deleted.len() - MAX_DELETED); }
    }

    /// Restores every invariant: each session has a project, each live project a session, and a session is active whenever one can be.
    /// There may be no project at all: nothing is created on the user's behalf.
    pub fn repair(&mut self) {
        self.schema = SCHEMA;
        let mut seen = HashSet::new();
        self.projects.retain(|p| !p.id.is_empty() && seen.insert(p.id.clone()));
        let mut seen = HashSet::new();
        self.sessions.retain(|s| !s.id.is_empty() && seen.insert(s.id.clone()));
        let known: HashSet<String> = self.projects.iter().map(|p| p.id.clone()).collect();
        // A session cannot outlive its folder: there is nowhere else it belongs.
        self.sessions.retain(|s| known.contains(&s.project_id));
        for s in &mut self.sessions {
            s.repair();
        }
        let empty: Vec<(String, String)> = self.projects.iter().filter(|p| !p.archived && !self.sessions.iter().any(|s| s.project_id == p.id && !s.archived)).map(|p| (p.id.clone(), p.dir.clone())).collect();
        for (id, dir) in empty {
            let mut s = Session::fresh(&id, &dir, None);
            s.repair();
            self.sessions.push(s);
        }
        let live = |s: &Session| !s.archived && self.projects.iter().any(|p| p.id == s.project_id && !p.archived);
        if !self.sessions.iter().any(|s| s.id == self.active_session && live(s)) {
            self.active_session = self.sessions.iter().find(|s| live(s)).map(|s| s.id.clone()).unwrap_or_default();
        }
    }

    pub fn apply(&mut self, op: Op) -> Result<(), String> {
        match op {
            Op::ProjectCreate { name, dir, icon, color, shell_id } => {
                if !Path::new(&dir).is_dir() { return Err(format!("\"{dir}\" is not a folder")); }
                // Opening a folder that already is a project goes to it instead of making a twin.
                let norm = |d: &str| d.trim_end_matches(['\\', '/']).to_lowercase();
                if name.is_none() {
                    if let Some(p) = self.projects.iter_mut().find(|p| norm(&p.dir) == norm(&dir)) {
                        p.archived = false;
                        p.expanded = true;
                        let id = p.id.clone();
                        match self.open_session(&id) {
                            Some(s) => self.active_session = s,
                            None => {
                                let s = Session::fresh(&id, &dir, shell_id);
                                self.active_session = s.id.clone();
                                self.sessions.push(s);
                            }
                        }
                        self.repair();
                        return Ok(());
                    }
                }
                let id = new_id();
                self.projects.push(Project { id: id.clone(), name: name_of(name).unwrap_or_else(|| folder_name(&dir)), icon: icon.unwrap_or_else(default_icon), color: color.unwrap_or_default(), dir: dir.clone(), starred: false, archived: false, expanded: true, auto_docs: true });
                let s = Session::fresh(&id, &dir, shell_id);
                self.active_session = s.id.clone();
                self.sessions.push(s);
            }
            Op::ProjectUpdate { id, patch } => {
                if let Some(dir) = &patch.dir { if !Path::new(dir).is_dir() { return Err(format!("\"{dir}\" is not a folder")); } }
                let p = self.project_mut(&id)?;
                if let Some(n) = name_of(patch.name) { p.name = n; }
                if let Some(v) = patch.icon { p.icon = v; }
                if let Some(v) = patch.color { p.color = v; }
                if let Some(v) = patch.dir { p.dir = v; }
                if let Some(v) = patch.starred { p.starred = v; }
                if let Some(v) = patch.archived { p.archived = v; }
                if let Some(v) = patch.expanded { p.expanded = v; }
                if let Some(v) = patch.auto_docs { p.auto_docs = v; }
            }
            Op::ProjectDelete { id } => {
                self.project_mut(&id)?;
                self.projects.retain(|p| p.id != id);
                let gone: Vec<String> = self.sessions.iter().filter(|s| s.project_id == id).map(|s| s.id.clone()).collect();
                self.sessions.retain(|s| s.project_id != id);
                for g in gone { self.forget(g); }
            }
            Op::ProjectMove { id, to } => {
                let from = self.projects.iter().position(|p| p.id == id).ok_or("That project no longer exists")?;
                let p = self.projects.remove(from);
                self.projects.insert(to.min(self.projects.len()), p);
            }
            Op::SessionCreate { project_id, name, shell_id } => {
                let p = self.project_mut(&project_id)?;
                p.expanded = true;
                p.archived = false;
                let dir = p.dir.clone();
                let mut s = Session::fresh(&project_id, &dir, shell_id);
                let count = self.sessions.iter().filter(|x| x.project_id == project_id).count();
                s.name = Some(name_of(name).unwrap_or_else(|| format!("Session {}", count + 1)));
                self.active_session = s.id.clone();
                self.sessions.push(s);
            }
            Op::SessionUpdate { id, patch } => {
                let i = self.session_at(&id)?;
                let s = &mut self.sessions[i];
                if let Some(n) = patch.name { s.name = name_of(Some(n)); }
                if let Some(c) = patch.color { s.color = Some(c).filter(|c| !c.is_empty()); }
                if let Some(v) = patch.starred { s.starred = v; }
                if let Some(v) = patch.archived {
                    s.archived = v;
                    if !v {
                        let project = s.project_id.clone();
                        let p = self.project_mut(&project)?;
                        p.archived = false;
                        p.expanded = true;
                        self.active_session = id;
                    }
                }
            }
            Op::SessionDuplicate { id } => {
                let i = self.session_at(&id)?;
                let mut copy = self.sessions[i].duplicate();
                copy.name = Some(format!("{} copy", self.sessions[i].name.clone().unwrap_or_else(|| "Session".into())));
                copy.archived = false;
                copy.repair();
                self.active_session = copy.id.clone();
                self.sessions.insert(i + 1, copy);
            }
            Op::SessionDelete { id } => {
                let i = self.session_at(&id)?;
                let project = self.sessions.remove(i).project_id;
                self.forget(id.clone());
                if self.active_session == id { self.active_session = self.open_session(&project).unwrap_or_default(); }
            }
            Op::SessionMove { id, to } => {
                let i = self.session_at(&id)?;
                let s = self.sessions.remove(i);
                let siblings: Vec<usize> = self.sessions.iter().enumerate().filter(|(_, x)| x.project_id == s.project_id).map(|(i, _)| i).collect();
                let at = siblings.get(to).copied().unwrap_or_else(|| siblings.last().map_or(self.sessions.len(), |l| l + 1));
                self.sessions.insert(at, s);
            }
            Op::SessionSelect { id } => {
                let i = self.session_at(&id)?;
                if self.sessions[i].archived { return Err("That session is archived".into()); }
                self.active_session = id;
            }
            Op::Revive { ids } => self.deleted.retain(|d| !ids.contains(d)),
        }
        self.repair();
        Ok(())
    }

    /// Takes the live layouts from the renderer. Flags and order stay as Rust has them.
    pub fn sync(&mut self, incoming: &Value) {
        for raw in incoming["sessions"].as_array().into_iter().flatten() {
            let Ok(mut next) = serde_json::from_value::<Session>(raw.clone()) else {
                crate::log::warn("session.rejected", json!({"id": raw["id"]}));
                continue;
            };
            if self.deleted.contains(&next.id) { continue; }
            match self.sessions.iter_mut().find(|s| s.id == next.id) {
                Some(old) => {
                    next.project_id = old.project_id.clone();
                    next.starred = old.starred;
                    next.archived = old.archived;
                    *old = next;
                }
                None => self.sessions.push(next),
            }
        }
        if let Some(a) = incoming["activeSession"].as_str() { self.active_session = a.into(); }
        if let Some(v) = incoming["sidebarVisible"].as_bool() { self.sidebar_visible = v; }
        self.repair();
    }
}

/// The first schema was a flat list of workspaces in `session.json`; each becomes a session of the project for its folder.
pub fn migrate_v1(old: &Value, home: &str) -> State {
    let mut state = State::empty();
    for w in old["workspaces"].as_array().into_iter().flatten() {
        let Ok(mut s) = serde_json::from_value::<Session>(w.clone()) else { continue };
        let dir = if s.cwd.is_empty() { home.to_string() } else { s.cwd.clone() };
        let project = match state.projects.iter().find(|p| p.dir.eq_ignore_ascii_case(&dir)) {
            Some(p) => p.id.clone(),
            None => {
                let id = new_id();
                state.projects.push(Project { id: id.clone(), name: folder_name(&dir), icon: default_icon(), color: String::new(), dir, starred: false, archived: false, expanded: true, auto_docs: true });
                id
            }
        };
        s.project_id = project;
        state.sessions.push(s);
    }
    state.active_session = old["activeWorkspace"].as_str().unwrap_or_default().into();
    state.sidebar_visible = old["sidebarVisible"].as_bool().unwrap_or(true);
    state.repair();
    state
}

fn parse(file: &Path) -> Result<State, String> {
    let text = fs::read_to_string(file).map_err(|e| e.to_string())?;
    let state: State = serde_json::from_str(text.trim_start_matches('\u{feff}')).map_err(|e| e.to_string())?;
    if state.schema > SCHEMA { return Err(format!("written by a newer Termix (schema {})", state.schema)); }
    Ok(state)
}

/// Earlier versions made a "Home" project on their own. An untouched one is removed; one that was
/// used keeps everything and takes its folder's name.
fn retire_home(state: &mut State, home: &str) {
    if state.schema >= 3 || home.is_empty() { return; }
    let Some(i) = state.projects.iter().position(|p| p.name == "Home" && p.dir.eq_ignore_ascii_case(home)) else { return };
    let id = state.projects[i].id.clone();
    let mine: Vec<&Session> = state.sessions.iter().filter(|s| s.project_id == id).collect();
    let pristine = !state.projects[i].starred && mine.len() <= 1 && mine.iter().all(|s| {
        s.name.is_none() && !s.starred && s.closed.is_empty() && s.surfaces.len() == 1
            && s.surfaces.values().all(|t| !t.extra.contains_key("customTitle") && !t.extra.contains_key("resume"))
    });
    if pristine {
        state.projects.remove(i);
        state.sessions.retain(|s| s.project_id != id);
    } else {
        state.projects[i].name = folder_name(home);
    }
}

/// Write to a temporary file, flush it to disk, then swap it in.
pub fn write_durable(file: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = file.with_extension("tmp");
    let mut f = fs::File::create(&tmp)?;
    f.write_all(data)?;
    f.sync_all()?;
    drop(f);
    fs::rename(&tmp, file)
}

fn backup(dir: &Path, n: usize) -> PathBuf { dir.join(format!("workspace.bak{n}.json")) }

/// Loads the newest readable copy. The second value says what had to be recovered, if anything.
pub fn load(dir: &Path, home: &str) -> (State, Option<String>) {
    let main = dir.join(FILE);
    let mut notice = None;
    if main.exists() {
        match parse(&main) {
            Ok(mut s) => {
                retire_home(&mut s, home);
                s.repair();
                // Keep a few generations from earlier runs.
                for n in (1..BACKUPS).rev() { let _ = fs::copy(backup(dir, n), backup(dir, n + 1)); }
                let _ = fs::copy(&main, backup(dir, 1));
                return (s, None);
            }
            Err(e) => {
                let kept = dir.join(format!("workspace.corrupt-{}.json", now()));
                let _ = fs::copy(&main, &kept);
                crate::log::error("workspace.unreadable", json!({"error": e, "kept": kept.to_string_lossy()}));
                notice = Some(format!("The saved workspace could not be read ({e}). It was kept as {}.", kept.display()));
            }
        }
    }
    // `workspace.prev.json` is the save before last; the numbered files are from earlier runs.
    for file in std::iter::once(dir.join("workspace.prev.json")).chain((1..=BACKUPS).map(|n| backup(dir, n))) {
        if let Ok(mut s) = parse(&file) {
            retire_home(&mut s, home);
            s.repair();
            let what = format!("Restored projects and sessions from {}.", file.file_name().unwrap_or_default().to_string_lossy());
            return (s, Some(notice.map_or(what.clone(), |n| format!("{n} {what}"))));
        }
    }
    let old = fs::read_to_string(dir.join("session.json")).ok().and_then(|t| serde_json::from_str::<Value>(t.trim_start_matches('\u{feff}')).ok());
    if let Some(old) = old.filter(|v| v["version"] == 1) { return (migrate_v1(&old, home), notice); }
    (State::empty(), notice)
}

pub struct Store {
    dir: PathBuf,
    state: Mutex<State>,
    dirty: AtomicBool,
    /// Held while writing, so the saver thread and shutdown cannot interleave.
    writing: Mutex<()>,
    pub notice: Option<String>,
}

impl Store {
    pub fn open(dir: &Path) -> Store {
        let home = std::env::var("USERPROFILE").unwrap_or_default();
        let (state, notice) = load(dir, &home);
        Store { dir: dir.into(), state: Mutex::new(state), dirty: AtomicBool::new(true), writing: Default::default(), notice }
    }
    fn lock(&self) -> std::sync::MutexGuard<'_, State> { self.state.lock().unwrap_or_else(|p| p.into_inner()) }
    pub fn snapshot(&self) -> State { self.lock().clone() }
    pub fn value(&self) -> Value { serde_json::to_value(&*self.lock()).unwrap_or_default() }

    /// All or nothing: a failed change leaves the state as it was.
    pub fn apply(&self, op: Value) -> Result<Value, String> {
        let op: Op = serde_json::from_value(op).map_err(|e| format!("invalid change: {e}"))?;
        let mut state = self.lock();
        let mut next = state.clone();
        next.apply(op)?;
        *state = next;
        self.dirty.store(true, SeqCst);
        serde_json::to_value(&*state).map_err(|e| e.to_string())
    }

    pub fn sync(&self, incoming: &Value) {
        self.lock().sync(incoming);
        self.dirty.store(true, SeqCst);
    }

    pub fn flush(&self) {
        let _writing = self.writing.lock().unwrap_or_else(|p| p.into_inner());
        if !self.dirty.swap(false, SeqCst) { return; }
        let text = serde_json::to_vec_pretty(&*self.lock()).unwrap_or_default();
        let main = self.dir.join(FILE);
        if parse(&main).is_ok() { let _ = fs::copy(&main, self.dir.join("workspace.prev.json")); }
        if let Err(e) = write_durable(&main, &text) {
            self.dirty.store(true, SeqCst);
            crate::log::error("workspace.save_failed", json!({"error": e.to_string()}));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("termix-test-{name}-{}", new_id()));
        fs::create_dir_all(&d).unwrap();
        d
    }
    fn state(dir: &Path) -> State {
        let mut s = State::empty();
        apply(&mut s, json!({"op": "projectCreate", "name": "Start", "dir": dir.to_string_lossy()}));
        s
    }
    fn apply(s: &mut State, v: Value) { s.apply(serde_json::from_value(v).unwrap()).unwrap(); }

    #[test]
    fn project_and_session_lifecycle() {
        let dir = temp("life");
        let d = dir.to_string_lossy().into_owned();
        let mut s = state(&dir);
        apply(&mut s, json!({"op": "projectCreate", "name": "Bio", "dir": d}));
        let project = s.projects.last().unwrap().id.clone();
        apply(&mut s, json!({"op": "sessionCreate", "projectId": project, "name": "Training"}));
        let training = s.active_session.clone();
        apply(&mut s, json!({"op": "sessionDuplicate", "id": training}));
        let copy = s.sessions.iter().find(|x| x.id == s.active_session).unwrap().clone();
        let original = s.sessions.iter().find(|x| x.id == training).unwrap().clone();
        assert_eq!(copy.name.as_deref(), Some("Training copy"));
        assert!(copy.surfaces.keys().all(|k| !original.surfaces.contains_key(k)), "a copy shares no terminal ids");

        apply(&mut s, json!({"op": "sessionUpdate", "id": copy.id, "patch": {"archived": true}}));
        assert_ne!(s.active_session, copy.id);
        apply(&mut s, json!({"op": "sessionUpdate", "id": copy.id, "patch": {"archived": false}}));
        assert_eq!(s.active_session, copy.id);

        apply(&mut s, json!({"op": "sessionMove", "id": copy.id, "to": 0}));
        assert_eq!(s.sessions.iter().find(|x| x.project_id == project).unwrap().id, copy.id);

        apply(&mut s, json!({"op": "projectDelete", "id": project}));
        assert!(!s.sessions.iter().any(|x| x.project_id == project));
        assert!(!s.active_session.is_empty());
    }

    #[test]
    fn a_late_save_cannot_revive_a_deleted_session() {
        let dir = temp("late");
        let mut s = state(&dir);
        let old = s.sessions[0].clone();
        apply(&mut s, json!({"op": "sessionDelete", "id": old.id}));
        s.sync(&json!({"sessions": [old]}));
        assert!(!s.sessions.iter().any(|x| x.id == old.id));
    }

    #[test]
    fn broken_layouts_are_repaired() {
        let mut s: Session = serde_json::from_value(json!({
            "id": "s", "focusedPane": "gone", "surfaces": {"a": {"id": "a", "kind": "terminal"}, "orphan": {"id": "orphan", "kind": "terminal"}},
            "root": {"type": "split", "id": "x", "dir": "row", "ratio": 7.0,
                "a": {"type": "pane", "id": "p1", "surfaces": ["a", "a", "missing"], "active": "missing"},
                "b": {"type": "pane", "id": "p2", "surfaces": [], "active": ""}}
        })).unwrap();
        s.repair();
        assert_eq!(s.root, Node::Pane { id: "p1".into(), surfaces: vec!["a".into()], active: "a".into() });
        assert_eq!(s.focused_pane, "p1");
        assert_eq!(s.surfaces.len(), 1);
    }

    #[test]
    fn survives_restart_and_corruption() {
        let dir = temp("disk");
        let store = Store::open(&dir);
        store.apply(json!({"op": "projectCreate", "name": "Kept", "dir": dir.to_string_lossy()})).unwrap();
        store.flush();
        let again = Store::open(&dir);
        assert!(again.snapshot().projects.iter().any(|p| p.name == "Kept"));
        assert!(again.notice.is_none());

        fs::write(dir.join(FILE), "{ truncated").unwrap();
        let recovered = Store::open(&dir);
        assert!(recovered.snapshot().projects.iter().any(|p| p.name == "Kept"), "restored from a backup");
        assert!(recovered.notice.is_some());
        assert!(fs::read_dir(&dir).unwrap().flatten().any(|f| f.file_name().to_string_lossy().starts_with("workspace.corrupt-")));
    }

    #[test]
    fn migrates_the_old_session_file() {
        let dir = temp("v1");
        let pane = json!({"type": "pane", "id": "p", "surfaces": ["t"], "active": "t"});
        let w = |id: &str| json!({"id": id, "cwd": "C:\\code\\api", "root": pane, "focusedPane": "p", "surfaces": {"t": {"id": "t", "kind": "terminal", "title": "", "cwd": "C:\\code\\api"}}, "status": []});
        fs::write(dir.join("session.json"), json!({"version": 1, "activeWorkspace": "two", "workspaces": [w("one"), w("two")]}).to_string()).unwrap();
        let (s, _) = load(&dir, "C:\\Users\\x");
        assert_eq!(s.projects.len(), 1);
        assert_eq!(s.projects[0].name, "api");
        assert_eq!(s.sessions.len(), 2);
        assert_eq!(s.active_session, "two");
        assert_eq!(s.sessions[0].surfaces["t"].extra["cwd"], "C:\\code\\api");
    }

    #[test]
    fn nothing_exists_until_the_user_makes_a_folder() {
        let dir = temp("blank");
        let (s, notice) = load(&dir, "C:\\Users\\x");
        assert!(s.projects.is_empty() && s.sessions.is_empty() && s.active_session.is_empty() && notice.is_none());
        let mut s = state(&dir);
        let only = s.projects[0].id.clone();
        apply(&mut s, json!({"op": "projectUpdate", "id": only, "patch": {"color": "#ff8800", "icon": "code"}}));
        assert_eq!((s.projects[0].color.as_str(), s.projects[0].icon.as_str()), ("#ff8800", "code"));
        apply(&mut s, json!({"op": "projectDelete", "id": only}));
        assert!(s.projects.is_empty() && s.sessions.is_empty() && s.active_session.is_empty());
    }

    #[test]
    fn an_untouched_home_project_is_dropped_and_a_used_one_is_renamed() {
        let home = "C:\\Users\\x";
        let old = |name: Option<&str>| {
            let mut session = Session::fresh("h", home, None);
            session.name = name.map(Into::into);
            State { schema: 2, projects: vec![Project { id: "h".into(), name: "Home".into(), icon: default_icon(), color: String::new(), dir: home.into(), starred: false, archived: false, expanded: true, auto_docs: true }], sessions: vec![session], ..State::empty() }
        };
        let mut untouched = old(None);
        retire_home(&mut untouched, home);
        assert!(untouched.projects.is_empty() && untouched.sessions.is_empty());
        let mut used = old(Some("work"));
        retire_home(&mut used, home);
        assert_eq!(used.projects[0].name, "x");
        assert_eq!(used.sessions.len(), 1);
    }

    #[test]
    fn many_sessions_stay_consistent() {
        let dir = temp("churn");
        let mut s = state(&dir);
        let project = s.projects[0].id.clone();
        for i in 0..300 {
            apply(&mut s, json!({"op": "sessionCreate", "projectId": project}));
            let id = s.active_session.clone();
            if i % 2 == 0 { apply(&mut s, json!({"op": "sessionDelete", "id": id})); }
            if i % 7 == 0 { let id = s.active_session.clone(); apply(&mut s, json!({"op": "sessionDuplicate", "id": id})); }
        }
        let ids: HashSet<&String> = s.sessions.iter().map(|x| &x.id).collect();
        assert_eq!(ids.len(), s.sessions.len());
        assert!(ids.contains(&s.active_session));
    }
}
