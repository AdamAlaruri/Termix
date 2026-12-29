// Every project has its own color, taken from a calm palette and kept with the project.
import * as store from './store';

export const projectPalette: [string, string][] = [
  ['Blue', '#5b8def'], ['Violet', '#9d7ad8'], ['Teal', '#3fae9f'], ['Amber', '#d08a4e'], ['Rose', '#cf6a86'],
  ['Sage', '#7bab5a'], ['Cyan', '#4ea6c9'], ['Terracotta', '#c56f5c'], ['Periwinkle', '#8a8fd6'], ['Ochre', '#b89a4a'],
];

export const projectColor = (projectId?: string) => store.state.projects.find((p) => p.id === projectId)?.color || undefined;

const asked = new Set<string>();

// Sessions wear shades of their project's color: [lightness, hue] steps, the first being the color itself.
export const tones: [number, number][] = [[0, 0], [0.11, -14], [-0.1, 14], [0.17, 12], [-0.07, -20], [0.07, 22]];
export const shade = (color: string, tone: number) => `oklch(from ${color} calc(l + ${tones[tone][0]}) c calc(h + ${tones[tone][1]}))`;
const toneOf = (color?: string) => { const n = Number(color?.match(/^tone:(\d)$/)?.[1] ?? NaN); return n < tones.length ? n : undefined; };

export function sessionColor(w: { projectId: string; color?: string }) {
  const color = projectColor(w.projectId);
  return color && shade(color, toneOf(w.color) ?? 0);
}

/** Gives each session that has none the least used shade in its project, once, so it never shifts. */
export function assignSessionColors() {
  let changed = false;
  for (const w of store.state.workspaces) {
    if (toneOf(w.color) !== undefined) continue;
    const used = tones.map((_, i) => store.sessionsOf(w.projectId).filter((o) => toneOf(o.color) === i).length);
    w.color = `tone:${used.indexOf(Math.min(...used))}`;
    changed = true;
  }
  if (changed) store.emit();
}

/** Gives each project that has none the least used color, once. */
export function assignProjectColors() {
  const used = new Map(projectPalette.map(([, c]) => [c, 0]));
  for (const p of store.state.projects) if (used.has(p.color ?? '')) used.set(p.color!, used.get(p.color!)! + 1);
  for (const p of store.state.projects) {
    if (p.color || asked.has(p.id)) continue;
    const color = [...used].sort((a, b) => a[1] - b[1])[0][0];
    used.set(color, used.get(color)! + 1);
    asked.add(p.id);
    store.change({ op: 'projectUpdate', id: p.id, patch: { color } });
  }
}

/** The project an activity event happened in, found through its session. */
export function projectOfEvent(e: { workspaceId?: string; project?: string }) {
  const id = store.state.workspaces.find((w) => w.id === e.workspaceId)?.projectId;
  const dir = e.project?.toLowerCase();
  return store.state.projects.find((p) => p.id === id) ?? store.state.projects.find((p) => p.dir && dir?.startsWith(p.dir.toLowerCase()));
}
