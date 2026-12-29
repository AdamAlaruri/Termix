//! The codebase as facts read from disk: every file, what it declares and what it imports. Nothing is copied
//! into memory; this is read again whenever it is asked for.
use crate::map::{is_source, read_small, resolve, walk};
use regex::Regex;
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::path::Path;

const MAX_SYMBOLS: usize = 60;

fn ext(path: &str) -> &str { path.rsplit('.').next().unwrap_or_default() }

fn symbols(path: &str, text: &str) -> Vec<Value> {
    let pattern = match ext(path) {
        "rs" => r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(fn|struct|enum|trait|mod)\s+([A-Za-z_]\w*)",
        "ts" | "tsx" | "js" | "jsx" | "mjs" => r"^(?:export\s+)?(?:default\s+)?(?:async\s+)?(function|class|interface|type|enum|const)\s+([A-Za-z_$][\w$]*)",
        "py" => r"^\s*(?:async\s+)?(def|class)\s+([A-Za-z_]\w*)",
        "go" => r"^(func|type)\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)",
        _ => return vec![],
    };
    let re = Regex::new(pattern).unwrap();
    text.lines().enumerate().filter_map(|(i, l)| re.captures(l).map(|c| json!({"kind": &c[1], "name": &c[2], "line": i + 1}))).take(MAX_SYMBOLS).collect()
}

/// The files of this project that `path` imports.
fn imports(path: &str, text: &str, files: &BTreeSet<&str>) -> Vec<String> {
    let mut found = BTreeSet::new();
    let mut first = |candidates: Vec<String>| { if let Some(f) = candidates.iter().find(|c| files.contains(c.as_str())) { if f != path { found.insert(f.clone()); } } };
    let dir = path.rsplit_once('/').map_or("", |x| x.0);
    let join = |base: &str, rest: &str| if base.is_empty() { rest.to_string() } else { format!("{base}/{rest}") };
    match ext(path) {
        "ts" | "tsx" | "js" | "jsx" | "mjs" => {
            let re = Regex::new(r#"(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*)['"](\.[^'"]*)['"]"#).unwrap();
            for c in re.captures_iter(text) {
                let base = resolve(path, &c[1]);
                let mut all = vec![base.clone()];
                for e in ["ts", "tsx", "js", "jsx", "mjs"] { all.push(format!("{base}.{e}")); all.push(format!("{base}/index.{e}")); }
                first(all);
            }
        }
        "rs" => {
            // `mod x;` sits beside this file or in the folder named after it; `crate::x` starts at the crate root.
            let stem = path.rsplit('/').next().unwrap_or_default().trim_end_matches(".rs");
            let own = if ["main", "lib", "mod"].contains(&stem) { dir.to_string() } else { join(dir, stem) };
            let root = path.rfind("src/").map_or(dir.to_string(), |i| path[..i + 3].to_string());
            let module = |base: &str, name: &str| vec![join(base, &format!("{name}.rs")), join(base, &format!("{name}/mod.rs"))];
            for c in Regex::new(r"(?m)^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;").unwrap().captures_iter(text) { first(module(&own, &c[1])); }
            for c in Regex::new(r"\bcrate::(\w+)").unwrap().captures_iter(text) { first(module(&root, &c[1])); }
            for c in Regex::new(r"\bcrate::\{([^}]*)\}").unwrap().captures_iter(text) {
                for name in c[1].split(',') { first(module(&root, name.trim().split("::").next().unwrap_or_default())); }
            }
        }
        "py" => {
            for c in Regex::new(r"(?m)^\s*(?:from\s+([.\w]+)\s+import|import\s+([\w.]+))").unwrap().captures_iter(text) {
                let name = c.get(1).or_else(|| c.get(2)).map_or("", |m| m.as_str());
                let dots = name.len() - name.trim_start_matches('.').len();
                let rest = name.trim_start_matches('.').replace('.', "/");
                let mut base = dir.to_string();
                for _ in 1..dots { base = base.rsplit_once('/').map_or(String::new(), |x| x.0.to_string()); }
                for from in if dots > 0 { vec![base] } else { vec![String::new(), dir.to_string()] } {
                    first(vec![join(&from, &format!("{rest}.py")), join(&from, &format!("{rest}/__init__.py"))]);
                }
            }
        }
        _ => {}
    }
    found.into_iter().collect()
}

pub fn index(dir: &str) -> Result<Value, String> {
    let root = Path::new(dir);
    if !root.is_dir() { return Err(format!("The project folder \"{dir}\" does not exist")); }
    let files = walk(root);
    let set: BTreeSet<&str> = files.iter().map(String::as_str).collect();
    let out: Vec<Value> = files.iter().map(|f| {
        let text = if is_source(f) { read_small(&root.join(f)) } else { String::new() };
        json!({"path": f, "lines": text.lines().count(), "symbols": symbols(f, &text), "imports": imports(f, &text, &set)})
    }).collect();
    Ok(json!({"files": out}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn declarations_and_local_imports_are_found() {
        let files: BTreeSet<&str> = ["src/a.ts", "src/b/index.ts", "src/main.rs", "src/db.rs", "app/x.py", "app/y.py"].into();
        assert_eq!(imports("src/a.ts", "import { b } from './b';\nimport react from 'react';", &files), ["src/b/index.ts"]);
        assert_eq!(imports("src/main.rs", "mod db;\nuse crate::db::Db;", &files), ["src/db.rs"]);
        assert_eq!(imports("app/x.py", "from .y import z\nimport os", &files), ["app/y.py"]);
        let found = symbols("src/a.ts", "export async function go() {}\nexport class Box {}\n  const inner = 1;");
        assert_eq!(found.iter().map(|s| s["name"].as_str().unwrap()).collect::<Vec<_>>(), ["go", "Box"]);
    }
}
