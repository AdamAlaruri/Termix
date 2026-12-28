// Request handlers behind the single `svc` channel.
import { stopSystemStats, systemStats } from './sysstats';
import { app, dialog, safeStorage, shell, BrowserWindow } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentProfile, PluginInfo, Session, Settings, SshHost, TerminalProfile } from '../shared/types';
import type { Db } from './db';
import * as files from './files';
import type { HistoryIndexer } from './history';
import type { Store } from './store';
import type { WorkflowEngine } from './workflow';

export interface Context {
  db: Db;
  store: Store;
  history: HistoryIndexer;
  workflows: WorkflowEngine;
  dir: string;
  window: () => BrowserWindow;
  pids: () => number[];
  quitAll: () => void;
}

const hidden = ['secrets', 'runs'];
export const publicKv = (db: Db) => Object.fromEntries(Object.entries(db.allKv()).filter(([k]) => !hidden.includes(k)));

type Secrets = Record<string, Record<string, string>>;

export function profileEnv(db: Db, profile?: AgentProfile): Record<string, string> {
  if (!profile) return {};
  const out = { ...profile.env };
  for (const [name, value] of Object.entries(db.get<Secrets>('secrets')?.[profile.id] ?? {})) {
    try { out[name] = safeStorage.decryptString(Buffer.from(value, 'base64')); } catch { /* encrypted by another user */ }
  }
  return out;
}

/** Terminal profile for a spawn request: saved terminal profile, SSH host, or agent profile environment. */
export function spawnProfile(db: Db, profileId?: string, agentProfileId?: string): TerminalProfile | undefined {
  if (profileId?.startsWith('ssh:')) {
    const host = db.get<SshHost[]>('hosts')?.find((h) => h.id === profileId.slice(4));
    if (!host) return undefined;
    for (const v of [host.host, host.user, host.identity]) if (v?.startsWith('-') || v?.includes('"')) throw new Error('invalid SSH host settings');
    const args = ['-t'];
    if (host.port) args.push('-p', String(Math.trunc(host.port)));
    if (host.identity) args.push('-i', `"${host.identity}"`);
    args.push(`"${host.user ? `${host.user}@` : ''}${host.host}"`);
    if (host.remoteDir) args.push(`"cd '${host.remoteDir.replace(/['"]/g, '')}' && exec $SHELL -l"`);
    return { id: profileId, name: host.name, path: path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe'), args: args.join(' ') };
  }
  const saved = db.get<TerminalProfile[]>('terminalProfiles')?.find((p) => p.id === profileId);
  const agent = db.get<AgentProfile[]>('profiles')?.find((p) => p.id === agentProfileId);
  if (!agent) return saved;
  return { id: saved?.id ?? agent.id, name: agent.name, ...saved, env: { ...saved?.env, ...profileEnv(db, agent) } };
}

function plugins(dir: string): PluginInfo[] {
  const root = path.join(dir, 'plugins');
  fs.mkdirSync(root, { recursive: true });
  return fs.readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => {
    const folder = path.join(root, e.name);
    try {
      const m = JSON.parse(fs.readFileSync(path.join(folder, 'plugin.json'), 'utf8'));
      if (m.apiVersion !== 1) throw new Error('unsupported apiVersion');
      const main = path.resolve(folder, String(m.main ?? 'index.js'));
      if (!main.startsWith(folder + path.sep)) throw new Error('main must be inside the plugin folder');
      return { name: String(m.name ?? e.name), version: String(m.version ?? '0'), description: m.description, permissions: Array.isArray(m.permissions) ? m.permissions.map(String) : [], dir: folder, code: fs.readFileSync(main, 'utf8') };
    } catch (err) {
      return { name: e.name, version: '', permissions: [], dir: folder, code: '', error: (err as Error).message };
    }
  });
}

/** Sums the token counts Claude Code wrote to a session transcript. */
function usage(file: string) {
  const base = path.join(os.homedir(), '.claude') + path.sep;
  const full = path.resolve(file);
  if (!full.toLowerCase().startsWith(base.toLowerCase()) || !full.endsWith('.jsonl') || !fs.existsSync(full)) return undefined;
  const seen = new Map<string, { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number }>();
  for (const line of fs.readFileSync(full, 'utf8').split('\n')) {
    try {
      const m = JSON.parse(line).message;
      if (m?.usage && m.id) seen.set(m.id, m.usage);
    } catch { /* partial line */ }
  }
  const total = { input: 0, output: 0, cacheRead: 0 };
  for (const u of seen.values()) {
    total.input += u.input_tokens ?? 0;
    total.output += u.output_tokens ?? 0;
    total.cacheRead += u.cache_read_input_tokens ?? 0;
  }
  return seen.size ? total : undefined;
}

function exportSync(c: Context, folder: string) {
  const kv = publicKv(c.db);
  const session = c.store.session();
  const data = {
    version: 1,
    exported: Date.now(),
    settings: c.store.settings(),
    kv: Object.fromEntries(['profiles', 'terminalProfiles', 'templates', 'diagrams', 'workflows', 'hosts', 'roots', 'dashboard'].map((k) => [k, kv[k]])),
    // Names and layout only: no terminal output, scrollback or credentials.
    workspaces: session?.workspaces.map((w) => ({ ...w, status: [], log: undefined, progress: undefined })),
  };
  fs.writeFileSync(path.join(folder, 'termix-sync.json'), JSON.stringify(data, null, 2));
}

