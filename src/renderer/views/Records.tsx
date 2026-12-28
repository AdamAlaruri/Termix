// Agent inbox, activity timeline, terminal history search and snapshots.
import { Icon } from '../ui/icons';
import { useEffect, useState } from 'react';
import type { InboxItem } from '../../shared/types';
import * as agentsApi from '../agents';
import { data, updateInbox } from '../data';
import * as snapshots from '../snapshots';
import * as store from '../store';
import { state, useStore } from '../store';
import { svc } from '../svc';
import { ask, Btn, clock, confirm, report, View, VirtualList } from './common';

const categories: [string, string][] = [['', 'All'], ['attention', 'Requires attention'], ['approval', 'Approvals'], ['question', 'Questions'], ['error', 'Errors'], ['completed', 'Completed'], ['info', 'Informational']];
const distinct = (values: (string | undefined)[]) => [...new Set(values.filter(Boolean) as string[])];

function Filter({ label, value, options, set }: { label: string; value: string; options: string[]; set: (v: string) => void }) {
  return <select value={value} onChange={(e) => set(e.target.value)}><option value="">{label}</option>{options.map((o) => <option key={o} value={o}>{store.shortPath(o)}</option>)}</select>;
}

export function Inbox() {
  useStore();
  const [category, setCategory] = useState('');
  const [agent, setAgent] = useState('');
  const [project, setProject] = useState('');
  const [query, setQuery] = useState('');
  const [dismissed, setDismissed] = useState(false);
  const [picked, setPicked] = useState('');
  const list = data.inbox.filter((i) =>
    (dismissed || !i.dismissed) && (!category || (category === 'attention' ? ['approval', 'question', 'error'].includes(i.category) : i.category === category)) &&
    (!agent || i.agent === agent) && (!project || i.project === project) && `${i.title} ${i.body}`.toLowerCase().includes(query.toLowerCase()));
  const item = data.inbox.find((i) => i.id === picked);
  const open = (i: InboxItem) => { updateInbox(i, { read: true }); if (i.surfaceId && store.ownerOf(i.surfaceId)) store.selectSurface(i.surfaceId); };
  const respond = (i: InboxItem) => ask(`Reply to ${i.agent ?? i.title}`, '', (text) => {
    if (i.surfaceId && text) { agentsApi.send('', i.surfaceId, text); updateInbox(i, { read: true }); }
  }, 'The text is typed into that terminal and followed by Enter.');
  return (
    <View title="Agent inbox" flush actions={<>
      <Btn onClick={() => list.forEach((i) => !i.read && updateInbox(i, { read: true }))}>Mark all read</Btn>
      <Btn onClick={() => list.forEach((i) => updateInbox(i, { dismissed: true, read: true }))}>Dismiss all</Btn>
    </>}>
      <div className="toolbar pad">
        <input placeholder="Search history" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select value={category} onChange={(e) => setCategory(e.target.value)}>{categories.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <Filter label="Any agent" value={agent} set={setAgent} options={distinct(data.inbox.map((i) => i.agent))} />
        <Filter label="Any project" value={project} set={setProject} options={distinct(data.inbox.map((i) => i.project))} />
        <label className="inline"><input type="checkbox" checked={dismissed} onChange={(e) => setDismissed(e.target.checked)} />Show dismissed</label>
      </div>
      <div className="split-view list-detail">
        <VirtualList items={list} height={46} empty="No notifications." render={(i) => (
          <div className={`inbox-row ${i.read ? '' : 'unread'} ${picked === i.id ? 'picked' : ''}`} onClick={() => setPicked(i.id)} onDoubleClick={() => open(i)}>
            <span className={`tag ${i.category}`}>{i.category}</span>
            <span className="ellipsis"><b>{i.title}</b><br />{i.body}</span>
            <time>{clock(i.time)}</time>
          </div>
        )} />
        <div className="detail">
          {item ? <>
            <h2>{item.title}</h2>
            <span className="muted">{clock(item.time)} · {store.shortPath(item.project)}</span>
            <pre className="output">{item.body}</pre>
            {item.answer && <p>Answer: {item.answer}</p>}
            <div className="toolbar">
              {item.requestId && !item.answer && <><Btn primary onClick={() => agentsApi.answer(item, 'allow')}>Approve</Btn><Btn danger onClick={() => agentsApi.answer(item, 'deny')}>Reject</Btn></>}
              {item.surfaceId && store.ownerOf(item.surfaceId) && <><Btn onClick={() => open(item)}>Open terminal</Btn><Btn onClick={() => respond(item)}>Reply…</Btn></>}
              <Btn onClick={() => updateInbox(item, { read: !item.read })}>{item.read ? 'Mark unread' : 'Mark read'}</Btn>
              <Btn onClick={() => updateInbox(item, { dismissed: !item.dismissed })}>{item.dismissed ? 'Restore' : 'Dismiss'}</Btn>
            </div>
          </> : <div className="empty">Select a notification.</div>}
        </div>
      </div>
    </View>
  );
}

export function Activity() {
  useStore();
  const [type, setType] = useState('');
  const [agent, setAgent] = useState('');
  const [project, setProject] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [date, setDate] = useState('');
  const [picked, setPicked] = useState(-1);
  const list = data.activity.filter((e) => (!type || e.type === type) && (!agent || e.agent === agent) && (!project || e.project === project) && (!workspace || e.workspaceId === workspace) && (!date || new Date(e.time).toLocaleDateString('sv') === date));
  const event = list[picked];
  return (
    <View title="Activity" flush>
      <div className="toolbar pad">
        <Filter label="Any event" value={type} set={setType} options={distinct(data.activity.map((e) => e.type))} />
        <Filter label="Any agent" value={agent} set={setAgent} options={distinct(data.activity.map((e) => e.agent))} />
        <Filter label="Any project" value={project} set={setProject} options={distinct(data.activity.map((e) => e.project))} />
        <select value={workspace} onChange={(e) => setWorkspace(e.target.value)}><option value="">Any workspace</option>{state.workspaces.map((w) => <option key={w.id} value={w.id}>{store.workspaceTitle(w)}</option>)}</select>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <div className="split-view list-detail">
        <VirtualList items={list} height={30} empty="No recorded activity." render={(e, i) => (
          <div className={`list-row ${picked === i ? 'picked' : ''}`} onClick={() => setPicked(i)}>
            <span className="muted">{clock(e.time)}</span><span className="tag">{e.type}</span><span className="ellipsis">{e.title}</span>
          </div>
        )} />
        <div className="detail">
          {event ? <>
            <h2>{event.title}</h2>
            <span className="muted">{event.type} · {clock(event.time)} · {store.shortPath(event.project)}</span>
            {event.detail && <pre className="output">{event.detail}</pre>}
            {event.surfaceId && store.ownerOf(event.surfaceId) && <div className="toolbar"><Btn onClick={() => store.selectSurface(event.surfaceId!)}>Open terminal</Btn></div>}
          </> : <div className="empty">Select an event.</div>}
        </div>
      </div>
    </View>
  );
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
      <div className="toolbar pad">
        <input autoFocus style={{ flex: 1 }} placeholder='Try "commands yesterday", "TypeError", "errors authentication"' value={input} onChange={(e) => setInput(e.target.value)} />
        <Filter label="Any project" value={project} set={setProject} options={distinct(hits.map((h) => h.project))} />
        <select value={surfaceId} onChange={(e) => setSurface(e.target.value)}><option value="">Any terminal</option>{state.workspaces.flatMap((w) => Object.values(w.surfaces).filter((s) => s.kind === 'terminal').map((s) => <option key={s.id} value={s.id}>{store.surfaceTitle(s)}</option>))}</select>
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        <label className="inline"><input type="checkbox" checked={bookmarked} onChange={(e) => setBookmarked(e.target.checked)} />Bookmarked</label>
      </div>
      {!state.settings.historyEnabled && <p className="hint pad">Saving terminal output is turned off in Settings.</p>}
      {error && <p className="hint pad">{error}</p>}
      <VirtualList items={hits} height={28} empty="No matching lines." render={(h) => (
        <div className="list-row history" onDoubleClick={() => store.ownerOf(h.surfaceId) && store.selectSurface(h.surfaceId)} title={h.text}>
          <button className="star" title="Bookmark" onClick={() => svc('bookmark', h.id, !h.bookmarked).then(load)}><Icon name={h.bookmarked ? 'star-full' : 'star-empty'} size={14} /></button>
          <span className="muted">{clock(h.time)}</span><span className={`tag ${h.kind}`}>{h.kind}</span>
          <span className="ellipsis mono">{h.text}</span><span className="spacer" /><span className="muted">{store.shortPath(h.project)}</span>
        </div>
      )} />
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
      <Btn onClick={() => svc<snapshots.SnapshotData>('importJson').then((s) => { if (!s) return; if (!s.workspaces) throw new Error('not a snapshot'); return svc('snapshotAdd', { id: crypto.randomUUID(), time: Date.now(), name: 'Imported', description: '', auto: false, data: JSON.stringify(s) }).then(load); }).catch(report)}>Import</Btn>
    </>}>
      <p className="hint">A snapshot holds layouts, folders, diagrams, workflows, profiles and settings. It restores configuration; it does not bring back processes that have ended.</p>
      {list.map((s) => (
        <div className="list-row" key={s.id}>
          <span className="muted">{clock(s.time)}</span><b>{s.name}</b><span className="ellipsis muted">{s.description}</span>{s.auto ? <span className="tag">auto</span> : null}<span className="spacer" />
          <Btn onClick={() => confirm('Restore this snapshot?', 'Tabs that are not in the snapshot are closed and their processes end. Take a snapshot of the current state first if you want to return to it.', () => snapshots.load(s.id).then(snapshots.restore).catch(report))}>Restore</Btn>
          <Btn onClick={() => snapshots.load(s.id).then((old) => setDiff({ title: `Changes since ${s.name}`, lines: snapshots.compare(old, snapshots.capture()) }))}>Compare</Btn>
          <Btn onClick={() => snapshots.load(s.id).then((d) => svc('exportJson', `${s.name}.json`, d))}>Export</Btn>
          <Btn danger onClick={() => confirm('Delete snapshot?', s.name, () => svc('snapshotDelete', s.id).then(load))}>Delete</Btn>
        </div>
      ))}
      {!list.length && <div className="empty">No snapshots yet.</div>}
      {diff && <><h2>{diff.title}</h2><pre className="output">{diff.lines.join('\n')}</pre></>}
    </View>
  );
}
