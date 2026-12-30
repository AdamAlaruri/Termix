// The code index as a tree and its dependencies, free of the DOM.
import type { WNode } from './workflowModel';

export interface CodeSymbol { kind: string; name: string; line: number }
export interface CodeFile { path: string; lines: number; symbols: CodeSymbol[]; imports: string[] }

/** Not empty: the layout treats an empty parent as none. */
export const ROOT = '.';

/** Project, folders, files and each file's declarations, folders first. */
export function codeTree(name: string, files: CodeFile[]): WNode[] {
  const nodes: WNode[] = [{ id: ROOT, kind: 'project', label: name, detail: `${files.length} files`, status: 'idle' }];
  const dirs = new Map<string, number>();
  for (const f of files) {
    const parts = f.path.split('/');
    for (let i = 1; i < parts.length; i++) { const dir = parts.slice(0, i).join('/'); dirs.set(dir, (dirs.get(dir) ?? 0) + 1); }
  }
  const parent = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ROOT);
  const leaf = (path: string) => path.slice(path.lastIndexOf('/') + 1);
  for (const [dir, count] of [...dirs].sort((a, b) => a[0].localeCompare(b[0]))) nodes.push({ id: dir, kind: 'group', label: leaf(dir), detail: `${count} file${count === 1 ? '' : 's'}`, status: 'idle', parent: parent(dir), ref: dir });
  for (const f of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    nodes.push({ id: f.path, kind: 'code', label: leaf(f.path), detail: f.lines ? `${f.lines} line${f.lines === 1 ? '' : 's'}` : 'not source', status: 'idle', parent: parent(f.path), ref: f.path });
    for (const s of f.symbols) nodes.push({ id: `${f.path}#${s.name}:${s.line}`, kind: 'symbol', label: s.name, detail: `${s.kind} · line ${s.line}`, status: 'idle', parent: f.path, ref: f.path });
  }
  return nodes;
}

/** Import lines between whatever is on screen: an import inside a folded folder lands on the folder. */
export function codeLinks(files: CodeFile[], shown: Set<string>): { from: string; to: string; count: number }[] {
  const visible = (path: string) => { let p = path; while (p && !shown.has(p)) p = p.slice(0, Math.max(0, p.lastIndexOf('/'))); return p; };
  const links = new Map<string, { from: string; to: string; count: number }>();
  for (const f of files) for (const to of f.imports) {
    const a = visible(f.path), b = visible(to);
    if (!a || !b || a === b) continue;
    const key = `${a}>${b}`, link = links.get(key) ?? links.set(key, { from: a, to: b, count: 0 }).get(key)!;
    link.count++;
  }
  return [...links.values()];
}
