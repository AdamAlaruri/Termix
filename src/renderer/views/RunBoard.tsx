// The run side of Agentic Workflows: tasks by execution stage, who does each one, what they are doing,
// and what they tell each other. Everything here reflects the real run; editing changes the plan.
import { useEffect, useState } from 'react';
import type { CanvasNode, Diagram, WorkflowRun } from '../../shared/types';
import * as agentsApi from '../agents';
import { data, save } from '../data';
import { uid } from '../layout';
import { reaches, stateOf, StepState } from '../orchestrate';
import { approve, depsOf, labels, latest, note, orchestrate, planning, stepsOf, tasksOf } from '../plans';
import * as store from '../store';
import { useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import type { MessageIn } from '../workflowModel';
import * as model from './canvasModel';
import { ask, Btn, clock, confirm, duration, report } from './common';
import { Select, Toggle } from './controls';
import { Run } from './Runs';

interface Task { node: CanvasNode; state: StepState; deps: string[]; stage: number }

/** Each task's stage is one past the deepest thing it waits for. */
function tasksByStage(d: Diagram, done: Set<string>): Task[] {
  const steps = stepsOf(d), run = latest(d), depth = new Map<string, number>();
  const stageOf = (id: string, seen = new Set<string>()): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    seen.add(id);
    const value = Math.max(0, ...depsOf(d, id).filter((x) => !seen.has(x)).map((x) => stageOf(x, seen) + 1));
    depth.set(id, value);
    return value;
  };
  return tasksOf(d).map((node) => {
    const step = steps.find((s) => s.id === node.id)!;
    // A task handed to a terminal is finished when that terminal says so.
    const team = d.team && node.status ? ({ working: 'running', done: 'succeeded', failed: 'failed', skipped: 'skipped' } as const)[node.status as 'working'] : undefined;
    const state: StepState = team ?? (node.message && done.has(node.message) ? 'succeeded' : node.message && !run?.tasks[node.id] ? 'running' : stateOf(step, steps, run?.tasks));
    return { node, state, deps: step.deps, stage: stageOf(node.id) };
  });
}

const profileOf = (n: CanvasNode) => data.profiles.find((p) => p.id === n.profileId);
const sessionName = (id?: string) => { const w = store.state.workspaces.find((x) => x.id === id); return w ? store.workspaceTitle(w) : ''; };
const terminalName = (id?: string) => { const w = id ? store.ownerOf(id) : undefined; return w && id ? `${store.workspaceTitle(w)} — ${store.surfaceTitle(w.surfaces[id])}` : ''; };

/** One line on what a task is doing right now. */
function activityOf(t: Task, run: WorkflowRun | undefined, title: (id: string) => string) {
  const result = run?.tasks[t.node.id];
  const agent = t.node.surfaceId ? agentsApi.statusOf(t.node.surfaceId) : undefined;
  if (t.state === 'running') {
    if (agent) return agent.activity ?? agent.task ?? 'Working in its terminal';
    const last = result?.output?.trimEnd().split('\n').pop()?.trim();
    return last || 'Claude Code is working in the background';
  }
  if (t.state === 'failed') return result?.output?.trimEnd().split('\n').pop()?.trim() || 'Failed';
  if (t.state === 'blocked' || t.state === 'pending') {
    const waiting = t.deps.map(title).filter(Boolean);
    return waiting.length ? `Waiting for ${waiting.join(', ')}` : labels[t.state];
  }
  if (t.state === 'succeeded') return result?.ended && result.started ? `Finished in ${duration(result.ended - result.started)}` : 'Finished';
  return labels[t.state];
}

