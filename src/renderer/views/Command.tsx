// Dashboard, terminal table and communication network.
import { workflowTab } from '../plans';
import { Icon } from '../ui/icons';
import { useEffect, useMemo, useState } from 'react';
import type { Agent } from '../../shared/types';
import * as agentsApi from '../agents';
import { data, save } from '../data';
import { uid } from '../layout';
import * as metrics from '../metrics';
import * as store from '../store';
import { state, useStore } from '../store';
import { svc } from '../svc';
import { folderDialog } from '../commands';
import { Select } from './controls';
import { projectOfEvent } from '../projectColors';
import { eventIcon } from './Records';
import { Spark } from './Resources';
import { show } from './Shell';
import { bytes, Btn, clock, duration, menu, View, timeOfDay } from './common';

interface Row {
  id: string; name: string; workspace: string; project: string; branch: string; agent?: Agent; process: string;
  task: string; status: string; last: number; started: number; cpu: number; mem: number; tokens?: number;
}

function rows(): Row[] {
  return state.workspaces.flatMap((w) => Object.values(w.surfaces).filter((s) => s.kind === 'terminal').map((s) => {
    const a = agentsApi.statusOf(s.id);
    const m = state.meta[s.id];
    const h = metrics.activity[s.id];
    return {
      id: s.id, name: store.surfaceTitle(s), workspace: store.workspaceTitle(w), project: s.cwd ?? '', branch: (s.cwd && state.git[s.cwd]?.branch) || '',
      agent: a, process: m?.agent ?? (m?.busy ? m.procs.at(-1)?.name ?? 'process' : ''),
      task: a?.task ?? '', status: a ? `${a.status} (${a.source})` : s.exitCode !== undefined ? `exited ${s.exitCode}` : m?.busy ? 'process running' : 'idle',
      last: a?.lastActivity ?? h ?? 0, started: a?.started ?? 0, cpu: m?.cpu ?? 0, mem: m?.mem ?? 0,
      tokens: a?.tokens ? a.tokens.input + a.tokens.output + a.tokens.cacheRead : undefined,
    };
  }));
}

function useTick(ms = 2000) {
  const [, set] = useState(0);
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) set((n) => n + 1); }, ms); return () => clearInterval(t); }, [ms]);
}

function TerminalTable() {
  const compact = false;
  useStore();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<keyof Row>('status');
  const [group, setGroup] = useState<'' | 'project' | 'workspace'>('');
  const [onlyAgents, setOnly] = useState(false);
  let list = rows().filter((r) => (!onlyAgents || r.agent) && `${r.name} ${r.project} ${r.process} ${r.task} ${r.workspace}`.toLowerCase().includes(query.toLowerCase()));
  list = list.sort((a, b) => (typeof a[sort] === 'number' ? (b[sort] as number) - (a[sort] as number) : String(a[sort] ?? '').localeCompare(String(b[sort] ?? ''))));
  if (group) list = list.sort((a, b) => a[group].localeCompare(b[group]));
  const head = (label: string, key: keyof Row) => <th className={sort === key ? 'sorted' : ''} onClick={() => setSort(key)}>{label}</th>;
  let previous = '';
  return (
    <>
      {!compact && <div className="toolbar">
        <input placeholder="Search terminals" value={query} onChange={(e) => setQuery(e.target.value)} />
        <Select label="Grouping" value={group} change={setGroup} options={[['', 'No grouping'], ['project', 'Group by project'], ['workspace', 'Group by workspace']]} />
        <label className="inline"><input type="checkbox" checked={onlyAgents} onChange={(e) => setOnly(e.target.checked)} />Agents only</label>
      </div>}
      <table className="table">
        <thead><tr>
          {head('Terminal', 'name')}{head('Project', 'project')}{!compact && head('Branch', 'branch')}{head('Process', 'process')}{!compact && head('Task', 'task')}
          {head('Status', 'status')}{!compact && head('Last activity', 'last')}{!compact && head('Running', 'started')}{head('CPU', 'cpu')}{head('Memory', 'mem')}{!compact && head('Tokens', 'tokens')}
        </tr></thead>
        <tbody>
          {list.flatMap((r) => {
            const out = [];
            if (group && r[group] !== previous) { previous = r[group]; out.push(<tr key={`g${previous}`} className="group"><td colSpan={11}>{previous || '—'}</td></tr>); }
            out.push(
              <tr key={r.id} onClick={() => store.selectSurface(r.id)}>
                <td>{r.name}</td><td title={r.project}>{store.shortPath(r.project)}</td>{!compact && <td>{r.branch}</td>}<td>{r.process}</td>
                {!compact && <td className="clip" title={r.task}>{r.task}</td>}<td>{r.status}</td>
                {!compact && <td>{r.last ? clock(r.last) : ''}</td>}{!compact && <td>{r.started ? duration(Date.now() - r.started) : ''}</td>}
                <td>{r.cpu.toFixed(1)}%</td><td>{r.mem ? bytes(r.mem) : ''}</td>{!compact && <td>{r.tokens?.toLocaleString() ?? '—'}</td>}
              </tr>,
            );
            return out;
          })}
        </tbody>
      </table>
      {!list.length && <div className="empty">No terminals match.</div>}
    </>
  );
}

