// App state and the actions that change it.
import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import {
  Boot, defaultSettings, GitMeta, LayoutNode, Notification, PaneNode, Project, Settings, Shell, Surface, SurfaceKind,
  SurfaceMeta, Workspace, WorkspaceState,
} from '../shared/types';
import { bridge } from './bridge';
import type { NoteCategory } from '../shared/types';
import * as layout from './layout';
import { uid } from './layout';
import { sectionOf } from './sections';
import { svc } from './svc';

export interface MenuItem {
  label?: string;
  keys?: string;
  disabled?: boolean;
  swatch?: string;
  run?: () => void;
  sub?: MenuItem[];
}

export const state = {
  settings: defaultSettings as Settings,
  shells: [] as Shell[],
  home: '',
  windowsBuild: 0,
  projects: [] as Project[],
  /** Open sessions, in sidebar order. */
  workspaces: [] as Workspace[],
  archived: [] as Workspace[],
  activeWorkspace: '',
  /** Sessions whose terminals exist in this window. The others start when first opened. */
  opened: new Set<string>(),
  sidebarVisible: true,
  notifications: [] as Notification[],
  meta: {} as Record<string, SurfaceMeta>,
  git: {} as Record<string, GitMeta>,
  agentState: {} as Record<string, string>,
  windowFocused: true,
  overlay: null as null | 'palette' | 'switcher' | 'search' | 'notifications',
  menu: null as null | { x: number; y: number; items: MenuItem[] },
  /** The folder dialog: creating when it has no id, customizing otherwise. */
  folder: null as null | { id?: string },
  prompt: null as null | { title: string; value?: string; detail?: string; ok: (value: string) => void },
  find: null as null | string,
  flash: {} as Record<string, number>,
  restored: {} as Record<string, string>,
  ready: false,
  view: 'workspace',
  /** Surfaces whose processes were still running when the window opened. */
  alive: new Set<string>(),
  openFile: null as null | { path: string; line?: number },
  version: '',
};

let version = 0;
const listeners = new Set<() => void>();
let saveTimer: ReturnType<typeof setTimeout> | undefined;

let section = sectionOf(state.view);
const broadcast = () => listeners.forEach((l) => l());

/** The blur transition belongs to moving between major sections only; everything else renders at once. */
function render() {
  const next = sectionOf(state.view);
  const changed = next !== section;
  section = next;
  if (!changed || typeof document === 'undefined' || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return broadcast();
  const root = document.documentElement;
  root.classList.add('switching');
  const transition = document.startViewTransition(() => flushSync(broadcast));
  // A second switch before the first has drawn skips it; the browser reports that as a rejection.
  transition.ready.catch(() => {});
  transition.finished.finally(() => root.classList.remove('switching'));
}

export function emit(persist = true) {
  version++;
  if (state.activeWorkspace) state.opened.add(state.activeWorkspace);
  render();
  // Not restarted by later changes, or a chatty terminal would postpone saving for ever.
  if (persist && state.ready && saveTimer === undefined) saveTimer = setTimeout(saveSession, 400);
}

export function useStore() {
  useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => version);
  return state;
}

export function saveSession() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!state.ready) return;
  bridge.send('session:save', {
    sessions: [...state.workspaces, ...state.archived].map(({ status, progress, log, ...w }) => w),
    activeSession: state.activeWorkspace,
    sidebarVisible: state.sidebarVisible,
  });
}