export function RunBoard({ d, change }: { d: Diagram; change: (fn: () => void) => void }) {
  useStore();
  const [picked, setPicked] = useState('');
  const [messages, setMessages] = useState<MessageIn[]>([]);
  const [, tick] = useState(0);
  const project = store.activeProject();

  useEffect(() => {
    let live = true;
    const load = () => { if (!document.hidden) svc<MessageIn[]>('messages', project.id).then((m) => { if (live) { setMessages(m); tick((n) => n + 1); } }, () => {}); };
    load();
    const timer = setInterval(load, 2500);
    return () => { live = false; clearInterval(timer); };
  }, [project.id]);

  const run = latest(d), active = run?.status === 'running' || run?.status === 'paused';
  const tasks = tasksByStage(d, new Set(messages.filter((m) => m.status === 'done').map((m) => m.id)));
  const stages = [...new Set(tasks.map((t) => t.stage))].sort((a, b) => a - b);
  const title = (id: string) => tasks.find((t) => t.node.id === id)?.node.name ?? '';
  const task = tasks.find((t) => t.node.id === picked);
  const proposal = d.orchestrator?.proposal;
  const busy = planning.has(d.id);
  const finished = tasks.filter((t) => t.state === 'succeeded').length;
  const addTask = () => ask('What should the task do?', '', (text) => change(() => {
    const n = model.node('worker', text, 0, 0, { id: uid(), prompt: text });
    d.projectId ??= project.id;
    d.nodes.push(n);
    model.autoLayout(d);
    setPicked(n.id);
  }));

  return (
    <div className="run">
      <div className="run-main">
        {proposal && (
          <section className="proposal" aria-label="Proposed plan">
            <header><Icon name="claude" size={14} /><b>The orchestrator proposes {proposal.tasks.length} tasks</b><span className="spacer" />
              <Btn primary disabled={active} title={active ? 'Cancel or finish the run first' : undefined} onClick={() => change(() => approve(d))}>Approve</Btn>
              <Btn onClick={() => change(() => { d.orchestrator!.proposal = undefined; note(d, 'You discarded the plan'); })}>Discard</Btn></header>
            <ul>{proposal.tasks.map((t) => <li key={t.id} title={t.prompt}>{t.title}{t.deps.length > 0 && <span className="muted"> after {t.deps.map((x) => proposal.tasks.find((y) => y.id === x)?.title).join(', ')}</span>}{t.session && <span className="muted"> · {sessionName(t.session)}</span>}</li>)}</ul>
          </section>
        )}
        {tasks.length > 0 && (
          <div className="run-progress">
            <span><b>{finished}</b> of {tasks.length} tasks done</span>
            <span className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={tasks.length} aria-valuenow={finished}><i style={{ width: `${(finished / tasks.length) * 100}%` }} /></span>
            {run && <span className={`tag ${run.status}`}>{run.status}</span>}
          </div>
        )}
        <div className="stages">
          {stages.map((s, i) => (
            <section className="stage-col" key={s} aria-label={`Stage ${i + 1}`}>
              <h3>Stage {i + 1}</h3>
              {tasks.filter((t) => t.stage === s).map((t) => {
                const profile = profileOf(t.node);
                const command = t.node.command !== undefined && !t.node.prompt;
                return (
                  <button type="button" key={t.node.id} className={`live-card st-${t.state} ${picked === t.node.id ? 'on' : ''}`} aria-pressed={picked === t.node.id} onClick={() => setPicked(t.node.id)}>
                    <span className="live-head">
                      <span className="live-icon"><Icon name={command ? 'terminal' : 'claude'} size={14} /></span>
                      <span className="live-who"><b className="ellipsis">{profile?.name ?? (command ? 'Command' : 'Agent')}</b><small className="ellipsis">{profile?.role ?? (command ? 'Shell' : 'Claude Code')}</small></span>
                      <span className="state"><i />{labels[t.state]}</span>
                    </span>
                    <span className="live-task">{t.node.name}</span>
                    <span className="live-activity ellipsis" title={activityOf(t, run, title)}>{activityOf(t, run, title)}</span>
                    <span className="live-foot ellipsis"><Icon name="terminal" size={11} />{terminalName(t.node.surfaceId) || sessionName(t.node.session) || 'Project folder'}</span>
                  </button>
                );
              })}
            </section>
          ))}
          {!tasks.length && <p className="run-empty">No tasks yet. Describe the objective and let Claude draft a plan, or add a task yourself.</p>}
        </div>
      </div>

      <aside className="wf-side">
        {task ? <TaskPanel key={task.node.id} d={d} n={task.node} s={task.state} run={run} change={change} close={() => setPicked('')} /> : (
          <div className="wf-pane">
            <h2>Orchestrator</h2>
            <textarea key={d.id} aria-label="Objective" rows={3} defaultValue={d.orchestrator?.objective ?? ''} placeholder="What should this workflow achieve?" onBlur={(e) => change(() => { (d.orchestrator ??= { objective: '', log: [] }).objective = e.target.value; })} />
            <div className="map-do">
              <Btn primary disabled={busy} onClick={() => orchestrate(d)} title="Claude Code reads the project without changing it. Nothing is replaced or run until you approve.">
                <Icon name="claude" size={13} />{busy ? 'Planning…' : tasks.length ? 'Revise plan' : 'Draft plan'}
              </Btn>
              <Btn onClick={addTask}><Icon name="plus" size={13} />Task</Btn>
            </div>
            {messages.length > 0 && <>
              <h3>Communication</h3>
              {messages.slice(0, 20).map((m) => (
                <div className="map-change" key={m.id}>
                  <span>{who(m.sender)} → {who(m.target)} · {m.type} · {clock(m.time)}</span>
                  <p>{m.text}</p>
                </div>
              ))}
            </>}
            {data.runs.some((r) => r.workflowId === d.id) && <><h3>Runs</h3>{data.runs.filter((r) => r.workflowId === d.id).slice(0, 3).map((r) => <Run key={r.id} run={r} />)}</>}
            {!!d.orchestrator?.log.length && <><h3>Activity</h3>{[...d.orchestrator.log].reverse().slice(0, 12).map((l, i) => <div className="map-change" key={`${l.time}-${i}`}><span>{clock(l.time)}</span><p>{l.text}</p></div>)}</>}
          </div>
        )}
      </aside>
    </div>
  );
}

