// The logic behind orchestration, free of the DOM: what to ask the orchestrator, how to read its plan,
// and what each one is waiting for.

export interface PlanTask { id: string; title: string; prompt: string; deps: string[]; role: string; session: string; group: string; context: boolean; node: string; expect: string; when?: { task: string; contains: string; not?: boolean } }
export interface Plan { summary: string; tasks: PlanTask[] }
export interface Step { id: string; title: string; deps: string[]; group?: string }
export type StepState = 'draft' | 'pending' | 'blocked' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'skipped';

export function planPrompt(o: { objective: string; project: string; sessions: { id: string; name: string }[]; roles: string[]; current: (Step & { state: StepState; session?: string })[] }) {
  return [
    'You are the orchestrator of a development workflow. Explore the current folder with Read, Glob and Grep. Do not change anything.',
    `Project: ${o.project}`,
    `Objective: ${o.objective}`,
    `Claude Code sessions you may assign tasks to: ${JSON.stringify(o.sessions)}`,
    `Roles: ${o.roles.join(', ')}`,
    o.current.length ? `The workflow as it stands, with each task's state. Keep the id of every task you keep, and do not repeat finished work:\n${JSON.stringify(o.current)}` : 'There are no tasks yet.',
    'Break the objective into at most 12 tasks. Reply with only a JSON object: {"summary","tasks":[{"id","title","prompt","deps":[ids],"role","session","group","context"}]}.',
    'title is under 60 characters. prompt is the complete instruction for that task. Tasks run separately and share no memory: set context to true when a task needs the output of the tasks it depends on, and it will be handed over.',
    'session is one of the session ids above, or empty. group is a short phase name. summary says in two sentences how you ordered the work and why.',
  ].join('\n');
}

const branch = (v: unknown): PlanTask['when'] => {
  const w = v as { task?: unknown; contains?: unknown; not?: unknown } | null | undefined;
  return typeof w?.task === 'string' && typeof w.contains === 'string' && w.contains ? { task: w.task, contains: w.contains.slice(0, 100), not: w.not === true } : undefined;
};

export interface DesignNode { id: string; kind: string; name: string; prompt?: string }
export interface DesignEdge { from: string; to: string; kind: string }

/** Kinds that stand for work someone does; the rest shape how that work is ordered. */
export const WORKERS = ['worker', 'researcher', 'testing', 'terminal'];

export function designPrompt(o: { project: string; goal: string; nodes: DesignNode[]; edges: DesignEdge[]; sessions: { id: string; name: string }[]; roles: string[] }) {
  const label: Record<string, string> = { depends: 'then', parent: 'manages', talks: 'shares information with' };
  return [
    'You are implementing an agentic workflow the user drew. Explore the current folder with Read, Glob and Grep. Do not change anything.',
    `Project: ${o.project}`,
    `Goal: ${o.goal}`,
    `Drawn nodes: ${JSON.stringify(o.nodes.map((n) => ({ id: n.id, type: n.kind === 'worker' ? 'agent' : n.kind, name: n.name, notes: n.prompt || undefined })))}`,
    `Drawn connections: ${JSON.stringify(o.edges.map((e) => ({ from: e.from, to: e.to, means: label[e.kind] ?? e.kind })))}`,
    `Sessions you may assign tasks to: ${JSON.stringify(o.sessions)}`,
    `Roles: ${o.roles.join(', ')}`,
    'Turn the drawing into runnable tasks, keeping its structure. Every agent, researcher, testing and terminal node gets at least one task; so does every output and validation step. "then" is a dependency. Parallel nodes mean their branches share no dependency. A condition node becomes "when" on the first task of each branch. An orchestrator or manager is not a task of its own unless it must plan or combine results; name it in "group" on the tasks it manages. Agents run separately: where one shares information with another, order them with a dependency and set context to true.',
    'Reply with only a JSON object: {"summary","tasks":[{"id","node","title","prompt","deps":[ids],"role","session","group","context","expect","when":{"task","contains","not"}}]}.',
    'node is the id of the drawn node the task implements. prompt is the complete instruction, written from the node name, its notes and the project. session is a session id or empty. expect (optional) is text the output must contain to count as success; give validation tasks one and tell them to print it only if the check passes. when (optional) runs the task only if the output of task "task" contains "contains" (or does not, with not true); tell that task to print the word.',
    'summary says in two sentences how the drawing was implemented and anything that could not be.',
  ].join('\n');
}

/** Where a proposed implementation differs from the drawing. Empty means it follows it. */
export function checkBuild(nodes: DesignNode[], edges: DesignEdge[], tasks: PlanTask[]): string[] {
  const name = (id: string) => nodes.find((n) => n.id === id)?.name ?? id;
  const issues = nodes.filter((n) => WORKERS.includes(n.kind) && !tasks.some((t) => t.node === n.id)).map((n) => `No task for “${n.name}”`);
  const deps = new Map(tasks.map((t) => [t.id, t.deps]));
  const of = (id: string) => tasks.filter((t) => t.node === id);
  for (const e of edges) {
    if (e.kind !== 'depends') continue;
    const before = of(e.from), after = of(e.to);
    if (before.length && after.length && !after.some((a) => before.some((b) => reaches(deps, a.id, b.id)))) issues.push(`“${name(e.to)}” does not wait for “${name(e.from)}”`);
  }
  return issues;
}

