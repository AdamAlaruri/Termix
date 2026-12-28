// Dashboard, terminal table, resources, communication network and focus mode.
import { Icon } from '../ui/icons';
import { useEffect, useMemo, useState } from 'react';
import type { Agent } from '../../shared/types';
import * as agentsApi from '../agents';
import { data, Panel, save, updateInbox } from '../data';
import { uid } from '../layout';
import * as metrics from '../metrics';
import * as store from '../store';
import { emit, state, useStore } from '../store';
import { svc } from '../svc';
import { bytes, Btn, clock, confirm, duration, menu, report, View } from './common';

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
  useEffect(() => { const t = setInterval(() => set((n) => n + 1), ms); return () => clearInterval(t); }, [ms]);
}

function TerminalTable({ compact }: { compact?: boolean }) {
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
        <select value={group} onChange={(e) => setGroup(e.target.value as '')}><option value="">No grouping</option><option value="project">Group by project</option><option value="workspace">Group by workspace</option></select>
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

function Spark({ values }: { values: number[] }) {
  const max = Math.max(1, ...values);
  return <svg className="spark" viewBox="0 0 200 40" preserveAspectRatio="none"><polyline points={values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * 200},${38 - (v / max) * 36}`).join(' ')} /></svg>;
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

function devServers() {
  return Object.entries(state.meta).flatMap(([id, m]) => m.ports.map((port) => ({ id, port })));
}

const panels: Record<string, [string, () => React.ReactNode]> = {
  agents: ['Active agents', () => <AgentList />],
  terminals: ['Terminal sessions', () => <TerminalTable compact />],
  git: ['Git status', () => <>{Object.entries(state.git).filter(([, g]) => g.branch).map(([dir, g]) => <div className="list-row" key={dir}><span className="ellipsis">{store.shortPath(dir)}</span><span className="spacer" /><span>{g.branch}{g.dirty ? ' *' : ''}</span></div>)}</>],
  servers: ['Running development servers', () => <>{devServers().map((s) => <div className="list-row" key={`${s.id}:${s.port}`} onClick={() => { state.view = 'workspace'; store.splitPane('right', 'browser', { url: `http://localhost:${s.port}` }); }}>localhost:{s.port}<span className="spacer" /><span className="muted">{store.ownerOf(s.id) ? store.surfaceTitle(store.ownerOf(s.id)!.surfaces[s.id]) : ''}</span></div>)}{!devServers().length && <div className="empty">No listening ports.</div>}</>],
  cpu: ['CPU usage', () => <><div className="big">{(metrics.samples.at(-1)?.total.cpu ?? 0).toFixed(1)}%</div><Spark values={metrics.samples.map((s) => s.total.cpu)} /></>],
  memory: ['Memory usage', () => <><div className="big">{bytes(metrics.samples.at(-1)?.total.mem ?? 0)}</div><Spark values={metrics.samples.map((s) => s.total.mem)} /></>],
  project: ['Project information', () => <>{[...new Set(rows().map((r) => r.project))].map((p) => <div className="list-row" key={p}><span className="ellipsis">{store.shortPath(p)}</span><span className="spacer" /><span className="muted">{rows().filter((r) => r.project === p).length} terminals</span></div>)}</>],
  notifications: ['Notifications', () => <>{data.inbox.filter((i) => !i.dismissed).slice(0, 8).map((i) => <div className="list-row" key={i.id} onClick={() => i.surfaceId && store.selectSurface(i.surfaceId)}><span className={`tag ${i.category}`}>{i.category}</span><span className="ellipsis">{i.title}: {i.body}</span></div>)}</>],
  workflows: ['Workflow execution', () => <>{data.runs.slice(0, 6).map((r) => <div className="list-row" key={r.id} onClick={() => { state.view = 'canvas'; emit(false); }}><span className={`tag ${r.status}`}>{r.status}</span><span className="ellipsis">{r.name}</span><span className="spacer" /><span className="muted">{Object.values(r.tasks).filter((t) => t.status === 'succeeded').length}/{Object.keys(r.tasks).length}</span></div>)}{!data.runs.length && <div className="empty">No runs.</div>}</>],
  build: ['Build and test status', () => {
    const list = data.runs.flatMap((r) => r.workflow.tasks.filter((t) => /build|test/i.test(t.title)).map((t) => ({ r, t, state: r.tasks[t.id] }))).slice(0, 8);
    return <>{list.map((x) => <div className="list-row" key={`${x.r.id}${x.t.id}`}><span className={`tag ${x.state.status}`}>{x.state.status}</span><span>{x.t.title}</span><span className="spacer" /><span className="muted">{clock(x.r.started)}</span></div>)}{!list.length && <div className="empty">Shows workflow tasks whose name contains “build” or “test”.</div>}</>;
  }],
};

const defaults: Panel[] = ['agents', 'notifications', 'terminals', 'cpu', 'memory', 'servers', 'git', 'workflows'].map((kind) => ({ id: kind, kind, span: kind === 'terminals' || kind === 'agents' ? 2 : 1 }));

export function Dashboard() {
  useStore();
  useTick();
  const list = data.dashboard.length ? data.dashboard : defaults;
  const set = (next: Panel[]) => { data.dashboard = next; save('dashboard'); };
  return (
    <View title="Dashboard" actions={<>
      <Btn onClick={(e) => menu(e, Object.entries(panels).map(([kind, [label]]) => ({ label, run: () => set([...list, { id: uid(), kind, span: 1 }]) })))}>Add panel ▾</Btn>
      <Btn onClick={() => set([])}>Reset</Btn>
    </>}>
      <div className="dashboard">
        {list.filter((p) => panels[p.kind]).map((p, i) => (
          <section
            key={p.id} className="card" style={{ gridColumn: `span ${p.span}` }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const from = list.findIndex((x) => x.id === e.dataTransfer.getData('text/panel'));
              if (from < 0) return;
              const next = [...list];
              next.splice(i, 0, ...next.splice(from, 1));
              set(next);
            }}
          >
            <header draggable onDragStart={(e) => e.dataTransfer.setData('text/panel', p.id)}>
              <b>{panels[p.kind][0]}</b><span className="spacer" />
              <Btn title="Change width" onClick={() => set(list.map((x) => (x.id === p.id ? { ...x, span: (x.span % 3) + 1 } : x)))}><Icon name="arrow-both" size={14} /></Btn>
              <Btn title="Remove" onClick={() => set(list.filter((x) => x.id !== p.id))}><Icon name="close" size={14} /></Btn>
            </header>
            <div className="panel-body">{panels[p.kind][1]()}</div>
          </section>
        ))}
      </div>
    </View>
  );
}

