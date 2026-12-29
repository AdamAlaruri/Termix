// The Project Workflow as data, free of the DOM: one graph made from the project's sessions, terminals,
// agents, tasks, messages and code, and where each part of it sits.
import type { StepState } from './orchestrate';

export type Status = 'active' | 'blocked' | 'done' | 'failed' | 'pending' | 'idle';
export type Kind = 'project' | 'session' | 'terminal' | 'agent' | 'task' | 'group' | 'code';
export interface WNode { id: string; kind: Kind; label: string; detail: string; status: Status; parent?: string; ref?: string }
/** `depends`: runs after. `message`: one terminal told another. `works`: a terminal's folder is in that part. */
export interface WEdge { id: string; from: string; to: string; kind: 'depends' | 'message' | 'works'; label: string; live: boolean }
export interface Placed extends WNode { x: number; y: number; depth: number; children: number }

export interface AgentIn { id: string; name: string; status: string; task?: string }
export interface TerminalIn { id: string; name: string; cwd: string; busy: boolean; agent?: AgentIn & { subs: AgentIn[] } }
export interface TaskIn { id: string; title: string; state: StepState; session?: string; surface?: string; deps: string[] }
export interface MessageIn { id: string; sender: string; target: string; type: string; text: string; time: number; status: string }
export interface CodeIn { id: string; label: string; kind: string; detail: string; parent?: string | null; status: string; hidden: boolean }
export interface Input {
  project: { id: string; name: string; dir: string };
  sessions: { id: string; name: string; terminals: TerminalIn[] }[];
  tasks: TaskIn[];
  messages: MessageIn[];
  code: CodeIn[];
  now: number;
}

const agentStatus = (s: string): Status => (s === 'Working' ? 'active' : s === 'Waiting' || s === 'Needs Attention' ? 'blocked' : s === 'Completed' ? 'done' : s === 'Failed' ? 'failed' : 'idle');
export const taskStatus: Record<StepState, Status> = { draft: 'pending', pending: 'pending', queued: 'pending', blocked: 'blocked', running: 'active', succeeded: 'done', failed: 'failed', cancelled: 'failed', skipped: 'idle' };
/** What a folded branch shows: the most urgent thing inside it. */
const URGENCY: Status[] = ['failed', 'blocked', 'active', 'pending', 'done', 'idle'];
const clean = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

export function build(input: Input): { nodes: WNode[]; edges: WEdge[] } {
  const nodes: WNode[] = [{ id: 'project', kind: 'project', label: input.project.name, detail: input.project.dir, status: 'idle' }];
  const edges: WEdge[] = [];
  const has = new Set(['project']);
  const add = (n: WNode) => { if (!has.has(n.id)) { has.add(n.id); nodes.push(n); } };
  const code = input.code.filter((c) => !c.hidden && ['component', 'file', 'package', 'group', 'note'].includes(c.kind) && !/^g:(sessions|flows|milestones)$/.test(c.id));

  for (const s of input.sessions) {
    add({ id: `s:${s.id}`, kind: 'session', label: s.name, detail: `${s.terminals.length} terminal${s.terminals.length === 1 ? '' : 's'}`, status: 'idle', parent: 'project', ref: s.id });
    for (const t of s.terminals) {
      add({ id: `t:${t.id}`, kind: 'terminal', label: t.name, detail: t.cwd, status: t.busy ? 'active' : 'idle', parent: `s:${s.id}`, ref: t.id });
      if (t.agent) {
        const a = t.agent;
        add({ id: `a:${t.id}`, kind: 'agent', label: a.name, detail: a.status, status: agentStatus(a.status), parent: `t:${t.id}`, ref: t.id });
        for (const sub of a.subs) add({ id: `a:${sub.id}`, kind: 'agent', label: sub.name, detail: sub.task || sub.status, status: agentStatus(sub.status), parent: `a:${t.id}`, ref: t.id });
        if (a.task && !input.tasks.some((k) => k.surface === t.id)) add({ id: `now:${t.id}`, kind: 'task', label: a.task, detail: 'Current request', status: agentStatus(a.status), parent: `a:${t.id}`, ref: t.id });
      }
    }
  }

  const loose = input.tasks.filter((k) => !has.has(`t:${k.surface}`) && !has.has(`s:${k.session}`));
  if (loose.length) add({ id: 'g:tasks', kind: 'group', label: 'Project tasks', detail: `${loose.length} not tied to a session`, status: 'idle', parent: 'project' });
  for (const k of input.tasks) {
    const parent = has.has(`a:${k.surface}`) ? `a:${k.surface}` : has.has(`t:${k.surface}`) ? `t:${k.surface}` : has.has(`s:${k.session}`) ? `s:${k.session}` : 'g:tasks';
    add({ id: `k:${k.id}`, kind: 'task', label: k.title, detail: k.state === 'draft' ? 'Not started' : k.state, status: taskStatus[k.state], parent, ref: k.id });
  }
  for (const k of input.tasks) for (const d of k.deps) if (has.has(`k:${d}`)) edges.push({ id: `dep:${d}>${k.id}`, from: `k:${d}`, to: `k:${k.id}`, kind: 'depends', label: 'then', live: k.state === 'running' });

  if (code.length) {
    add({ id: 'g:code', kind: 'group', label: 'Codebase', detail: `${code.filter((c) => c.kind === 'component').length} parts`, status: 'idle', parent: 'project' });
    const ids = new Set(code.map((c) => c.id));
    for (const c of code) add({ id: `m:${c.id}`, kind: 'code', label: c.label, detail: c.detail, status: c.status === 'active' ? 'pending' : 'idle', parent: c.parent && ids.has(c.parent) ? `m:${c.parent}` : 'g:code', ref: c.id });
    const root = clean(input.project.dir);
    const parts = code.filter((c) => c.id.startsWith('c:')).map((c) => ({ id: c.id, path: c.id.slice(2).toLowerCase() })).sort((a, b) => b.path.length - a.path.length);
    for (const s of input.sessions) for (const t of s.terminals) {
      const cwd = clean(t.cwd);
      if (!cwd.startsWith(`${root}/`)) continue;
      const rel = cwd.slice(root.length + 1);
      const part = parts.find((p) => rel === p.path || rel.startsWith(`${p.path}/`));
      if (part) edges.push({ id: `in:${t.id}`, from: `t:${t.id}`, to: `m:${part.id}`, kind: 'works', label: 'works in', live: false });
    }
  }

  const pairs = new Map<string, WEdge>();
  for (const m of [...input.messages].sort((a, b) => a.time - b.time)) {
    const from = has.has(`t:${m.sender}`) ? `t:${m.sender}` : 'project';
    const to = m.target === 'all' ? 'project' : m.target.startsWith('session:') ? `s:${m.target.slice(8)}` : `t:${m.target}`;
    if (from === to || !has.has(to)) continue;
    const id = `msg:${from}>${to}`;
    pairs.set(id, { id, from, to, kind: 'message', label: m.type, live: input.now - m.time < 60_000 || (m.status === 'open' && (m.type === 'task' || m.type === 'request' || m.type === 'blocker')) });
  }
  edges.push(...pairs.values());
  return { nodes, edges };
}

