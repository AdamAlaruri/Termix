import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const layout = createRequire(import.meta.url)('../dist/layout.js');
const pane = (id) => ({ type: 'pane', id, surfaces: [id], active: id });

test('split, neighbour, resize and remove', () => {
  let root = layout.split(pane('a'), 'a', 'right', pane('b'));
  root = layout.split(root, 'b', 'down', pane('c'));
  assert.deepEqual(layout.panes(root).map((p) => p.id), ['a', 'b', 'c']);
  assert.equal(layout.neighbor(root, 'a', 'right'), 'b');
  assert.equal(layout.neighbor(root, 'b', 'down'), 'c');
  assert.equal(layout.neighbor(root, 'c', 'left'), 'a');
  assert.equal(layout.neighbor(root, 'a', 'left'), undefined);
  assert.equal(layout.nudge(root, 'a', 'right').ratio, 0.54);
  assert.deepEqual(layout.panes(layout.remove(root, 'b')).map((p) => p.id), ['a', 'c']);
  assert.equal(layout.remove(pane('a'), 'a'), undefined);
});

test('rectangles tile the area with 1px dividers', () => {
  const root = layout.split(pane('a'), 'a', 'right', pane('b'));
  const { panes, dividers } = layout.compute(root, { x: 0, y: 0, w: 801, h: 600 });
  assert.equal(panes[0].rect.w + dividers[0].rect.w + panes[1].rect.w, 801);
});

test('ratio stays usable', () => {
  const root = layout.split(pane('a'), 'a', 'down', pane('b'));
  assert.equal(layout.setRatio(root, root.id, 5).ratio, 0.9);
});

const canvas = createRequire(import.meta.url)('../dist/canvasModel.js');

test('tidying a workflow leaves no two steps overlapping', () => {
  for (const [name, make] of canvas.builtinTemplates) {
    const d = { id: 'd', name, pan: { x: 0, y: 0 }, zoom: 1, ...make() };
    canvas.autoLayout(d);
    for (const a of d.nodes) for (const b of d.nodes) {
      if (a !== b) assert.ok(Math.abs(a.x - b.x) >= canvas.NODE_W || Math.abs(a.y - b.y) >= canvas.NODE_H, name);
    }
  }
});

test('a dropped step settles clear of others and stages follow dependencies', () => {
  const a = canvas.node('worker', 'a', 0, 0), b = canvas.node('worker', 'b', 0, 0), c = canvas.node('worker', 'c', 500, 0);
  canvas.settle([a, b], b);
  assert.ok(b.y >= canvas.NODE_H);
  const edges = [{ id: '1', from: a.id, to: b.id, kind: 'depends' }, { id: '2', from: b.id, to: c.id, kind: 'depends' }];
  assert.deepEqual([...canvas.stages({ edges, nodes: [a, b, c] }).values()], [1, 2, 3]);
});

const orchestrate = createRequire(import.meta.url)('../dist/orchestrate.js');

test('an orchestrator plan is read without loops or dangling dependencies', () => {
  const plan = orchestrate.parsePlan('Here: {"summary":"s","tasks":[{"id":"a","title":"A","prompt":"p","deps":["b","zz"]},{"id":"b","title":"B","prompt":"p","deps":["a"],"context":true},{"id":"c","prompt":""}]} done');
  assert.deepEqual(plan.tasks.map((t) => [t.id, t.deps]), [['a', ['b']], ['b', []]]);
  assert.equal(plan.tasks[1].context, true);
  assert.throws(() => orchestrate.parsePlan('no plan here'));
});

test('tasks behind a failure are blocked', () => {
  const steps = [{ id: 'a', title: 'A', deps: [], group: 'one' }, { id: 'b', title: 'B', deps: ['a'], group: 'one' }, { id: 'c', title: 'C', deps: ['b'] }];
  const run = { a: { status: 'failed' }, b: { status: 'skipped' }, c: { status: 'pending' } };
  assert.equal(orchestrate.stateOf(steps[2], steps, run), 'blocked');
  assert.equal(orchestrate.stateOf(steps[2], steps, undefined), 'draft');
});

const workflow = createRequire(import.meta.url)('../dist/workflowModel.js');

