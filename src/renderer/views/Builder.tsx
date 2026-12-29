// Agentic Workflows: the user draws who should do what and in which order; Claude turns the drawing into
// tasks, which are run and followed here. Nothing runs from the drawing itself.
import { useRef, useState } from 'react';
import type { AgentProfile, CanvasEdge, CanvasNode, Diagram, NodeKind } from '../../shared/types';
import { builtinProfiles, data, save } from '../data';
import { startTeam, stopTeam } from '../team';
import { uid } from '../layout';
import { checkBuild, designPrompt, parsePlan, stateOf, WORKERS } from '../orchestrate';
import { approve, builtId as planIdOf, chosen, newPlan, start, workflowsOf } from '../plans';
import * as store from '../store';
import { useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import { BOX } from '../workflowModel';
import * as model from './canvasModel';
import { ask, Btn, confirm, menu, View } from './common';
import { Select, Tabs } from './controls';
import { RunBoard } from './RunBoard';
import { fitTo, Surface, useCamera } from './Surface';

const palette: [NodeKind, string, string, string][] = [
  ['orchestrator', 'Orchestrator', 'type-hierarchy', 'var(--violet)'], ['worker', 'Agent', 'bot', 'var(--info)'], ['terminal', 'Terminal', 'terminal', 'var(--text-2)'],
  ['researcher', 'Researcher', 'search', 'var(--teal)'], ['testing', 'Validation', 'check', 'var(--success)'], ['input', 'Input', 'arrow-right', 'var(--text-3)'],
  ['output', 'Output', 'file', 'var(--text-3)'], ['condition', 'Condition', 'git-branch', 'var(--warning)'], ['parallel', 'Parallel', 'layers', 'var(--warning)'],
];
const lookOf = (kind: NodeKind) => palette.find((p) => p[0] === kind) ?? palette[1];
const links: [CanvasEdge['kind'], string][] = [['depends', 'Then'], ['parent', 'Manages'], ['talks', 'Shares with']];
const building = new Set<string>();
const modes = new Map<string, 'design' | 'run'>();
const planId = (d: Diagram) => planIdOf(d.id);

export function Builder() {
  useStore();
  const [, set] = useState(0);
  const redraw = () => set((n) => n + 1);
  const project = store.activeProject();
  const list = workflowsOf(project.id);
  const current = list.find((x) => x.id === chosen.get(project.id) || planIdOf(x.id) === chosen.get(project.id)) ?? list[0];
  // The drawing, when the chosen workflow has one; a plan that was never drawn only has a run side.
  const d = current?.design ? current : undefined;
  const [picked, setPicked] = useState('');
  const [link, setLink] = useState<CanvasEdge['kind']>('depends');
  const [ghost, setGhost] = useState<{ x: number; y: number; label: string } | null>(null);
  const [draft, setDraft] = useState<{ from: string; x: number; y: number } | null>(null);
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const [camera, setCamera] = useCamera(`build:${d?.id ?? project.id}`);

  const change = (fn: () => void) => { fn(); save('diagrams'); redraw(); };
  const create = (): Diagram => {
    const made: Diagram = { id: uid(), name: `Workflow ${list.length + 1}`, nodes: [], edges: [], pan: { x: 0, y: 0 }, zoom: 1, design: true, projectId: project.id, orchestrator: { objective: '', log: [] } };
    data.diagrams.push(made);
    chosen.set(project.id, made.id);
    return made;
  };
  /** A screen point on the canvas, in the drawing's own coordinates. */
  const world = (x: number, y: number) => { const r = ref.current!.getBoundingClientRect(); return { x: (x - r.left - camera.x) / camera.zoom, y: (y - r.top - camera.y) / camera.zoom }; };
  const team = [...data.profiles, ...builtinProfiles.filter((b) => !data.profiles.some((p) => p.id === b.id))].filter((p) => p.cli === 'claude');
  const add = (kind: NodeKind, x: number, y: number, profile?: AgentProfile) => change(() => {
    const target = d ?? create();
    if (profile && !data.profiles.some((p) => p.id === profile.id)) { data.profiles.push(profile); save('profiles'); }
    const label = profile?.name ?? lookOf(kind)[1], count = target.nodes.filter((n) => (profile ? n.profileId === profile.id : n.kind === kind && !n.profileId)).length;
    const n = model.node(kind, count ? `${label} ${count + 1}` : label, Math.round(x / 20) * 20, Math.round(y / 20) * 20, { profileId: profile?.id });
    model.settle(target.nodes, n);
    target.nodes.push(n);
    setPicked(n.id);
  });
  /** Pointer-driven drag, from the palette, a node or a node's port. */
  const track = (e: React.PointerEvent, move: (m: PointerEvent) => void, done: (m: PointerEvent, moved: boolean) => void) => {
    const from = { x: e.clientX, y: e.clientY };
    let moved = false;
    const onMove = (m: PointerEvent) => { if (moved || Math.hypot(m.clientX - from.x, m.clientY - from.y) > 4) { moved = true; move(m); } };
    const onUp = (m: PointerEvent) => { window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp); done(m, moved); };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };
  const fromPalette = (e: React.PointerEvent, kind: NodeKind, label: string, profile?: AgentProfile) => track(e,
    (m) => setGhost({ x: m.clientX + 8, y: m.clientY + 8, label }),
    (m, moved) => {
      setGhost(null);
      const r = ref.current!.getBoundingClientRect();
      if (moved && m.clientX >= r.left && m.clientX <= r.right && m.clientY >= r.top && m.clientY <= r.bottom) { const p = world(m.clientX, m.clientY); add(kind, p.x - BOX.w / 2, p.y - BOX.h / 2, profile); }
      else if (!moved) {
        // A click continues the row to the right, so connections read left to right; a full row wraps.
        const start = world(r.left + 60, r.top + r.height / 3), last = d?.nodes[d.nodes.length - 1];
        const next = last ? last.x + BOX.w + 80 : start.x;
        const wrap = !!last && next + BOX.w > world(r.right, r.top).x;
        add(kind, wrap ? start.x : next, last ? last.y + (wrap ? BOX.h + 40 : 0) : start.y, profile);
      }
    });
  const dragNode = (e: React.PointerEvent, n: CanvasNode) => {
    e.stopPropagation();
    const from = { x: e.clientX, y: e.clientY, nx: n.x, ny: n.y };
    setPicked(n.id);
    track(e, (m) => { n.x = Math.round((from.nx + (m.clientX - from.x) / camera.zoom) / 10) * 10; n.y = Math.round((from.ny + (m.clientY - from.y) / camera.zoom) / 10) * 10; redraw(); },
      (_, moved) => { if (moved) change(() => {}); });
  };
  const connect = (from: string, to: string, kind: CanvasEdge['kind']) => {
    if (!d || from === to || d.edges.some((x) => x.from === from && x.to === to)) return;
    // Order and management must not loop back on themselves.
    const reaches = (a: string, seen = new Set<string>()): boolean => a === from || (!seen.has(a) && !!seen.add(a) && d.edges.filter((x) => x.kind === kind && x.from === a).some((x) => reaches(x.to, seen)));
    if (kind !== 'talks' && reaches(to)) return setError('That connection would form a loop.');
    setError('');
    change(() => { d.edges.push({ id: uid(), from, to, kind }); });
  };
  const dragPort = (e: React.PointerEvent, n: CanvasNode) => {
    e.stopPropagation();
    track(e, (m) => setDraft({ from: n.id, ...world(m.clientX, m.clientY) }), (m) => {
      setDraft(null);
      const p = world(m.clientX, m.clientY);
      const to = d?.nodes.find((o) => p.x >= o.x && p.x <= o.x + BOX.w && p.y >= o.y && p.y <= o.y + BOX.h);
      if (to) connect(n.id, to.id, link);
    });
  };
  const remove = (id: string) => change(() => { d!.nodes = d!.nodes.filter((n) => n.id !== id); d!.edges = d!.edges.filter((e) => e.from !== id && e.to !== id); setPicked(''); });

  const submit = async () => {
    if (!d || building.has(d.id)) return;
    if (!d.nodes.some((n) => WORKERS.includes(n.kind))) return setError('Add at least one agent, terminal, researcher or validation step.');
    const o = (d.orchestrator ??= { objective: '', log: [] });
    building.add(d.id); setError(''); redraw();
    try {
      const reply = await svc<string>('askClaude', project.dir, designPrompt({
        project: project.name, goal: o.objective || d.name, nodes: d.nodes.map((n) => { const p = team.find((x) => x.id === n.profileId); return p ? { ...n, prompt: [`Profile ${p.role || p.name}: ${p.description ?? ''}`, n.prompt].filter(Boolean).join('. ') } : n; }), edges: d.edges,
        sessions: store.sessionsOf(project.id).map((w) => ({ id: w.id, name: store.workspaceTitle(w) })),
        roles: data.profiles.filter((p) => p.cli === 'claude').map((p) => p.role || p.name),
      }));
      o.proposal = parsePlan(reply);
      save('diagrams');
    } catch (e) { setError(`Claude could not build it: ${(e as Error).message}`); }
    building.delete(d.id);
    redraw();
  };
  const implement = () => change(() => {
    const id = planId(d!);
    const plan = data.diagrams.find((x) => x.id === id) ?? (data.diagrams.push({ id, name: d!.name, nodes: [], edges: [], pan: { x: 80, y: 80 }, zoom: 1, projectId: project.id }), data.diagrams[data.diagrams.length - 1]);
    plan.name = d!.name;
    plan.orchestrator = { objective: d!.orchestrator!.objective, log: plan.orchestrator?.log ?? [], proposal: d!.orchestrator!.proposal };
    approve(plan);
    d!.orchestrator!.proposal = undefined;
    modes.set(d!.id, 'run');
  });

  const plan = d && data.diagrams.find((x) => x.id === planId(d));
  const flow = d ? plan : current;
  const mode = !d ? 'run' : modes.get(d.id) ?? 'design';
  const run = flow && data.runs.find((r) => r.workflowId === flow.id);
  const active = run?.status === 'running' || run?.status === 'paused';
  const steps = plan ? plan.nodes.map((n) => ({ id: n.id, title: n.name, deps: plan.edges.filter((e) => e.kind === 'depends' && e.to === n.id).map((e) => e.from) })) : [];
  /** What became of one drawn node. */
  const built = (id: string) => {
    const tasks = plan?.nodes.filter((n) => n.meta === id) ?? [];
    const states = tasks.map((t) => stateOf({ id: t.id, title: t.name, deps: steps.find((s) => s.id === t.id)!.deps }, steps, run?.tasks));
    const status = states.some((s) => s === 'failed') ? 'failed' : states.some((s) => s === 'running') ? 'active' : states.some((s) => s === 'blocked') ? 'blocked' : states.length && states.every((s) => s === 'succeeded') ? 'done' : tasks.length ? 'pending' : 'idle';
    return { tasks, status };
  };
  const proposal = d?.orchestrator?.proposal;
  const issues = d && proposal ? checkBuild(d.nodes, d.edges, proposal.tasks) : [];
  const busy = !!d && building.has(d.id);
  const node = d?.nodes.find((n) => n.id === picked);
  const at = new Map(d?.nodes.map((n) => [n.id, n]));
  const line = (a: { x: number; y: number }, x2: number, y2: number) => {
    const x1 = a.x + BOX.w, y1 = a.y + BOX.h / 2, bend = Math.max(40, Math.abs(x2 - x1) / 2);
    return `M ${x1} ${y1} C ${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
  };
  const width = Math.max(600, ...(d?.nodes.map((n) => n.x + BOX.w) ?? [])), height = Math.max(400, ...(d?.nodes.map((n) => n.y + BOX.h) ?? []));
  const fit = () => {
    if (!d?.nodes.length) return;
    const left = Math.min(...d.nodes.map((n) => n.x)), top = Math.min(...d.nodes.map((n) => n.y));
    const next = fitTo(ref.current, width - left, height - top);
    if (next) setCamera({ zoom: next.zoom, x: next.x - left * next.zoom, y: next.y - top * next.zoom });
  };

  const open = (id: string) => { chosen.set(project.id, id); setPicked(''); redraw(); };
  const createMenu = (e: React.MouseEvent) => menu(e, [
    { label: 'Draw a workflow', run: () => change(() => { open(create().id); }) },
    { label: 'Plan a task list', run: () => ask('Name of the workflow', `Workflow ${list.length + 1}`, (name) => { open(newPlan(project.id, name).id); }) },
    { label: 'Draw from a saved template', disabled: !data.templates.length, sub: data.templates.map((t) => ({ label: t.name, run: () => change(() => { const made = create(); made.name = t.name; Object.assign(made, model.clone(t.nodes, t.edges, 0, 0)); open(made.id); }) })) },
    { label: 'From a template', sub: [...model.builtinTemplates, ...data.templates.map((t) => [t.name, () => t] as const)].map(([name, make]) => ({ label: name, run: () => { const made = newPlan(project.id, name); Object.assign(made, model.clone(make().nodes, make().edges, 0, 0)); save('diagrams'); open(made.id); } })) },
  ]);
  const removeWorkflow = () => confirm('Delete workflow?', current!.name, () => change(() => {
    data.diagrams = data.diagrams.filter((x) => x.id !== current!.id && x.id !== planId(current!));
    data.workflows = data.workflows.filter((x) => x.id !== current!.id);
    save('workflows');
    setPicked('');
  }));
  const more = (e: React.MouseEvent) => menu(e, [
    { label: 'Rename…', run: () => ask('Rename workflow', current!.name, (v) => change(() => { current!.name = v.trim() || current!.name; })) },
    { label: 'Duplicate', run: () => change(() => { const copy = JSON.parse(JSON.stringify(current)) as Diagram; copy.id = uid(); copy.team = undefined; for (const n of copy.nodes) { n.status = n.message = n.surfaceId = undefined; } copy.name = `${current!.name} copy`; copy.projectId = project.id; data.diagrams.push(copy); open(copy.id); }) },
    { label: 'Save as template…', disabled: !current!.nodes.length, run: () => ask('Template name', current!.name, (name) => { data.templates.push({ id: uid(), name: name.trim() || current!.name, ...model.clone(current!.nodes, current!.edges, 0, 0) }); save('templates'); }) },
    {},
    { label: 'Delete…', run: removeWorkflow },
  ]);

  return (
    <View flush title="Agentic Workflows" actions={<>
      {current && <>
        <Select label="Workflow" value={current.id} change={open} options={list.map((x) => [x.id, x.name])} />
        <button type="button" className="icon-btn" aria-label="Workflow actions" title="Workflow actions" onClick={more}><Icon name="ellipsis" size={14} /></button>
      </>}
      <Btn onClick={createMenu}><Icon name="plus" size={13} />New</Btn>
      <span className="spacer" />
      {d && <Tabs label="View" value={mode} change={(v) => { modes.set(d.id, v); redraw(); }} options={[['design', 'Design'], ['run', 'Run']]} />}
      {mode === 'design' ? <>
        <Tabs label="What a new connection means" value={link} change={setLink} options={links} />
        <Btn onClick={fit} title="Fit everything on screen"><Icon name="zoom" size={14} />Fit</Btn>
        <Btn primary disabled={busy || !d?.nodes.length} onClick={submit} title="Claude Code reads the project (read-only) and proposes the implementation. Uses your Claude plan.">
          <Icon name="claude" size={13} />{busy ? 'Claude is building…' : 'Build with Claude'}
        </Btn>
      </> : flow && <>
        {run?.status === 'running' && <Btn onClick={() => svc('workflowPause', run.id)}><Icon name="pause" size={13} />Pause</Btn>}
        {run?.status === 'paused' && <Btn primary onClick={() => svc('workflowResume', run.id)}><Icon name="play" size={13} />Resume</Btn>}
        {active && <Btn onClick={() => confirm('Cancel this run?', 'Running tasks are stopped.', () => svc('workflowCancel', run!.id))}>Cancel run</Btn>}
        {flow.team?.on && <Btn onClick={() => change(() => stopTeam(flow))} title="Agents already working keep their terminals; no new tasks are handed out">Stop handing out</Btn>}
        {!active && !flow.team?.on && flow.nodes.length > 0 && <>
          <Btn onClick={() => start(flow)} title="Each task runs headless, without a terminal">Run in background</Btn>
          <Btn primary onClick={() => confirm('Start in terminals?', 'Claude Code agents open in their own terminals as each task becomes ready. They use your Claude plan.', () => startTeam(flow))}><Icon name="play" size={13} />Start</Btn>
        </>}
      </>}
    </>}>
      {error && <div className="map-error" role="alert">{error}</div>}
      {proposal && d && (
        <div className="map-review" role="region" aria-label="Proposed implementation">
          <div><Icon name="claude" size={14} /><span>Claude built {proposal.tasks.length} tasks from your drawing. {proposal.summary}</span><span className="spacer" />
            <Btn primary disabled={active} title={active ? 'Cancel or finish the run first' : undefined} onClick={implement}>Implement</Btn>
            <Btn onClick={() => change(() => { d.orchestrator!.proposal = undefined; })}>Discard</Btn></div>
          <ul>{proposal.tasks.map((t) => <li key={t.id} title={t.prompt}>{t.title}{t.deps.length > 0 && <span className="muted"> after {t.deps.map((x) => proposal.tasks.find((y) => y.id === x)?.title).join(', ')}</span>}{t.when && <span className="muted"> · only if “{t.when.contains}” {t.when.not ? 'is missing' : 'appears'}</span>}</li>)}</ul>
          {issues.length > 0 ? <ul aria-label="Differences from the drawing">{issues.map((i) => <li key={i}>⚠ {i}</li>)}</ul> : <p className="map-detail">Checked: every step in the drawing has a task and the order matches.</p>}
        </div>
      )}
      {mode === 'run' && flow ? <RunBoard key={flow.id} d={flow} change={change} /> : (
      <div className="wf-wrap">
        <div className="wf-palette" aria-label="Workflow parts">
          <h3>Team</h3>
          {team.map((p) => <button type="button" key={p.id} title={p.description} style={{ '--kind': 'var(--accent)' } as React.CSSProperties} onPointerDown={(e) => fromPalette(e, 'worker', p.name, p)}
            onKeyDown={(e) => { if (e.key === 'Enter') add('worker', 40, 40, p); }}><Icon name={p.icon || 'bot'} size={12} />{p.name}</button>)}
          <h3>Steps</h3>
          {palette.map(([kind, label, , color]) => <button type="button" key={kind} style={{ '--kind': color } as React.CSSProperties} onPointerDown={(e) => fromPalette(e, kind, label)}
            onKeyDown={(e) => { if (e.key === 'Enter') add(kind, 40, 40); }}><i />{label}</button>)}
        </div>
        <Surface camera={camera} setCamera={setCamera} hostRef={ref} onBlank={() => setPicked('')}
          onKey={(k) => { if ((k === 'Delete' || k === 'Backspace') && node) remove(node.id); if (k === 'Escape') setPicked(''); }}>
          <svg className="wf-edges" width={width + 200} height={height + 200}>
            <defs><marker id="wf-draw-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="context-stroke" /></marker></defs>
            {d?.edges.map((e) => {
              const a = at.get(e.from), b = at.get(e.to);
              if (!a || !b) return null;
              const shape = line(a, b.x, b.y + BOX.h / 2);
              const meaning = links.find((l) => l[0] === e.kind)![1];
              return <g key={e.id} className="wf-pick"><path className={`wf-edge ${e.kind} ${built(e.to).status === 'active' ? 'live' : ''}`} d={shape} markerEnd="url(#wf-draw-arrow)" />
                <path className="wf-hit" d={shape} onClick={() => confirm('Remove connection?', `${a.name} → ${meaning.toLowerCase()} → ${b.name}`, () => change(() => { d.edges = d.edges.filter((x) => x.id !== e.id); }))}><title>{`${meaning}: click to remove`}</title></path></g>;
            })}
            {draft && at.has(draft.from) && <path className="wf-edge draft" d={line(at.get(draft.from)!, draft.x, draft.y)} />}
          </svg>
          {d?.nodes.map((n) => {
            const [, label, icon, color] = lookOf(n.kind), b = built(n.id);
            return (
              <div key={n.id} className={`wf-node drawn s-${b.status} ${picked === n.id ? 'on' : ''}`} style={{ left: n.x, top: n.y, width: BOX.w, height: BOX.h, '--kind': color } as React.CSSProperties}>
                <button type="button" className="wf-body" onPointerDown={(e) => dragNode(e, n)} onClick={() => setPicked(n.id)}>
                  <span className="wf-icon"><Icon name={icon} size={14} /></span>
                  <span className="wf-text"><b className="ellipsis">{n.name}</b><small className="ellipsis">{b.tasks.length ? `${b.tasks.length} task${b.tasks.length === 1 ? '' : 's'} · ${b.status}` : n.prompt || label}</small></span>
                  <i className="wf-dot" aria-label={b.status} />
                </button>
                <span className="wf-port" role="button" aria-label={`Connect from ${n.name}`} title="Drag to another part to connect" onPointerDown={(e) => dragPort(e, n)} />
              </div>
            );
          })}
          {!d?.nodes.length && <div className="wf-empty">Drag parts from the left, connect them, then Build with Claude.</div>}
        </Surface>
        <aside className="wf-side">
          <div className="wf-pane">
            {node && d ? <>
              <h2>{lookOf(node.kind)[1]}</h2>
              <input key={node.id} aria-label="Name" defaultValue={node.name} onBlur={(e) => e.target.value.trim() && change(() => { node.name = e.target.value.trim(); })} />
              <textarea key={`p:${node.id}`} rows={4} aria-label="What it should do" placeholder={node.kind === 'condition' ? 'When should each branch run?' : 'What it should do (optional)'} defaultValue={node.prompt ?? ''} onBlur={(e) => change(() => { node.prompt = e.target.value.trim() || undefined; })} />
              <h3>Profile</h3>
              <Select label="Agent profile" value={node.profileId ?? ''} options={[['', 'Orchestrator decides'], ...team.map((p) => [p.id, p.name] as [string, string])]}
                change={(v) => change(() => { const p = team.find((x) => x.id === v); if (p && !data.profiles.some((x) => x.id === p.id)) { data.profiles.push(p); save('profiles'); } node.profileId = v || undefined; })} />
              <h3>Session</h3>
              <Select label="Session" value={node.session ?? ''} options={[['', 'Project folder'], ...store.sessionsOf(project.id).map((w) => [w.id, store.workspaceTitle(w)] as [string, string])]}
                change={(v) => change(() => { node.session = v || undefined; })} />
              <h3>Connect to</h3>
              <div className="orch-pick">{d.nodes.filter((n) => n.id !== node.id).map((n) => {
                const on = d.edges.some((e) => e.from === node.id && e.to === n.id);
                return <button type="button" key={n.id} className={on ? 'on' : ''} aria-pressed={on} onClick={() => (on ? change(() => { d.edges = d.edges.filter((e) => !(e.from === node.id && e.to === n.id)); }) : connect(node.id, n.id, link))}>{n.name}</button>;
              })}</div>
              <Btn onClick={() => remove(node.id)}><Icon name="trash" size={13} />Remove</Btn>
              {built(node.id).tasks.map((t) => <div className="map-note" key={t.id}><span><b>{t.name}</b></span><p>{t.prompt}</p></div>)}
            </> : d ? <>
              <label className="orch-label" htmlFor="goal">Goal</label>
              <textarea id="goal" key={`g:${d.id}`} rows={4} defaultValue={d.orchestrator?.objective ?? ''} placeholder="What should this workflow achieve?" onBlur={(e) => change(() => { (d.orchestrator ??= { objective: '', log: [] }).objective = e.target.value; })} />
              <p className="hint">You draw the structure. Claude writes the tasks, their order and branches, and nothing runs until you start it.</p>
              {plan && plan.nodes.length > 0 && <>
                <h3>Implementation</h3>
                <p className="map-detail">{plan.nodes.length} tasks{run ? ` · last run ${run.status}` : ' · not started'}</p>
              </>}
            </> : <p className="map-detail">Drag a part onto the canvas to begin.</p>}
          </div>
        </aside>
      </div>
      )}
      {ghost && <div className="wf-ghost" style={{ left: ghost.x, top: ghost.y }}>{ghost.label}</div>}
    </View>
  );
}
