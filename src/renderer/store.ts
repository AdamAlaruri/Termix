// App state and the actions that change it.
import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import {
  Boot, defaultSettings, GitMeta, LayoutNode, Notification, PaneNode, Settings, Shell, Surface, SurfaceKind,
  SurfaceMeta, Workspace,
} from '../shared/types';
import { bridge } from './bridge';
import { addInbox } from './data';
import type { NoteCategory } from '../shared/types';
import * as layout from './layout';
import { uid } from './layout';
import { sectionOf } from './sections';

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
  workspaces: [] as Workspace[],
  activeWorkspace: '',
  sidebarVisible: true,
  notifications: [] as Notification[],
  meta: {} as Record<string, SurfaceMeta>,
  git: {} as Record<string, GitMeta>,
  agentState: {} as Record<string, string>,
  windowFocused: true,
  overlay: null as null | 'palette' | 'switcher' | 'search' | 'notifications',
  menu: null as null | { x: number; y: number; items: MenuItem[] },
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
  document.startViewTransition(() => flushSync(broadcast)).finished.finally(() => root.classList.remove('switching'));
}

export function emit(persist = true) {
  version++;
  render();
  if (persist && state.ready) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSession, 400);
  }
}

export function useStore() {
  useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => version);
  return state;
}

export function saveSession() {
  bridge.send('session:save', {
    version: 1,
    workspaces: state.workspaces,
    activeWorkspace: state.activeWorkspace,
    sidebarVisible: state.sidebarVisible,
  });
}

export function init(boot: Boot) {
  state.settings = boot.settings;
  state.shells = boot.shells;
  state.home = boot.home;
  state.windowsBuild = boot.windowsBuild;
  state.restored = boot.scrollback;
  state.alive = new Set(boot.alive);
  state.version = boot.version;
  if (boot.session) {
    state.workspaces = boot.session.workspaces.map((w) => ({ ...w, status: [], progress: undefined, log: undefined }));
    state.activeWorkspace = boot.session.activeWorkspace;
    state.sidebarVisible = boot.session.sidebarVisible;
    for (const w of state.workspaces) for (const s of Object.values(w.surfaces)) delete s.exitCode;
    if (!state.workspaces.some((w) => w.id === state.activeWorkspace)) state.activeWorkspace = state.workspaces[0].id;
  } else {
    createWorkspace({});
  }
  // Processes that are running but not in the saved layout (for example after a crash) get their own workspace.
  const orphans = boot.alive.filter((id) => !state.workspaces.some((w) => w.surfaces[id]));
  if (orphans.length) {
    const surfaces = Object.fromEntries(orphans.map((id) => [id, { id, kind: 'terminal' as const, title: '' }]));
    const pane: PaneNode = { type: 'pane', id: uid(), surfaces: orphans, active: orphans[0] };
    state.workspaces.push({ id: uid(), name: 'Recovered sessions', cwd: state.home, root: pane, focusedPane: pane.id, surfaces, status: [] });
  }
  state.ready = true;
  emit();
}

// ---- lookups ----

export const active = () => state.workspaces.find((w) => w.id === state.activeWorkspace)!;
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
  return p.slice(state.home.length + 1) || 'Home';
}