/** Takes over what Rust decided, keeping the live objects so layouts and terminals are untouched. */
function adopt(next: WorkspaceState) {
  const live = new Map([...state.workspaces, ...state.archived].map((w) => [w.id, w]));
  const sessions = next.sessions.map((from) => {
    const w = live.get(from.id);
    if (!w) return { ...from, status: [] } as Workspace;
    Object.assign(w, { projectId: from.projectId, starred: from.starred, archived: from.archived, name: from.name, color: from.color });
    return w;
  });
  // Terminals of deleted or archived sessions that were never opened here may still run in the session host.
  const open = new Set(sessions.filter((w) => !w.archived).map((w) => w.id));
  for (const [id, w] of live) {
    if (open.has(id)) continue;
    state.opened.delete(id);
    for (const surface of Object.keys(w.surfaces)) {
      if (state.alive.delete(surface)) bridge.send('pty:kill', surface);
      delete state.agentState[surface];
    }
    state.notifications = state.notifications.filter((n) => n.workspaceId !== id);
  }
  const order = new Map(next.projects.map((p, i) => [p.id, i]));
  const hidden = new Set(next.projects.filter((p) => p.archived).map((p) => p.id));
  state.projects = next.projects;
  state.workspaces = sessions.filter((w) => !w.archived && !hidden.has(w.projectId)).sort((a, b) => order.get(a.projectId)! - order.get(b.projectId)!);
  state.archived = sessions.filter((w) => w.archived || hidden.has(w.projectId));
  state.activeWorkspace = next.activeSession;
}

/** A structural change. Rust applies it to the latest layouts and returns the result. */
export async function change(op: Record<string, unknown>): Promise<boolean> {
  saveSession();
  try {
    const next = await svc<WorkspaceState>('ws', op);
    adopt(next);
    state.find = null;
    emit();
    return true;
  } catch (e) {
    state.prompt = { title: 'That did not work', detail: (e as Error).message, ok: () => {} };
    emit(false);
    return false;
  }
}

export function init(boot: Boot) {
  state.settings = boot.settings;
  state.shells = boot.shells;
  state.home = boot.home;
  state.windowsBuild = boot.windowsBuild;
  state.restored = boot.scrollback;
  state.alive = new Set(boot.alive);
  state.version = boot.version;
  state.sidebarVisible = boot.workspace.sidebarVisible;
  adopt(boot.workspace);
  for (const w of [...state.workspaces, ...state.archived]) {
    for (const s of Object.values(w.surfaces)) delete s.exitCode;
    // Sessions with processes still running are attached at once, so their output and alerts arrive.
    if (Object.keys(w.surfaces).some((id) => state.alive.has(id))) state.opened.add(w.id);
  }
  // Processes that are running but not in the saved layout (for example after a crash) get their own session.
  const orphans = boot.alive.filter((id) => !ownerOf(id) && !state.archived.some((w) => w.surfaces[id]));
  if (orphans.length && state.workspaces.length) {
    const surfaces = Object.fromEntries(orphans.map((id) => [id, { id, kind: 'terminal' as const, title: '' }]));
    const pane: PaneNode = { type: 'pane', id: uid(), surfaces: orphans, active: orphans[0] };
    const id = uid();
    state.workspaces.push({ id, projectId: active().projectId, name: 'Recovered sessions', cwd: state.home, root: pane, focusedPane: pane.id, surfaces, status: [] });
    state.opened.add(id);
  }
  if (boot.notice) state.prompt = { title: 'Workspace recovered', detail: boot.notice, ok: () => {} };
  const view = active()?.view;
  if (view && sectionOf(view)) state.view = view;
  state.ready = true;
  emit();
}

// ---- lookups ----

export const active = () => state.workspaces.find((w) => w.id === state.activeWorkspace) ?? state.workspaces[0];
export const project = (id: string) => state.projects.find((p) => p.id === id);
export const activeProject = () => project(active()?.projectId ?? '')!;
/** False until the user has a project folder; most of the interface needs one. */
export const hasFolders = () => state.workspaces.length > 0;
export const sessionsOf = (projectId: string) => state.workspaces.filter((w) => w.projectId === projectId);
export const workspace = (id: string) => state.workspaces.find((w) => w.id === id);
export const ownerOf = (surfaceId: string) => state.workspaces.find((w) => w.surfaces[surfaceId]);
export const paneOf = (w: Workspace, surfaceId: string) => layout.panes(w.root).find((p) => p.surfaces.includes(surfaceId));
export const focusedPane = (w = active()) => layout.panes(w.root).find((p) => p.id === w.focusedPane) ?? layout.panes(w.root)[0];
export const focusedSurface = (w = active()): Surface => w.surfaces[focusedPane(w).active];