function AgentList({ filter = () => true }: { filter?: (a: Agent) => boolean }) {
  const list = [...agentsApi.agents.values()].filter(filter);
  const tree = (parent: string | undefined, depth: number): React.ReactNode[] => list.filter((a) => a.parentId === parent).flatMap((a) => [
    <div className="list-row" key={a.id} style={{ paddingLeft: 8 + depth * 18 }} onClick={() => store.selectSurface(a.surfaceId)}>
      <span className={`tag ${a.status.replace(' ', '-')}`}>{a.status}</span><b>{a.name}</b>
      <span className="ellipsis muted">{a.task ?? a.error ?? ''}</span><span className="spacer" />
      <span className="muted" title="How this status is known">{a.source}</span>
    </div>,
    ...tree(a.id, depth + 1),
  ]);
  const projects = [...new Set(list.filter((a) => !a.parentId).map((a) => store.ownerOf(a.surfaceId)?.surfaces[a.surfaceId]?.cwd ?? ''))];
  if (!list.length) return <div className="empty">No agents detected.</div>;
  return <>{projects.map((p) => (
    <div key={p}>
      <div className="group-title">{store.shortPath(p) || 'Unknown project'}</div>
      {list.filter((a) => !a.parentId && (store.ownerOf(a.surfaceId)?.surfaces[a.surfaceId]?.cwd ?? '') === p).flatMap((a) => [
        <div className="list-row" key={a.id} onClick={() => store.selectSurface(a.surfaceId)}>
          <span className={`tag ${a.status.replace(' ', '-')}`}>{a.status}</span><b>{a.name}</b>
          <span className="ellipsis muted">{a.task ?? a.error ?? ''}</span><span className="spacer" /><span className="muted">{a.source}</span>
        </div>,
        ...tree(a.id, 1),
      ])}
    </div>
  ))}</>;
}

const devServers = () => Object.entries(state.meta).flatMap(([id, m]) => m.ports.map((port) => ({ id, port })));

function Metric({ label, value, note, onClick, children }: { label: string; value: React.ReactNode; note: string; onClick: () => void; children?: React.ReactNode }) {
  return (
    <button type="button" className="dash-metric" onClick={onClick}>
      <span>{label}</span>
      <b>{value}</b>
      <small>{note}</small>
      {children}
    </button>
  );
}

const Head = ({ title, children }: { title: string; children?: React.ReactNode }) => <h2 className="dash-head">{title}<span className="spacer" />{children}</h2>;
const tint = (color?: string) => ({ '--folder': color || 'var(--text-3)' }) as React.CSSProperties;
const troubled = ['Blocked', 'Failed', 'Needs Attention'];
const liveState = (status: string) => (status === 'Working' ? 'running' : status === 'Failed' ? 'failed' : troubled.includes(status) || status === 'Waiting' ? 'blocked' : 'pending');

