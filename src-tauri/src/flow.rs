//! The live agent map of one project. Claude writes it through `termix flow`; hooks add what they observe.
//! One map per project: terminal agents own a terminal, subagents live inside one, an orchestrator coordinates.
use crate::db::{now, Db};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const ROLES: [&str; 3] = ["orchestrator", "terminal", "subagent"];
pub const STATUSES: [&str; 5] = ["planned", "working", "blocked", "done", "failed"];
const MAX_AGENTS: usize = 60;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub role: String,
    pub task: String,
    /// The terminal it owns, or for a subagent the terminal it runs in.
    pub surface: String,
    /// Who delegates to it.
    pub parent: String,
    /// Agents that must finish first.
    pub deps: Vec<String>,
    pub status: String,
    pub note: String,
    /// The tool call that spawned it, to close it again.
    pub call: String,
    pub updated: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Flow {
    pub goal: String,
    pub agents: Vec<Agent>,
    pub updated: i64,
}

fn key(project: &str) -> String { format!("flow:{project}") }
pub fn load(db: &Db, project: &str) -> Flow { serde_json::from_value(db.get(&key(project))).unwrap_or_default() }
pub fn save(db: &Db, project: &str, flow: &mut Flow) {
    flow.updated = now();
    db.set(&key(project), &serde_json::to_value(flow).unwrap_or_default());
}

fn short(text: &str, max: usize) -> String { text.trim().chars().take(max).collect() }
fn str_of(v: &Value, k: &str) -> String { v[k].as_str().unwrap_or_default().to_string() }

impl Flow {
    fn find(&mut self, id: &str) -> Option<&mut Agent> { self.agents.iter_mut().find(|a| a.id == id) }

    /// The agent that owns a terminal.
    pub fn owner(&self, surface: &str) -> Option<&Agent> { self.agents.iter().find(|a| a.surface == surface && a.role != "subagent") }

    /// Every terminal running an agent has exactly one primary agent, kept for as long as the map is.
    pub fn attach(&mut self, surface: &str, name: &str) -> String {
        if let Some(a) = self.owner(surface) { return a.id.clone(); }
        let mut n = self.agents.iter().filter(|a| a.role != "subagent").count() + 1;
        while self.agents.iter().any(|a| a.id == format!("t{n}")) { n += 1; }
        let id = format!("t{n}");
        self.agents.push(Agent { id: id.clone(), name: short(name, 60), role: "terminal".into(), surface: surface.into(), status: "working".into(), updated: now(), ..Default::default() });
        id
    }

    /// Claude's plan: `{goal?, agents: [{id, name, role, task, parent, deps}]}`. Agents are matched by id, so
    /// sending a plan again reorganizes it without losing progress. A new goal drops the old unowned work.
    pub fn plan(&mut self, input: &Value, surface: &str) -> Result<(), String> {
        let list = input["agents"].as_array().filter(|a| !a.is_empty()).ok_or("the plan needs a non-empty \"agents\" list")?;
        let mut incoming = vec![];
        for v in list {
            let id = short(&str_of(v, "id"), 40);
            let role = str_of(v, "role");
            if id.is_empty() || id.contains(char::is_whitespace) { return Err("every agent needs an id without spaces".into()); }
            if !ROLES.contains(&role.as_str()) { return Err(format!("agent {id}: role must be orchestrator, terminal or subagent")); }
            incoming.push((id, role, v));
        }
        let goal = short(&str_of(input, "goal"), 300);
        if !goal.is_empty() && goal != self.goal {
            self.goal = goal;
            self.agents.retain(|a| !a.surface.is_empty() && a.role != "subagent");
            for a in &mut self.agents { a.task.clear(); a.deps.clear(); a.parent.clear(); a.note.clear(); a.role = "terminal".into(); }
        }
        // The planning terminal is the orchestrator: its own agent takes the planned id.
        if let Some((id, _, _)) = incoming.iter().find(|x| x.1 == "orchestrator") {
            if let Some(mine) = self.owner(surface).map(|a| a.id.clone()) {
                if mine != *id && self.find(id).is_none() { self.rename(&mine, id); }
            }
        }
        for (id, role, v) in incoming {
            if self.find(&id).is_none() {
                if self.agents.len() >= MAX_AGENTS { return Err("too many agents".into()); }
                self.agents.push(Agent { id: id.clone(), status: "planned".into(), ..Default::default() });
            }
            if role == "orchestrator" {
                for a in &mut self.agents {
                    if a.id != id && a.role == "orchestrator" { a.role = "terminal".into(); }
                    if a.id != id && !surface.is_empty() && a.surface == surface && a.role != "subagent" { a.surface.clear(); }
                }
            }
            let a = self.find(&id).unwrap();
            a.role = role;
            for (field, max, k) in [(&mut a.name, 60, "name"), (&mut a.task, 400, "task"), (&mut a.parent, 40, "parent")] {
                if v[k].is_string() { *field = short(&str_of(v, k), max); }
            }
            if a.name.is_empty() { a.name = id.clone(); }
            if let Some(deps) = v["deps"].as_array() { a.deps = deps.iter().filter_map(Value::as_str).map(|d| short(d, 40)).collect(); }
            if a.role == "orchestrator" && !surface.is_empty() { a.surface = surface.into(); a.status = "working".into(); }
            a.updated = now();
        }
        let known: Vec<String> = self.agents.iter().map(|a| a.id.clone()).collect();
        for a in &mut self.agents {
            a.deps.retain(|d| *d != a.id && known.contains(d));
            if a.parent == a.id || !known.contains(&a.parent) { a.parent.clear(); }
        }
        Ok(())
    }