/** A path as shown in the interface: relative to the home folder. The real path is never changed. */
export function shortPath(p?: string) {
  if (!p) return '';
  const home = state.home.toLowerCase();
  if (!home || !(p.toLowerCase() === home || p.toLowerCase().startsWith(`${home}\\`))) return p;
  return `~${p.slice(state.home.length)}`;
}

/** The last part of a path, used as a project's name. */
export function folderName(p?: string) {
  if (!p) return '';
  const trimmed = p.replace(/[\\/]+$/, '');
  if (trimmed === '~') return '~';
  return trimmed.split(/[\\/]/).pop() || p;
}

/** Shells often report their directory as the title ("user@host: ~/x"); show the folder's name instead. */
function cleanTitle(title: string) {
  const path = title.replace(/^[^\s\\/]+@[^\s:]+:\s*/, '');
  return /^(~($|[\\/])|[A-Za-z]:[\\/]|\/)/.test(path) && !/\.exe$/i.test(path) ? folderName(path) : title;
}

export function surfaceTitle(s: Surface) {
  return s.customTitle || cleanTitle(s.title) || (s.kind === 'browser' ? 'New tab' : folderName(s.cwd) || 'Terminal');
}

export function workspaceTitle(w: Workspace) {
  return w.name || surfaceTitle(focusedSurface(w));
}

export const unread = (filter: (n: Notification) => boolean) => state.notifications.filter((n) => !n.read && filter(n)).length;

// ---- workspaces ----

function makeSurface(kind: SurfaceKind, init: Partial<Surface>): Surface {
  return { id: uid(), kind, title: '', ...init };
}

export function createWorkspace(opts: { name?: string; cwd?: string; shellId?: string; select?: boolean; profileId?: string; projectId?: string }): Workspace {
  const current = state.workspaces.length ? focusedSurface() : undefined;
  const owner = project(opts.projectId ?? active()?.projectId ?? '');
  if (!owner) throw new Error('Create a project folder first');
  const cwd = opts.cwd ?? (opts.projectId ? owner.dir : current?.cwd) ?? state.home;
  const shellId = opts.shellId ?? (state.settings.defaultShell || state.shells[0]?.id);
  const surface = makeSurface('terminal', { cwd, shellId, profileId: opts.profileId });
  const pane: PaneNode = { type: 'pane', id: uid(), surfaces: [surface.id], active: surface.id };
  const w: Workspace = {
    id: uid(), projectId: owner.id, name: opts.name ?? `Session ${sessionsOf(owner.id).length + 1}`, cwd, shellId, root: pane,
    focusedPane: pane.id, surfaces: { [surface.id]: surface }, status: [],
  };
  // Kept beside its siblings, in the order Rust will save them.
  const last = state.workspaces.map((x) => x.projectId).lastIndexOf(owner.id);
  state.workspaces.splice(last < 0 ? state.workspaces.length : last + 1, 0, w);
  owner.expanded = true;
  state.opened.add(w.id);
  if (opts.select !== false) { state.activeWorkspace = w.id; state.view = 'workspace'; }
  emit();
  return w;
}

export const closeWorkspace = (id: string) => change({ op: 'sessionDelete', id });

export function selectWorkspace(id: string, view?: string) {
  const w = workspace(id);
  if (!w) return;
  // Each session comes back on the panel it was left on.
  if (state.workspaces.some((x) => x.id === state.activeWorkspace)) active().view = state.view;
  state.activeWorkspace = id;
  const next = view ?? w.view ?? 'workspace';
  state.view = sectionOf(next) ? next : 'workspace';
  state.find = null;
  state.menu = null;
  markSeen();
  emit();
}

