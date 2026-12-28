import { useEffect, useRef, useState } from 'react';
import type { CanvasEdge, CanvasNode, Diagram, NodeKind } from '../../shared/types';
import * as agentsApi from '../agents';
import { data, save } from '../data';
import { uid } from '../layout';
import * as store from '../store';
import { emit, MenuItem, state, useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import * as model from './canvasModel';
import { Run } from './Runs';
import { ask, Btn, confirm, menu, report, View } from './common';

const { NODE_W, NODE_H, GRID } = model;
let current = '';
const history = new Map<string, { undo: string[]; redo: string[] }>();

const kindIcon = (n: CanvasNode) => (n.kind === 'group' ? 'group-by-ref-type' : n.command !== undefined ? 'terminal-powershell' : n.kind === 'git' ? 'source-control' : 'sparkle');
const statusIcon: Record<string, string> = { ok: 'pass-filled', bad: 'error', busy: 'sync', warn: 'warning', '': 'circle-outline' };

function diagram(): Diagram {
  for (const w of data.workflows) if (!data.diagrams.some((d) => d.id === w.id)) data.diagrams.push(model.fromWorkflow(w));
  if (!data.diagrams.length) data.diagrams.push({ id: uid(), name: 'Diagram 1', nodes: [], edges: [], pan: { x: 400, y: 80 }, zoom: 1 });
  return data.diagrams.find((d) => d.id === current) ?? data.diagrams[0];
}
const stack = (d: Diagram) => history.get(d.id) ?? history.set(d.id, { undo: [], redo: [] }).get(d.id)!;
const snap = (d: Diagram) => JSON.stringify({ nodes: d.nodes, edges: d.edges });
function remember(d: Diagram, before = snap(d)) {
  const s = stack(d);
  s.undo.push(before);
  if (s.undo.length > 100) s.undo.shift();
  s.redo = [];
}
function change(fn: (d: Diagram) => void) {
  const d = diagram();
  remember(d);
  fn(d);
  save('diagrams');
}
function travel(from: 'undo' | 'redo') {
  const d = diagram();
  const s = stack(d);
  const next = s[from].pop();
  if (!next) return;
  s[from === 'undo' ? 'redo' : 'undo'].push(snap(d));
  Object.assign(d, JSON.parse(next));
  save('diagrams');
}

function liveStatus(n: CanvasNode): { text: string; tone: string } {
  const run = data.runs.find((r) => r.tasks[n.id]);
  if (run) { const s = run.tasks[n.id].status; return { text: `run: ${s}`, tone: s === 'succeeded' ? 'ok' : s === 'failed' ? 'bad' : s === 'running' ? 'busy' : '' }; }
  if (n.surfaceId) {
    const a = agentsApi.statusOf(n.surfaceId);
    if (a) return { text: `${a.status} (${a.source})`, tone: a.status === 'Working' ? 'busy' : a.status === 'Failed' ? 'bad' : a.status === 'Completed' ? 'ok' : a.status === 'Needs Attention' || a.status === 'Waiting' ? 'warn' : '' };
    if (!store.ownerOf(n.surfaceId)) return { text: 'terminal closed', tone: '' };
    return state.meta[n.surfaceId]?.busy ? { text: 'process running', tone: 'busy' } : { text: 'terminal idle', tone: '' };
  }
  if (n.kind === 'git' && n.project) { const g = state.git[n.project]; if (g?.branch) return { text: `${g.branch}${g.dirty ? ' *' : ''}`, tone: g.dirty ? 'warn' : 'ok' }; }
  return { text: n.status ? `${n.status} (manual)` : '', tone: '' };
}

function Inspector({ n, onClose }: { n: CanvasNode; onClose: () => void }) {
  const set = (patch: Partial<CanvasNode>) => change(() => Object.assign(n, patch));
  const field = (label: string, key: 'name' | 'description' | 'status' | 'project' | 'meta' | 'expect', area = false, placeholder = '') => (
    <label key={key + n.id}>{label}
      {area
        ? <textarea rows={3} placeholder={placeholder} defaultValue={n[key] ?? ''} onBlur={(e) => e.target.value !== (n[key] ?? '') && set({ [key]: e.target.value })} />
        : <input placeholder={placeholder} defaultValue={n[key] ?? ''} onBlur={(e) => e.target.value !== (n[key] ?? '') && set({ [key]: e.target.value || undefined })} />}
    </label>
  );
  const terminals = state.workspaces.flatMap((w) => Object.values(w.surfaces).filter((s) => s.kind === 'terminal').map((s) => ({ id: s.id, label: `${store.workspaceTitle(w)} — ${store.surfaceTitle(s)}` })));
  const isCommand = n.command !== undefined;
  const text = (isCommand ? n.command : n.prompt) ?? '';
  return (
    <aside className="inspector" key={n.id}>
      <header><b>{n.kind === 'group' ? 'Group' : 'Step'}</b><Btn title="Close" onClick={onClose}><Icon name="close" size={14} /></Btn></header>
      {field('Name', 'name')}
      {n.kind !== 'group' && <>
        <div className="segmented">
          <button type="button" className={isCommand ? '' : 'on'} onClick={() => isCommand && set({ prompt: n.command, command: undefined })}><Icon name="sparkle" size={14} /> Ask an agent</button>
          <button type="button" className={isCommand ? 'on' : ''} onClick={() => !isCommand && set({ command: n.prompt ?? '', prompt: undefined })}><Icon name="terminal-powershell" size={14} /> Run a command</button>
        </div>
        <label key={`${isCommand}${n.id}`}>{isCommand ? 'PowerShell command' : 'What should the agent do?'}
          <textarea
            rows={6} className="instructions" defaultValue={text}
            placeholder={isCommand ? 'npm test' : 'Review the changes and list any bugs.\nType {{prev}} to insert the results of earlier steps.'}
            onBlur={(e) => e.target.value !== text && set(isCommand ? { command: e.target.value } : { prompt: e.target.value })}
          />
        </label>
        {!isCommand && <label>Agent<select value={n.profileId ?? ''} onChange={(e) => set({ profileId: e.target.value || undefined })}><option value="">Claude Code</option>{data.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>}
      </>}
      {field('Folder', 'project', false, 'Folder of the focused terminal')}
      <div className="row-actions">
        {!isCommand && n.kind !== 'group' && <Btn onClick={() => {
          const s = agentsApi.launch(n.profileId ?? data.profiles[0]?.id, { task: n.prompt, cwd: n.project, split: false });
          if (s) set({ surfaceId: s.id });
        }}>Try in a terminal</Btn>}
        {n.surfaceId && store.ownerOf(n.surfaceId) && <Btn onClick={() => store.selectSurface(n.surfaceId!)}>Open terminal</Btn>}
      </div>
      <details>
        <summary>More options</summary>
        <label>Retries if it fails<input type="number" min={0} max={5} key={n.id} defaultValue={n.retries ?? 0} onBlur={(e) => set({ retries: Math.max(0, Math.min(5, Number(e.target.value) || 0)) })} /></label>
        <label>Time limit in minutes<input type="number" min={0} key={n.id} defaultValue={n.timeoutMin ?? ''} onBlur={(e) => set({ timeoutMin: Number(e.target.value) || undefined })} /></label>
        {field('Succeeds only if the output contains', 'expect')}
        {n.kind !== 'group' && <label>Role<select value={n.kind} onChange={(e) => set({ kind: e.target.value as NodeKind })}>{model.kinds.filter((k) => k[0] !== 'group').map(([k, label]) => <option key={k} value={k}>{label}</option>)}</select></label>}
        <label>Linked terminal<select value={n.surfaceId ?? ''} onChange={(e) => set({ surfaceId: e.target.value || undefined })}><option value="">none</option>{terminals.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        <label>Priority<select value={n.priority ?? 'normal'} onChange={(e) => set({ priority: e.target.value as 'low' })}><option>low</option><option>normal</option><option>high</option></select></label>
        {field('Description', 'description', true)}
        {field('Status note', 'status')}
        <label>Color<input type="color" value={n.color ?? model.kinds.find((k) => k[0] === n.kind)![2]} onChange={(e) => set({ color: e.target.value })} /></label>
        {field('Notes', 'meta', true)}
      </details>
    </aside>
  );
}

function runDiagram() {
  const d = diagram();
  const w = model.toWorkflow(d);
  if (!w.tasks.length) return report('Click a step and say what it should do, then press Run.');
  const cwd = w.tasks.find((t) => t.cwd)?.cwd ?? store.focusedSurface()?.cwd ?? state.home;
  confirm(`Run ${w.tasks.length} task(s)?`, `${w.tasks.map((t) => `• ${t.title}${t.deps.length ? ` (after ${t.deps.map((id) => w.tasks.find((x) => x.id === id)?.title).join(', ')})` : ''}: ${t.input.slice(0, 80)}`).join('\n')}\n\nFolder: ${cwd}`,
    () => svc('workflowStart', w, cwd).catch(report));
}

export function Canvas() {
  useStore();
  const d = diagram();
  current = d.id;
  const [selected, setSelected] = useState<string[]>([]);
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const [link, setLink] = useState<{ from: string; kind: CanvasEdge['kind']; x: number; y: number } | null>(null);
  const snapOn = true;
  const [showRuns, setShowRuns] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const hidden = model.hiddenNodes(d);
  const visible = d.nodes.filter((n) => !hidden.has(n.id));
  const byId = new Map(visible.map((n) => [n.id, n]));
  const inspected = selected.length === 1 ? byId.get(selected[0]) : undefined;

  const world = (clientX: number, clientY: number) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: (clientX - r.left - d.pan.x) / d.zoom, y: (clientY - r.top - d.pan.y) / d.zoom };
  };
  const track = (move: (e: PointerEvent) => void, up?: (e: PointerEvent) => void) => {
    const done = (e: PointerEvent) => { removeEventListener('pointermove', move); removeEventListener('pointerup', done); up?.(e); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', done);
  };

  /** Adds a step, connected after `from` when given. */
  const add = (type: 'agent' | 'command' | 'group', x: number, y: number, from?: string) => {
    const count = d.nodes.filter((n) => n.kind !== 'group').length + 1;
    const at = [Math.round(x / GRID) * GRID, Math.round(y / GRID) * GRID] as const;
    const n = type === 'group' ? model.node('group', 'Group', ...at)
      : type === 'command' ? model.node('terminal', `Command ${count}`, ...at, { command: '' })
      : model.node('worker', `Step ${count}`, ...at);
    change((x2) => {
      x2.nodes.push(n);
      if (from) x2.edges.push({ id: uid(), from, to: n.id, kind: 'depends' });
    });
    setSelected([n.id]);
  };
  const center = () => { const r = ref.current!.getBoundingClientRect(); return world(r.left + r.width / 2 - (NODE_W / 2) * d.zoom, r.top + r.height / 2 - (NODE_H / 2) * d.zoom); };
  /** A free spot to the right of `n`, or the middle of the view. */
  const place = (type: 'agent' | 'command' | 'group') => {
    const last = inspected ?? visible.filter((n) => n.kind !== 'group').sort((a, b) => b.x - a.x)[0];
    if (!last || type === 'group') { const c = center(); return add(type, c.x, c.y); }
    after(last, type);
  };
  const after = (n: CanvasNode, type: 'agent' | 'command') => {
    let y = n.y;
    while (d.nodes.some((o) => o.kind !== 'group' && Math.abs(o.x - (n.x + NODE_W + 80)) < NODE_W && Math.abs(o.y - y) < NODE_H)) y += NODE_H + 40;
    add(type, n.x + NODE_W + 80, y, n.id);
  };
  const stepMenu = (e: React.MouseEvent, x: number, y: number, from?: string) => menu(e, [
    { label: 'Agent step', run: () => add('agent', x, y, from) },
    { label: 'Command step', run: () => add('command', x, y, from) },
    ...(from ? [] : [{ label: 'Group', run: () => add('group', x, y) }]),
  ]);
  const fit = () => {
    if (!visible.length) return;
    const r = ref.current!.getBoundingClientRect();
    const x = Math.min(...visible.map((n) => n.x)), y = Math.min(...visible.map((n) => n.y));
    const w = Math.max(...visible.map((n) => n.x + size(n).w)) - x, h = Math.max(...visible.map((n) => n.y + size(n).h)) - y;
    d.zoom = Math.max(0.15, Math.min(1.2, (r.width - 120) / w, (r.height - 120) / h));
    d.pan = { x: (r.width - w * d.zoom) / 2 - x * d.zoom, y: (r.height - h * d.zoom) / 2 - y * d.zoom };
    save('diagrams');
  };
  const remove = (ids: string[]) => change((x) => {
    x.nodes = x.nodes.filter((n) => !ids.includes(n.id));
    for (const n of x.nodes) if (n.parentId && ids.includes(n.parentId)) n.parentId = undefined;
    x.edges = x.edges.filter((e) => !ids.includes(e.from) && !ids.includes(e.to));
    setSelected([]);
  });
  const duplicate = (ids: string[]) => change((x) => {
    const copy = model.clone(x.nodes.filter((n) => ids.includes(n.id)), x.edges, 40, 40);
    x.nodes.push(...copy.nodes);
    x.edges.push(...copy.edges);
    setSelected(copy.nodes.map((n) => n.id));
  });
  const insert = (built: { nodes: CanvasNode[]; edges: CanvasEdge[] }) => {
    const at = center();
    const minX = Math.min(...built.nodes.map((n) => n.x));
    const minY = Math.min(...built.nodes.map((n) => n.y));
    const copy = model.clone(built.nodes, built.edges, at.x - minX - 200, at.y - minY - 100);
    change((x) => { x.nodes.push(...copy.nodes); x.edges.push(...copy.edges); });
    setSelected(copy.nodes.map((n) => n.id));
  };

  const background = (e: React.PointerEvent) => {
    if (e.button === 2) return;
    ref.current!.focus();
    const start = { x: e.clientX, y: e.clientY };
    if (e.shiftKey) {
      const a = world(e.clientX, e.clientY);
      let box = { x: a.x, y: a.y, w: 0, h: 0 };
      track((m) => {
        const b = world(m.clientX, m.clientY);
        box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
        setMarquee(box);
      }, () => {
        setSelected(visible.filter((n) => n.x + NODE_W > box.x && n.x < box.x + box.w && n.y + NODE_H > box.y && n.y < box.y + box.h).map((n) => n.id));
        setMarquee(null);
      });
      return;
    }
    setSelected([]);
    const origin = { ...d.pan };
    track((m) => { d.pan = { x: origin.x + m.clientX - start.x, y: origin.y + m.clientY - start.y }; emit(false); }, () => save('diagrams'));
  };

  const wheel = (e: React.WheelEvent) => {
    const zoom = Math.min(2.5, Math.max(0.15, d.zoom * Math.exp(-e.deltaY * 0.0015)));
    const r = ref.current!.getBoundingClientRect();
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    d.pan = { x: p.x - (p.x - d.pan.x) * (zoom / d.zoom), y: p.y - (p.y - d.pan.y) * (zoom / d.zoom) };
    d.zoom = zoom;
    save('diagrams');
  };

  const drag = (e: React.PointerEvent, n: CanvasNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    ref.current!.focus();
    const ids = e.ctrlKey || e.shiftKey ? [...new Set([...selected, n.id])] : selected.includes(n.id) ? selected : [n.id];
    setSelected(ids);
    const moving = d.nodes.filter((x) => ids.includes(x.id) || (x.parentId && ids.includes(x.parentId)));
    const origin = moving.map((x) => ({ x: x.x, y: x.y }));
    const before = snap(d);
    const start = { x: e.clientX, y: e.clientY };
    let moved = false;
    track((m) => {
      const dx = (m.clientX - start.x) / d.zoom;
      const dy = (m.clientY - start.y) / d.zoom;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
      moved = true;
      moving.forEach((x, i) => {
        x.x = origin[i].x + dx;
        x.y = origin[i].y + dy;
        if (snapOn) { x.x = Math.round(x.x / GRID) * GRID; x.y = Math.round(x.y / GRID) * GRID; }
      });
      emit(false);
    }, () => {
      if (!moved) return;
      // Dropping inside a group makes the node part of it.
      for (const x of moving.filter((m) => m.kind !== 'group')) {
        x.parentId = d.nodes.find((g) => g.kind === 'group' && x.x >= g.x && x.y >= g.y && x.x < g.x + g.w! && x.y < g.y + g.h!)?.id;
      }
      remember(d, before);
      save('diagrams');
    });
  };

  const connect = (e: React.PointerEvent, n: CanvasNode, kind: CanvasEdge['kind']) => {
    e.stopPropagation();
    const start = { x: e.clientX, y: e.clientY };
    track((m) => setLink({ from: n.id, kind, ...world(m.clientX, m.clientY) }), (u) => {
      setLink(null);
      if (Math.abs(u.clientX - start.x) + Math.abs(u.clientY - start.y) < 6) return after(n, 'agent');
      const hit = document.elementFromPoint(u.clientX, u.clientY) as HTMLElement | null;
      if (hit?.closest('.canvas') && !hit.closest('[data-node]')) {
        const p = world(u.clientX, u.clientY);
        return stepMenu({ clientX: u.clientX, clientY: u.clientY, preventDefault() {}, stopPropagation() {} } as React.MouseEvent, p.x, p.y - NODE_H / 2, n.id);
      }
      const to = (document.elementFromPoint(u.clientX, u.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-node]')?.dataset.node;
      if (to && to !== n.id && !d.edges.some((x) => x.from === n.id && x.to === to)) change((x) => x.edges.push({ id: uid(), from: n.id, to, kind }));
    });
  };

  const nodeMenu = (n: CanvasNode): MenuItem[] => {
    const ids = selected.includes(n.id) ? selected : [n.id];
    return [
      { label: n.collapsed ? 'Expand branch' : 'Collapse branch', run: () => change(() => { n.collapsed = !n.collapsed; }) },
      { label: 'Duplicate', keys: 'Ctrl+D', run: () => duplicate(ids) },
      { label: 'Group selection', run: () => change((x) => {
        const items = x.nodes.filter((i) => ids.includes(i.id) && i.kind !== 'group');
        const g = model.node('group', 'Group', Math.min(...items.map((i) => i.x)) - 20, Math.min(...items.map((i) => i.y)) - 40);
        g.w = Math.max(...items.map((i) => i.x)) + NODE_W + 20 - g.x;
        g.h = Math.max(...items.map((i) => i.y)) + NODE_H + 20 - g.y;
        items.forEach((i) => { i.parentId = g.id; });
        x.nodes.unshift(g);
      }) },
      { label: 'Disconnect', run: () => change((x) => { x.edges = x.edges.filter((e) => !ids.includes(e.from) && !ids.includes(e.to)); }) },
      {},
      { label: 'Delete', keys: 'Del', run: () => remove(ids) },
    ];
  };

  const key = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    if (k === 'delete' || k === 'backspace') remove(selected);
    else if (e.ctrlKey && k === 'z') travel(e.shiftKey ? 'redo' : 'undo');
    else if (e.ctrlKey && k === 'y') travel('redo');
    else if (e.ctrlKey && k === 'a') setSelected(visible.map((n) => n.id));
    else if (e.ctrlKey && k === 'd') duplicate(selected);
    else if (k === 'escape') setSelected([]);
    else if (k.startsWith('arrow') && selected.length) {
      const step = e.shiftKey ? GRID * 5 : GRID;
      change((x) => x.nodes.filter((n) => selected.includes(n.id)).forEach((n) => { n.x += k === 'arrowleft' ? -step : k === 'arrowright' ? step : 0; n.y += k === 'arrowup' ? -step : k === 'arrowdown' ? step : 0; }));
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const size = (n: CanvasNode) => ({ w: n.w ?? NODE_W, h: n.h ?? NODE_H });
  const path = (a: CanvasNode, bx: number, by: number, kind: string) => {
    const s = size(a);
    if (kind === 'depends') { const x = a.x + s.w, y = a.y + s.h / 2; const bend = Math.max(40, Math.abs(bx - x) / 2); return `M${x},${y} C${x + bend},${y} ${bx - bend},${by} ${bx},${by}`; }
    const x = a.x + s.w / 2, y = a.y + s.h;
    return `M${x},${y} C${x},${y + 45} ${bx},${by - 45} ${bx},${by}`;
  };

  const bounds = visible.length ? {
    x: Math.min(...visible.map((n) => n.x)) - 100, y: Math.min(...visible.map((n) => n.y)) - 100,
    x2: Math.max(...visible.map((n) => n.x + size(n).w)) + 100, y2: Math.max(...visible.map((n) => n.y + size(n).h)) + 100,
  } : { x: 0, y: 0, x2: 1000, y2: 700 };

  const templates: MenuItem[] = [
    ...model.builtinTemplates.map(([name, make]) => ({ label: name, run: () => insert(make()) })),
    ...data.templates.map((t) => ({ label: t.name, sub: [
      { label: 'Insert', run: () => insert(t) },
      { label: 'Duplicate', run: () => { data.templates.push({ ...t, id: uid(), name: `${t.name} copy` }); save('templates'); } },
      { label: 'Export…', run: () => svc('exportJson', `${t.name}.json`, t) },
      { label: 'Delete', run: () => { data.templates = data.templates.filter((x) => x !== t); save('templates'); } },
    ] })),
    {},
    { label: 'Save selection as template…', disabled: !selected.length, run: () => ask('Template name', 'My workflow', (name) => {
      const copy = model.clone(d.nodes.filter((n) => selected.includes(n.id)), d.edges, 0, 0);
      data.templates.push({ id: uid(), name, ...copy });
      save('templates');
    }) },
    { label: 'Import template…', run: () => svc<any>('importJson').then((t) => {
      if (!t) return;
      if (!Array.isArray(t.nodes) || !Array.isArray(t.edges)) throw new Error('not a template file');
      data.templates.push({ id: uid(), name: String(t.name ?? 'Imported'), nodes: t.nodes, edges: t.edges });
      save('templates');
    }).catch(report) },
  ];

  const steps = d.nodes.filter((n) => n.kind !== 'group');
  const ready = model.toWorkflow(d).tasks.length;
  const templateMenu = (e: React.MouseEvent) => menu(e, templates);

  return (
    <View flush title="Workflow" actions={<>
      <select value={d.id} onChange={(e) => { current = e.target.value; setSelected([]); emit(false); }}>{data.diagrams.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      <Btn title="Workflow actions" onClick={(e) => menu(e, [
        { label: 'New workflow…', run: () => ask('New workflow', `Workflow ${data.diagrams.length + 1}`, (name) => { current = uid(); data.diagrams.push({ id: current, name, nodes: [], edges: [], pan: { x: 80, y: 300 }, zoom: 1 }); save('diagrams'); }) },
        { label: 'Rename…', run: () => ask('Rename workflow', d.name, (v) => { d.name = v || d.name; save('diagrams'); }) },
        { label: 'Duplicate', run: () => { current = uid(); data.diagrams.push({ ...JSON.parse(JSON.stringify(d)), id: current, name: `${d.name} copy` }); save('diagrams'); } },
        { label: 'Export…', run: () => svc('exportJson', `${d.name}.json`, d) },
        { label: 'Import…', run: () => svc<Diagram>('importJson').then((x) => { if (!x?.nodes) return; current = uid(); data.diagrams.push({ ...x, id: current }); save('diagrams'); }).catch(report) },
        {},
        { label: 'Delete…', disabled: data.diagrams.length < 2, run: () => confirm('Delete workflow?', d.name, () => { data.diagrams = data.diagrams.filter((x) => x.id !== d.id); data.workflows = data.workflows.filter((x) => x.id !== d.id); save('workflows'); save('diagrams'); }) },
      ])}><Icon name="ellipsis" size={14} /></Btn>
      <span className="divider" />
      <Btn onClick={() => place('agent')}><Icon name="sparkle" size={14} /> Agent step</Btn>
      <Btn onClick={() => place('command')}><Icon name="terminal-powershell" size={14} /> Command step</Btn>
      <Btn onClick={templateMenu}>Templates <Icon name="down" size={12} /></Btn>
      <span className="divider" />
      <Btn title="Undo (Ctrl+Z)" onClick={() => travel('undo')} disabled={!stack(d).undo.length}><Icon name="discard" size={14} /></Btn>
      <Btn title="Redo (Ctrl+Y)" onClick={() => travel('redo')} disabled={!stack(d).redo.length}><Icon name="redo" size={14} /></Btn>
      <Btn title="Tidy up: arrange steps left to right" onClick={() => { change(model.autoLayout); fit(); }}><Icon name="wand" size={14} /></Btn>
      <Btn title="Fit everything on screen" onClick={fit}><Icon name="zoom" size={14} /></Btn>
      <span className="spacer" />
      {steps.length > ready && <span className="warning">{steps.length - ready} step(s) need instructions</span>}
      <Btn onClick={() => setShowRuns(!showRuns)}><Icon name="history" size={14} /> Runs</Btn>
      <Btn primary disabled={!ready} onClick={runDiagram}><Icon name="play" size={14} /> Run</Btn>
    </>}>
      <div className="canvas-wrap">
        <div
          className="canvas" ref={ref} tabIndex={0} onKeyDown={key} onPointerDown={background} onWheel={wheel}
          style={{ backgroundSize: `${GRID * d.zoom}px ${GRID * d.zoom}px`, backgroundPosition: `${d.pan.x}px ${d.pan.y}px` }}
          onContextMenu={(e) => { const p = world(e.clientX, e.clientY); stepMenu(e, p.x, p.y); }}
          onDoubleClick={(e) => { if (!(e.target as HTMLElement).closest('[data-node], .canvas-empty, .minimap')) { const p = world(e.clientX, e.clientY); add('agent', p.x - NODE_W / 2, p.y - NODE_H / 2); } }}
        >
          <div className="world" style={{ transform: `translate(${d.pan.x}px, ${d.pan.y}px) scale(${d.zoom})` }}>
            <svg className="edges">
              <defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="context-stroke" /></marker></defs>
              {d.edges.map((e) => {
                const a = byId.get(e.from), b = byId.get(e.to);
                if (!a || !b) return null;
                const to = e.kind === 'depends' ? { x: b.x, y: b.y + size(b).h / 2 } : { x: b.x + size(b).w / 2, y: b.y };
                return <path key={e.id} d={path(a, to.x, to.y, e.kind)} className={`edge ${e.kind}`} markerEnd={e.kind === 'depends' ? 'url(#arrow)' : undefined}
                  onContextMenu={(ev) => menu(ev, [
                    { label: e.kind === 'depends' ? 'Make organisational (no execution)' : 'Make dependency (runs after)', run: () => change(() => { e.kind = e.kind === 'depends' ? 'parent' : 'depends'; }) },
                    { label: 'Delete connection', run: () => change((x) => { x.edges = x.edges.filter((i) => i.id !== e.id); }) },
                  ])}><title>{e.kind === 'depends' ? 'Dependency: the target runs after the source succeeds' : 'Hierarchy: organisation only'}</title></path>;
              })}
              {link && byId.get(link.from) && <path d={path(byId.get(link.from)!, link.x, link.y, link.kind)} className={`edge ${link.kind}`} />}
            </svg>
            {visible.map((n) => {
              const s = size(n);
              const live = liveStatus(n);
              const color = n.color ?? model.kinds.find((k) => k[0] === n.kind)![2];
              return (
                <div
                  key={n.id} data-node={n.id}
                  className={`node ${n.kind} ${selected.includes(n.id) ? 'selected' : ''} ${n.priority === 'high' ? 'high' : ''}`}
                  style={{ left: n.x, top: n.y, width: s.w, height: s.h, ['--node' as string]: color }}
                  onPointerDown={(e) => drag(e, n)} onContextMenu={(e) => menu(e, nodeMenu(n))}
                  onDoubleClick={() => { if (n.surfaceId && store.ownerOf(n.surfaceId)) store.selectSurface(n.surfaceId); }}
                >
                  <b className="node-title"><Icon name={kindIcon(n)} size={14} /><span className="ellipsis">{n.name}</span></b>
                  {n.kind !== 'group' && <span className={`node-text ellipsis ${(n.command ?? n.prompt)?.trim() ? '' : 'missing'}`}>{(n.command ?? n.prompt)?.trim() || 'Click to say what this step does'}</span>}
                  {live.text && <span className={`status ${live.tone}`}><Icon name={statusIcon[live.tone]} size={12} />{live.text.replace('run: ', '')}</span>}
                  {n.kind !== 'group' && <>
                    <i className="port in" />
                    <i className="port out" title="Click to add the next step, or drag onto a step that should run after this one" onPointerDown={(e) => connect(e, n, 'depends')}><Icon name="add" size={12} /></i>
                  </>}
                </div>
              );
            })}
            {marquee && <div className="marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h }} />}
          </div>
          {!d.nodes.length && (
            <div className="canvas-empty" onPointerDown={(e) => e.stopPropagation()}>
              <h2>Build a workflow</h2>
              <p>Each box is a step. Arrows run left to right: a step starts when the steps before it succeed.</p>
              <div className="row-actions">
                <Btn primary onClick={() => place('agent')}><Icon name="sparkle" size={14} /> Add agent step</Btn>
                <Btn onClick={() => place('command')}><Icon name="terminal-powershell" size={14} /> Add command step</Btn>
                <Btn onClick={templateMenu}>Start from a template</Btn>
              </div>
            </div>
          )}
          {!!d.nodes.length && <div className="canvas-hint">Click <Icon name="add" size={11} /> to add the next step. Arrows mean “then”. Shift+drag selects.</div>}
          <svg
            className="minimap" viewBox={`${bounds.x} ${bounds.y} ${bounds.x2 - bounds.x} ${bounds.y2 - bounds.y}`}
            onPointerDown={(e) => {
              e.stopPropagation();
              const svgEl = e.currentTarget;
              const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svgEl.getScreenCTM()!.inverse());
              const r = ref.current!.getBoundingClientRect();
              d.pan = { x: r.width / 2 - p.x * d.zoom, y: r.height / 2 - p.y * d.zoom };
              save('diagrams');
            }}
          >
            {visible.map((n) => <rect key={n.id} x={n.x} y={n.y} width={size(n).w} height={size(n).h} fill={n.color ?? model.kinds.find((k) => k[0] === n.kind)![2]} opacity={n.kind === 'group' ? 0.2 : 0.8} />)}
          </svg>
        </div>
        {inspected && <Inspector n={inspected} onClose={() => setSelected([])} />}
        {!inspected && showRuns && (
          <aside className="inspector runs">
            <header><b>Runs</b><Btn title="Close" onClick={() => setShowRuns(false)}><Icon name="close" size={14} /></Btn></header>
            {data.runs.map((r) => <Run key={r.id} run={r} />)}
            {!data.runs.length && <div className="empty">Nothing has run yet.</div>}
          </aside>
        )}
      </div>
    </View>
  );
}
