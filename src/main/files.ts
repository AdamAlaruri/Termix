// File explorer and Git operations.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface Entry { name: string; path: string; dir: boolean }
const skip = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'target', 'dist', 'release']);

export function list(dir: string): Entry[] {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.name !== '.git')
    .map((e) => ({ name: e.name, path: path.join(dir, e.name), dir: e.isDirectory() }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

export function read(file: string): { kind: 'text' | 'image' | 'binary' | 'large'; text?: string; mtime: number } {
  const stat = fs.statSync(file);
  const mtime = stat.mtimeMs;
  const ext = path.extname(file).slice(1).toLowerCase();
  if (stat.size > 5_000_000) return { kind: 'large', mtime };
  const data = fs.readFileSync(file);
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg'].includes(ext)) {
    const type = ext === 'svg' ? 'svg+xml' : ext === 'jpg' ? 'jpeg' : ext;
    return { kind: 'image', text: `data:image/${type};base64,${data.toString('base64')}`, mtime };
  }
  if (data.subarray(0, 8000).includes(0)) return { kind: 'binary', mtime };
  return { kind: 'text', text: data.toString('utf8'), mtime };
}

/** Refuses to overwrite a file that changed on disk since it was opened. */
export function write(file: string, text: string, expected?: number): number {
  if (expected && fs.existsSync(file) && Math.abs(fs.statSync(file).mtimeMs - expected) > 1) {
    throw new Error('The file changed on disk. Reopen it before saving.');
  }
  fs.writeFileSync(file, text);
  return fs.statSync(file).mtimeMs;
}

export function create(target: string, dir: boolean) {
  if (dir) fs.mkdirSync(target);
  else fs.writeFileSync(target, '', { flag: 'wx' });
}

export function rename(from: string, to: string) {
  if (fs.existsSync(to) && from.toLowerCase() !== to.toLowerCase()) throw new Error('That name already exists');
  fs.renameSync(from, to);
}

export function search(root: string, query: string): Entry[] {
  const out: Entry[] = [];
  const q = query.toLowerCase();
  const queue = [root];
  let seen = 0;
  while (queue.length && out.length < 200 && seen < 30_000) {
    let entries: fs.Dirent[];
    const dir = queue.shift()!;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      seen++;
      const full = path.join(dir, e.name);
      if (e.name.toLowerCase().includes(q)) out.push({ name: path.relative(root, full), path: full, dir: e.isDirectory() });
      if (e.isDirectory() && !skip.has(e.name)) queue.push(full);
    }
  }
  return out;
}

function git(cwd: string, args: string[], timeout = 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'core.quotepath=false', '-C', cwd, ...args], { windowsHide: true, timeout, maxBuffer: 16e6, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve(stdout || stderr)));
  });
}

export async function gitStatus(cwd: string) {
  const root = (await git(cwd, ['rev-parse', '--show-toplevel'])).trim();
  const [status, log, branches] = await Promise.all([
    git(root, ['status', '--porcelain=v1', '--branch', '-uall']),
    git(root, ['log', '-30', '--pretty=%h%x09%an%x09%ar%x09%s']).catch(() => ''),
    git(root, ['branch', '--format=%(refname:short)']),
  ]);
  const [head, ...lines] = status.split('\n');
  return {
    root: path.normalize(root),
    head: head.replace(/^## /, ''),
    files: lines.filter(Boolean).map((l) => ({ index: l[0], work: l[1], path: l.slice(3).split(' -> ').pop()!.replace(/^"|"$/g, '') })),
    commits: log.split('\n').filter(Boolean).map((l) => { const [hash, author, when, ...s] = l.split('\t'); return { hash, author, when, subject: s.join('\t') }; }),
    branches: branches.split('\n').filter(Boolean),
  };
}

export async function gitRun(cwd: string, action: string, arg = ''): Promise<string> {
  if (arg.startsWith('-')) throw new Error('invalid argument');
  switch (action) {
    case 'diff': return git(cwd, ['diff', '--', arg]);
    case 'diffStaged': return git(cwd, ['diff', '--cached', '--', arg]);
    case 'show': return git(cwd, ['show', '--stat', '--patch', arg]);
    case 'stage': return git(cwd, ['add', '-A', '--', arg]);
    case 'unstage': return git(cwd, ['restore', '--staged', '--', arg]).catch(() => git(cwd, ['rm', '--cached', '-r', '--', arg]));
    case 'discard': return git(cwd, ['restore', '--', arg]);
    case 'commit': return git(cwd, ['commit', '-m', arg]);
    case 'switch': return git(cwd, ['switch', arg]);
    case 'newBranch': return git(cwd, ['switch', '-c', arg]);
    case 'fetch': return git(cwd, ['fetch', '--prune'], 120_000);
    case 'pull': return git(cwd, ['pull', '--ff-only'], 120_000);
    case 'push': return git(cwd, ['push'], 120_000);
    default: throw new Error(`unknown git action ${action}`);
  }
}

export function projectRoot(cwd: string): string {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return cwd;
  }
}
