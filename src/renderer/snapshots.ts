// Workspace snapshots: configuration only. Restoring does not resume processes that have ended.
import type { Workspace } from '../shared/types';
import { data, loadKv, save } from './data';
import { panes, uid } from './layout';
import * as store from './store';
import { emit, state } from './store';
import { svc } from './svc';

export interface SnapshotData {
  workspaces: Workspace[];
  activeWorkspace: string;
  diagrams: unknown[];
  workflows: unknown[];
  profiles: unknown[];
  terminalProfiles: unknown[];
  settings: unknown;
}

export const capture = (): SnapshotData => JSON.parse(JSON.stringify({
  workspaces: state.workspaces.map((w) => ({ ...w, status: [], progress: undefined, log: undefined })),
  activeWorkspace: state.activeWorkspace,
  diagrams: data.diagrams,
  workflows: data.workflows,
  profiles: data.profiles,
  terminalProfiles: data.terminalProfiles,
  settings: state.settings,
}));

let last = '';
export async function take(name: string, description = '', auto = false) {
  const body = JSON.stringify(capture());
  if (auto && body === last) return;
  last = body;
  await svc('snapshotAdd', { id: uid(), time: Date.now(), name, description, auto, data: body });
}

export async function load(id: string): Promise<SnapshotData> {
  return JSON.parse((await svc<{ data: string }>('snapshot', id)).data);
}

export async function restore(s: SnapshotData) {
  if (!s.workspaces?.length) throw new Error('not a workspace snapshot');
  // Tabs that survive keep their id, so their running process stays attached.
  const wanted = new Set(s.workspaces.map((w) => w.id));
  const removed = state.workspaces.filter((w) => !wanted.has(w.id)).map((w) => w.id);
  await store.change({ op: 'revive', ids: [...wanted] });
  const fallback = store.active()?.projectId ?? state.projects[0]?.id;
  if (!fallback) throw new Error('Create a project folder before restoring a snapshot');
  state.workspaces = s.workspaces.map((w) => ({ ...w, projectId: store.project(w.projectId) ? w.projectId : fallback, archived: false, status: [] }));
  state.activeWorkspace = state.workspaces.some((w) => w.id === s.activeWorkspace) ? s.activeWorkspace : state.workspaces[0].id;
  state.archived = state.archived.filter((w) => !wanted.has(w.id));
  for (const id of removed) await store.change({ op: 'sessionDelete', id });
  loadKv({ diagrams: s.diagrams, workflows: s.workflows, profiles: s.profiles, terminalProfiles: s.terminalProfiles });
  (['diagrams', 'workflows', 'profiles', 'terminalProfiles'] as const).forEach(save);
  state.view = 'workspace';
  emit();
}

export function compare(a: SnapshotData, b: SnapshotData): string[] {
  const out: string[] = [];
  const diff = <T extends { id: string }>(label: string, x: T[], y: T[], name: (i: T) => string) => {
    const before = new Map(x.map((i) => [i.id, i]));
    const after = new Map(y.map((i) => [i.id, i]));
    for (const [id, i] of after) {
      if (!before.has(id)) out.push(`+ ${label} ${name(i)}`);
      else if (JSON.stringify(before.get(id)) !== JSON.stringify(i)) out.push(`~ ${label} ${name(i)}`);
    }
    for (const [id, i] of before) if (!after.has(id)) out.push(`- ${label} ${name(i)}`);
  };
  const named = (i: any) => i.name || i.title || i.cwd || i.id;
  diff('workspace', a.workspaces, b.workspaces, named);
  const tabs = (s: SnapshotData) => s.workspaces.flatMap((w) => panes(w.root).flatMap((p) => p.surfaces.map((id) => w.surfaces[id])));
  diff('tab', tabs(a), tabs(b), (i) => i.customTitle || i.title || i.cwd || i.url || i.id);
  diff('diagram', a.diagrams as any[], b.diagrams as any[], named);
  diff('workflow', a.workflows as any[], b.workflows as any[], named);
  diff('profile', a.profiles as any[], b.profiles as any[], named);
  return out.length ? out : ['No differences.'];
}
