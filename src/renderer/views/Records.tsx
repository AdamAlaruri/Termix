// Terminal history search and snapshots.
import { Icon } from '../ui/icons';
import { useEffect, useState } from 'react';
import * as snapshots from '../snapshots';
import * as store from '../store';
import { state, useStore } from '../store';
import { svc } from '../svc';
import { projectOfEvent } from '../projectColors';
import { Select } from './controls';
import { ask, Btn, byDay, clock, confirm, EmptyState, report, timeOfDay, View, VirtualList } from './common';

const folderOf = (path?: string) => (path ? store.folderName(path) : '');
const distinct = (values: (string | undefined)[]) => [...new Set(values.filter(Boolean) as string[])];

/** The session and project a line of output came from. */
function sourceOf(h: Hit) {
  const w = store.ownerOf(h.surfaceId);
  const project = w ? state.projects.find((p) => p.id === w.projectId) : projectOfEvent(h);
  const session = w ? store.workspaceTitle(w) : h.title || 'Closed session';
  return { key: `${project?.id ?? h.project ?? ''}|${w?.id ?? h.surfaceId}`, project, session, terminal: w ? store.surfaceTitle(w.surfaces[h.surfaceId]) : '' };
}

type Line = { group: ReturnType<typeof sourceOf>; time: number } | { day: string } | { hit: Hit; color?: string };

/** Newest first: a heading per day, then one per run of lines from the same session. */
function timeline(hits: Hit[]): Line[] {
  const out: Line[] = [];
  let last = '';
  for (const entry of byDay(hits)) {
    if (entry.day !== undefined) { out.push({ day: entry.day }); last = ''; continue; }
    const source = sourceOf(entry.item);
    if (source.key !== last) out.push({ group: source, time: entry.item.time });
    last = source.key;
    out.push({ hit: entry.item, color: source.project?.color });
  }
  return out;
}

export function eventIcon(type: string) {
  if (type === 'command') return 'terminal';
  if (type === 'permission') return 'shield';
  if (type === 'file.edited') return 'code';
  if (type === 'message') return 'organization';
  if (type === 'project.documented') return 'claude';
  if (type === 'workflow.failed') return 'error';
  if (type === 'workflow.succeeded') return 'pass-filled';
  if (type === 'agent.failed') return 'error';
  if (type === 'agent.input') return 'help';
  if (type.startsWith('task')) return type === 'task.completed' ? 'pass-filled' : 'play';
  if (type.startsWith('subagent')) return 'organization';
  return type.startsWith('agent') ? 'bot' : 'pulse';
}

interface Hit { id: number; time: number; surfaceId: string; project?: string; title?: string; kind: string; text: string; bookmarked: number }

/** Understands phrases such as "command I ran yesterday" or "authentication errors". */
export function parseQuery(input: string) {
  let text = ` ${input.toLowerCase()} `;
  const q: { text?: string; kind?: string; from?: number; to?: number } = {};
  const today = new Date().setHours(0, 0, 0, 0);
  const day = 86_400_000;
  const take = (re: RegExp) => { const m = re.test(text); text = text.replace(re, ' '); return m; };
  if (take(/\byesterday\b/)) { q.from = today - day; q.to = today; }
  if (take(/\btoday\b/)) q.from = today;
  if (take(/\b(last|past|this) week\b/)) q.from = today - 6 * day;
  if (take(/\blast hour\b/)) q.from = Date.now() - 3_600_000;
  if (take(/\bcommands?\b/)) q.kind = 'command';
  if (take(/\berrors?\b/)) q.kind = 'error';
  text = text.replace(/\b(find|show|the|a|an|i|me|my|where|did|encounter(ed)?|executed?|ran|run|output|containing|with|for|of|that|was)\b/g, ' ').replace(/[?.!,]/g, ' ');
  q.text = text.replace(/\s+/g, ' ').trim();
  return q;
}