/** Who a message is from or for. */
function who(id: string) {
  if (id === 'you') return 'You';
  if (id === 'all') return 'Everyone';
  if (id.startsWith('session:')) return sessionName(id.slice(8)) || 'a closed session';
  const w = store.ownerOf(id);
  return w ? store.surfaceTitle(w.surfaces[id]) : 'closed terminal';
}

function TaskPanel({ d, n, s, run, change, close }: { d: Diagram; n: CanvasNode; s: StepState; run?: WorkflowRun; change: (fn: () => void) => void; close: () => void }) {
  const others = tasksOf(d).filter((x) => x.id !== n.id);
  const deps = new Map(tasksOf(d).map((x) => [x.id, depsOf(d, x.id)]));
  const result = run?.tasks[n.id];
  const command = n.command !== undefined && !n.prompt;
  const project = store.activeProject();
  const sessions = store.sessionsOf(project.id);
  const terminals = sessions.flatMap((w) => Object.values(w.surfaces).filter((x) => x.kind === 'terminal').map((x) => [x.id, `${store.workspaceTitle(w)} — ${store.surfaceTitle(x)}`] as [string, string]));
  const hand = () => svc<string>('messageSend', project.id, n.surfaceId, 'task', [...new Set([n.name, n.prompt ?? n.command ?? ''])].join('\n').trim()).then((id) => change(() => { n.message = id; note(d, `Handed "${n.name}" to a terminal`); }), report);
  const number = (key: 'retries' | 'timeoutMin', v: string, max: number) => change(() => { n[key] = Math.max(0, Math.min(max, Number(v) || 0)) || undefined; });
  return (
    <div className="wf-pane">
      <div className="orch-title">
        <input aria-label="Task name" defaultValue={n.name} onBlur={(e) => e.target.value.trim() && change(() => { n.name = e.target.value.trim(); })} />
        <button type="button" className="icon-btn" aria-label="Delete task" title="Delete task" onClick={() => confirm('Delete task?', n.name, () => { change(() => { d.nodes = d.nodes.filter((x) => x.id !== n.id); d.edges = d.edges.filter((e) => e.from !== n.id && e.to !== n.id); }); close(); })}><Icon name="trash" size={13} /></button>
        <button type="button" className="icon-btn" aria-label="Close" title="Close" onClick={close}><Icon name="close" size={13} /></button>
      </div>
      <p className="map-detail">{labels[s]}{result?.started ? ` · ${duration((result.ended ?? Date.now()) - result.started)}` : ''}</p>
      {(s === 'failed' || s === 'cancelled') && run && <Btn onClick={() => svc('workflowRetry', run.id, n.id)}><Icon name="reload" size={13} />Retry</Btn>}

      <div className="segmented">
        <button type="button" className={command ? '' : 'on'} onClick={() => command && change(() => { n.prompt = n.command; n.command = undefined; })}>Ask an agent</button>
        <button type="button" className={command ? 'on' : ''} onClick={() => !command && change(() => { n.command = n.prompt ?? ''; n.prompt = undefined; })}>Run a command</button>
      </div>
      <textarea rows={5} key={String(command)} aria-label="Instructions" defaultValue={n.command ?? n.prompt ?? ''} onBlur={(e) => change(() => { if (command) n.command = e.target.value; else n.prompt = e.target.value; })} />

      {!command && <>
        <h3>Agent</h3>
        <Select label="Agent profile" value={n.profileId ?? ''} change={(v) => change(() => { n.profileId = v || undefined; })}
          options={[['', 'Claude Code (default)'], ...data.profiles.filter((p) => p.cli === 'claude').map((p) => [p.id, p.name] as [string, string])]} />
      </>}
      <h3>Session</h3>
      <Select label="Session" value={n.session ?? ''} change={(v) => change(() => { n.session = v || undefined; })}
        options={[['', 'Project folder'], ...sessions.map((w) => [w.id, store.workspaceTitle(w)] as [string, string])]} />
      <h3>Terminal</h3>
      <Select label="Terminal" value={n.surfaceId ?? ''} change={(v) => change(() => { n.surfaceId = v || undefined; n.message = undefined; })}
        options={[['', 'None'], ...terminals]} />
      {n.surfaceId && store.ownerOf(n.surfaceId) && <div className="map-do">
        <Btn onClick={hand} title="Sent as a task message; the agent in that terminal reports back when done">{n.message ? 'Hand over again' : 'Hand to this terminal'}</Btn>
        <Btn onClick={() => store.selectSurface(n.surfaceId!)}>Go to terminal</Btn>
      </div>}

      {others.length > 0 && <>
        <h3>Depends on</h3>
        <div className="orch-pick">
          {others.map((x) => {
            const on = deps.get(n.id)!.includes(x.id);
            const loops = !on && reaches(deps, x.id, n.id);
            return (
              <button type="button" key={x.id} className={on ? 'on' : ''} aria-pressed={on} disabled={loops} title={loops ? 'That would form a loop' : undefined} onClick={() => change(() => {
                d.edges = on ? d.edges.filter((e) => !(e.kind === 'depends' && e.from === x.id && e.to === n.id)) : [...d.edges, { id: uid(), from: x.id, to: n.id, kind: 'depends' }];
                model.autoLayout(d);
              })}>{x.name}</button>
            );
          })}
        </div>
      </>}
      {deps.get(n.id)!.length > 0 && !command && (
        <div className="orch-context"><Toggle label="Hand over earlier results" on={!!n.context} change={(v) => change(() => { n.context = v; })} />
          <span>Hand over earlier results<small>Off, this one starts from its instructions and the project memory.</small></span></div>
      )}

      <details>
        <summary>More options</summary>
        <label>Retries if it fails<input type="number" min={0} max={5} defaultValue={n.retries ?? 0} onBlur={(e) => number('retries', e.target.value, 5)} /></label>
        <label>Time limit in minutes<input type="number" min={0} defaultValue={n.timeoutMin ?? ''} onBlur={(e) => number('timeoutMin', e.target.value, 1440)} /></label>
        <label>Succeeds only if the output contains<input defaultValue={n.expect ?? ''} onBlur={(e) => change(() => { n.expect = e.target.value || undefined; })} /></label>
        <Btn disabled={!d.nodes.length} onClick={() => ask('Template name', d.name, (name) => { data.templates.push({ id: uid(), name, ...model.clone(d.nodes, d.edges, 0, 0) }); save('templates'); })}>Save plan as template</Btn>
      </details>

      {result?.output && <><h3>Output</h3><pre className="output">{result.output}</pre></>}
    </div>
  );
}