    fn rename(&mut self, from: &str, to: &str) {
        for a in &mut self.agents {
            if a.id == from { a.id = to.into(); }
            if a.parent == from { a.parent = to.into(); }
            for d in &mut a.deps { if d == from { *d = to.into(); } }
        }
    }

    pub fn set(&mut self, id: &str, status: &str, note: &str) -> Result<(), String> {
        if !STATUSES.contains(&status) { return Err(format!("status must be one of {}", STATUSES.join(", "))); }
        let a = self.find(id).ok_or_else(|| format!("no agent {id}; see termix flow"))?;
        a.status = status.into();
        if !note.is_empty() { a.note = short(note, 400); }
        a.updated = now();
        Ok(())
    }

    /// Gives a planned terminal agent the calling terminal (or another one the user picked).
    pub fn claim(&mut self, id: &str, surface: &str) -> Result<(), String> {
        let a = self.find(id).ok_or_else(|| format!("no agent {id}; see termix flow"))?;
        if a.role == "subagent" { return Err("a subagent does not own a terminal".into()); }
        a.surface = surface.into();
        a.status = "working".into();
        a.updated = now();
        // One primary agent per terminal: the stand-in made for this terminal gives way.
        self.agents.retain(|a| a.id == id || a.surface != surface || a.role == "subagent" || !a.task.is_empty());
        for a in &mut self.agents { if a.id != id && a.surface == surface && a.role != "subagent" { a.surface.clear(); } }
        Ok(())
    }

    pub fn remove(&mut self, id: &str) {
        self.agents.retain(|a| a.id != id);
        for a in &mut self.agents {
            a.deps.retain(|d| d != id);
            if a.parent == id { a.parent.clear(); }
        }
    }

    /// A terminal agent spawned a subagent. A planned one is recognised by `[flow:ID]` or its name.
    pub fn spawned(&mut self, surface: &str, call: &str, kind: &str, text: &str) {
        let parent = self.attach(surface, "Claude Code");
        let said = text.to_lowercase();
        let planned = self.agents.iter().position(|a| a.role == "subagent" && a.status != "done" && a.call.is_empty()
            && (said.contains(&format!("[flow:{}]", a.id.to_lowercase())) || a.name.eq_ignore_ascii_case(kind)));
        let i = planned.unwrap_or_else(|| {
            // Keep the map readable: the oldest finished stray makes room.
            if self.agents.len() >= MAX_AGENTS {
                if let Some(old) = self.agents.iter().position(|a| a.role == "subagent" && a.status == "done") { self.agents.remove(old); }
            }
            let id = format!("s{}", call.chars().rev().take(6).collect::<String>());
            self.agents.push(Agent { id, name: short(if kind.is_empty() { "Subagent" } else { kind }, 60), role: "subagent".into(), task: short(text, 200), ..Default::default() });
            self.agents.len() - 1
        });
        let a = &mut self.agents[i];
        a.surface = surface.into();
        if a.parent.is_empty() { a.parent = parent; }
        a.call = call.into();
        a.status = "working".into();
        a.updated = now();
    }

    pub fn returned(&mut self, call: &str) {
        if let Some(a) = self.agents.iter_mut().find(|a| !call.is_empty() && a.call == call) {
            a.status = "done".into();
            a.updated = now();
        }
    }

    /// The whole map as short text, for an agent to read before it starts anything.
    pub fn describe(&self) -> String {
        if self.agents.is_empty() { return "No agents yet.".into(); }
        let mut out = if self.goal.is_empty() { String::new() } else { format!("Goal: {}\n", self.goal) };
        for a in &self.agents {
            out += &format!("- {} [{}] {} \"{}\"{}{}{}{}\n", a.id, a.status, a.role, a.name,
                if a.surface.is_empty() { String::new() } else { format!(" terminal {}", a.surface) },
                if a.deps.is_empty() { String::new() } else { format!(" after {}", a.deps.join(",")) },
                if a.task.is_empty() { String::new() } else { format!(": {}", short(&a.task, 160)) },
                if a.note.is_empty() { String::new() } else { format!(" | {}", short(&a.note, 160)) });
        }
        out
    }
}

