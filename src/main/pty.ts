// Process management only. Sessions live either in the background host (persistent) or in this process.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import * as nodePty from 'node-pty';
import type { Shell, SpawnOptions, TerminalProfile } from '../shared/types';

export interface Spawned { pid: number; shellId: string; cwd: string; attached?: boolean; replay?: string }

// Emits the last command (OSC 633;E), "command finished" (OSC 133;D) and the working directory (OSC 9;9).
const psHook = `
$global:__termixPrompt = $function:prompt
$global:__termixLast = -1
function global:prompt {
  $ok = $?
  $code = if ($ok) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }
  $e = [char]27; $b = [char]7
  $out = ''
  $h = Get-History -Count 1
  if ($h -and $h.Id -ne $global:__termixLast) {
    $global:__termixLast = $h.Id
    $out += "$e]633;E;$([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($h.CommandLine)))$b"
  }
  $out += "$e]133;D;$code$b"
  $loc = $executionContext.SessionState.Path.CurrentLocation
  if ($loc.Provider.Name -eq 'FileSystem') { $out += "$e]9;9;$($loc.ProviderPath)$b" }
  $out + (& $global:__termixPrompt)
}
`;

const bashHook = (toWin: string) =>
  `__tx=$?; printf "\\033]633;E;%s\\007\\033]133;D;%s\\007\\033]9;9;%s\\007" "$(HISTTIMEFORMAT= history 1 | sed 's/^ *[0-9]* *//' | base64 -w0)" "$__tx" "$(${toWin} -w "$PWD")"`;

export interface Launch { file: string; args: string[]; cwd: string; env: Record<string, string>; shellId: string }

export function launchSpec(shells: Shell[], o: SpawnOptions, profile: TerminalProfile | undefined, extra: Record<string, string>): Launch {
  const shell = shells.find((s) => s.id === (profile?.shellId || o.shellId)) ?? shells[0];
  const custom = profile?.path;
  const wanted = o.cwd || profile?.cwd;
  const cwd = wanted && fs.existsSync(wanted) ? wanted : os.homedir();
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...profile?.env,
    ...extra,
    TERM_PROGRAM: 'termix',
    COLORTERM: 'truecolor',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  let args = custom ? splitArgs(profile?.args ?? '') : [...shell.args, ...splitArgs(profile?.args ?? '')];
  const id = custom ? `profile:${profile!.id}` : shell.id;

  if (id === 'pwsh' || id === 'powershell') {
    args.push('-NoExit', '-EncodedCommand', Buffer.from(psHook, 'utf16le').toString('base64'));
    // Windows PowerShell started from PowerShell 7 would inherit its module path.
    if (id === 'powershell') delete env.PSModulePath;
  } else if (id === 'cmd') {
    env.PROMPT = '$e]9;9;$P$e\\' + (env.PROMPT || '$P$G');
  } else if (id === 'gitbash') {
    env.CHERE_INVOKING = '1';
    env.PROMPT_COMMAND = bashHook('cygpath');
  } else if (id.startsWith('wsl:')) {
    env.PROMPT_COMMAND = bashHook('wslpath');
    const forward = ['PROMPT_COMMAND', 'TERM_PROGRAM', 'COLORTERM', 'TERMIX_SURFACE_ID', 'TERMIX_WORKSPACE_ID', ...Object.keys(profile?.env ?? {})].join(':');
    env.WSLENV = env.WSLENV ? `${env.WSLENV}:${forward}` : forward;
    args = [...args, '--cd', cwd];
  }
  return { file: custom ?? shell.path, args, cwd, env, shellId: custom ? o.shellId ?? shell.id : shell.id };
}

export function splitArgs(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
}

interface Out { buffer: string; timer?: NodeJS.Timeout }

export class PtyManager {
  private local = new Map<string, nodePty.IPty>();
  private remote = new Map<string, number>();
  private out = new Map<string, Out>();
  private socket?: net.Socket;
  private waiting = new Map<number, (m: any) => void>();
  private seq = 0;

  constructor(
    private onData: (surfaceId: string, data: string) => void,
    private onExit: (surfaceId: string, code: number) => void,
  ) {}