export function stepWorkspace(delta: number) {
  const i = state.workspaces.findIndex((w) => w.id === state.activeWorkspace);
  selectWorkspace(state.workspaces[(i + delta + state.workspaces.length) % state.workspaces.length].id);
}

/** `to` is a position among the sessions of the same project. */
export const moveWorkspace = (id: string, to: number) => change({ op: 'sessionMove', id, to: Math.max(0, to) });

export function togglePin(id: string) {
  const w = workspace(id);
  if (!w) return;
  w.pinned = !w.pinned;
  emit();
}

export function toggleStar(id: string) {
  const w = workspace(id);
  if (w) change({ op: 'sessionUpdate', id, patch: { starred: !w.starred } });
}

// ---- panes and surfaces ----

export interface SurfaceOptions { paneId?: string; workspaceId?: string; url?: string; cwd?: string; shellId?: string; index?: number; profileId?: string; agentProfileId?: string; startCommand?: string }

export function addSurface(kind: SurfaceKind, opts: SurfaceOptions = {}): Surface {
  const w = (opts.workspaceId && workspace(opts.workspaceId)) || active();
  const pane = layout.panes(w.root).find((p) => p.id === opts.paneId) ?? focusedPane(w);
  const from = w.surfaces[pane.active];
  const surface = makeSurface(kind, {
    cwd: opts.cwd ?? from?.cwd ?? w.cwd,
    shellId: opts.shellId ?? from?.shellId ?? w.shellId,
    url: opts.url,
    profileId: opts.profileId,
    agentProfileId: opts.agentProfileId,
    startCommand: opts.startCommand,
  });
  w.surfaces[surface.id] = surface;
  state.opened.add(w.id);
  pane.surfaces.splice(opts.index ?? pane.surfaces.indexOf(pane.active) + 1, 0, surface.id);
  pane.active = surface.id;
  w.focusedPane = pane.id;
  emit();
  return surface;
}

export function splitPane(direction: layout.Direction, kind: SurfaceKind = 'terminal', opts: SurfaceOptions = {}): Surface {
  const w = (opts.workspaceId && workspace(opts.workspaceId)) || active();
  const target = layout.panes(w.root).find((p) => p.id === opts.paneId) ?? focusedPane(w);
  const from = w.surfaces[target.active];
  const surface = makeSurface(kind, {
    cwd: opts.cwd ?? from?.cwd ?? w.cwd, shellId: opts.shellId ?? from?.shellId ?? w.shellId, url: opts.url,
    profileId: opts.profileId, agentProfileId: opts.agentProfileId, startCommand: opts.startCommand,
  });
  w.surfaces[surface.id] = surface;
  state.opened.add(w.id);
  const pane: PaneNode = { type: 'pane', id: uid(), surfaces: [surface.id], active: surface.id };
  w.root = layout.split(w.root, target.id, direction, pane);
  w.focusedPane = pane.id;
  w.zoomedPane = undefined;
  emit();
  return surface;
}

function detach(w: Workspace, pane: PaneNode, surfaceId: string) {
  const i = pane.surfaces.indexOf(surfaceId);
  pane.surfaces.splice(i, 1);
  if (pane.active === surfaceId) pane.active = pane.surfaces[Math.min(i, pane.surfaces.length - 1)];
  if (pane.surfaces.length) return;
  const root = layout.remove(w.root, pane.id) as LayoutNode | undefined;
  if (!root) return;
  w.root = root;
  if (w.zoomedPane === pane.id) w.zoomedPane = undefined;
  if (w.focusedPane === pane.id) w.focusedPane = layout.panes(root)[0].id;
}

