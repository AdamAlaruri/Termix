// Short in-memory history of measured CPU and memory per project folder.
import type { SurfaceMeta } from '../shared/types';
import * as store from './store';

export interface Sample { time: number; total: { cpu: number; mem: number }; projects: Record<string, { cpu: number; mem: number }> }
export const samples: Sample[] = [];
export const activity: Record<string, number> = {};

export function sample(meta: Record<string, SurfaceMeta>) {
  const s: Sample = { time: Date.now(), total: { cpu: 0, mem: 0 }, projects: {} };
  for (const [id, m] of Object.entries(meta)) {
    const cwd = store.ownerOf(id)?.surfaces[id]?.cwd ?? 'unknown';
    const p = (s.projects[cwd] ??= { cpu: 0, mem: 0 });
    p.cpu += m.cpu;
    p.mem += m.mem;
    s.total.cpu += m.cpu;
    s.total.mem += m.mem;
  }
  samples.push(s);
  if (samples.length > 400) samples.shift();
}