  /** Connects to the session host, starting it if needed. Returns the sessions that are still alive. */
  async connect(hostJs: string, pipe: string, tokenFile: string): Promise<string[]> {
    let socket = await dial(pipe);
    if (!socket) {
      spawn(process.execPath, [hostJs, pipe, tokenFile], { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).unref();
      for (let i = 0; i < 40 && !socket; i++) {
        await new Promise((r) => setTimeout(r, 150));
        socket = await dial(pipe);
      }
    }
    if (!socket) return [];
    this.socket = socket;
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const m = JSON.parse(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        if (m.type === 'data') this.push(m.id, m.data);
        else if (m.type === 'exit') { this.flush(m.id); this.remote.delete(m.id); this.onExit(m.id, m.code); }
        else { this.waiting.get(m.req)?.(m); this.waiting.delete(m.req); }
      }
    });
    socket.on('close', () => {
      this.socket = undefined;
      for (const id of [...this.remote.keys()]) { this.remote.delete(id); this.onExit(id, -1); }
    });
    socket.write(`${JSON.stringify({ token: fs.readFileSync(tokenFile, 'utf8').trim() })}\n`);
    const reply = await this.ask({ type: 'list' });
    for (const s of reply.sessions) this.remote.set(s.id, s.pid);
    return [...this.remote.keys()];
  }

  async spawn(id: string, spec: Launch, cols: number, rows: number, persistent: boolean): Promise<Spawned> {
    const size = { cols: Math.max(2, cols), rows: Math.max(1, rows) };
    if (this.socket && (persistent || this.remote.has(id))) {
      const r = await this.ask({ type: 'spawn', id, ...spec, ...size });
      if (r.error) throw new Error(r.error);
      this.remote.set(id, r.pid);
      return r;
    }
    this.kill(id);
    const proc = nodePty.spawn(spec.file, spec.args, { name: 'xterm-256color', ...size, cwd: spec.cwd, env: spec.env, useConpty: true });
    this.local.set(id, proc);
    proc.onData((d) => this.push(id, d));
    proc.onExit(({ exitCode }) => {
      if (this.local.get(id) !== proc) return; // killed or replaced by us
      this.flush(id);
      this.local.delete(id);
      this.onExit(id, exitCode);
    });
    return { pid: proc.pid, shellId: spec.shellId, cwd: spec.cwd };
  }

  private ask(msg: object): Promise<any> {
    const req = ++this.seq;
    return new Promise((resolve) => {
      this.waiting.set(req, resolve);
      this.send({ ...msg, req });
    });
  }

  private send(msg: object) { this.socket?.write(`${JSON.stringify(msg)}\n`); }

  private push(id: string, data: string) {
    const o = this.out.get(id) ?? { buffer: '' };
    this.out.set(id, o);
    o.buffer += data;
    if (o.buffer.length > 200_000) this.flush(id);
    else o.timer ??= setTimeout(() => this.flush(id), 8);
  }

  private flush(id: string) {
    const o = this.out.get(id);
    if (!o) return;
    clearTimeout(o.timer);
    o.timer = undefined;
    const data = o.buffer;
    o.buffer = '';
    if (data) this.onData(id, data);
  }

  write(id: string, data: string) {
    if (this.remote.has(id)) this.send({ type: 'write', id, data });
    else this.local.get(id)?.write(data);
  }

  resize(id: string, cols: number, rows: number) {
    if (cols < 2 || rows < 1) return;
    if (this.remote.has(id)) return this.send({ type: 'resize', id, cols, rows });
    try { this.local.get(id)?.resize(cols, rows); } catch { /* process already gone */ }
  }

  kill(id: string) {
    this.out.delete(id);
    if (this.remote.delete(id)) return this.send({ type: 'kill', id });
    const p = this.local.get(id);
    if (!p) return;
    this.local.delete(id);
    try { p.kill(); } catch { /* process already gone */ }
  }

  /** Ends in-process sessions. Host sessions keep running unless `all` is set. */
  close(all: boolean) {
    for (const id of [...this.local.keys()]) this.kill(id);
    if (all) this.send({ type: 'shutdown' });
    this.socket?.removeAllListeners('close');
    this.socket?.end();
  }

  pids(): Map<string, number> {
    return new Map([...this.remote, ...[...this.local].map(([id, p]) => [id, p.pid] as [string, number])]);
  }
}

function dial(pipe: string): Promise<net.Socket | undefined> {
  return new Promise((resolve) => {
    const s = net.connect(pipe);
    s.once('connect', () => { s.removeAllListeners('error'); s.on('error', () => {}); resolve(s); });
    s.once('error', () => resolve(undefined));
  });
}
