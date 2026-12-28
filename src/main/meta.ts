// Sidebar metadata: processes and listening ports per surface, git branch and PR per directory.
import { ChildProcess, execFile, spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import type { GitMeta, SurfaceMeta } from '../shared/types';

const sys = process.env.SystemRoot ?? 'C:\\Windows';
const agents: [RegExp, string][] = [
  [/claude-code|\\claude(\.exe|\.cmd)?\b|@anthropic-ai/i, 'Claude Code'],
  [/\bcodex\b|@openai[\\/]codex/i, 'Codex'],
  [/opencode/i, 'OpenCode'],
  [/gemini-cli|\\gemini(\.cmd)?\b/i, 'Gemini'],
  [/\baider\b/i, 'Aider'],
];

const processLoop = `
while ($true) {
  $list = Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine |
    ForEach-Object { ,@($_.ProcessId, $_.ParentProcessId, $_.Name, $_.CommandLine) }
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject @($list) -Compress -Depth 3))
  if ([Console]::In.ReadLine() -eq $null) { break }
}
`;

type Proc = [number, number, string, string | null];

export class MetaWatcher {
  private ps?: ChildProcess;
  private timer?: NodeJS.Timeout;
  private prCache = new Map<string, { at: number; pr: GitMeta['pr'] }>();

  constructor(
    private pids: () => Map<string, number>,
    private onSurfaces: (meta: Record<string, SurfaceMeta>) => void,
  ) {}

  start() {
    const exe = path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    this.ps = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(processLoop, 'utf16le').toString('base64')], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.ps.on('error', () => { this.ps = undefined; });
    readline.createInterface({ input: this.ps.stdout! }).on('line', (line) => {
      let procs: Proc[];
      try { procs = JSON.parse(line); } catch { return; }
      this.listening((ports) => {
        this.onSurfaces(this.summarise(procs, ports));
        this.timer = setTimeout(() => this.ps?.stdin?.write('\n'), 3000);
      });
    });
  }

  stop() {
    clearTimeout(this.timer);
    this.ps?.stdin?.end();
    this.ps?.kill();
    this.ps = undefined;
  }

  private listening(done: (ports: Map<number, number[]>) => void) {
    execFile(path.join(sys, 'System32', 'netstat.exe'), ['-ano'], { windowsHide: true, maxBuffer: 8e6 }, (_e, out) => {
      const map = new Map<number, number[]>();
      // A listening socket has foreign address 0.0.0.0:0 or [::]:0 (the state column is localised).
      for (const m of String(out ?? '').matchAll(/^\s*TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s+\S+\s+(\d+)/gm)) {
        const pid = Number(m[2]);
        map.set(pid, [...(map.get(pid) ?? []), Number(m[1])]);
      }
      done(map);
    });
  }

  private summarise(procs: Proc[], ports: Map<number, number[]>): Record<string, SurfaceMeta> {
    const children = new Map<number, Proc[]>();
    for (const p of procs) children.set(p[1], [...(children.get(p[1]) ?? []), p]);
    const out: Record<string, SurfaceMeta> = {};
    for (const [surface, root] of this.pids()) {
      const seen = new Set<number>([root]);
      const queue = [...(children.get(root) ?? [])];
      const found = new Set<number>(ports.get(root) ?? []);
      let agent: string | undefined;
      let busy = false;
      while (queue.length) {
        const [pid, , name, cmd] = queue.shift()!;
        if (seen.has(pid)) continue;
        seen.add(pid);
        if (!/^(conhost|openconsole)\.exe$/i.test(name)) busy = true;
        agent ??= agents.find(([re]) => re.test(`\\${name} ${cmd ?? ''}`))?.[1];
        for (const port of ports.get(pid) ?? []) found.add(port);
        queue.push(...(children.get(pid) ?? []));
      }
      out[surface] = { agent, busy, ports: [...found].sort((a, b) => a - b).slice(0, 6) };
    }
    return out;
  }

  async git(cwd: string): Promise<GitMeta> {
    // -C instead of the cwd option: Windows would otherwise look for git.exe inside the repository.
    const out = await run('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-C', cwd, 'status', '--porcelain', '--branch', '--untracked-files=no']);
    if (out === undefined) return {};
    const [head, ...rest] = out.split('\n');
    const branch = head.replace(/^## (No commits yet on )?/, '').split('...')[0].trim();
    const meta: GitMeta = { branch: branch.startsWith('HEAD (') ? 'detached' : branch, dirty: rest.some((l) => l.trim()) };
    meta.pr = await this.pr(cwd, meta.branch!);
    return meta;
  }

  private async pr(cwd: string, branch: string): Promise<GitMeta['pr']> {
    if (['main', 'master', 'detached'].includes(branch)) return undefined;
    const key = `${cwd}|${branch}`;
    const hit = this.prCache.get(key);
    if (hit && Date.now() - hit.at < 120_000) return hit.pr;
    this.prCache.set(key, { at: Date.now(), pr: hit?.pr });
    const remote = await run('git', ['-C', cwd, 'remote', 'get-url', 'origin']);
    let pr: GitMeta['pr'];
    const repo = remote?.trim().match(/github\.com[:/](.+?)(\.git)?$/)?.[1];
    if (repo) {
      const json = await run('gh', ['pr', 'view', branch, '--repo', repo, '--json', 'number,state,url']);
      try { pr = json ? JSON.parse(json) : undefined; } catch { /* gh printed something else */ }
    }
    this.prCache.set(key, { at: Date.now(), pr });
    return pr;
  }
}

function run(cmd: string, args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 5000 }, (err, stdout) => resolve(err ? undefined : stdout));
  });
}
