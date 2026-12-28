//! SQLite: key-value documents, activity, inbox, searchable history and snapshots.
use regex::Regex;
use rusqlite::{params_from_iter, types::Value as Sql, types::ValueRef, Connection};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::Path;

pub fn now() -> i64 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() as i64 }

fn bind(v: &Value) -> Sql {
    match v {
        Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(*b as i64),
        Value::Number(n) => n.as_i64().map(Sql::Integer).unwrap_or_else(|| Sql::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => Sql::Text(s.clone()),
        other => Sql::Text(other.to_string()),
    }
}

pub struct Db {
    c: Connection,
    partial: HashMap<String, String>,
    last: HashMap<String, String>,
    info: HashMap<String, Value>,
    queue: Vec<Vec<Value>>,
    pub history_on: bool,
    ansi: Regex,
    errorish: Regex,
    cursor: Regex,
}

impl Db {
    pub fn open(dir: &Path) -> rusqlite::Result<Db> {
        let c = Connection::open(dir.join("termix.db"))?;
        c.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
          CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, time INTEGER, type TEXT, title TEXT, detail TEXT, workspaceId TEXT, surfaceId TEXT, agent TEXT, project TEXT);
          CREATE INDEX IF NOT EXISTS events_time ON events(time);
          CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, time INTEGER, data TEXT);
          CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, time INTEGER, surfaceId TEXT, workspaceId TEXT, project TEXT, title TEXT, kind TEXT, text TEXT, bookmarked INTEGER DEFAULT 0);
          CREATE INDEX IF NOT EXISTS history_time ON history(time);
          CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(text, content='history', content_rowid='id', tokenize='unicode61');
          CREATE TRIGGER IF NOT EXISTS history_ai AFTER INSERT ON history BEGIN INSERT INTO history_fts(rowid, text) VALUES (new.id, new.text); END;
          CREATE TRIGGER IF NOT EXISTS history_ad AFTER DELETE ON history BEGIN INSERT INTO history_fts(history_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
          CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, time INTEGER, name TEXT, description TEXT, auto INTEGER, data TEXT);")?;
        Ok(Db {
            c, partial: Default::default(), last: Default::default(), info: Default::default(), queue: vec![], history_on: true,
            ansi: Regex::new(r"\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[()][0-9A-Za-z]|.)").unwrap(),
            errorish: Regex::new(r"(?i)\b(error|exception|traceback|failed|fatal|refused|denied|panic)\b|[a-z]{2,}Error\b").unwrap(),
            cursor: Regex::new(r"\x1b\[[\d;]*H").unwrap(),
        })
    }

    pub fn run(&self, sql: &str, args: &[Value]) {
        if let Err(e) = self.c.execute(sql, params_from_iter(args.iter().map(bind))) { eprintln!("db: {e}"); }
    }

    pub fn rows(&self, sql: &str, args: &[Value]) -> Value {
        let go = || -> rusqlite::Result<Vec<Value>> {
            let mut st = self.c.prepare(sql)?;
            let names: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
            let mut rows = st.query(params_from_iter(args.iter().map(bind)))?;
            let mut out = vec![];
            while let Some(r) = rows.next()? {
                let mut o = Map::new();
                for (i, n) in names.iter().enumerate() {
                    o.insert(n.clone(), match r.get_ref(i)? {
                        ValueRef::Integer(x) => x.into(),
                        ValueRef::Real(x) => json!(x),
                        ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned().into(),
                        _ => Value::Null,
                    });
                }
                out.push(Value::Object(o));
            }
            Ok(out)
        };
        Value::Array(go().unwrap_or_else(|e| { eprintln!("db: {e}"); vec![] }))
    }

    pub fn get(&self, key: &str) -> Value {
        self.c.query_row("SELECT value FROM kv WHERE key = ?", [key], |r| r.get::<_, String>(0)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null)
    }
    pub fn set(&self, key: &str, value: &Value) {
        self.run("INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", &[key.into(), value.to_string().into()]);
    }
    /// Everything the renderer may see; secrets and runs stay here.
    pub fn public_kv(&self) -> Value {
        let mut out = Map::new();
        for r in self.rows("SELECT key, value FROM kv", &[]).as_array().unwrap() {
            let k = r["key"].as_str().unwrap_or_default();
            if k == "secrets" || k == "runs" { continue; }
            if let Ok(v) = serde_json::from_str(r["value"].as_str().unwrap_or_default()) { out.insert(k.into(), v); }
        }
        Value::Object(out)
    }

    pub fn add_event(&self, e: &Value) {
        let f = ["time", "type", "title", "detail", "workspaceId", "surfaceId", "agent", "project"];
        self.run("INSERT INTO events(time, type, title, detail, workspaceId, surfaceId, agent, project) VALUES(?,?,?,?,?,?,?,?)", &f.map(|k| e[k].clone()));
    }

    pub fn describe(&mut self, surface: &str, info: Value) { self.info.insert(surface.into(), info); }

    fn push_history(&mut self, surface: &str, kind: &str, text: String) {
        let i = self.info.get(surface).cloned().unwrap_or_default();
        self.queue.push(vec![now().into(), surface.into(), i["workspaceId"].clone(), i["project"].clone(), i["title"].clone(), kind.into(), text.into()]);
        if self.queue.len() > 2000 { self.flush(); }
    }

    pub fn output(&mut self, surface: &str, data: &str) {
        if !self.history_on { return; }
        // Cursor moves to a new row count as line breaks, so repaints do not glue rows together.
        let text = self.partial.remove(surface).unwrap_or_default() + &self.cursor.replace_all(data, "\n");
        let mut lines: Vec<&str> = text.split('\n').collect();
        let mut rest = lines.pop().unwrap_or_default().to_string();
        if rest.len() > 4000 { rest.clear(); }
        self.partial.insert(surface.into(), rest);
        for raw in lines {
            let line: String = self.ansi.replace_all(raw, "").chars().filter(|c| !c.is_control()).collect::<String>().trim().chars().take(1000).collect();
            if line.len() < 3 || self.last.get(surface) == Some(&line) { continue; }
            self.last.insert(surface.into(), line.clone());
            let kind = if self.errorish.is_match(&line) { "error" } else { "output" };
            self.push_history(surface, kind, line);
        }
    }

    pub fn command(&mut self, surface: &str, command: &str) {
        if self.history_on && !command.trim().is_empty() { self.push_history(surface, "command", command.trim().chars().take(2000).collect()); }
    }

    pub fn flush(&mut self) {
        if self.queue.is_empty() { return; }
        let rows = std::mem::take(&mut self.queue);
        let _ = self.c.execute_batch("BEGIN");
        for r in rows { self.run("INSERT INTO history(time, surfaceId, workspaceId, project, title, kind, text) VALUES(?,?,?,?,?,?,?)", &r); }
        let _ = self.c.execute_batch("COMMIT");
    }

    pub fn search(&mut self, q: &Value) -> Value {
        self.flush();
        let (mut wh, mut args, mut from) = (vec![], vec![], "history h");
        let words: Vec<String> = q["text"].as_str().unwrap_or_default().split_whitespace().map(|w| format!("\"{}\"*", w.replace('"', "\"\""))).collect();
        if !words.is_empty() {
            from = "history_fts f JOIN history h ON h.id = f.rowid";
            wh.push("history_fts MATCH ?");
            args.push(Value::from(words.join(" ")));
        }
        for (k, clause) in [("surfaceId", "h.surfaceId = ?"), ("project", "h.project = ?"), ("kind", "h.kind = ?"), ("from", "h.time >= ?"), ("to", "h.time < ?")] {
            if q[k].as_str().is_some_and(|s| !s.is_empty()) || q[k].as_i64().is_some_and(|n| n != 0) { wh.push(clause); args.push(q[k].clone()); }
        }
        if q["bookmarked"].as_bool() == Some(true) { wh.push("h.bookmarked = 1"); }
        args.push(q["limit"].as_i64().unwrap_or(300).into());
        let filter = if wh.is_empty() { String::new() } else { format!("WHERE {}", wh.join(" AND ")) };
        self.rows(&format!("SELECT h.* FROM {from} {filter} ORDER BY h.time DESC, h.id DESC LIMIT ?"), &args)
    }

    pub fn prune(&self, days: i64) {
        let before = [Value::from(now() - days * 86_400_000)];
        self.run("DELETE FROM history WHERE time < ? AND bookmarked = 0", &before);
        self.run("DELETE FROM events WHERE time < ?", &before);
        self.run("DELETE FROM inbox WHERE time < ?", &before);
    }
}