export function closeSurface(surfaceId: string) {
  const w = ownerOf(surfaceId);
  const pane = w && paneOf(w, surfaceId);
  if (!w || !pane) return;
  state.notifications = state.notifications.filter((n) => n.surfaceId !== surfaceId);
  delete state.agentState[surfaceId];
  if (state.find === surfaceId) state.find = null;
  // Remembered so it can be reopened with its folder, shell and recent output.
  w.closed = [...(w.closed ?? []), { surface: { ...w.surfaces[surfaceId] }, text: snapshotText(surfaceId) }].slice(-10);
  // A session always has a terminal: closing the last one opens a fresh one in its place.
  if (Object.keys(w.surfaces).length === 1) addSurface('terminal', { workspaceId: w.id, paneId: pane.id, cwd: project(w.projectId)?.dir });
  detach(w, pane, surfaceId);
  delete w.surfaces[surfaceId];
  markSeen();
  emit();
}

/** Set by the terminal layer: the recent output of a live terminal. */
let snapshotText = (_surfaceId: string): string | undefined => undefined;
export const onSnapshot = (fn: typeof snapshotText) => { snapshotText = fn; };

export function reopenClosed(workspaceId = state.activeWorkspace) {
  const w = workspace(workspaceId);
  const last = w?.closed?.pop();
  if (!w || !last) return;
  const { surface } = last;
  const added = addSurface(surface.kind, { workspaceId: w.id, cwd: surface.cwd, shellId: surface.shellId, url: surface.url, profileId: surface.profileId, agentProfileId: surface.agentProfileId });
  added.customTitle = surface.customTitle;
  added.resume = surface.resume;
  if (last.text) state.restored[added.id] = last.text;
  emit();
}

/** Asks first when something is still running in the terminals being closed. */
export function requestClose(surfaceIds: string[], then: () => void) {
  const busy = surfaceIds.filter((id) => state.meta[id]?.busy);
  if (!busy.length) return then();
  const what = state.meta[busy[0]].agent ?? 'A process';
  state.prompt = { title: 'Close terminal?', detail: `${what} is still running${busy.length > 1 ? ` (and ${busy.length - 1} more)` : ''}. Closing ends it.`, ok: then };
  emit(false);
}

export function selectSurface(surfaceId: string) {
  const w = ownerOf(surfaceId);
  const pane = w && paneOf(w, surfaceId);
  if (!w || !pane) return;
  state.view = 'workspace';
  state.activeWorkspace = w.id;
  state.opened.add(w.id);
  pane.active = surfaceId;
  w.focusedPane = pane.id;
  if (w.zoomedPane && w.zoomedPane !== pane.id) w.zoomedPane = undefined;
  markSeen();
  emit();
}

export function focusPane(paneId: string) {
  const w = active();
  if (w.focusedPane === paneId) return;
  w.focusedPane = paneId;
  markSeen();
  emit();
}

export function moveSurface(surfaceId: string, toPaneId: string, index?: number) {
  const w = ownerOf(surfaceId);
  const from = w && paneOf(w, surfaceId);
  const to = w && layout.panes(w.root).find((p) => p.id === toPaneId);
  if (!w || !from || !to) return;
  if (from === to) {
    const old = from.surfaces.indexOf(surfaceId);
    let at = index ?? from.surfaces.length;
    if (at > old) at--;
    from.surfaces.splice(old, 1);
    from.surfaces.splice(at, 0, surfaceId);
  } else {
    to.surfaces.splice(index ?? to.surfaces.length, 0, surfaceId);
    detach(w, from, surfaceId);
    to.active = surfaceId;
    w.focusedPane = to.id;
  }
  emit();
}

export function toggleZoom(paneId = active().focusedPane) {
  const w = active();
  w.zoomedPane = w.zoomedPane ? undefined : layout.panes(w.root).length > 1 ? paneId : undefined;
  emit();
}

export function focusDirection(direction: layout.Direction) {
  const w = active();
  const next = layout.neighbor(w.root, w.focusedPane, direction);
  if (!next) return;
  if (w.zoomedPane) w.zoomedPane = next;
  focusPane(next);
}

