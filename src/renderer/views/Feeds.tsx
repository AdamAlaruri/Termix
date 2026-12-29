// Activity: one timeline of what happened across every project, newest first.
import { useEffect, useState } from 'react';
import type { ActivityEvent } from '../../shared/types';
import { data } from '../data';
import { projectOfEvent } from '../projectColors';
import * as store from '../store';
import { state, useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import type { MessageIn } from '../workflowModel';
import { byDay, clock, EmptyState, timeOfDay, View } from './common';
import { Select, Tabs } from './controls';
import { eventIcon } from './Records';

const PAGE = 200;

type Kind = 'agent' | 'task' | 'file' | 'command' | 'message' | 'project' | 'error';
const kindNames: Record<Kind, string> = { agent: 'Agent', task: 'Workflow', file: 'File', command: 'Command', message: 'Message', project: 'Project', error: 'Error' };
function kindOf(type: string): Kind {
  if (type.endsWith('.failed')) return 'error';
  if (type.startsWith('task.completed') || type.startsWith('task.') || type.startsWith('workflow.')) return type === 'task.handoff' ? 'message' : 'task';
  if (type.startsWith('file.')) return 'file';
  if (type === 'command') return 'command';
  if (type === 'message') return 'message';
  if (type.startsWith('project.')) return 'project';
  return 'agent';
}
const statusOf = (type: string) => type.endsWith('.failed') ? 'Failed' : /\.(completed|succeeded|ended)$/.test(type) ? 'Completed' : type === 'agent.input' ? 'Needs you' : '';

const who = (id: string) => {
  if (id === 'you') return 'You';
  if (id === 'all') return 'Everyone';
  if (id.startsWith('session:')) { const w = state.workspaces.find((x) => x.id === id.slice(8)); return w ? store.workspaceTitle(w) : 'a closed session'; }
  const w = store.ownerOf(id);
  return w ? store.surfaceTitle(w.surfaces[id]) : 'closed terminal';
};

type Entry = ActivityEvent & { projectId?: string };

/** Messages between agents are kept with each project, so they are read alongside the log. */
function useMessages(): Entry[] {
  const [list, setList] = useState<Entry[]>([]);
  const ids = state.projects.filter((p) => !p.archived).map((p) => p.id).join();
  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (document.hidden) return;
      const all = await Promise.all(ids.split(',').filter(Boolean).map(async (projectId) => (await svc<MessageIn[]>('messages', projectId)).map((m): Entry => ({
        time: m.time, type: 'message', title: `${who(m.sender)} → ${who(m.target)}`, detail: m.text, agent: who(m.sender), projectId,
      }))));
      if (alive) setList(all.flat());
    };
    load().catch(() => {});
    const timer = setInterval(() => load().catch(() => {}), 5_000);
    return () => { alive = false; clearInterval(timer); };
  }, [ids]);
  return list;
}

export function Activity() {
  useStore();
  const [kind, setKind] = useState<'all' | Kind>('all');
  const [project, setProject] = useState('');
  const [agent, setAgent] = useState('');
  const [query, setQuery] = useState('');
  const [date, setDate] = useState('');
  const [open, setOpen] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const messages = useMessages();

  const projectFor = (e: Entry) => state.projects.find((p) => p.id === e.projectId) ?? projectOfEvent(e);
  const all: Entry[] = [...data.activity, ...messages].sort((a, b) => b.time - a.time);
  const list = all.filter((e) => (kind === 'all' || kindOf(e.type) === kind) && (!project || projectFor(e)?.id === project) && (!agent || e.agent === agent)
    && (!date || new Date(e.time).toLocaleDateString('sv') === date) && `${e.title} ${e.detail ?? ''} ${e.agent ?? ''}`.toLowerCase().includes(query.toLowerCase()));
  const page = list.slice(0, limit);

  return (
    <View title="Activity" flush actions={<>
      <Select label="Project" value={project} change={setProject} options={[['', 'All projects'], ...state.projects.filter((p) => !p.archived).map((p): [string, string] => [p.id, p.name])]} />
      <input type="date" className={`feed-date ${date ? 'on' : ''}`} aria-label="Only this day" value={date} onChange={(e) => setDate(e.target.value)} />
    </>}>
      <div className="feed-bar">
        <Tabs label="Event type" value={kind} change={setKind} options={[['all', 'All'], ['agent', 'Agents'], ['task', 'Workflows'], ['file', 'Files'], ['command', 'Commands'], ['message', 'Messages'], ['project', 'Project'], ['error', 'Errors']]} />
        {agent && <button type="button" className="scope" title="Remove filter" onClick={() => setAgent('')}><Icon name="bot" size={12} />{agent}<Icon name="close" size={11} /></button>}
        <span className="spacer" />
        <label className="feed-search"><Icon name="search" size={13} /><input placeholder="Search activity" aria-label="Search activity" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
      </div>
      <div className="feed timeline">
        {!list.length && <EmptyState icon="pulse" title={all.length ? 'Nothing matches' : 'Nothing recorded yet'}>Agent, file, workflow and project actions show up here as they happen.</EmptyState>}
        {byDay(page).map((entry, n) => {
          if (entry.day !== undefined) return <h2 key={entry.day} className="feed-day">{entry.day}</h2>;
          const e = entry.item;
          const id = `${e.id ?? e.time}:${e.type}:${n}`;
          const of = projectFor(e);
          const k = kindOf(e.type);
          const status = statusOf(e.type);
          const live = !!e.surfaceId && !!store.ownerOf(e.surfaceId);
          const key = `${e.time}:${e.title}`;
          const expanded = open === key;
          const toggle = () => setOpen(expanded ? '' : key);
          return (
            <div key={id} className={`tl-row k-${k} ${expanded ? 'open' : ''}`} style={{ ['--folder' as string]: of?.color ?? 'var(--line)' }}>
              <div className="tl-line" role="button" tabIndex={0} aria-expanded={expanded} onClick={toggle} onKeyDown={(ev) => ev.key === 'Enter' && toggle()}>
                <time title={clock(e.time)}>{timeOfDay(e.time)}</time>
                <span className="tl-icon" title={kindNames[k]}><Icon name={eventIcon(e.type)} size={13} /></span>
                <span className="tl-text"><b className="ellipsis">{e.title}</b>{e.detail && <small className="ellipsis">{e.detail}</small>}</span>
                {status && <span className={`tl-status s-${status.replace(' ', '-')}`}>{status}</span>}
                {e.agent && <button type="button" className="link-btn ellipsis" title="Only this agent" onClick={(ev) => { ev.stopPropagation(); setAgent(e.agent!); }}>{e.agent}</button>}
                <span className="tl-project ellipsis">{of && <><i className="project-dot" style={{ background: of.color }} />{of.name}</>}</span>
                <span className="feed-actions">{live && <button type="button" className="icon-btn" title="Open terminal" aria-label="Open terminal" onClick={(ev) => { ev.stopPropagation(); store.selectSurface(e.surfaceId!); }}><Icon name="open" size={14} /></button>}</span>
              </div>
              {expanded && (
                <div className="feed-detail">
                  {e.detail && <pre>{e.detail}</pre>}
                  <span className="hint">{kindNames[k]} · {clock(e.time)}{e.project ? ` · ${store.shortPath(e.project)}` : ''}</span>
                </div>
              )}
            </div>
          );
        })}
        {list.length > page.length && <button type="button" className="feed-more" onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, list.length - page.length)} older</button>}
      </div>
    </View>
  );
}
