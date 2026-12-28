import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Shell } from '../shared/types';

const sys = process.env.SystemRoot ?? 'C:\\Windows';

function findOnPath(exe: string): string | undefined {
  for (const dir of (process.env.PATH ?? '').split(';')) {
    if (!dir) continue;
    const full = path.join(dir, exe);
    try {
      // lstat: Store-installed pwsh is an app execution alias that stat() cannot follow.
      fs.lstatSync(full);
      return full;
    } catch { /* not here */ }
  }
  return undefined;
}

export function detectShells(): Shell[] {
  const shells: Shell[] = [];
  const pwsh = findOnPath('pwsh.exe')
    ?? [path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')].find((p) => fs.existsSync(p));
  if (pwsh) shells.push({ id: 'pwsh', name: 'PowerShell 7', path: pwsh, args: ['-NoLogo'] });
  shells.push({ id: 'powershell', name: 'Windows PowerShell', path: path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), args: ['-NoLogo'] });
  shells.push({ id: 'cmd', name: 'Command Prompt', path: path.join(sys, 'System32', 'cmd.exe'), args: [] });

  const git = findOnPath('git.exe');
  const gitRoots = [
    git ? path.resolve(git, '..', '..') : '',
    path.join(process.env.ProgramFiles ?? '', 'Git'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Git'),
  ];
  const bash = gitRoots.filter(Boolean).map((r) => path.join(r, 'bin', 'bash.exe')).find((p) => fs.existsSync(p));
  if (bash) shells.push({ id: 'gitbash', name: 'Git Bash', path: bash, args: ['--login', '-i'] });

  try {
    const wsl = path.join(sys, 'System32', 'wsl.exe');
    const out = execFileSync(wsl, ['-l', '-q'], { timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).toString('utf16le');
    for (const distro of out.split(/\r?\n/).map((s) => s.replace(/\0/g, '').trim()).filter(Boolean)) {
      if (distro.startsWith('docker-desktop')) continue;
      shells.push({ id: `wsl:${distro}`, name: `WSL: ${distro}`, path: wsl, args: ['-d', distro] });
    }
  } catch { /* no WSL distributions */ }
  return shells;
}