export function Dashboard() {
  useStore();
  useTick();
  const terminals = rows();
  const agents = [...agentsApi.agents.values()];
  const projects = state.projects.filter((p) => !p.archived);
  const sessions = projects.flatMap((p) => state.workspaces.filter((w) => w.projectId === p.id && !w.archived).map((w) => {
    const ids = Object.values(w.surfaces).filter((x) => x.kind === 'terminal').map((x) => x.id);
    const own = terminals.filter((r) => ids.includes(r.id));
    const working = own.filter((r) => r.agent?.status === 'Working').length;
    const blocked = own.filter((r) => r.agent && troubled.includes(r.agent.status)).length;
    return { p, w, count: ids.length, working, blocked, busy: own.filter((r) => r.process).length, agents: own.filter((r) => r.agent).length, branch: (w.cwd && state.git[w.cwd]?.branch) || '', last: Math.max(0, ...own.map((r) => r.last)) };
  }));
  const runs = data.runs.slice(0, 6).map((r) => {
    const all = Object.values(r.tasks);
    const owner = data.diagrams.find((d) => d.id === r.workflowId)?.projectId;
    return { r, done: all.filter((t) => t.status === 'succeeded').length, total: all.length, project: projects.find((p) => p.id === owner) };
  });
  const total = metrics.samples.at(-1)?.total;
  const servers = devServers();
  const go = (view: string) => () => show(view);
  const enter = (projectId: string) => () => {
    const own = sessions.filter((x) => x.p.id === projectId);
    const x = own.find((y) => y.w.id === state.activeWorkspace) ?? own[0];
    if (x) store.selectWorkspace(x.w.id);
  };
  return (
    <View title="Dashboard" actions={<Btn primary onClick={() => folderDialog()}><Icon name="plus" size={14} />New Project</Btn>}>
      <div className="dash-projects">
        {projects.map((p) => {
          const own = sessions.filter((x) => x.p.id === p.id);
          const working = own.reduce((n, x) => n + x.working, 0);
          const blocked = own.reduce((n, x) => n + x.blocked, 0);
          return (
            <button type="button" key={p.id} className="dash-project" style={tint(p.color)} onClick={enter(p.id)}>
              <span className="dash-folder"><Icon name={p.icon} size={16} /></span>
              <span className="dash-main"><b className="ellipsis">{p.name}</b><span className="ellipsis">{store.shortPath(p.dir)}</span></span>
              <small>{own.length} session{own.length === 1 ? '' : 's'}{working ? ` · ${working} working` : ''}{blocked ? ` · ${blocked} blocked` : ''}</small>
            </button>
          );
        })}
      </div>

      <div className="dash-strip">
        <Metric label="Terminals" value={terminals.length} note={`${terminals.filter((r) => r.process).length} busy`} onClick={go('terminals')} />
        <Metric label="Agents" value={agents.length} note={`${agents.filter((a) => a.status === 'Working').length} working`} onClick={go('terminals')} />
        <Metric label="Dev servers" value={servers.length} note={servers.map((x) => `:${x.port}`).slice(0, 3).join(' ') || 'none'} onClick={go('resources')} />
        <Metric label="CPU" value={`${(total?.cpu ?? 0).toFixed(0)}%`} note="all terminals" onClick={go('resources')}><Spark values={metrics.samples.map((x) => x.total.cpu)} /></Metric>
        <Metric label="Memory" value={bytes(total?.mem ?? 0)} note="all terminals" onClick={go('resources')}><Spark values={metrics.samples.map((x) => x.total.mem)} /></Metric>
      </div>

      <div className="dash-cols">
        <div className="dash-col">
          <section>
            <Head title="Running agents" />
            {agents.length ? (
              <div className="dash-agents">
                {agents.map((a) => {
                  const w = store.ownerOf(a.surfaceId);
                  const project = projects.find((p) => p.id === w?.projectId);
                  return (
                    <button type="button" key={a.id} className={`live-card st-${liveState(a.status)}`} style={tint(project?.color)} onClick={() => store.selectSurface(a.surfaceId)}>
                      <span className="live-head">
                        <span className="live-icon"><Icon name={/claude/i.test(a.name) ? 'claude' : 'bot'} size={14} /></span>
                        <span className="live-who"><b className="ellipsis">{a.name}</b><small className="ellipsis">{project?.name ?? 'No project'}{w ? ` · ${store.workspaceTitle(w)}` : ''}</small></span>
                        <span className="state"><i />{a.status}</span>
                      </span>
                      <span className="live-activity">{a.activity ?? a.task ?? 'No activity reported yet'}</span>
                    </button>
                  );
                })}
              </div>
            ) : <p className="dash-empty">No agents are running.</p>}
          </section>

          <section>
            <Head title="Sessions"><button type="button" className="link-btn" onClick={go('terminals')}>Terminal table</button></Head>
            {sessions.length ? (
              <div className="dash-table" role="table">
                <div className="dash-tr th" role="row"><span>Session</span><span>Project</span><span>Branch</span><span>Terminals</span><span>Status</span></div>
                {sessions.map((x) => (
                  <button type="button" role="row" className="dash-tr" key={x.w.id} style={tint(x.p.color)} onClick={() => store.selectWorkspace(x.w.id)} title={x.last ? `Last activity ${clock(x.last)}` : undefined}>
                    <span className="ellipsis">{store.workspaceTitle(x.w)}</span>
                    <span className="ellipsis dim"><i className="project-dot" style={{ background: x.p.color }} /> {x.p.name}</span>
                    <span className="ellipsis dim">{x.branch || '—'}</span>
                    <span className="dim">{x.count}{x.agents ? ` · ${x.agents} agent${x.agents === 1 ? '' : 's'}` : ''}</span>
                    <span className="status"><span className={`dot ${x.blocked ? 'bad' : x.working ? 'busy' : x.busy ? 'ok' : ''}`} />{x.blocked ? 'Blocked' : x.working ? 'Working' : x.busy ? 'Running' : 'Idle'}</span>
                  </button>
                ))}
              </div>
            ) : <p className="dash-empty">No sessions yet.</p>}
          </section>
        </div>

        <aside className="dash-col">
          <section>
            <Head title="Workflow progress" />
            {runs.map(({ r, done, total: n, project }) => (
              <button type="button" key={r.id} className="dash-run" style={tint(project?.color)} onClick={() => { if (project) enter(project.id)(); workflowTab.value = 'saved'; show('builder'); }}>
                <span className="ellipsis">{r.name}</span><small>{done}/{n} · {r.status}</small>
                <span className="bar"><i style={{ width: `${n ? (done / n) * 100 : 0}%` }} /></span>
              </button>
            ))}
            {!runs.length && <p className="dash-empty">No workflow has run yet.</p>}
          </section>
          <section>
            <Head title="Recent activity"><button type="button" className="link-btn" onClick={go('activity')}>View all</button></Head>
            {data.activity.slice(0, 10).map((e, i) => (
              <button type="button" className="dash-row slim" key={`${e.time}-${i}`} style={tint(projectOfEvent(e)?.color)} onClick={go('activity')} title={clock(e.time)}>
                <Icon name={eventIcon(e.type)} size={13} /><span className="ellipsis">{e.title}</span><span className="spacer" /><small>{timeOfDay(e.time)}</small>
              </button>
            ))}
            {!data.activity.length && <p className="dash-empty">Nothing recorded yet.</p>}
          </section>
        </aside>
      </div>
    </View>
  );
}

