// Process management only: ConPTY sessions. Knows nothing about rendering.
import fs from 'node:fs';
import os from 'node:os';
import * as nodePty from 'node-pty';
import type { Shell, SpawnOptions } from '../shared/types';

interface Session { proc: nodePty.IPty; buffer: string; timer?: NodeJS.Timeout }

// Emits "command finished (exit code)" (OSC 133;D) and the working directory (OSC 9;9).
const psHook = `
$global:__termixPrompt = $function:prompt
function global:prompt {
  $ok = $?
  $code = if ($ok) { 0 } elseif ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }
  $e = [char]27; $b = [char]7
  $out = "$e]133;D;$code$b"
  $loc = $executionContext.SessionState.Path.CurrentLocation
  if ($loc.Provider.Name -eq 'FileSystem') { $out += "$e]9;9;$($loc.ProviderPath)$b" }
  $out + (& $global:__termixPrompt)
}
`;

export class PtyManager {
  private sessions = new Map<string, Session>();

  constructor(
    private shells: Shell[],
    private extraEnv: (o: SpawnOptions) => Record<string, string>,
    private onData: (surfaceId: string, data: string) => void,
    private onExit: (surfaceId: string, code: number) => void,
  ) {}

  spawn(o: SpawnOptions): { pid: number; shellId: string; cwd: string } {
    this.kill(o.surfaceId);
    const shell = this.shells.find((s) => s.id === o.shellId) ?? this.shells[0];
    let cwd = o.cwd && fs.existsSync(o.cwd) ? o.cwd : os.homedir();
    const env: Record<string, string> = {
      ...(process.env as Record<string, string>),
      ...this.extraEnv(o),
      TERM_PROGRAM: 'termix',
      COLORTERM: 'truecolor',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    let args = [...shell.args];

    if (shell.id === 'pwsh' || shell.id === 'powershell') {
      args.push('-NoExit', '-EncodedCommand', Buffer.from(psHook, 'utf16le').toString('base64'));
      // Windows PowerShell started from PowerShell 7 would inherit its module path.
      if (shell.id === 'powershell') delete env.PSModulePath;
    } else if (shell.id === 'cmd') {
      env.PROMPT = '$e]9;9;$P$e\\' + (env.PROMPT || '$P$G');
    } else if (shell.id === 'gitbash') {
      env.CHERE_INVOKING = '1';
      env.PROMPT_COMMAND = 'printf "\\033]133;D;%s\\007\\033]9;9;%s\\007" "$?" "$(cygpath -w "$PWD")"';
    } else if (shell.id.startsWith('wsl:')) {
      env.PROMPT_COMMAND = 'printf "\\033]133;D;%s\\007\\033]9;9;%s\\007" "$?" "$(wslpath -w "$PWD")"';
      const forward = 'PROMPT_COMMAND:TERM_PROGRAM:COLORTERM:TERMIX_SURFACE_ID:TERMIX_WORKSPACE_ID';
      env.WSLENV = env.WSLENV ? `${env.WSLENV}:${forward}` : forward;
      args = [...args, '--cd', cwd];
    }

    const proc = nodePty.spawn(shell.path, args, {
      name: 'xterm-256color',
      cols: Math.max(2, o.cols),
      rows: Math.max(1, o.rows),
      cwd,
      env,
      useConpty: true,
    });
    const session: Session = { proc, buffer: '' };
    this.sessions.set(o.surfaceId, session);

    const flush = () => {
      session.timer = undefined;
      const data = session.buffer;
      session.buffer = '';
      if (data) this.onData(o.surfaceId, data);
    };
    proc.onData((d) => {
      session.buffer += d;
      if (session.buffer.length > 200_000) {
        clearTimeout(session.timer);
        flush();
      } else {
        session.timer ??= setTimeout(flush, 8);
      }
    });
    proc.onExit(({ exitCode }) => {
      if (this.sessions.get(o.surfaceId) !== session) return; // killed or replaced by us
      clearTimeout(session.timer);
      flush();
      this.sessions.delete(o.surfaceId);
      this.onExit(o.surfaceId, exitCode);
    });
    return { pid: proc.pid, shellId: shell.id, cwd };
  }

  write(id: string, data: string) {
    this.sessions.get(id)?.proc.write(data);
  }

  resize(id: string, cols: number, rows: number) {
    if (cols < 2 || rows < 1) return;
    try { this.sessions.get(id)?.proc.resize(cols, rows); } catch { /* process already gone */ }
  }

  kill(id: string) {
    const s = this.sessions.get(id);
    if (!s) return;
    this.sessions.delete(id);
    clearTimeout(s.timer);
    try { s.proc.kill(); } catch { /* process already gone */ }
  }

  killAll() {
    for (const id of [...this.sessions.keys()]) this.kill(id);
  }

  pids(): Map<string, number> {
    return new Map([...this.sessions].map(([id, s]) => [id, s.proc.pid]));
  }
}
