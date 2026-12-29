// Pure diagram operations: templates, auto layout, visibility and conversion to a workflow.
import type { CanvasEdge, CanvasNode, Diagram, NodeKind, Workflow } from '../../shared/types';
import { uid } from '../layout';

export const NODE_W = 240;
export const NODE_H = 128;
const GAP_X = 120;
const GAP_Y = 44;
export const GRID = 20;

export const kinds: [NodeKind, string, string][] = [
  ['project', 'Project', '#62b6f0'], ['orchestrator', 'Orchestrator', '#c3a6f5'], ['manager', 'Manager agent', '#8cb6ff'], ['worker', 'Worker agent', '#8fc56b'],
  ['terminal', 'Terminal', '#a3a39e'], ['researcher', 'Researcher', '#80dfe9'], ['testing', 'Testing agent', '#f0d27a'], ['git', 'Git repository', '#e5677a'],
  ['workflow', 'Workflow', '#e3a44a'], ['custom', 'Custom', '#d4d4ce'], ['group', 'Group', '#73736e'],
];

export const node = (kind: NodeKind, name: string, x: number, y: number, extra: Partial<CanvasNode> = {}): CanvasNode =>
  ({ id: uid(), kind, name, x, y, ...(kind === 'group' ? { w: 420, h: 260 } : {}), ...extra });
const edge = (from: CanvasNode, to: CanvasNode, kind: CanvasEdge['kind'] = 'parent'): CanvasEdge => ({ id: uid(), from: from.id, to: to.id, kind });

type Built = { nodes: CanvasNode[]; edges: CanvasEdge[] };

/** Columns run left to right, the order in which steps execute. */
function team(levels: [NodeKind, string][][], kind: CanvasEdge['kind'], x = 0, y = 0): Built {
  const rows = levels.map((row, r) => row.map(([k, name], i) => node(k, name, x + r * (NODE_W + GAP_X), y + (i - (row.length - 1) / 2) * (NODE_H + GAP_Y))));
  const edges: CanvasEdge[] = [];
  for (let r = 1; r < rows.length; r++) rows[r].forEach((n, i) => edges.push(edge(rows[r - 1][Math.floor(i * rows[r - 1].length / rows[r].length)], n, kind)));
  return { nodes: rows.flat(), edges };
}

export const builtinTemplates: [string, () => Built][] = [
  ['Manager → Workers', () => team([[['manager', 'Manager']], [['worker', 'Worker 1'], ['worker', 'Worker 2'], ['worker', 'Worker 3']]], 'depends')],
  ['Researcher → Analyst → Developer', () => team([[['researcher', 'Researcher']], [['worker', 'Analyst']], [['worker', 'Developer']]], 'depends')],
  ['Supervisor → Supervisors → Workers', () => team([[['orchestrator', 'Supervisor']], [['manager', 'Supervisor A'], ['manager', 'Supervisor B']], [['worker', 'Worker A1'], ['worker', 'Worker A2'], ['worker', 'Worker B1'], ['worker', 'Worker B2']]], 'depends')],
  ['Parallel execution', () => {
    const t = team([[['worker', 'Task A'], ['worker', 'Task B'], ['worker', 'Task C']]], 'depends');
    const join = node('manager', 'Combine results', NODE_W + GAP_X, 0);
    return { nodes: [...t.nodes, join], edges: t.nodes.map((n) => edge(n, join, 'depends')) };
  }],
  ['Sequential execution', () => team([[['worker', 'Step 1']], [['worker', 'Step 2']], [['testing', 'Verify']]], 'depends')],
  ['Independent agents', () => team([[['worker', 'Agent A'], ['worker', 'Agent B'], ['worker', 'Agent C']]], 'depends')],
  ['Custom hierarchy', () => team([[['custom', 'Root']]], 'parent')],
];

/** Fresh ids for a copy of some nodes and the edges between them. */
export function clone(nodes: CanvasNode[], edges: CanvasEdge[], dx: number, dy: number): Built {
  const ids = new Map(nodes.map((n) => [n.id, uid()]));
  return {
    nodes: nodes.map((n) => ({ ...n, id: ids.get(n.id)!, x: n.x + dx, y: n.y + dy, parentId: n.parentId && ids.get(n.parentId), surfaceId: undefined, status: undefined, message: undefined })),
    edges: edges.filter((e) => ids.has(e.from) && ids.has(e.to)).map((e) => ({ ...e, id: uid(), from: ids.get(e.from)!, to: ids.get(e.to)! })),
  };
}

