// Project Workflow: the one read-only map of a project. Code and its documentation, sessions, terminals,
// agents are drawn from live data. Claude and the agents change it; nothing here edits it.
import { useCallback, useEffect, useRef, useState } from 'react';
import * as agentsApi from '../agents';
import { data } from '../data';
import * as store from '../store';
import { emit, MenuItem, state, useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import { BOX, build, Kind, MessageIn, Placed, place, related, WEdge } from '../workflowModel';
import { Btn, clock, menu, View } from './common';
import { Tabs } from './controls';
import type { MapEdge, MapNode } from './MapPanel';
import { fitTo, Surface, useCamera } from './Surface';

interface Code { nodes: MapNode[]; edges: MapEdge[]; busy: boolean; aiAt?: number; aiError?: string; history?: { time: number; by: string; summary: string }[] }
interface Memory { id: string; scope: string; owner: string; kind: string; text: string; author: string; time: number }
type Side = 'details' | 'agents' | 'activity';

const icons: Record<Kind, string> = { project: 'folder', session: 'layers', terminal: 'terminal', agent: 'bot', symbol: 'code', group: 'group-by-ref-type', code: 'code' };
/** Folded branches per project. The codebase starts folded: the work is what changes. */
const folds = new Map<string, Set<string>>();
const fitted = new Set<string>();

export function Workflow() {
  useStore();
  const [, set] = useState(0);
  const redraw = useCallback(() => set((n) => n + 1), []);
  const project = store.activeProject();
  const [picked, setPicked] = useState('');
  const [side, setSide] = useState<Side>('agents');
  const [code, setCode] = useState<Code | null>(null);
  const [memory, setMemory] = useState<Memory[]>([]);
  const [messages, setMessages] = useState<MessageIn[]>([]);
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const current = useRef(project.id);
  current.current = project.id;
  const [camera, setCamera] = useCamera(`workflow:${project.id}`);
  const folded = folds.get(project.id) ?? folds.set(project.id, new Set(['g:code'])).get(project.id)!;

  // ---- messages and memory arrive every few seconds; the code map less often ----
  const shared = useCallback(async () => {
    const id = current.current;
    if (document.hidden) return;
    try {
      const [m, t] = await Promise.all([svc<Memory[]>('memoryList', id, ''), svc<MessageIn[]>('messages', id)]);
      if (current.current === id) { setMemory(m); setMessages(t); }
    } catch (e) { setError((e as Error).message); }
  }, []);
  const scan = useCallback(async () => {
    const id = current.current;
    if (document.hidden) return;
    try {
      const next = await svc<Code>('mapGet', id, false);
      if (current.current === id) { setCode(next); setError(''); }
    } catch (e) { if (current.current === id) setError((e as Error).message); }
  }, []);
  useEffect(() => {
    setCode(null); setMemory([]); setMessages([]); setPicked(''); setError('');
    shared(); scan();
    const fast = setInterval(() => { shared(); redraw(); }, 2500);
    const slow = setInterval(scan, 8_000);
    return () => { clearInterval(fast); clearInterval(slow); };
  }, [project.id, shared, scan, redraw]);

  // ---- the graph ----
  const sessions = store.sessionsOf(project.id);
  const agents = [...agentsApi.agents.values()];
  const graph = build({
    project,
    sessions: sessions.map((w) => ({
      id: w.id, name: store.workspaceTitle(w),
      terminals: Object.values(w.surfaces).filter((s) => s.kind === 'terminal').map((s) => {
        const a = agentsApi.statusOf(s.id);
        const remembered = memory.find((m) => m.scope === 'terminal' && m.owner === s.id && m.kind === 'task')?.text;
        return {
          id: s.id, name: store.surfaceTitle(s), cwd: s.cwd ?? w.cwd ?? '', busy: !!state.meta[s.id]?.busy,
          agent: a && { id: a.id, name: a.name, status: a.status, task: a.activity ?? a.task ?? remembered, subs: agents.filter((x) => x.parentId === s.id).map((x) => ({ id: x.id, name: x.name, status: x.status, task: x.task })) },
        };
      }),
    })),
    messages,
    code: code?.nodes ?? [],
    now: Date.now(),
  });
  const board = place(graph.nodes, folded);
  const at = new Map(board.nodes.map((n) => [n.id, n]));
  // An edge to something folded away lands on the closest part still shown.
  const parents = new Map(graph.nodes.map((n) => [n.id, n.parent]));
  const shown = (id: string): Placed | undefined => { let i: string | undefined = id; while (i && !at.has(i)) i = parents.get(i); return i ? at.get(i) : undefined; };
  const near = picked && at.has(picked) ? related(graph.nodes, graph.edges, picked) : null;
  const edges = graph.edges
    .filter((e) => e.kind !== 'works' || (near && near.has(e.from) && near.has(e.to)))
    .map((e) => ({ e, a: shown(e.from), b: shown(e.to) }))
    .filter((x): x is { e: WEdge; a: Placed; b: Placed } => !!x.a && !!x.b && x.a !== x.b);
  // ---- view ----
  const fit = () => { const next = fitTo(ref.current, board.width, board.height); if (next) setCamera(next); };
  useEffect(() => {
    if (code && !fitted.has(project.id)) { fitted.add(project.id); requestAnimationFrame(fit); }
  });
  const fold = (id: string) => { if (!folded.delete(id)) folded.add(id); redraw(); };
  const pick = (id: string) => {
    // Unfold whatever hides it.
    for (let i = parents.get(id); i; i = parents.get(i)) folded.delete(i);
    setPicked(id); setSide('details');
  };
  const open = (n: Placed) => {
    if (n.kind === 'terminal' || n.kind === 'agent') return store.selectSurface(n.ref!);
    if (n.kind === 'session') return store.selectWorkspace(n.ref!);
    if (n.children) fold(n.id);
  };
  const nodeMenu = (n: Placed): MenuItem[] => [
    ...(n.kind === 'terminal' || n.kind === 'agent' ? [{ label: 'Go to Terminal', run: () => store.selectSurface(n.ref!) }] : []),
    ...(n.kind === 'session' ? [{ label: 'Open Session', run: () => store.selectWorkspace(n.ref!) }] : []),
    ...(n.children ? [{ label: folded.has(n.id) ? 'Expand' : 'Collapse', run: () => fold(n.id) }] : []),
    { label: 'Show Details', run: () => pick(n.id) },
  ];
  const path = (a: Placed, b: Placed) => {
    const y1 = a.y + BOX.h / 2, y2 = b.y + BOX.h / 2;
    // Same column: go round on the right rather than through the cards.
    if (a.x === b.x) return `M ${a.x + BOX.w} ${y1} C ${a.x + BOX.w + 44} ${y1} ${b.x + BOX.w + 44} ${y2} ${b.x + BOX.w} ${y2}`;
    const forward = b.x > a.x, x1 = forward ? a.x + BOX.w : a.x, x2 = forward ? b.x : b.x + BOX.w, bend = (x2 - x1) / 2;
    return `M ${x1} ${y1} C ${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
  };

  return (
    <View flush title="Project Workflow" actions={<>
      <span className="doc-status" title="The map updates itself from the project and its agents"><Icon name="claude" size={12} />
        {code?.busy ? 'Claude is documenting…' : code?.aiAt ? `Documented ${clock(code.aiAt)}` : 'Updates automatically'}</span>
      <Btn onClick={fit} title="Fit everything on screen"><Icon name="zoom" size={14} />Fit</Btn>
    </>}>
      {(error || code?.aiError) && <div className="map-error" role="alert">{error || code?.aiError}</div>}
      <div className="wf-wrap">
        <Surface camera={camera} setCamera={setCamera} hostRef={ref} focusing={!!near && near.size > 1} onBlank={() => setPicked('')} onKey={(k) => { if (k === 'Escape') setPicked(''); }}>
          <svg className="wf-edges" width={board.width + 80} height={board.height + 40}>
            <defs><marker id="wf-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="context-stroke" /></marker></defs>
            {board.nodes.filter((n) => n.parent && at.has(n.parent)).map((n) => (
              <path key={`tree:${n.id}`} className={`wf-tree ${n.status === 'active' ? 'live' : ''} ${near?.has(n.id) && near.has(n.parent!) ? 'lit' : ''}`} style={{ d: `path("${path(at.get(n.parent!)!, n)}")` }} />
            ))}
            {edges.map(({ e, a, b }) => (
              <path key={e.id} className={`wf-edge ${e.kind} ${e.live ? 'live' : ''} ${near?.has(e.from) && near.has(e.to) ? 'lit' : ''}`} style={{ d: `path("${path(a, b)}")` }} markerEnd="url(#wf-arrow)"><title>{`${a.label} → ${b.label}: ${e.label}`}</title></path>
            ))}
          </svg>
          {board.nodes.map((n) => (
            <div key={n.id} className={`wf-node k-${n.kind} s-${n.status} ${picked === n.id ? 'on' : ''} ${near?.has(n.id) ? 'near' : ''}`}
              style={{ left: n.x, top: n.y, width: BOX.w, height: BOX.h }} title={`${n.label}\n${n.detail}`}>
              <button type="button" className="wf-body" onClick={() => pick(n.id)} onDoubleClick={() => open(n)} onContextMenu={(e) => menu(e, nodeMenu(n))}>
                <span className="wf-icon"><Icon name={n.kind === 'agent' && /claude/i.test(n.label) ? 'claude' : icons[n.kind]} size={14} /></span>
                <span className="wf-text"><b className="ellipsis">{n.label}</b><small className="ellipsis">{n.detail}</small></span>
              </button>
              {n.children > 0 && n.kind !== 'project' && (
                <button type="button" className="wf-fold" aria-expanded={!folded.has(n.id)} aria-label={`${folded.has(n.id) ? 'Expand' : 'Collapse'} ${n.label}`} onClick={() => fold(n.id)}>
                  {folded.has(n.id) ? n.children : <Icon name="chevron-down" size={11} />}
                </button>
              )}
            </div>
          ))}
        </Surface>

        <aside className="wf-side">
          <Tabs label="Panel" value={side} change={setSide} options={[['agents', 'Agents', agents.length], ['details', 'Details'], ['activity', 'Activity']]} />
          {side === 'agents' && <Agents />}
          {side === 'activity' && <Activity project={project.id} messages={messages} history={code?.history ?? []} />}
          {side === 'details' && <Details node={picked ? at.get(picked) : undefined} code={code} memory={memory} messages={messages} pick={pick} open={open} />}
        </aside>
      </div>
    </View>
  );
}

const who = (id: string) => {
  if (id === 'you') return 'You';
  if (id === 'all') return 'Everyone';
  if (id.startsWith('session:')) { const w = state.workspaces.find((x) => x.id === id.slice(8)); return w ? store.workspaceTitle(w) : 'a closed session'; }
  const w = store.ownerOf(id);
  return w ? store.surfaceTitle(w.surfaces[id]) : 'closed terminal';
};

/** Every agent at work in this project, and what it is doing now. */
function Agents() {
  const here = new Set(store.sessionsOf(store.activeProject().id).flatMap((w) => Object.keys(w.surfaces)));
  const live = [...agentsApi.agents.values()].filter((a) => here.has(a.surfaceId));
  return (
    <div className="wf-pane">
      {live.map((a) => (
        <button type="button" key={a.id} className="live-card" onClick={() => store.selectSurface(a.surfaceId)}>
          <span className="live-head">
            <span className="live-icon"><Icon name={/claude/i.test(a.name) ? 'claude' : 'bot'} size={14} /></span>
            <span className="live-who"><b className="ellipsis">{a.name}</b><small className="ellipsis">{a.parentId ? 'Subagent' : who(a.surfaceId)}</small></span>
            <span className="state">{a.status}</span>
          </span>
          <span className="live-activity">{a.activity ?? a.task ?? 'No activity reported yet'}</span>
        </button>
      ))}
      {!live.length && <p className="map-detail">No agents are working in this project. They appear here as soon as one starts in a terminal or a workflow starts one.</p>}
    </div>
  );
}

function Activity({ project, messages, history }: { project: string; messages: MessageIn[]; history: { time: number; by: string; summary: string }[] }) {
  const rows = [
    ...data.activity.filter((e) => store.sessionsOf(project).some((w) => w.id === e.workspaceId)).slice(0, 60).map((e) => ({ time: e.time, head: e.agent ?? e.type, text: e.title })),
    ...messages.slice(0, 30).map((m) => ({ time: m.time, head: `${who(m.sender)} → ${who(m.target)}`, text: m.text })),
    ...history.slice(-20).map((h) => ({ time: h.time, head: h.by === 'claude' ? 'Claude' : h.by, text: h.summary })),
  ].sort((a, b) => b.time - a.time).slice(0, 60);
  return (
    <div className="wf-pane">
      {rows.map((r, i) => <div className="map-change" key={`${r.time}-${i}`}><span>{r.head} · {clock(r.time)}</span><p>{r.text}</p></div>)}
      {!rows.length && <p className="map-detail">Nothing has happened in this project yet.</p>}
    </div>
  );
}

/** What is known about the part that was clicked. Read only. */
function Details({ node, code, memory, messages, pick, open }: {
  node?: Placed; code: Code | null; memory: Memory[]; messages: MessageIn[]; pick: (id: string) => void; open: (n: Placed) => void;
}) {
  if (!node) return <div className="wf-pane"><p className="map-detail">Click anything on the map to see what it is doing and what it is connected to.</p></div>;
  const part = node.kind === 'code' ? code?.nodes.find((c) => c.id === node.ref) : undefined;
  const terminal = node.kind === 'terminal' || node.kind === 'agent';
  const own = memory.filter((m) => m.owner === node.ref && (terminal ? m.scope === 'terminal' : m.scope === 'session'));
  const traffic = messages.filter((m) => (terminal ? m.sender === node.ref || m.target === node.ref : m.target === `session:${node.ref}`)).slice(0, 8);
  const linked = part ? (code?.edges ?? []).filter((e) => e.from === part.id || e.to === part.id).map((e) => ({ e, other: code!.nodes.find((n) => n.id === (e.from === part.id ? e.to : e.from)) })) : [];
  return (
    <div className="wf-pane">
      <h2>{node.label}</h2>
      <p className="map-detail">{node.kind} · {node.detail}</p>
      {(terminal || node.kind === 'session') && <Btn onClick={() => open(node)}>{terminal ? 'Go to terminal' : 'Open session'}</Btn>}
      {(node.id === 'g:code' || node.kind === 'project') && <Btn onClick={() => { state.view = 'codebase'; emit(); }}>Open Codebase documentation</Btn>}
      {part && <>
        {part.detail && <p>{part.detail}</p>}
        {!!part.notes?.length && <><h3>Notes</h3>{part.notes.map((n) => <div className="map-note" key={n.id}><span><b>{n.kind}</b></span><p>{n.text}</p></div>)}</>}
        {linked.length > 0 && <><h3>Connected to</h3>{linked.map(({ e, other }) => other && (
          <button type="button" className="map-rel" key={e.id} onClick={() => pick(`m:${other.id}`)}><span className="ellipsis">{other.label}</span><small>{e.label}</small></button>
        ))}</>}
      </>}
      {own.length > 0 && <><h3>Memory</h3>{own.map((m) => <div className="map-note" key={m.id}><span><b>{m.kind}</b> · {clock(m.time)}</span><p>{m.text}</p></div>)}</>}
      {(terminal || node.kind === 'session') && traffic.length > 0 && <><h3>Messages</h3>{traffic.map((m) => <div className="map-change" key={m.id}><span>{who(m.sender)} → {who(m.target)} · {m.type} · {clock(m.time)}</span><p>{m.text}</p></div>)}</>}
    </div>
  );
}
