// Pure split-tree functions.
import type { LayoutNode, PaneNode, SplitNode } from '../shared/types';

export interface Rect { x: number; y: number; w: number; h: number }
export interface PaneRect { pane: PaneNode; rect: Rect }
export interface DividerRect { split: SplitNode; rect: Rect; area: Rect }
export type Direction = 'left' | 'right' | 'up' | 'down';

export const uid = () => Math.random().toString(36).slice(2, 10);

export function panes(node: LayoutNode): PaneNode[] {
  return node.type === 'pane' ? [node] : [...panes(node.a), ...panes(node.b)];
}

function replace(node: LayoutNode, id: string, next: (n: LayoutNode) => LayoutNode): LayoutNode {
  if (node.id === id) return next(node);
  if (node.type === 'pane') return node;
  return { ...node, a: replace(node.a, id, next), b: replace(node.b, id, next) };
}

export function split(root: LayoutNode, paneId: string, direction: Direction, added: PaneNode): LayoutNode {
  const dir = direction === 'left' || direction === 'right' ? 'row' : 'col';
  const first = direction === 'left' || direction === 'up';
  return replace(root, paneId, (old) => ({ type: 'split', id: uid(), dir, ratio: 0.5, a: first ? added : old, b: first ? old : added }));
}

/** Removes a pane; its sibling takes the space. Returns undefined when it was the last one. */
export function remove(node: LayoutNode, paneId: string): LayoutNode | undefined {
  if (node.type === 'pane') return node.id === paneId ? undefined : node;
  const a = remove(node.a, paneId);
  const b = remove(node.b, paneId);
  if (!a) return b;
  if (!b) return a;
  return { ...node, a, b };
}

export function compute(node: LayoutNode, area: Rect, out: { panes: PaneRect[]; dividers: DividerRect[] } = { panes: [], dividers: [] }) {
  if (node.type === 'pane') {
    out.panes.push({ pane: node, rect: area });
    return out;
  }
  const row = node.dir === 'row';
  const size = (row ? area.w : area.h) - 1;
  const first = Math.round(size * node.ratio);
  const a = row ? { ...area, w: first } : { ...area, h: first };
  const d = row ? { x: area.x + first, y: area.y, w: 1, h: area.h } : { x: area.x, y: area.y + first, w: area.w, h: 1 };
  const b = row ? { ...area, x: area.x + first + 1, w: size - first } : { ...area, y: area.y + first + 1, h: size - first };
  compute(node.a, a, out);
  out.dividers.push({ split: node, rect: d, area });
  compute(node.b, b, out);
  return out;
}

export function neighbor(root: LayoutNode, paneId: string, direction: Direction): string | undefined {
  const all = compute(root, { x: 0, y: 0, w: 10000, h: 10000 }).panes;
  const from = all.find((p) => p.pane.id === paneId)?.rect;
  if (!from) return undefined;
  const horizontal = direction === 'left' || direction === 'right';
  let best: { id: string; gap: number; overlap: number } | undefined;
  for (const { pane, rect } of all) {
    if (pane.id === paneId) continue;
    const gap = direction === 'left' ? from.x - (rect.x + rect.w)
      : direction === 'right' ? rect.x - (from.x + from.w)
      : direction === 'up' ? from.y - (rect.y + rect.h)
      : rect.y - (from.y + from.h);
    if (gap < 0) continue;
    const overlap = horizontal
      ? Math.min(from.y + from.h, rect.y + rect.h) - Math.max(from.y, rect.y)
      : Math.min(from.x + from.w, rect.x + rect.w) - Math.max(from.x, rect.x);
    if (overlap <= 0) continue;
    if (!best || gap < best.gap || (gap === best.gap && overlap > best.overlap)) best = { id: pane.id, gap, overlap };
  }
  return best?.id;
}

/** Moves the closest divider on the matching axis in the given direction. */
export function nudge(root: LayoutNode, paneId: string, direction: Direction, step = 0.04): LayoutNode {
  const axis = direction === 'left' || direction === 'right' ? 'row' : 'col';
  const delta = direction === 'left' || direction === 'up' ? -step : step;
  let target: SplitNode | undefined;
  const find = (n: LayoutNode): boolean => {
    if (n.type === 'pane') return n.id === paneId;
    const inside = find(n.a) || find(n.b);
    if (inside && !target && n.dir === axis) target = n;
    return inside;
  };
  find(root);
  return target ? setRatio(root, target.id, target.ratio + delta) : root;
}

export function setRatio(root: LayoutNode, splitId: string, ratio: number): LayoutNode {
  return replace(root, splitId, (n) => ({ ...(n as SplitNode), ratio: Math.min(0.9, Math.max(0.1, ratio)) }));
}

/** Panes as an even grid, read left to right then top to bottom: as square as the count allows. */
export function grid(list: PaneNode[]): LayoutNode {
  const stack = (nodes: LayoutNode[], dir: 'row' | 'col'): LayoutNode =>
    nodes.length === 1 ? nodes[0] : { type: 'split', id: uid(), dir, ratio: 1 / nodes.length, a: nodes[0], b: stack(nodes.slice(1), dir) };
  const rows = Math.round(Math.sqrt(list.length)) || 1;
  const cols = Math.ceil(list.length / rows);
  return stack(Array.from({ length: Math.ceil(list.length / cols) }, (_, i) => stack(list.slice(i * cols, (i + 1) * cols), 'row')), 'col');
}