export function History() {
  useStore();
  const [input, setInput] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [project, setProject] = useState('');
  const [surfaceId, setSurface] = useState('');
  const [date, setDate] = useState('');
  const [bookmarked, setBookmarked] = useState(false);
  const [error, setError] = useState('');
  const load = () => {
    const q = parseQuery(input);
    const from = date ? new Date(`${date}T00:00:00`).getTime() : q.from;
    svc<Hit[]>('search', { ...q, from, to: date ? from! + 86_400_000 : q.to, project: project || undefined, surfaceId: surfaceId || undefined, bookmarked }).then((r) => { setHits(r); setError(''); }, (e) => setError(e.message));
  };
  useEffect(() => { const t = setTimeout(load, 200); return () => clearTimeout(t); }, [input, project, surfaceId, date, bookmarked]);
  return (
    <View title="History" flush actions={<Btn danger onClick={() => confirm('Delete all terminal history?', 'This removes every indexed line and bookmark. It cannot be undone.', () => svc('clearHistory').then(load))}>Clear history</Btn>}>
      <div className="filter-bar">
        <input autoFocus style={{ flex: 1 }} placeholder='Try "commands yesterday", "TypeError", "errors authentication"' value={input} onChange={(e) => setInput(e.target.value)} />
        <Select label="Project" value={project} change={setProject} options={[['', 'Any project'], ...distinct(hits.map((h) => h.project)).map((p): [string, string] => [p, store.shortPath(p)])]} />
        <Select label="Terminal" value={surfaceId} change={setSurface} options={[['', 'Any terminal'], ...state.workspaces.flatMap((w) => Object.values(w.surfaces).filter((s) => s.kind === 'terminal').map((s): [string, string] => [s.id, `${store.workspaceTitle(w)} · ${store.surfaceTitle(s)}`]))]} />
        <input type="date" aria-label="Only this day" value={date} onChange={(e) => setDate(e.target.value)} />
        <label className="inline"><input type="checkbox" checked={bookmarked} onChange={(e) => setBookmarked(e.target.checked)} />Bookmarked</label>
      </div>
      {!state.settings.historyEnabled && <p className="hint pad">Saving terminal output is turned off in Settings.</p>}
      {error && <p className="hint pad">{error}</p>}
      <VirtualList items={timeline(hits)} height={36} empty={<EmptyState icon="history" title={input ? 'No matching lines' : 'No history yet'}>Terminal output is searchable here, grouped by day and session.</EmptyState>} render={(line) => {
        if ('day' in line) return <div className="day-row">{line.day}</div>;
        if ('group' in line) return (
          <div className="history-group" style={{ ['--folder' as string]: line.group.project?.color ?? 'var(--line)' }}>
            <i className="project-dot" style={{ background: line.group.project?.color ?? 'var(--text-3)' }} />
            <b>{line.group.project?.name ?? 'No project'}</b><span className="ellipsis">{line.group.session}{line.group.terminal ? ` · ${line.group.terminal}` : ''}</span>
          </div>
        );
        const h = line.hit;
        return (
          <div className="history-line" style={{ ['--folder' as string]: line.color ?? 'var(--line)' }} onDoubleClick={() => store.ownerOf(h.surfaceId) && store.selectSurface(h.surfaceId)} title={h.text}>
            <time title={clock(h.time)}>{timeOfDay(h.time)}</time>
            <span className={`kind-icon k-${h.kind}`}><Icon name={h.kind === 'error' ? 'error' : h.kind === 'command' ? 'terminal' : 'chevron-right'} size={13} /></span>
            <span className="ellipsis mono">{h.text}</span><span className="spacer" />
            <button type="button" className={`star ${h.bookmarked ? 'on' : ''}`} title="Bookmark" aria-label="Bookmark" onClick={() => svc('bookmark', h.id, !h.bookmarked).then(load)}><Icon name={h.bookmarked ? 'star-full' : 'star-empty'} size={14} /></button>
          </div>
        );
      }} />
    </View>
  );
}

interface Snap { id: string; time: number; name: string; description: string; auto: number }

export function Snapshots() {
  useStore();
  const [list, setList] = useState<Snap[]>([]);
  const [diff, setDiff] = useState<{ title: string; lines: string[] }>();
  const load = () => svc<Snap[]>('snapshots').then(setList);
  useEffect(() => { load(); }, []);
  return (
    <View title="Snapshots and checkpoints" actions={<>
      <Btn primary onClick={() => ask('Snapshot name', `Checkpoint ${new Date().toLocaleTimeString()}`, (name) =>
        ask('Description (optional)', '', (d) => snapshots.take(name, d).then(load)))}>Take snapshot</Btn>
    </>}>
      <p className="hint">A snapshot holds layouts, folders, diagrams, workflows, profiles and settings. It restores configuration; it does not bring back processes that have ended.</p>
      {list.map((s) => (
        <div className="list-row" key={s.id}>
          <span className="muted">{clock(s.time)}</span><b>{s.name}</b><span className="ellipsis muted">{s.description}</span>{s.auto ? <span className="tag">auto</span> : null}<span className="spacer" />
          <Btn onClick={() => confirm('Restore this snapshot?', 'Tabs that are not in the snapshot are closed and their processes end. Take a snapshot of the current state first if you want to return to it.', () => snapshots.load(s.id).then(snapshots.restore).catch(report))}>Restore</Btn>
          <Btn onClick={() => snapshots.load(s.id).then((old) => setDiff({ title: `Changes since ${s.name}`, lines: snapshots.compare(old, snapshots.capture()) }))}>Compare</Btn>
          <Btn danger onClick={() => confirm('Delete snapshot?', s.name, () => svc('snapshotDelete', s.id).then(load))}>Delete</Btn>
        </div>
      ))}
      {!list.length && <div className="empty">No snapshots yet.</div>}
      {diff && <><h2>{diff.title}</h2><pre className="output">{diff.lines.join('\n')}</pre></>}
    </View>
  );
}
