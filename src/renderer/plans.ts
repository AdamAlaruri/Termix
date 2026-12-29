// Workflow plans: the tasks behind an agentic workflow, how they are drafted, approved and started.
// The Agentic Workflows screen edits them; the Project Workflow only shows them.
import type { Diagram, WorkflowRun } from '../shared/types';
import { data, save } from './data';
import { uid } from './layout';
import { parsePlan, planPrompt, stateOf, StepState } from './orchestrate';
import * as store from './store';
import { emit, state } from './store';
import { svc } from './svc';
import * as model from './views/canvasModel';
import { confirm, report } from './views/common';

export const labels: Record<StepState, string> = { draft: 'Not started', pending: 'Waiting', blocked: 'Blocked', queued: 'Queued', running: 'Running', succeeded: 'Done', failed: 'Failed', cancelled: 'Cancelled', skipped: 'Skipped' };

/** Which workflow each project has open, and which plans are being drafted right now. */
export const chosen = new Map<string, string>();
export const planning = new Set<string>();
export const builtId = (designId: string) => `built:${designId}`;

export const tasksOf = (d: Diagram) => d.nodes.filter((n) => n.kind === 'worker' || n.kind === 'terminal' || n.prompt || n.command !== undefined);
export const depsOf = (d: Diagram, id: string) => d.edges.filter((e) => e.kind === 'depends' && e.to === id).map((e) => e.from);
export const stepsOf = (d: Diagram) => tasksOf(d).map((n) => ({ id: n.id, title: n.name, deps: depsOf(d, n.id), group: n.group }));
export const latest = (d: Diagram): WorkflowRun | undefined => data.runs.find((r) => r.workflowId === d.id);
export const note = (d: Diagram, text: string) => { const o = (d.orchestrator ??= { objective: '', log: [] }); o.log = [...o.log, { time: Date.now(), text }].slice(-60); };

/** A project's plans. Lists saved by the former Workflows screen become plans the first time they are seen. */
export function plansOf(projectId: string): Diagram[] {
  for (const w of data.workflows) if (!data.diagrams.some((d) => d.id === w.id)) data.diagrams.push(model.fromWorkflow(w));
  return data.diagrams.filter((d) => !d.design && (d.projectId === projectId || (!d.projectId && tasksOf(d).length)));
}

/** What the workflow selector lists: drawn workflows, and plans that were never drawn. */
export function workflowsOf(projectId: string): Diagram[] {
  const designs = data.diagrams.filter((d) => d.design && d.projectId === projectId);
  const drawn = new Set(designs.map((d) => builtId(d.id)));
  return [...designs, ...plansOf(projectId).filter((d) => !drawn.has(d.id))];
}

export function newPlan(projectId: string, name: string): Diagram {
  const d: Diagram = { id: uid(), name, nodes: [], edges: [], pan: { x: 80, y: 80 }, zoom: 1, projectId, orchestrator: { objective: '', log: [] } };
  data.diagrams.push(d);
  chosen.set(projectId, d.id);
  save('diagrams');
  return d;
}

/** Which side of Agentic Workflows is open: Claude's live map, or the saved drawings. */
export const workflowTab: { value: 'live' | 'saved' } = { value: 'live' };

/** Opens Agentic Workflows on one plan, for search results and links. */
export function openPlan(id: string) {
  workflowTab.value = 'saved';
  const d = data.diagrams.find((x) => x.id === id);
  const projectId = d?.projectId ?? store.activeProject().id;
  chosen.set(projectId, id.startsWith('built:') ? id.slice(6) : id);
  if (projectId !== store.activeProject().id) {
    const w = store.sessionsOf(projectId)[0];
    if (w) return store.selectWorkspace(w.id, 'builder');
  }
  state.view = 'builder';
  emit();
}