/** The last part of a path, used as a project's name. */
export function folderName(p?: string) {
  if (!p) return '';
  const trimmed = p.replace(/[\\/]+$/, '');
  if (trimmed === '~' || trimmed.toLowerCase() === state.home.toLowerCase()) return 'Home';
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

export function createWorkspace(opts: { name?: string; cwd?: string; shellId?: string; select?: boolean; profileId?: string }): Workspace {
  const current = state.workspaces.length ? focusedSurface() : undefined;
  const cwd = opts.cwd ?? current?.cwd ?? state.home;
  const shellId = opts.shellId ?? (state.settings.defaultShell || state.shells[0]?.id);
  const surface = makeSurface('terminal', { cwd, shellId, profileId: opts.profileId });
  const pane: PaneNode = { type: 'pane', id: uid(), surfaces: [surface.id], active: surface.id };
  const w: Workspace = {
    id: uid(), name: opts.name, cwd, shellId, root: pane, focusedPane: pane.id,
    surfaces: { [surface.id]: surface }, status: [],
  };
  const at = state.workspaces.findIndex((x) => x.id === state.activeWorkspace);
  state.workspaces.splice(at + 1 || state.workspaces.length, 0, w);
  if (opts.select !== false || !state.activeWorkspace) state.activeWorkspace = w.id;
  emit();
  return w;
}

export function closeWorkspace(id: string) {
  const i = state.workspaces.findIndex((w) => w.id === id);
  if (i < 0) return;
  state.workspaces.splice(i, 1);
  state.notifications = state.notifications.filter((n) => n.workspaceId !== id);
  if (state.activeWorkspace === id) state.activeWorkspace = state.workspaces[Math.min(i, state.workspaces.length - 1)]?.id ?? '';
  if (!state.workspaces.length) createWorkspace({ cwd: state.home });
  markSeen();
  emit();
}

export function selectWorkspace(id: string) {
  if (!workspace(id)) return;
  state.view = 'workspace';
  state.activeWorkspace = id;
  state.find = null;
  markSeen();
  emit();
}

export function stepWorkspace(delta: number) {
  const i = state.workspaces.findIndex((w) => w.id === state.activeWorkspace);
  selectWorkspace(state.workspaces[(i + delta + state.workspaces.length) % state.workspaces.length].id);
}

export function moveWorkspace(id: string, to: number) {
  const from = state.workspaces.findIndex((w) => w.id === id);
  if (from < 0) return;
  const [w] = state.workspaces.splice(from, 1);
  state.workspaces.splice(Math.max(0, Math.min(to, state.workspaces.length)), 0, w);
  emit();
}

/** Starred workspaces come first, then pinned ones. The list order is what the sidebar and Ctrl+1…9 use. */
function regroup() {
  const rank = (w: Workspace) => (w.starred ? 0 : w.pinned ? 1 : 2);
  state.workspaces = [...state.workspaces].sort((a, b) => rank(a) - rank(b));
}

export function togglePin(id: string) {
  const w = workspace(id);
  if (!w) return;
  w.pinned = !w.pinned;
  regroup();
  emit();
}

export function toggleStar(id: string) {
  const w = workspace(id);
  if (!w) return;
  w.starred = !w.starred;
  regroup();
  emit();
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
  if (Object.keys(w.surfaces).length === 1) return closeWorkspace(w.id);
  detach(w, pane, surfaceId);
  delete w.surfaces[surfaceId];
  markSeen();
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
  return state.windowFocused && !!w && focusedSurface(w)?.id === surfaceId;
};

export function notify(surfaceId: string, body: string, title?: string, category: NoteCategory = 'info', inbox = true) {
  const w = ownerOf(surfaceId);
  if (!w) return;
  const heading = title || workspaceTitle(w);
  const read = isWatched(surfaceId);
  state.notifications.unshift({ id: uid(), workspaceId: w.id, surfaceId, title: heading, body, time: Date.now(), read });
  state.notifications.length = Math.min(state.notifications.length, 200);
  state.flash[surfaceId] = Date.now();
  if (inbox) addInbox({ category, title: heading, body, workspaceId: w.id, surfaceId, read });
  if (!read && state.settings.reorderOnNotification && !w.pinned && !w.starred) {
    moveWorkspace(w.id, state.workspaces.filter((x) => x.pinned || x.starred).length);
  }
  if (!read && state.settings.desktopNotifications) bridge.send('notify', { title: heading, body, workspaceId: w.id, surfaceId });
  emit();
}

/** The surface the user is looking at has no unread notifications. */
export function markSeen() {
  if (!state.windowFocused || !state.workspaces.length) return;
  const id = focusedSurface()?.id;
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
