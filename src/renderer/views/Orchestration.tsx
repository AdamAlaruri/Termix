// Agentic Workflows: the live map of who is doing what. Claude plans and maintains it (`termix flow`); the
// user reads it and makes small corrections. Saved, hand-drawn workflows stay under their own tab.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { agents as live } from '../agents';
import { data as saved } from '../data';
import { dock } from '../team';
import { workflowTab } from '../plans';
import * as store from '../store';
import { useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import { Builder } from './Builder';
import { Btn, confirm, View } from './common';
import { Select, Tabs } from './controls';

interface Node { id: string; name: string; role: 'orchestrator' | 'terminal' | 'subagent'; task: string; surface: string; parent: string; deps: string[]; status: string; note: string; call: string; updated: number }
interface Flow { goal: string; agents: Node[]; updated: number }
interface Message { id: string; sender: string; target: string; type: string; text: string; time: number }
interface Line { key: string; d: string; kind: 'delegates' | 'depends' | 'talks'; live?: boolean }

const STATUS: [string, string][] = [['planned', 'Planned'], ['working', 'Working'], ['blocked', 'Blocked'], ['done', 'Done'], ['failed', 'Failed']];
const ROLE = { orchestrator: 'Orchestrator', terminal: 'Terminal agent', subagent: 'Subagent' };

const terminalName = (surface: string) => {
  const w = store.ownerOf(surface);
  return w ? `${store.workspaceTitle(w)} · ${store.surfaceTitle(w.surfaces[surface])}` : surface ? 'Closed terminal' : 'No terminal yet';
};

/** What the map says about an agent, sharpened by what its terminal is doing right now. */
function now(n: Node) {
  const a = live.get(n.role === 'subagent' ? `${n.surface}:${n.call}` : n.surface);
  if (n.surface && !store.ownerOf(n.surface)) return { status: n.status === 'working' ? 'blocked' : n.status, activity: 'Its terminal is closed' };
  if (a?.status === 'Needs Attention') return { status: 'blocked', activity: a.activity ?? '' };
  if (n.role !== 'subagent' && a) return { status: a.status === 'Working' ? 'working' : a.status === 'Failed' ? 'failed' : n.status === 'working' ? 'idle' : n.status, activity: a.activity ?? '' };
  return { status: n.status, activity: '' };
}

/** How many steps of other work come before an agent. */
function depth(n: Node, all: Map<string, Node>, seen = new Set<string>()): number {
  if (seen.has(n.id)) return 0;
  seen.add(n.id);
  const before = n.deps.map((d) => all.get(d)).filter((d): d is Node => !!d);
  const out = before.length ? 1 + Math.max(...before.map((d) => depth(d, all, seen))) : 0;
  seen.delete(n.id);
  return out;
}

/** The terminals of the selected project's latest run, or the selected session, with the way back to the map. */
function openTerminals() {
  dock.on = true;
  const project = store.activeProject();
  const session = saved.diagrams.filter((d) => d.projectId === project.id && d.team).map((d) => d.team!.session).filter((id) => store.state.workspaces.some((w) => w.id === id)).at(-1);
  if (session && !store.state.workspaces.some((w) => w.id === store.state.activeWorkspace && w.id === session)) return store.selectWorkspace(session, 'workspace');
  store.state.view = 'workspace';
  store.emit();
}

function WorkflowTabs({ value, changed }: { value: 'live' | 'terminals' | 'saved'; changed?: () => void }) {
  return <Tabs label="Workflow workspace" value={value} options={[['live', 'Map'], ['terminals', 'Terminals'], ['saved', 'Workflows']]} change={(v) => {
    if (v === 'terminals') return openTerminals();
    workflowTab.value = v;
    dock.on = false;
    store.state.view = 'builder';
    changed?.();
    store.emit();
  }} />;
}

/** Sits above the terminals when they were opened from Agentic Workflows. */
export function WorkflowDock() {
  return <div className="workflow-dock"><WorkflowTabs value="terminals" /></div>;
}

export function Orchestration() {
  useStore();
  const [, set] = useState(0);
  const project = store.activeProject();
  const [flow, setFlow] = useState<{ project: string; flow: Flow; messages: Message[] }>();
  const [picked, setPicked] = useState('');
  const load = () => Promise.all([svc<Flow>('flow', project.id), svc<Message[]>('messages', project.id)])
    .then(([f, messages]) => setFlow({ project: project.id, flow: { goal: f.goal ?? '', agents: f.agents ?? [], updated: f.updated ?? 0 }, messages }))
    .catch(() => undefined);
  useEffect(() => {
    void load();
    const timer = setInterval(load, 1500);
    return () => clearInterval(timer);
  }, [project.id]);

  const tabs = <WorkflowTabs value={workflowTab.value} changed={() => set((n) => n + 1)} />;
  if (workflowTab.value === 'saved') return <div className="orch-saved"><div className="orch-bar">{tabs}</div><Builder /></div>;

  const data = flow?.project === project.id ? flow : undefined;
  const nodes = data?.flow.agents ?? [];
  const all = new Map(nodes.map((n) => [n.id, n]));
  // A subagent sits inside the card of the terminal it runs in; everything else is a card of its own.
  const hostOf = (n: Node) => n.role !== 'subagent' ? n : nodes.find((o) => o.role !== 'subagent' && (o.id === n.parent || (!!n.surface && o.surface === n.surface)));
  const cards = nodes.filter((n) => n.role !== 'subagent' || !hostOf(n));
  const lead = cards.filter((n) => n.role === 'orchestrator');
  const rest = cards.filter((n) => n.role !== 'orchestrator');
  const rows = [lead, ...[...new Set(rest.map((n) => depth(n, all)))].sort((a, b) => a - b).map((d) => rest.filter((n) => depth(n, all) === d))].filter((r) => r.length);
  const sel = all.get(picked);

  return (
    <View title="Agentic Workflows" actions={tabs} flush>
      <div className="orch">
        <div className="orch-main">
          <header className="orch-goal">
            <span>{data?.flow.goal || project.name}</span>
            <em>{nodes.length ? `${nodes.filter((n) => now(n).status === 'working').length} working · ${nodes.filter((n) => n.status === 'done').length}/${nodes.length} done` : 'No agents yet'}</em>
          </header>
          {nodes.length
            ? <Graph rows={rows} nodes={nodes} hostOf={hostOf} messages={data!.messages} picked={picked} pick={setPicked} />
            : <div className="orch-empty"><Icon name="type-hierarchy" /><h2>Give Claude a task</h2><p>Run Claude Code in one of this project’s terminals. It plans the agents and they appear here as they work.</p>
              <Btn onClick={() => openTerminals()}>Open terminals</Btn></div>}
        </div>
        {sel && <Panel key={sel.id} node={sel} all={all} project={project.id} messages={data!.messages} close={() => setPicked('')} reload={load} />}
      </div>
    </View>
  );
}

function Graph({ rows, nodes, hostOf, messages, picked, pick }: { rows: Node[][]; nodes: Node[]; hostOf: (n: Node) => Node | undefined; messages: Message[]; picked: string; pick: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [lines, setLines] = useState<Line[]>([]);
  // Lines are measured from where the cards ended up, so the layout stays plain CSS.
  useLayoutEffect(() => {
    const draw = () => {
      const el = box.current!;
      const origin = el.getBoundingClientRect();
      const rect = (id: string) => el.querySelector(`[data-card="${CSS.escape(id)}"]`)?.getBoundingClientRect();
      const out = new Map<string, Line>();
      const link = (from: Node | undefined, to: Node | undefined, kind: Line['kind'], active = false) => {
        if (!from || !to || from.id === to.id) return;
        const a = rect(from.id), b = rect(to.id);
        if (!a || !b) return;
        // Dependencies sit beside delegations, so one does not hide the other.
        const aside = kind === 'depends' ? 22 : kind === 'talks' ? -22 : 0;
        const x1 = a.x + a.width / 2 - origin.x + aside, x2 = b.x + b.width / 2 - origin.x + aside;
        const down = b.y >= a.bottom, level = !down && a.y < b.bottom;
        const y1 = (down || level ? a.bottom : a.y) - origin.y, y2 = (down ? b.y : b.bottom) - origin.y;
        const bend = level ? 36 : (y2 - y1) / 2;
        const key = `${kind}:${from.id}:${to.id}`;
        out.set(key, { key, kind, live: active || out.get(key)?.live, d: `M${x1} ${y1} C${x1} ${y1 + bend} ${x2} ${level ? y2 + bend : y2 - bend} ${x2} ${y2}` });
      };
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const host = (id: string) => { const n = byId.get(id); return n && hostOf(n); };
      for (const n of nodes) {
        if (n.parent) link(host(n.parent), hostOf(n), 'delegates');
        for (const d of n.deps) link(host(d), hostOf(n), 'depends');
      }
      const owner = (surface: string) => nodes.find((n) => n.role !== 'subagent' && n.surface === surface);
      for (const m of messages.slice(0, 20)) link(owner(m.sender), owner(m.target), 'talks', Date.now() - m.time < 15_000);
      setLines((old) => JSON.stringify(old) === JSON.stringify([...out.values()]) ? old : [...out.values()]);
    };
    draw();
    const watch = new ResizeObserver(draw);
    watch.observe(box.current!);
    return () => watch.disconnect();
  });

  const card = (n: Node) => {
    const state = now(n);
    const inside = nodes.filter((o) => o.role === 'subagent' && o.id !== n.id && hostOf(o)?.id === n.id);
    return (
      <article key={n.id} data-card={n.id} className={`orch-card st-${state.status} role-${n.role} ${picked === n.id ? 'on' : ''}`}>
        <button type="button" className="orch-head" onClick={() => pick(n.id)}>
          <span className="orch-role"><i className="orch-dot" />{ROLE[n.role]}<em>{state.status}</em></span>
          <strong>{n.name}</strong>
          {n.task && <span className="orch-task">{n.task}</span>}
          {(state.activity || n.note) && <span className="orch-activity">{state.activity || n.note}</span>}
          {n.role !== 'subagent' && <span className="orch-term"><Icon name="terminal" />{terminalName(n.surface)}</span>}
        </button>
        {inside.length > 0 && <div className="orch-subs">{inside.map((s) => (
          <button type="button" key={s.id} className={`orch-sub st-${now(s).status} ${picked === s.id ? 'on' : ''}`} onClick={() => pick(s.id)}>
            <i className="orch-dot" /><b>{s.name}</b><span>{s.note || s.task}</span>
          </button>
        ))}</div>}
      </article>
    );
  };

  return (
    <div className="orch-scroll">
      <div className="orch-graph" ref={box}>
        <svg className="orch-lines" aria-hidden="true">{lines.map((l) => <path key={l.key} className={l.live ? `${l.kind} live` : l.kind} d={l.d} />)}</svg>
        {rows.map((r, i) => <div key={i} className="orch-row">{r.map(card)}</div>)}
      </div>
      <div className="orch-legend"><span><i className="delegates" />delegates</span><span><i className="depends" />must finish first</span><span><i className="talks" />messages</span></div>
    </div>
  );
}

function Panel({ node, all, project, messages, close, reload }: { node: Node; all: Map<string, Node>; project: string; messages: Message[]; close: () => void; reload: () => void }) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const surfaces = store.sessionsOf(project).flatMap((w) => Object.values(w.surfaces).filter((s) => s.kind === 'terminal').map((s) => [s.id, terminalName(s.id)] as [string, string]));
  const open = !!store.ownerOf(node.surface);
  const attempt = (p: Promise<unknown>) => p.then(() => { setError(''); reload(); }, (e: Error) => setError(e.message));
  // Claude hears about the user's corrections through its own inbox.
  const tell = (message: string) => open ? svc('messageSend', project, node.surface, 'info', message) : Promise.resolve();
  const adjust = (words: string[], message?: string) => attempt(svc('flowAdjust', project, words).then(() => message ? tell(message) : undefined));
  const related = messages.filter((m) => !!node.surface && node.role !== 'subagent' && (m.sender === node.surface || m.target === node.surface)).slice(0, 8);
  const names = (ids: string[]) => ids.map((id) => all.get(id)?.name ?? id).join(', ');
  const state = now(node);
  return (
    <aside className="orch-side">
      <header><div><span className="orch-role">{ROLE[node.role]}</span><h2>{node.name}</h2></div><button type="button" className="icon-btn" aria-label="Close" onClick={close}><Icon name="close" /></button></header>
      {state.activity && <p className="orch-activity">{state.activity}</p>}
      {node.task && <><h3>Responsibility</h3><p>{node.task}</p></>}
      {node.note && <><h3>Last report</h3><p>{node.note}</p></>}
      {node.parent && <><h3>Delegated by</h3><p>{names([node.parent])}</p></>}
      {node.deps.length > 0 && <><h3>Waits for</h3><p>{names(node.deps)}</p></>}
      <h3>Status</h3>
      <Select label="Status" value={node.status} options={STATUS} change={(v) => void adjust(['set', node.id, v], `The user marked your agent map entry "${node.name}" (${node.id}) as ${v}.`)} />
      <h3>Terminal</h3>
      {node.role === 'subagent' ? <p>{terminalName(node.surface)}</p>
        : <Select label="Terminal" value={node.surface} options={[...(open ? [] : [[node.surface, terminalName(node.surface)] as [string, string]]), ...surfaces]}
          change={(v) => v && void adjust(['claim', node.id, v])} placeholder="Choose a terminal" />}
      {open && <Btn onClick={() => store.selectSurface(node.surface)}>Open terminal</Btn>}
      {open && <>
        <h3>Instruction</h3>
        <textarea className="field" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Tell this agent what to change" />
        <Btn disabled={!text.trim()} onClick={() => void attempt(svc('messageSend', project, node.surface, 'request', `For "${node.name}" (${node.id}): ${text.trim()}`).then(() => setText('')))}>Send</Btn>
      </>}
      {related.length > 0 && <><h3>Messages</h3>{related.map((m) => <p key={m.id} className="orch-msg"><b>{m.sender === node.surface ? 'To' : 'From'} {m.sender === node.surface ? (m.target === 'all' ? 'everyone' : terminalName(m.target)) : terminalName(m.sender)}</b> {m.text}</p>)}</>}
      {error && <p className="error">{error}</p>}
      <Btn danger onClick={() => confirm(`Remove ${node.name} from the map?`, 'Its terminal keeps running.', () => { void adjust(['remove', node.id], `The user removed "${node.name}" (${node.id}) from the agent map. Do not continue that work.`); close(); })}>Remove from map</Btn>
    </aside>
  );
}