export function Terminals() {
  useTick();
  return <View title="Terminals and agents"><TerminalTable /><h2>Agent hierarchy</h2><AgentList /></View>;
}

export function Resources() {
  useStore();
  useTick();
  const [app, setApp] = useState<{ type: string; pid: number; cpu: number; mem: number }[]>([]);
  useEffect(() => {
    const load = () => svc<typeof app>('appStats').then(setApp);
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, []);
  const owned = Object.values(state.meta).flatMap((m) => m.procs.map((p) => p.pid));
  const latest = metrics.samples.at(-1);
  return (
    <View title="Resources">
      <div className="dashboard">
        <section className="card"><header><b>Terminal processes: CPU</b></header><div className="big">{(latest?.total.cpu ?? 0).toFixed(1)}%</div><Spark values={metrics.samples.map((s) => s.total.cpu)} /></section>
        <section className="card"><header><b>Terminal processes: memory</b></header><div className="big">{bytes(latest?.total.mem ?? 0)}</div><Spark values={metrics.samples.map((s) => s.total.mem)} /></section>
        <section className="card"><header><b>Termix itself</b></header><div className="big">{bytes(app.reduce((n, p) => n + p.mem, 0))}</div><span className="muted">{app.length} processes, {app.reduce((n, p) => n + p.cpu, 0).toFixed(1)}% CPU (session host not included)</span></section>
      </div>
      <h2>By project</h2>
      {Object.entries(latest?.projects ?? {}).sort((a, b) => b[1].mem - a[1].mem).map(([p, v]) => (
        <div className="list-row" key={p}><span className="ellipsis">{store.shortPath(p)}</span><span className="spacer" /><span>{v.cpu.toFixed(1)}%</span><span>{bytes(v.mem)}</span><Spark values={metrics.samples.map((s) => s.projects[p]?.mem ?? 0)} /></div>
      ))}
      <h2>Processes</h2>
      <table className="table">
        <thead><tr><th>PID</th><th>Parent</th><th>Name</th><th>Command</th><th>Terminal</th><th>CPU</th><th>Memory</th><th /></tr></thead>
        <tbody>
          {Object.entries(state.meta).flatMap(([id, m]) => m.procs.map((p) => ({ ...p, id }))).sort((a, b) => b.cpu - a.cpu || b.mem - a.mem).map((p) => (
            <tr key={p.pid}>
              <td>{p.pid}</td><td>{p.ppid}</td><td>{p.name}</td><td className="clip" title={p.cmd}>{p.cmd}</td>
              <td onClick={() => store.selectSurface(p.id)}>{store.ownerOf(p.id) ? store.surfaceTitle(store.ownerOf(p.id)!.surfaces[p.id]) : ''}</td>
              <td>{p.cpu.toFixed(1)}%</td><td>{bytes(p.mem)}</td>
              <td><Btn danger onClick={() => confirm('End process?', `${p.name} (PID ${p.pid}) and its child processes will be ended. Unsaved work in it is lost.`, () => svc('killProcess', p.pid, owned).catch(report))}>End</Btn></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Measured from Windows process counters every few seconds. CPU is a share of all cores. Memory is working set, which counts shared pages in each process.</p>
    </View>
  );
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

const focusRank = (order: string[], kind: string) => { const i = order.indexOf(kind); return i < 0 ? order.length : i; };

export function Focus() {
  useStore();
  useTick();
  const [index, setIndex] = useState(0);
  const items = [
    ...data.inbox.filter((i) => !i.dismissed && !i.read && ['approval', 'question', 'error', 'completed'].includes(i.category)).map((i) => ({ kind: i.category as string, title: i.title, body: i.body, surfaceId: i.surfaceId, item: i as typeof i | undefined })),
    ...[...agentsApi.agents.values()].filter((a) => a.status === 'Working' || a.status === 'Blocked' || a.status === 'Failed').map((a) => ({ kind: a.status === 'Working' ? 'working' : a.status === 'Blocked' ? 'blocked' : 'error', title: a.name, body: a.task ?? a.error ?? '', surfaceId: a.surfaceId as string | undefined, item: undefined })),
  ].sort((a, b) => focusRank(data.focusOrder, a.kind) - focusRank(data.focusOrder, b.kind));
  const at = Math.min(index, Math.max(0, items.length - 1));
  const item = items[at];
  const move = (i: number, by: number) => {
    const next = [...data.focusOrder];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    data.focusOrder = next;
    save('focusOrder');
  };
  return (
    <View title="Focus" actions={<>
      <Btn disabled={at === 0} onClick={() => setIndex(at - 1)}>Previous</Btn>
      <span className="muted">{items.length ? `${at + 1} of ${items.length}` : ''}</span>
      <Btn disabled={at >= items.length - 1} onClick={() => setIndex(at + 1)}>Next</Btn>
    </>}>
      {item ? (
        <div className="focus-card card">
          <span className={`tag ${item.kind}`}>{item.kind}</span>
          <h2>{item.title}</h2>
          <pre className="output">{item.body}</pre>
          <div className="toolbar">
            {item.item?.requestId && !item.item.answer && <><Btn primary onClick={() => agentsApi.answer(item.item!, 'allow')}>Approve</Btn><Btn danger onClick={() => agentsApi.answer(item.item!, 'deny')}>Reject</Btn></>}
            {item.surfaceId && store.ownerOf(item.surfaceId) && <Btn onClick={() => store.selectSurface(item.surfaceId!)}>Open terminal</Btn>}
            {item.item && <Btn onClick={() => updateInbox(item.item!, { read: true })}>Done</Btn>}
          </div>
        </div>
      ) : <div className="empty">Nothing needs you right now.</div>}
      <h2>Priority order</h2>
      {data.focusOrder.map((k, i) => <div className="list-row" key={k}>{i + 1}. {k}<span className="spacer" /><Btn disabled={!i} onClick={() => move(i, -1)}>↑</Btn><Btn disabled={i === data.focusOrder.length - 1} onClick={() => move(i, 1)}>↓</Btn></div>)}
    </View>
  );
}
