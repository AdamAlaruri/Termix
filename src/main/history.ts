// Turns raw terminal output into searchable lines. Nothing is stored when history is disabled.
import type { Db } from './db';

interface Info { workspaceId?: string; project?: string; title?: string }
type Row = Parameters<Db['addHistory']>[0][number];

const ansi = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[()][0-9A-Za-z]|.)/g;
const errorish = /\b(error|exception|traceback|failed|fatal|refused|denied|panic)\b|[A-Z][a-zA-Z]+Error\b/i;

export class HistoryIndexer {
  private partial = new Map<string, string>();
  private queue: Row[] = [];
  private info = new Map<string, Info>();
  private timer?: NodeJS.Timeout;
  private last = new Map<string, string>();
  enabled = true;

  constructor(private db: Db) {}

  describe(surfaceId: string, info: Info) { this.info.set(surfaceId, info); }

  output(surfaceId: string, data: string) {
    if (!this.enabled) return;
    // Cursor moves to a new row count as line breaks, so full-screen repaints do not glue rows together.
    const text = (this.partial.get(surfaceId) ?? '') + data.replace(/\x1b\[[\d;]*H/g, '\n');
    const lines = text.split(/\r?\n/);
    this.partial.set(surfaceId, lines.pop()!.slice(-4000));
    for (const raw of lines) {
      const line = raw.replace(ansi, '').replace(/[\x00-\x08\x0b-\x1f]/g, '').trim().slice(0, 1000);
      if (line.length < 3 || line === this.last.get(surfaceId)) continue;
      this.last.set(surfaceId, line);
      this.add(surfaceId, errorish.test(line) ? 'error' : 'output', line);
    }
  }

  /** A command reported by the shell hook. */
  command(surfaceId: string, command: string) {
    if (this.enabled && command.trim()) this.add(surfaceId, 'command', command.trim().slice(0, 2000));
  }

  private add(surfaceId: string, kind: string, text: string) {
    this.queue.push({ time: Date.now(), surfaceId, kind, text, ...this.info.get(surfaceId) });
    if (this.queue.length > 2000) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), 1500);
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const rows = this.queue.splice(0);
    if (!rows.length) return;
    try { this.db.addHistory(rows); } catch (err) { console.error('history:', err); }
  }
}
