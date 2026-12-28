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