test('one map holds sessions, terminals, agents, tasks, messages and code', () => {
  const graph = workflow.build({
    project: { id: 'p', name: 'App', dir: 'C:\\app' }, now: 100000,
    sessions: [{ id: 's1', name: 'front', terminals: [
      { id: 't1', name: 'one', cwd: 'C:\\app\\src', busy: false, agent: { id: 't1', name: 'Claude Code', status: 'Working', task: 'fix it', subs: [{ id: 'u1', name: 'helper', status: 'Waiting' }] } },
      { id: 't2', name: 'two', cwd: 'C:\\app', busy: false },
    ] }],
    tasks: [
      { id: 'a', title: 'A', state: 'succeeded', surface: 't1', deps: [] },
      { id: 'b', title: 'B', state: 'running', surface: 't2', deps: ['a'] },
      { id: 'c', title: 'C', state: 'draft', deps: [] },
    ],
    messages: [{ id: 'm', sender: 't1', target: 't2', type: 'info', text: 'x', time: 99000, status: 'open' }],
    code: [{ id: 'c:src', label: 'src', kind: 'component', detail: '', parent: 'root', status: '', hidden: false }],
  });
  const by = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.equal(by.get('a:u1').parent, 'a:t1');
  assert.equal(by.get('k:a').parent, 'a:t1');
  assert.equal(by.get('k:b').parent, 't:t2');
  assert.equal(by.get('k:c').parent, 'g:tasks');
  assert.equal(by.has('now:t1'), false, 'an assigned task replaces the current request');
  assert.deepEqual(graph.edges.map((e) => [e.kind, e.from, e.to]).sort(), [['depends', 'k:a', 'k:b'], ['message', 't:t1', 't:t2'], ['works', 't:t1', 'm:c:src']]);
  const board = workflow.place(graph.nodes, new Set(['s:s1']));
  assert.equal(board.nodes.some((n) => n.id === 't:t1'), false);
  assert.equal(board.nodes.find((n) => n.id === 's:s1').status, 'blocked', 'a folded branch shows what needs attention');
  for (const a of board.nodes) for (const b of board.nodes) if (a !== b) assert.ok(a.x !== b.x || Math.abs(a.y - b.y) >= workflow.BOX.h, a.id + ' overlaps ' + b.id);
  assert.ok(workflow.related(graph.nodes, graph.edges, 't:t1').has('t:t2'));
});

test('a drawing is checked against what was built, and code folds into its folders', () => {
  const nodes = [{ id: 'a', kind: 'worker', name: 'A' }, { id: 'b', kind: 'testing', name: 'B' }];
  const { tasks } = orchestrate.parsePlan('{"tasks":[{"id":"1","node":"a","prompt":"p"},{"id":"2","node":"b","prompt":"p","when":{"task":"1","contains":"GO"}}]}');
  assert.deepEqual(tasks[1].deps, ['1'], 'a branch waits for the task it looks at');
  assert.deepEqual(orchestrate.checkBuild(nodes, [{ from: 'a', to: 'b', kind: 'depends' }], tasks), []);
  assert.equal(orchestrate.checkBuild(nodes, [{ from: 'b', to: 'a', kind: 'depends' }], tasks).length, 1);
  assert.equal(orchestrate.checkBuild(nodes, [], tasks.slice(0, 1)).length, 1);
  const code = createRequire(import.meta.url)('../dist/codeModel.js');
  const files = [{ path: 'src/a.ts', lines: 1, symbols: [], imports: ['lib/b.ts'] }, { path: 'lib/b.ts', lines: 1, symbols: [], imports: [] }];
  assert.deepEqual(code.codeLinks(files, new Set(['src', 'lib'])), [{ from: 'src', to: 'lib', count: 1 }]);
  const tree = code.codeTree('p', files);
  assert.equal(tree.find((n) => n.id === 'src/a.ts').parent, 'src');
  assert.equal(createRequire(import.meta.url)('../dist/workflowModel.js').place(tree, new Set()).nodes.length, tree.length, 'every folder and file is laid out');
});

test('terminals of a team run form an even grid', () => {
  const shape = (n) => {
    const root = layout.grid([...Array(n)].map((_, i) => pane(`p${i}`)));
    const { panes } = layout.compute(root, { x: 0, y: 0, w: 1200, h: 900 });
    return [new Set(panes.map((p) => Math.round(p.rect.x / 20))).size, new Set(panes.map((p) => Math.round(p.rect.y / 20))).size, layout.panes(root).map((p) => p.id).join()];
  };
  assert.deepEqual(shape(1), [1, 1, 'p0']);
  assert.deepEqual(shape(2), [2, 1, 'p0,p1']);
  assert.deepEqual(shape(4), [2, 2, 'p0,p1,p2,p3']);
});

test('a team hands out only what is unblocked, within the limit', () => {
  const { nextUp, briefing } = createRequire(import.meta.url)('../dist/orchestrate.js');
  const t = (id, deps = [], state = 'waiting', when) => ({ id, title: id, deps, state, when });
  assert.deepEqual(nextUp([t('a'), t('b'), t('c', ['a'])], {}), { start: ['a', 'b'], skip: [], finished: false });
  assert.deepEqual(nextUp([t('a', [], 'working'), t('b')], {}, 1).start, []);
  assert.deepEqual(nextUp([t('a', [], 'failed'), t('b', ['a']), t('c', ['b'])], {}), { start: [], skip: ['b', 'c'], finished: true });
  const audit = [t('a', [], 'done'), t('fix', ['a'], 'waiting', { task: 'a', contains: 'FAIL' })];
  assert.deepEqual(nextUp(audit, { a: 'all pass' }).skip, ['fix']);
  assert.deepEqual(nextUp(audit, { a: 'fail: login' }).start, ['fix']);
  const told = briefing({ objective: 'x'.repeat(9000), title: 'Say "hi"', prompt: 'y'.repeat(9000), message: 'm1', results: [], team: [] });
  assert.ok(!told.includes('"') && !told.includes('\n') && told.length < 5000);
  assert.match(told, /termix msg done m1 /);
});