/** What actually runs: each task in its session's folder, with earlier results only where asked for. */
function runnable(d: Diagram) {
  const w = model.toWorkflow(d);
  for (const t of w.tasks) {
    const n = d.nodes.find((x) => x.id === t.id)!;
    t.cwd ||= state.workspaces.find((x) => x.id === n.session)?.cwd || undefined;
    if (n.context && t.kind === 'agent' && t.deps.length && !/\{\{(prev|output:)/.test(t.input)) t.input += '\n\nResults of the tasks this one depends on:\n{{prev}}';
  }
  return w;
}

export function start(d: Diagram) {
  const w = runnable(d);
  if (!w.tasks.length) return report('Add a task, or ask the orchestrator for a plan, before starting.');
  const cwd = store.activeProject().dir;
  confirm(`Start ${w.tasks.length} task${w.tasks.length === 1 ? '' : 's'}?`, `${w.tasks.map((t) => `• ${t.title}${t.deps.length ? ` (after ${t.deps.map((id) => w.tasks.find((x) => x.id === id)?.title).join(', ')})` : ''}`).join('\n')}\n\nEach agent task is a separate headless Claude Code run that uses your plan.`,
    () => svc('workflowStart', w, cwd).then(() => { note(d, `Started ${w.tasks.length} tasks`); save('diagrams'); }, report));
}

export async function orchestrate(d: Diagram) {
  const o = (d.orchestrator ??= { objective: '', log: [] });
  if (!o.objective.trim() || planning.has(d.id)) return;
  const project = store.activeProject();
  const run = latest(d), steps = stepsOf(d);
  planning.add(d.id);
  note(d, run ? 'Reading the project and the run so far to revise the plan' : 'Reading the project to draft a plan');
  emit();
  try {
    const reply = await svc<string>('askClaude', project.dir, planPrompt({
      objective: o.objective, project: project.name,
      sessions: store.sessionsOf(project.id).map((w) => ({ id: w.id, name: store.workspaceTitle(w) })),
      roles: data.profiles.filter((p) => p.cli === 'claude').map((p) => p.role || p.name),
      current: steps.map((s) => ({ ...s, state: stateOf(s, steps, run?.tasks), session: d.nodes.find((n) => n.id === s.id)?.session })),
    }));
    o.proposal = parsePlan(reply);
    note(d, `Proposed ${o.proposal.tasks.length} tasks, waiting for your approval. ${o.proposal.summary}`);
  } catch (e) {
    note(d, `Could not plan: ${(e as Error).message}`);
  }
  planning.delete(d.id);
  save('diagrams');
  emit();
}

/** Replaces the tasks with the approved plan; anything else saved in it stays. */
export function approve(d: Diagram) {
  const plan = d.orchestrator!.proposal!;
  const old = new Map(d.nodes.map((n) => [n.id, n]));
  const planned = new Set(tasksOf(d).map((n) => n.id));
  const nodes = plan.tasks.map((t) => {
    const profile = data.profiles.find((p) => p.cli === 'claude' && (p.role === t.role || p.name === t.role));
    const kept = old.get(t.id);
    return { ...(kept ?? model.node('worker', t.title, 0, 0, { id: t.id })), name: t.title, prompt: t.prompt, command: undefined, group: t.group || undefined, context: t.context, session: t.session || kept?.session, when: t.when, expect: t.expect || kept?.expect, meta: t.node || kept?.meta, profileId: profile?.id ?? kept?.profileId };
  });
  const ids = new Set(nodes.map((n) => n.id));
  d.nodes = [...d.nodes.filter((n) => !planned.has(n.id) && !ids.has(n.id)), ...nodes];
  const all = new Set(d.nodes.map((n) => n.id));
  d.edges = [...d.edges.filter((e) => e.kind !== 'depends' && all.has(e.from) && all.has(e.to)), ...plan.tasks.flatMap((t) => t.deps.map((from) => ({ id: uid(), from, to: t.id, kind: 'depends' as const })))];
  model.autoLayout(d);
  d.orchestrator!.proposal = undefined;
  note(d, `You approved the plan: ${plan.tasks.length} tasks`);
  save('diagrams');
}