/** Layers nodes by longest path from a root, then centres each layer. */
export function autoLayout(d: Diagram) {
  const items = d.nodes.filter((n) => n.kind !== 'group');
  const depth = new Map(items.map((n) => [n.id, 0]));
  for (let pass = 0; pass < items.length; pass++) {
    let moved = false;
    for (const e of d.edges) {
      if (!depth.has(e.from) || !depth.has(e.to)) continue;
      const want = depth.get(e.from)! + 1;
      if (want > depth.get(e.to)! && want < items.length) { depth.set(e.to, want); moved = true; }
    }
    if (!moved) break;
  }
  const layers: CanvasNode[][] = Array.from({ length: Math.max(0, ...depth.values()) + 1 }, () => []);
  for (const n of [...items].sort((a, b) => a.y - b.y)) layers[depth.get(n.id)!].push(n);
  // Order each column by the average position of its neighbours, which untangles most crossing lines.
  const row = new Map<string, number>();
  const index = () => layers.forEach((l) => l.forEach((n, i) => row.set(n.id, i - (l.length - 1) / 2)));
  index();
  for (let sweep = 0; sweep < 4; sweep++) {
    const forward = sweep % 2 === 0;
    for (const layer of forward ? layers : [...layers].reverse()) {
      const weight = new Map(layer.map((n) => {
        const near = d.edges.filter((e) => (forward ? e.to : e.from) === n.id).map((e) => row.get(forward ? e.from : e.to)).filter((v) => v !== undefined) as number[];
        return [n.id, near.length ? near.reduce((a, b) => a + b, 0) / near.length : row.get(n.id)!];
      }));
      layer.sort((a, b) => weight.get(a.id)! - weight.get(b.id)!);
      index();
    }
  }
  layers.forEach((layer, r) => layer.forEach((n, i) => {
    n.x = r * (NODE_W + GAP_X);
    n.y = Math.round(((i - (layer.length - 1) / 2) * (NODE_H + GAP_Y)) / GRID) * GRID;
    n.parentId = undefined;
  }));
}

/** Moves a node down until it covers no other step. */
export function settle(nodes: CanvasNode[], n: CanvasNode) {
  const covers = (o: CanvasNode) => o !== n && o.kind !== 'group' && Math.abs(o.x - n.x) < NODE_W + 12 && Math.abs(o.y - n.y) < NODE_H + 12;
  while (n.kind !== 'group' && nodes.some(covers)) n.y += GRID;
}

/** Execution stage of each step joined by dependencies: 1 runs first. */
export function stages(d: Diagram): Map<string, number> {
  const linked = d.edges.filter((e) => e.kind === 'depends');
  const stage = new Map(linked.flatMap((e) => [[e.from, 1], [e.to, 1]] as [string, number][]));
  for (let pass = 0; pass < stage.size; pass++) {
    let moved = false;
    for (const e of linked) {
      const want = stage.get(e.from)! + 1;
      if (want > stage.get(e.to)! && want <= stage.size) { stage.set(e.to, want); moved = true; }
    }
    if (!moved) break;
  }
  return stage;
}

export function hiddenNodes(d: Diagram): Set<string> {
  const hidden = new Set<string>();
  const queue = d.nodes.filter((n) => n.collapsed).map((n) => n.id);
  while (queue.length) {
    const id = queue.pop()!;
    const next = [...d.edges.filter((e) => e.kind === 'parent' && e.from === id).map((e) => e.to), ...d.nodes.filter((n) => n.parentId === id).map((n) => n.id)];
    for (const n of next) if (!hidden.has(n)) { hidden.add(n); queue.push(n); }
  }
  return hidden;
}

/** Turns a task list saved by the former Workflows screen into a diagram. */
export function fromWorkflow(w: Workflow): Diagram {
  const d: Diagram = {
    id: w.id, name: w.name, pan: { x: 80, y: 300 }, zoom: 1,
    nodes: w.tasks.map((t) => node(t.kind === 'shell' ? 'terminal' : 'worker', t.title, 0, 0, {
      id: t.id, profileId: t.profileId, project: t.cwd, retries: t.retries, expect: t.expect, timeoutMin: t.timeoutMin,
      ...(t.kind === 'shell' ? { command: t.input } : { prompt: t.input }),
    })),
    edges: w.tasks.flatMap((t) => t.deps.map((dep) => ({ id: uid(), from: dep, to: t.id, kind: 'depends' as const }))),
  };
  autoLayout(d);
  return d;
}

/** Only nodes with a prompt or a command execute; only "depends" edges order them. */
export function toWorkflow(d: Diagram): Workflow {
  const runnable = d.nodes.filter((n) => n.prompt?.trim() || n.command?.trim());
  const ids = new Set(runnable.map((n) => n.id));
  const depsOf = (id: string, seen = new Set<string>()): string[] => d.edges.filter((e) => e.kind === 'depends' && e.to === id).flatMap((e) => {
    if (ids.has(e.from)) return [e.from];
    if (seen.has(e.from)) return [];
    seen.add(e.from);
    return depsOf(e.from, seen);
  });
  return {
    id: d.id, name: d.name, projectId: d.projectId,
    tasks: runnable.map((n) => ({
      id: n.id, title: n.name, kind: n.command?.trim() ? 'shell' : 'agent', profileId: n.profileId,
      input: (n.command?.trim() || n.prompt)!, cwd: n.project, deps: [...new Set(depsOf(n.id))], when: n.when, retries: n.retries ?? 0, expect: n.expect, timeoutMin: n.timeoutMin,
    })),
  };
}
