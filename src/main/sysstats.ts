// Machine-wide CPU, GPU, memory, disk and network figures. The sampler process only lives while someone is looking.
import { ChildProcess, spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import script from '../shared/sysstats.ps1';
import type { SystemStats } from '../shared/types';

let child: ChildProcess | undefined;
let waiting: ((s: SystemStats | null) => void)[] = [];

const settle = (s: SystemStats | null) => { waiting.splice(0).forEach((done) => done(s)); };

export function systemStats(): Promise<SystemStats | null> {
  return new Promise((resolve) => {
    waiting.push(resolve);
    if (child) { if (waiting.length === 1) child.stdin?.write('\n'); return; }
    const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const ps = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    child = ps;
    const gone = () => { if (child !== ps) return; child = undefined; settle(null); };
    ps.on('error', gone);
    ps.on('exit', gone);
    ps.stdin?.on('error', () => {});
    readline.createInterface({ input: ps.stdout! }).on('line', (line) => {
      try { settle(JSON.parse(line)); } catch { settle(null); }
    });
  });
}

export function stopSystemStats() {
  const ps = child;
  child = undefined;
  ps?.kill();
  settle(null);
}