/** Moves a tab to another workspace. Its process keeps running. */
export function moveToWorkspace(surfaceId: string, workspaceId: string) {
  const from = ownerOf(surfaceId);
  const to = workspace(workspaceId);
  const pane = from && paneOf(from, surfaceId);
  if (!from || !to || !pane || from === to || Object.keys(from.surfaces).length === 1) return;
  to.surfaces[surfaceId] = from.surfaces[surfaceId];
  const target = focusedPane(to);
  target.surfaces.push(surfaceId);
  detach(from, pane, surfaceId);
  delete from.surfaces[surfaceId];
  emit();
}

/** Drops a tab on the edge of a pane, splitting it. */
export function dockSurface(surfaceId: string, paneId: string, direction: layout.Direction) {
  const w = ownerOf(surfaceId);
  const from = w && paneOf(w, surfaceId);
  const target = w && layout.panes(w.root).find((p) => p.id === paneId);
  if (!w || !from || !target || (from === target && from.surfaces.length === 1)) return;
  const pane: PaneNode = { type: 'pane', id: uid(), surfaces: [surfaceId], active: surfaceId };
  detach(w, from, surfaceId);
  w.root = layout.split(w.root, target.id, direction, pane);
  w.focusedPane = pane.id;
  emit();
}

export function patchSurface(surfaceId: string, patch: Partial<Surface>) {
  const s = ownerOf(surfaceId)?.surfaces[surfaceId];
  if (!s) return;
  const changed = (Object.keys(patch) as (keyof Surface)[]).some((k) => s[k] !== patch[k]);
  if (!changed) return;
  Object.assign(s, patch);
  emit();
}

// ---- notifications ----

const isWatched = (surfaceId: string) => {
  const w = active();
  return state.windowFocused && !!w && focusedSurface(w).id === surfaceId;
};

export function notify(surfaceId: string, body: string, title?: string, category: NoteCategory = 'info') {
  const w = ownerOf(surfaceId);
  if (!w) return;
  const heading = title || workspaceTitle(w);
  const read = isWatched(surfaceId);
  state.notifications.unshift({ id: uid(), workspaceId: w.id, surfaceId, title: heading, body, time: Date.now(), read });
  state.notifications.length = Math.min(state.notifications.length, 200);
  state.flash[surfaceId] = Date.now();
  if (!read && state.settings.reorderOnNotification && !w.pinned && !w.starred && sessionsOf(w.projectId)[0] !== w) moveWorkspace(w.id, 0);
  if (!read && state.settings.desktopNotifications) bridge.send('notify', { title: heading, body, workspaceId: w.id, surfaceId });
  emit();
}

/** A notification that belongs to no terminal. */
export function announce(title: string, body: string) {
  state.notifications.unshift({ id: uid(), workspaceId: '', surfaceId: '', title, body, time: Date.now(), read: false });
  state.notifications.length = Math.min(state.notifications.length, 200);
  emit();
}

/** The surface the user is looking at has no unread notifications. */
export function markSeen() {
  if (!state.windowFocused || !state.workspaces.length) return;
  const id = focusedSurface().id;
  for (const n of state.notifications) if (n.surfaceId === id) n.read = true;
}

export function markWorkspace(id: string, read: boolean) {
  if (read) for (const n of state.notifications) { if (n.workspaceId === id) n.read = true; }
  else {
    const w = workspace(id)!;
    state.notifications.unshift({ id: uid(), workspaceId: id, surfaceId: focusedSurface(w).id, title: workspaceTitle(w), body: 'Marked as unread', time: Date.now(), read: false });
  }
  emit();
}

export function jumpToUnread() {
  const n = state.notifications.find((x) => !x.read);
  if (!n) return;
  state.overlay = null;
  n.read = true;
  selectSurface(n.surfaceId);
  state.flash[n.surfaceId] = Date.now();
  emit();
}

export function updateSettings(patch: Partial<Settings>, persist = true) {
  state.settings = { ...state.settings, ...patch };
  if (persist) bridge.send('settings:save', state.settings);
  emit(false);
}