export function Terminals() {
  useTick();
  return <View title="Terminals and agents"><TerminalTable /><h2>Agent hierarchy</h2><AgentList /></View>;
}

export function Network() {
  useStore();
  useTick(3000);
  const [picked, setPicked] = useState('');
  const [from, setFrom] = useState('');
  const events = data.activity.filter((e) => e.type === 'task.handoff' || e.type === 'subagent.started' || e.type === 'subagent.completed');
  const { names, edges } = useMemo(() => {
    const edges = new Map<string, { from: string; to: string; observed: number; manual: boolean; events: typeof events }>();
    const add = (a: string, b: string) => edges.get(`${a}→${b}`) ?? edges.set(`${a}→${b}`, { from: a, to: b, observed: 0, manual: false, events: [] }).get(`${a}→${b}`)!;
    for (const e of events) {
      const [a, b] = e.title.split(' → ');
      if (!b) continue;
      const edge = add(a, b);
      edge.observed++;
      edge.events.push(e);
    }
    for (const l of data.links) add(l.from, l.to).manual = true;
    const names = [...new Set([...[...agentsApi.agents.values()].map((a) => a.name), ...[...edges.values()].flatMap((e) => [e.from, e.to])])];
    return { names, edges: [...edges.values()] };
  }, [events.length, data.links.length, agentsApi.agents.size]);
  const pos = (name: string) => {
    const i = names.indexOf(name);
    const angle = (i / Math.max(1, names.length)) * Math.PI * 2 - Math.PI / 2;
    return { x: 400 + Math.cos(angle) * 300, y: 260 + Math.sin(angle) * 200 };
  };
  const statusOf = (name: string) => [...agentsApi.agents.values()].find((a) => a.name === name)?.status ?? '';
  // An agent waits on another when a running workflow task has an unfinished dependency.
  const waiting = data.runs.filter((r) => r.status === 'running' || r.status === 'paused').flatMap((r) => r.workflow.tasks.filter((t) => r.tasks[t.id].status === 'pending' && t.deps.length).map((t) => ({ task: t.title, on: t.deps.filter((d) => r.tasks[d].status !== 'succeeded').map((d) => r.workflow.tasks.find((x) => x.id === d)?.title) })));
  const chosen = edges.find((e) => `${e.from}→${e.to}` === picked);
  return (
    <View title="Communication network" actions={<Btn onClick={(e) => menu(e, names.map((n) => ({
      label: n, sub: names.filter((m) => m !== n).map((m) => ({ label: `→ ${m}`, run: () => { data.links.push({ id: uid(), from: n, to: m }); save('links'); } })),
    })))}>Add manual link <Icon name="down" size={12} /></Btn>}>
      <svg className="network" viewBox="0 0 800 520">
        {edges.map((e) => {
          const a = pos(e.from), b = pos(e.to);
          const recent = e.events[0] && Date.now() - e.events[0].time < 60_000;
          return <line key={`${e.from}→${e.to}`} x1={a.x} y1={a.y} x2={a.x + (b.x - a.x) * 0.9} y2={a.y + (b.y - a.y) * 0.9} className={`${e.observed ? 'observed' : 'manual'} ${recent ? 'recent' : ''} ${picked === `${e.from}→${e.to}` ? 'picked' : ''}`} onClick={() => setPicked(`${e.from}→${e.to}`)} />;
        })}
        {names.map((n) => (
          <g key={n} transform={`translate(${pos(n).x},${pos(n).y})`} onClick={() => setFrom(from === n ? '' : n)}>
            <circle r="24" className={statusOf(n).replace(' ', '-')} /><text y="40">{n}</text><text y="4">{statusOf(n).slice(0, 8)}</text>
          </g>
        ))}
      </svg>
      {!edges.length && <div className="empty">No communication observed yet. Handoffs come from workflow dependencies, subagents (Claude Code hooks) and “termix agent send”.</div>}
      <p className="hint">Solid lines were observed. Dashed lines were added by hand.</p>
      {waiting.length > 0 && <><h2>Waiting</h2>{waiting.map((w, i) => <div className="list-row" key={i}>{w.task} is waiting for {w.on.join(', ')}</div>)}</>}
      {chosen && <><h2>{chosen.from} → {chosen.to}</h2>
        {chosen.manual && <div className="list-row">Manually configured<span className="spacer" /><Btn onClick={() => data.links.filter((l) => l.from === chosen.from && l.to === chosen.to).forEach((l) => agentsApi.removeLink(l.id))}>Remove</Btn></div>}
        {chosen.events.map((e, i) => <div className="list-row" key={i}><span className="muted">{clock(e.time)}</span><span className="ellipsis">{e.detail}</span></div>)}
      </>}
    </View>
  );
}