export const BOX = { w: 208, h: 50, gapX: 56, gapY: 12 };

/** A tidy left-to-right tree: leaves take one row each, parents sit beside the middle of their children. */
export function place(nodes: WNode[], folded: Set<string>): { nodes: Placed[]; width: number; height: number } {
  const children = new Map<string, WNode[]>();
  for (const n of nodes) if (n.parent) (children.get(n.parent) ?? children.set(n.parent, []).get(n.parent)!).push(n);
  const out: Placed[] = [];
  let row = 0, deepest = 0;
  const worst = (n: WNode): Status => [n.status, ...(children.get(n.id) ?? []).map(worst)].sort((a, b) => URGENCY.indexOf(a) - URGENCY.indexOf(b))[0];
  const walk = (n: WNode, depth: number): number => {
    const kids = children.get(n.id) ?? [];
    deepest = Math.max(deepest, depth);
    const open = kids.length > 0 && !folded.has(n.id);
    const ys = open ? kids.map((k) => walk(k, depth + 1)) : [];
    const y = open ? (ys[0] + ys[ys.length - 1]) / 2 : row++ * (BOX.h + BOX.gapY);
    out.push({ ...n, status: open ? n.status : worst(n), x: depth * (BOX.w + BOX.gapX), y, depth, children: kids.length });
    return y;
  };
  if (nodes.length) walk(nodes[0], 0);
  return { nodes: out, width: (deepest + 1) * (BOX.w + BOX.gapX) - BOX.gapX, height: Math.max(BOX.h, row * (BOX.h + BOX.gapY) - BOX.gapY) };
}

/** A node with everything above, below and directly connected to it; the rest fades. */
export function related(nodes: WNode[], edges: WEdge[], id: string): Set<string> {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const out = new Set([id]);
  for (let at = by.get(id)?.parent; at; at = by.get(at)?.parent) out.add(at);
  const below = (p: string) => nodes.forEach((n) => { if (n.parent === p) { out.add(n.id); below(n.id); } });
  below(id);
  const own = new Set(out.size ? [...out] : []);
  for (const e of edges) {
    if (e.from === id || (own.has(e.from) && by.get(e.from)?.parent === id)) out.add(e.to);
    if (e.to === id || (own.has(e.to) && by.get(e.to)?.parent === id)) out.add(e.from);
  }
  return out;
}
