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

const workflow = createRequire(import.meta.url)('../dist/workflowModel.js');

test('one map holds sessions, terminals, agents, messages and code', () => {
  const graph = workflow.build({
    project: { id: 'p', name: 'App', dir: 'C:\\app' }, now: 100000,
    sessions: [{ id: 's1', name: 'front', terminals: [
      { id: 't1', name: 'one', cwd: 'C:\\app\\src', busy: false, agent: { id: 't1', name: 'Claude Code', status: 'Working', task: 'fix it', subs: [{ id: 'u1', name: 'helper', status: 'Waiting' }] } },
      { id: 't2', name: 'two', cwd: 'C:\\app', busy: false },
    ] }],
    messages: [{ id: 'm', sender: 't1', target: 't2', type: 'info', text: 'x', time: 99000, status: 'open' }],
    code: [{ id: 'c:src', label: 'src', kind: 'component', detail: '', parent: 'root', status: '', hidden: false }],
  });
  const by = new Map(graph.nodes.map((n) => [n.id, n]));
  assert.equal(by.get('a:u1').parent, 'a:t1');
  assert.equal(graph.nodes.some((n) => n.kind === 'task'), false, 'no work or step sections');
  assert.deepEqual(graph.edges.map((e) => [e.kind, e.from, e.to]).sort(), [['message', 't:t1', 't:t2'], ['works', 't:t1', 'm:c:src']]);
  const board = workflow.place(graph.nodes, new Set(['s:s1']));
  assert.equal(board.nodes.some((n) => n.id === 't:t1'), false);
  assert.equal(board.nodes.find((n) => n.id === 's:s1').status, 'blocked', 'a folded branch shows what needs attention');
  for (const a of board.nodes) for (const b of board.nodes) if (a !== b) assert.ok(a.x !== b.x || Math.abs(a.y - b.y) >= workflow.BOX.h, a.id + ' overlaps ' + b.id);
  assert.ok(workflow.related(graph.nodes, graph.edges, 't:t1').has('t:t2'));
});

test('code folds into its folders', () => {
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
