import fs from 'node:fs';
import path from 'node:path';
import { defaultSettings, Session, Settings } from '../shared/types';

export function writeAtomic(file: string, data: string) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export class Store {
  private settingsFile: string;
  private sessionFile: string;
  private scrollDir: string;

  constructor(dir: string) {
    this.settingsFile = path.join(dir, 'settings.json');
    this.sessionFile = path.join(dir, 'session.json');
    this.scrollDir = path.join(dir, 'scrollback');
    fs.mkdirSync(this.scrollDir, { recursive: true });
  }

  get settingsPath() { return this.settingsFile; }

  settings(): Settings {
    return { ...defaultSettings, ...(this.read(this.settingsFile) as Partial<Settings> | undefined) };
  }

  saveSettings(s: Settings) {
    writeAtomic(this.settingsFile, JSON.stringify(s, null, 2));
  }

  session(): Session | undefined {
    const s = this.read(this.sessionFile) as Session | undefined;
    return s?.version === 1 && s.workspaces?.length ? s : undefined;
  }

  saveSession(s: Session) {
    writeAtomic(this.sessionFile, JSON.stringify(s));
  }

  scrollback(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const f of fs.readdirSync(this.scrollDir)) {
      if (f.endsWith('.txt')) out[f.slice(0, -4)] = fs.readFileSync(path.join(this.scrollDir, f), 'utf8');
    }
    return out;
  }

  saveScrollback(map: Record<string, string>, keep: string[]) {
    const wanted = new Set(keep.map((id) => `${id}.txt`));
    for (const f of fs.readdirSync(this.scrollDir)) if (!wanted.has(f)) fs.rmSync(path.join(this.scrollDir, f), { force: true });
    for (const [id, text] of Object.entries(map)) {
      if (/^[\w-]+$/.test(id)) writeAtomic(path.join(this.scrollDir, `${id}.txt`), text);
    }
  }

  private read(file: string): unknown {
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return undefined; }
    try {
      return JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      // Keep the unreadable file so a later save does not destroy it.
      fs.copyFileSync(file, `${file}.broken`);
      return undefined;
    }
  }
}