export function handlers(c: Context): Record<string, (...args: any[]) => unknown> {
  const parent = () => c.window();
  return {
    kvSet: (key: string, value: unknown) => { if (!hidden.includes(key)) c.db.set(key, value); },
    event: (e) => c.db.addEvent(e),
    events: (limit) => c.db.events(limit),
    inboxPut: (item) => c.db.putInbox(item),
    inbox: () => c.db.inbox(),

    historyCommand: (id: string, command: string) => c.history.command(id, command),
    historyDescribe: (id: string, info) => c.history.describe(id, info),
    search: (q) => { c.history.flush(); return c.db.search(q); },
    bookmark: (id: number, on: boolean) => c.db.bookmark(id, on),
    clearHistory: () => c.db.clearHistory(),

    snapshots: () => c.db.snapshots(),
    snapshot: (id: string) => c.db.snapshot(id),
    snapshotAdd: (s) => c.db.addSnapshot(s),
    snapshotDelete: (id: string) => c.db.deleteSnapshot(id),

    list: files.list,
    read: files.read,
    write: files.write,
    create: files.create,
    rename: files.rename,
    trash: (p: string) => shell.trashItem(path.resolve(p)),
    fileSearch: files.search,
    projectRoot: files.projectRoot,
    resolveFile: (cwd: string, ref: string) => {
      const full = path.resolve(cwd || os.homedir(), ref);
      try { return fs.statSync(full).isFile() ? full : undefined; } catch { return undefined; }
    },
    reveal: (p: string) => shell.showItemInFolder(path.resolve(p)),
    openInEditor: (file: string, line?: number) => {
      const editor = c.store.settings().externalEditor || 'code';
      if (/[&|<>^%"!]/.test(file) || !/^[\w.-]+$/.test(editor)) throw new Error('cannot pass this path to an external editor');
      spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', editor, '-g', `${file}:${Math.trunc(line ?? 1)}`], { windowsHide: true, detached: true, stdio: 'ignore' }).unref();
    },

    gitStatus: files.gitStatus,
    git: files.gitRun,

    workflowStart: (w, cwd: string) => c.workflows.start(w, cwd),
    workflowRuns: () => c.workflows.list(),
    workflowPause: (id: string) => c.workflows.pause(id),
    workflowResume: (id: string) => c.workflows.resume(id),
    workflowCancel: (id: string, task?: string) => c.workflows.cancel(id, task),
    workflowRetry: (id: string, task: string) => c.workflows.retry(id, task),

    secretSet: (profileId: string, name: string, value: string) => {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows encryption is not available');
      const all = c.db.get<Secrets>('secrets') ?? {};
      all[profileId] ??= {};
      if (value) all[profileId][name] = safeStorage.encryptString(value).toString('base64');
      else delete all[profileId][name];
      c.db.set('secrets', all);
    },
    usage,

    killProcess: (pid: number, owned: number[]) => {
      // Only processes that belong to a Termix terminal can be ended from here.
      if (!owned.includes(pid)) throw new Error('not a Termix process');
      return new Promise<void>((resolve, reject) => execFile('taskkill', ['/pid', String(Math.trunc(pid)), '/t', '/f'], { windowsHide: true }, (e) => (e ? reject(e) : resolve())));
    },
    appStats: () => app.getAppMetrics().map((m) => ({ type: m.type, pid: m.pid, cpu: m.cpu.percentCPUUsage, mem: m.memory.workingSetSize * 1024 })),

    systemStats: () => systemStats(),
    systemStatsStop: () => stopSystemStats(),

    exportJson: async (name: string, data: unknown) => {
      const r = await dialog.showSaveDialog(parent(), { defaultPath: name, filters: [{ name: 'JSON', extensions: ['json'] }] });
      if (!r.canceled && r.filePath) fs.writeFileSync(r.filePath, JSON.stringify(data, null, 2));
      return !r.canceled;
    },
    importJson: async () => {
      const r = await dialog.showOpenDialog(parent(), { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
      return r.canceled ? undefined : JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8'));
    },

    plugins: () => plugins(c.dir),
    pluginsFolder: () => shell.openPath(path.join(c.dir, 'plugins')),

    syncPush: (folder: string) => exportSync(c, folder),
    syncPull: (folder: string) => {
      const data = JSON.parse(fs.readFileSync(path.join(folder, 'termix-sync.json'), 'utf8'));
      if (data.version !== 1) throw new Error('unsupported sync file');
      for (const [k, v] of Object.entries(data.kv ?? {})) if (v !== undefined && v !== null && !hidden.includes(k)) c.db.set(k, v);
      return { settings: data.settings as Settings, kv: publicKv(c.db), workspaces: data.workspaces as Session['workspaces'] };
    },

    newToken: () => randomUUID(),
    quitAll: () => c.quitAll(),
  };
}