/// What every terminal is told so that Claude keeps the map itself.
pub fn guidance(flow: &Flow, surface: &str) -> String {
    let me = flow.owner(surface).map(|a| format!("You are agent {} ({}) on the project's agent map.", a.id, a.role)).unwrap_or_default();
    format!("\nTermix agent map (the user watches it live; you maintain it, do not ask them to). {me}\n{}\
        When a task needs more than one step or specialist: before starting, publish a plan with `termix flow plan`, JSON on stdin: \
        {{\"goal\":\"...\",\"agents\":[{{\"id\":\"lead\",\"name\":\"Orchestrator\",\"role\":\"orchestrator\",\"task\":\"...\"}},{{\"id\":\"sec\",\"name\":\"Security audit\",\"role\":\"subagent\",\"parent\":\"lead\",\"deps\":[\"impl\"],\"task\":\"...\"}}]}}. \
        Choose the specialists the task needs (implementation, security, testing, independent review, or others). \
        role=subagent runs inside your terminal (put [flow:ID] in its description); role=terminal gets its own terminal \
        (`termix agent launch PROFILE \"Run termix flow claim ID first. ...\"`). Report with `termix flow set ID working|blocked|done|failed \"what\"`, \
        and send the plan again when it changes. Do not redo work another agent on the map already has.\n", flow.describe())
}

/// `termix flow [plan|set|claim|remove]`, also what the window calls for the user's adjustments.
pub fn command(db: &Db, project: &str, surface: &str, words: &[&str], data: &str) -> Result<(Value, bool), String> {
    let mut flow = load(db, project);
    let word = |i: usize| words.get(i).copied().ok_or_else(|| "see termix help".to_string());
    match words.first().copied().unwrap_or_default() {
        "" | "show" => return Ok((flow.describe().into(), false)),
        "plan" => flow.plan(&serde_json::from_str(data).map_err(|e| format!("not valid JSON: {e}"))?, surface)?,
        "set" => flow.set(word(1)?, word(2)?, &words.get(3..).unwrap_or_default().join(" "))?,
        "claim" => flow.claim(word(1)?, surface)?,
        "remove" => flow.remove(word(1)?),
        "clear" => flow = Flow::default(),
        _ => return Err("unknown command; see termix help".into()),
    }
    save(db, project, &mut flow);
    Ok((json!("ok"), true))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan(goal: &str) -> Value {
        json!({"goal": goal, "agents": [
            {"id": "lead", "name": "Orchestrator", "role": "orchestrator"},
            {"id": "impl", "name": "Implementer", "role": "terminal", "parent": "lead", "task": "Build it"},
            {"id": "sec", "name": "Security audit", "role": "subagent", "parent": "lead", "deps": ["impl", "ghost"]},
        ]})
    }

    #[test]
    fn a_terminal_keeps_one_agent_and_planning_makes_it_the_orchestrator() {
        let mut f = Flow::default();
        assert_eq!(f.attach("a", "Claude Code"), f.attach("a", "Claude Code"));
        f.plan(&plan("Login"), "a").unwrap();
        assert_eq!((f.owner("a").unwrap().id.as_str(), f.agents.len()), ("lead", 3));
        assert_eq!(f.agents[2].deps, ["impl"]);
        f.attach("b", "Claude Code");
        f.claim("impl", "b").unwrap();
        assert_eq!((f.owner("b").unwrap().id.as_str(), f.agents.len()), ("impl", 3));
        f.set("impl", "done", "").unwrap();
        f.plan(&plan("Login"), "a").unwrap();
        assert_eq!(f.owner("b").unwrap().status, "done", "sending the plan again keeps progress");
        assert!(f.set("impl", "resting", "").is_err());
        assert!(f.plan(&json!({"agents": [{"id": "x y", "role": "terminal"}]}), "a").is_err());
    }

    #[test]
    fn subagents_are_recognised_or_added() {
        let mut f = Flow::default();
        f.plan(&plan("Login"), "a").unwrap();
        f.spawned("a", "toolu_1", "general-purpose", "Audit it [flow:sec]");
        f.spawned("a", "toolu_2", "Explore", "Look around");
        assert_eq!(f.agents.len(), 4);
        assert_eq!(f.agents[2].status, "working");
        f.returned("toolu_1");
        assert_eq!(f.agents[2].status, "done");
        f.remove("impl");
        assert!(f.agents.iter().all(|a| a.deps.is_empty()));
    }
}
