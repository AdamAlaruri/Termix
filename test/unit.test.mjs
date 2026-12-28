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
