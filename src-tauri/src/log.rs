//! Structured logging: one JSON object per line in `termix.log`, rotated once at 2 MB.
use serde_json::{json, Value};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static FILE: OnceLock<PathBuf> = OnceLock::new();

pub fn init(dir: &Path) {
    let _ = FILE.set(dir.join("termix.log"));
    std::panic::set_hook(Box::new(|p| error("panic", json!({"message": p.to_string()}))));
}

fn write(level: &str, event: &str, fields: Value) {
    let line = json!({"time": crate::db::now(), "level": level, "event": event, "fields": fields}).to_string();
    let Some(file) = FILE.get() else { eprintln!("{line}"); return };
    if std::fs::metadata(file).is_ok_and(|m| m.len() > 2_000_000) { let _ = std::fs::rename(file, file.with_extension("log.old")); }
    let _ = std::fs::OpenOptions::new().create(true).append(true).open(file).and_then(|mut f| writeln!(f, "{line}"));
}

pub fn info(event: &str, fields: Value) { write("info", event, fields) }
pub fn warn(event: &str, fields: Value) { write("warn", event, fields) }
pub fn error(event: &str, fields: Value) { write("error", event, fields) }
