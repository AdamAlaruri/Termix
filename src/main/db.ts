// Local database: key-value documents, activity, inbox, searchable terminal history, snapshots.
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { ActivityEvent, InboxItem } from '../shared/types';

export interface HistoryQuery { text?: string; surfaceId?: string; project?: string; kind?: string; from?: number; to?: number; bookmarked?: boolean; limit?: number }

export class Db {
  private db: DatabaseSync;

  constructor(dir: string) {
    this.db = new DatabaseSync(path.join(dir, 'termix.db'));
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, time INTEGER, type TEXT, title TEXT, detail TEXT, workspaceId TEXT, surfaceId TEXT, agent TEXT, project TEXT);
      CREATE INDEX IF NOT EXISTS events_time ON events(time);
      CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, time INTEGER, data TEXT);
      CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, time INTEGER, surfaceId TEXT, workspaceId TEXT, project TEXT, title TEXT, kind TEXT, text TEXT, bookmarked INTEGER DEFAULT 0);
      CREATE INDEX IF NOT EXISTS history_time ON history(time);
      CREATE VIRTUAL TABLE IF NOT EXISTS history_fts USING fts5(text, content='history', content_rowid='id', tokenize='unicode61');
      CREATE TRIGGER IF NOT EXISTS history_ai AFTER INSERT ON history BEGIN INSERT INTO history_fts(rowid, text) VALUES (new.id, new.text); END;
      CREATE TRIGGER IF NOT EXISTS history_ad AFTER DELETE ON history BEGIN INSERT INTO history_fts(history_fts, rowid, text) VALUES ('delete', old.id, old.text); END;
      CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, time INTEGER, name TEXT, description TEXT, auto INTEGER, data TEXT);
    `);
  }

  allKv(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const r of this.db.prepare('SELECT key, value FROM kv').all() as { key: string; value: string }[]) {
      try { out[r.key] = JSON.parse(r.value); } catch { /* skip a damaged entry */ }
    }
    return out;
  }
  get<T>(key: string): T | undefined {
    const r = this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
    return r ? (JSON.parse(r.value) as T) : undefined;
  }
  set(key: string, value: unknown) {
    this.db.prepare('INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value ?? null));
  }

  addEvent(e: ActivityEvent) {
    this.db.prepare('INSERT INTO events(time, type, title, detail, workspaceId, surfaceId, agent, project) VALUES(?,?,?,?,?,?,?,?)')
      .run(e.time, e.type, e.title, e.detail ?? null, e.workspaceId ?? null, e.surfaceId ?? null, e.agent ?? null, e.project ?? null);
  }
  events(limit = 500): ActivityEvent[] {
    return this.db.prepare('SELECT * FROM events ORDER BY time DESC, id DESC LIMIT ?').all(limit) as unknown as ActivityEvent[];
  }

  putInbox(item: InboxItem) {
    this.db.prepare('INSERT OR REPLACE INTO inbox(id, time, data) VALUES(?,?,?)').run(item.id, item.time, JSON.stringify(item));
  }
  inbox(limit = 500): InboxItem[] {
    return (this.db.prepare('SELECT data FROM inbox ORDER BY time DESC LIMIT ?').all(limit) as { data: string }[]).map((r) => JSON.parse(r.data));
  }

  addHistory(rows: { time: number; surfaceId: string; workspaceId?: string; project?: string; title?: string; kind: string; text: string }[]) {
    const insert = this.db.prepare('INSERT INTO history(time, surfaceId, workspaceId, project, title, kind, text) VALUES(?,?,?,?,?,?,?)');
    this.db.exec('BEGIN');
    try {
      for (const r of rows) insert.run(r.time, r.surfaceId, r.workspaceId ?? null, r.project ?? null, r.title ?? null, r.kind, r.text);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }
  search(q: HistoryQuery) {
    const where: string[] = [];
    const args: (string | number)[] = [];
    let from = 'history h';
    const words = (q.text ?? '').split(/\s+/).filter(Boolean);
    if (words.length) {
      from = 'history_fts f JOIN history h ON h.id = f.rowid';
      where.push('history_fts MATCH ?');
      args.push(words.map((w) => `"${w.replace(/"/g, '""')}"*`).join(' '));
    }
    if (q.surfaceId) { where.push('h.surfaceId = ?'); args.push(q.surfaceId); }
    if (q.project) { where.push('h.project = ?'); args.push(q.project); }
    if (q.kind) { where.push('h.kind = ?'); args.push(q.kind); }
    if (q.from) { where.push('h.time >= ?'); args.push(q.from); }
    if (q.to) { where.push('h.time < ?'); args.push(q.to); }
    if (q.bookmarked) where.push('h.bookmarked = 1');
    return this.db.prepare(`SELECT h.* FROM ${from} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY h.time DESC, h.id DESC LIMIT ?`)
      .all(...args, q.limit ?? 300);
  }
  bookmark(id: number, on: boolean) { this.db.prepare('UPDATE history SET bookmarked = ? WHERE id = ?').run(on ? 1 : 0, id); }
  clearHistory() { this.db.exec('DELETE FROM history'); }

  prune(days: number) {
    const before = Date.now() - days * 86_400_000;
    this.db.prepare('DELETE FROM history WHERE time < ? AND bookmarked = 0').run(before);
    this.db.prepare('DELETE FROM events WHERE time < ?').run(before);
    this.db.prepare('DELETE FROM inbox WHERE time < ?').run(before);
  }

  snapshots() {
    return this.db.prepare('SELECT id, time, name, description, auto FROM snapshots ORDER BY time DESC').all();
  }
  snapshot(id: string) {
    return this.db.prepare('SELECT * FROM snapshots WHERE id = ?').get(id) as { id: string; time: number; name: string; description: string; auto: number; data: string } | undefined;
  }
  addSnapshot(s: { id: string; time: number; name: string; description: string; auto: boolean; data: string }) {
    this.db.prepare('INSERT OR REPLACE INTO snapshots(id, time, name, description, auto, data) VALUES(?,?,?,?,?,?)')
      .run(s.id, s.time, s.name, s.description, s.auto ? 1 : 0, s.data);
    // Keep the newest 50 automatic ones; manual snapshots stay.
    this.db.exec('DELETE FROM snapshots WHERE auto = 1 AND id NOT IN (SELECT id FROM snapshots WHERE auto = 1 ORDER BY time DESC LIMIT 50)');
  }
  deleteSnapshot(id: string) { this.db.prepare('DELETE FROM snapshots WHERE id = ?').run(id); }

  close() { this.db.close(); }
}