/** Reads the plan out of a reply, dropping dependencies that point nowhere or would form a cycle. */
export function parsePlan(reply: string): Plan {
  const from = reply.indexOf('{'), to = reply.lastIndexOf('}');
  if (from < 0 || to < from) throw new Error('The orchestrator did not answer with a plan');
  let raw: { summary?: unknown; tasks?: unknown };
  try { raw = JSON.parse(reply.slice(from, to + 1)); } catch { throw new Error('The orchestrator’s plan was not valid JSON'); }
  const text = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
  const tasks: PlanTask[] = [];
  for (const t of (Array.isArray(raw.tasks) ? raw.tasks : []).slice(0, 24) as Record<string, unknown>[]) {
    const id = text(t?.id, 60).replace(/[^\w-]/g, '-'), prompt = text(t?.prompt, 4000);
    if (!id || !prompt || tasks.some((x) => x.id === id)) continue;
    tasks.push({ id, prompt, title: text(t.title, 80) || id, deps: Array.isArray(t.deps) ? t.deps.map(String) : [], role: text(t.role, 40), session: text(t.session, 80), group: text(t.group, 40), context: t.context === true, node: text(t.node, 80), expect: text(t.expect, 200), when: branch(t.when) });
  }
  if (!tasks.length) throw new Error('The orchestrator’s plan had no tasks');
  for (const t of tasks) {
    if (!t.when) continue;
    // A branch looks at a task it runs after; one that points anywhere else is dropped.
    t.when.task = t.when.task.replace(/[^\w-]/g, '-');
    if (!tasks.some((x) => x.id === t.when!.task)) t.when = undefined;
    else if (!t.deps.includes(t.when.task)) t.deps.push(t.when.task);
  }
  const kept = new Map(tasks.map((t) => [t.id, [] as string[]]));
  for (const t of tasks) {
    for (const d of new Set(t.deps.map((x) => x.replace(/[^\w-]/g, '-')))) if (kept.has(d) && !reaches(kept, d, t.id)) kept.get(t.id)!.push(d);
    t.deps = kept.get(t.id)!;
  }
  return { summary: text(raw.summary, 600), tasks };
}

/** Whether `from` is `target` or depends on it, directly or through others. */
export function reaches(deps: Map<string, string[]>, from: string, target: string, seen = new Set<string>()): boolean {
  if (from === target) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return (deps.get(from) ?? []).some((d) => reaches(deps, d, target, seen));
}

/** What a task is doing: its place in the latest run, or why it cannot start. */
export function stateOf(step: Step, steps: Step[], run: Record<string, { status: string }> | undefined): StepState {
  const own = run?.[step.id]?.status as StepState | undefined;
  const stuck = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const s = run?.[id]?.status;
    return s === 'failed' || s === 'cancelled' || (steps.find((x) => x.id === id)?.deps ?? []).some((d) => stuck(d, seen));
  };
  if (!own) return 'draft';
  if ((own === 'pending' || own === 'skipped') && step.deps.some((d) => stuck(d))) return 'blocked';
  return own;
}

export type TeamState = 'waiting' | 'working' | 'done' | 'failed' | 'skipped';
export interface TeamTask { id: string; title: string; deps: string[]; state: TeamState; when?: { task: string; contains: string; not?: boolean } }

/** What a team run does next: the tasks to hand out now, and those that can no longer happen. */
export function nextUp(tasks: TeamTask[], results: Record<string, string>, max = 4) {
  const state = new Map(tasks.map((t) => [t.id, t.state]));
  const skip: string[] = [], start: string[] = [];
  // A skipped or failed task takes what depends on it with it.
  for (let more = true; more;) {
    more = false;
    for (const t of tasks) {
      if (state.get(t.id) !== 'waiting') continue;
      const before = t.deps.map((d) => state.get(d));
      const unmet = before.every((s) => s === 'done') && !!t.when && (results[t.when.task] ?? '').toLowerCase().includes(t.when.contains.toLowerCase()) === !!t.when.not;
      if (unmet || before.some((s) => s === 'failed' || s === 'skipped')) { state.set(t.id, 'skipped'); skip.push(t.id); more = true; }
    }
  }
  let free = max - [...state.values()].filter((s) => s === 'working').length;
  for (const t of tasks) if (free > 0 && state.get(t.id) === 'waiting' && t.deps.every((d) => state.get(d) === 'done')) { start.push(t.id); free--; }
  return { start, skip, finished: !start.length && [...state.values()].every((s) => s !== 'working') };
}

/** What an agent in a terminal is told. One line, because it is typed into the terminal. */
export function briefing(o: { objective: string; title: string; prompt: string; message: string; results: { title: string; text: string }[]; team: { name: string; task: string; surface?: string }[] }) {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
  const report = `When the task is finished and checked, you must run: termix msg done ${o.message} 'what you did and what the next person needs'`;
  // No double quotes and a bounded length: PowerShell and Windows .cmd shims would mangle the argument.
  const body = [
    o.objective && `Project goal: ${clip(o.objective, 500)}`,
    `Your task: ${o.title}. ${clip(o.prompt, 2000)}`,
    ...o.results.map((r) => `Result of "${r.title}": ${clip(r.text, 600)}`),
    o.team.length && `Teammates: ${o.team.map((m) => `${m.name} on "${m.task}"${m.surface ? ` (terminal ${m.surface.slice(0, 8)})` : ''}`).join('; ')}.`,
    'Tell a teammate what they need with: termix msg send --to TERMINAL --type info "text". Read your messages with: termix msg. Report a blocker to the user with: termix msg send --to you --type blocker "text".',
  ].filter(Boolean).join(' ');
  return `${clip(body, 4500)} ${report}`.replace(/\s+/g, ' ').replace(/"/g, "'");
}
