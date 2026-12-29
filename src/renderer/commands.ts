import { bridge } from './bridge';
import * as snapshots from './snapshots';
import * as layout from './layout';
import * as store from './store';
import { active, emit, state } from './store';
import { terminals } from './terminals';

export interface Command { id: string; title: string; run: () => void; hidden?: boolean }

export function renameWorkspace(id: string) {
  const w = store.workspace(id)!;
  state.prompt = { title: 'Rename session', value: store.workspaceTitle(w), ok: (v) => { w.name = v.trim() || undefined; emit(); } };
  emit(false);
}

export function renameSurface(id: string) {
  const s = store.ownerOf(id)!.surfaces[id];
  state.prompt = { title: 'Rename tab', value: store.surfaceTitle(s), ok: (v) => { s.customTitle = v.trim() || undefined; emit(); } };
  emit(false);
}

export function closeWorkspaces(ids: string[]) {
  const list = ids.map((id) => store.workspace(id)).filter((w) => !!w);
  if (!list.length) return;
  const busy = list.some((w) => Object.keys(w.surfaces).some((id) => state.meta[id]?.busy));
  state.prompt = {
    title: list.length > 1 ? `Delete ${list.length} sessions?` : `Delete "${store.workspaceTitle(list[0])}"?`,
    detail: `Its terminals are closed and its layout and map are removed. Files on disk are not touched.${busy ? ' Something is still running and will be ended.' : ''} Archive instead to keep it.`,
    ok: async () => { for (const w of list) await store.closeWorkspace(w.id); },
  };
  emit(false);
}

/** Opens the folder dialog, to create a folder or to customize one. */
export function folderDialog(id?: string) {
  state.folder = { id };
  state.overlay = null;
  state.menu = null;
  emit(false);
}

export function closeSurfaces(ids: string[]) {
  store.requestClose(ids, () => ids.forEach((id) => store.closeSurface(id)));
}

function stepSurface(delta: number) {
  const pane = store.focusedPane();
  const i = pane.surfaces.indexOf(pane.active);
  store.selectSurface(pane.surfaces[(i + delta + pane.surfaces.length) % pane.surfaces.length]);
}

function resize(direction: layout.Direction) {
  const w = active();
  w.root = layout.nudge(w.root, w.focusedPane, direction);
  emit();
}

function overlay(kind: NonNullable<typeof state.overlay>) {
  state.overlay = state.overlay === kind ? null : kind;
  state.menu = null;
  emit(false);
}

function show(view: string) {
  state.view = view;
  state.overlay = null;
  state.menu = null;
  emit(false);
}

const font = (size: number) => store.updateSettings({ fontSize: Math.min(32, Math.max(8, size)) });

export const commands: Command[] = [
  { id: 'workspace.new', title: 'New Session', run: () => store.createWorkspace({}) },
  { id: 'project.new', title: 'New Project…', run: () => folderDialog() },
  { id: 'project.edit', title: 'Customize Project…', run: () => folderDialog(store.activeProject().id) },
  { id: 'surface.reopen', title: 'Reopen Closed Tab', run: () => store.reopenClosed() },
  {
    id: 'workspace.newFolder', title: 'New Session in Folder…',
    run: async () => {
      const cwd = await bridge.invoke<string | undefined>('dialog:folder');
      if (cwd) store.createWorkspace({ cwd });
    },
  },
  { id: 'workspace.close', title: 'Delete Session', run: () => closeWorkspaces([state.activeWorkspace]) },
  { id: 'workspace.rename', title: 'Rename Session…', run: () => renameWorkspace(state.activeWorkspace) },
  { id: 'workspace.pin', title: 'Pin or Unpin Session', run: () => store.togglePin(state.activeWorkspace) },
  { id: 'workspace.next', title: 'Next Session', run: () => store.stepWorkspace(1) },
  { id: 'workspace.prev', title: 'Previous Session', run: () => store.stepWorkspace(-1) },
  { id: 'surface.new', title: 'New Tab (Terminal)', run: () => store.addSurface('terminal') },
  { id: 'browser.open', title: 'Open Browser in Split', run: () => store.splitPane('right', 'browser') },
  { id: 'browser.tab', title: 'New Tab (Browser)', run: () => store.addSurface('browser') },
  { id: 'surface.close', title: 'Close Tab', run: () => closeSurfaces([store.focusedSurface().id]) },
  { id: 'surface.rename', title: 'Rename Tab…', run: () => renameSurface(store.focusedSurface().id) },
  { id: 'surface.next', title: 'Next Tab', run: () => stepSurface(1) },
  { id: 'surface.prev', title: 'Previous Tab', run: () => stepSurface(-1) },
  { id: 'split.right', title: 'Split Right', run: () => store.splitPane('right') },
  { id: 'split.down', title: 'Split Down', run: () => store.splitPane('down') },
  { id: 'split.left', title: 'Split Left', run: () => store.splitPane('left') },
  { id: 'split.up', title: 'Split Up', run: () => store.splitPane('up') },
  { id: 'pane.left', title: 'Focus Pane Left', run: () => store.focusDirection('left') },
  { id: 'pane.right', title: 'Focus Pane Right', run: () => store.focusDirection('right') },
  { id: 'pane.up', title: 'Focus Pane Up', run: () => store.focusDirection('up') },
  { id: 'pane.down', title: 'Focus Pane Down', run: () => store.focusDirection('down') },
  { id: 'pane.growLeft', title: 'Resize Pane Left', run: () => resize('left') },
  { id: 'pane.growRight', title: 'Resize Pane Right', run: () => resize('right') },
  { id: 'pane.growUp', title: 'Resize Pane Up', run: () => resize('up') },
  { id: 'pane.growDown', title: 'Resize Pane Down', run: () => resize('down') },
  { id: 'pane.zoom', title: 'Zoom Pane', run: () => store.toggleZoom() },
  { id: 'pane.flash', title: 'Flash Focused Pane', run: () => { state.flash[store.focusedSurface().id] = Date.now(); emit(false); } },
  { id: 'sidebar.toggle', title: 'Toggle Sidebar', run: () => { state.sidebarVisible = !state.sidebarVisible; emit(); } },
  { id: 'search.open', title: 'Search Everything', hidden: true, run: () => overlay('search') },
  { id: 'workspace.star', title: 'Star or Unstar Session', run: () => store.toggleStar(state.activeWorkspace) },
  { id: 'palette.commands', title: 'Command Palette', hidden: true, run: () => overlay('palette') },
  { id: 'palette.workspaces', title: 'Go to Session…', run: () => overlay('switcher') },
  { id: 'notifications.show', title: 'Show Notifications', run: () => overlay('notifications') },
  { id: 'notifications.jump', title: 'Jump to Latest Unread', run: () => store.jumpToUnread() },
  { id: 'notifications.clear', title: 'Clear All Notifications', run: () => { state.notifications = []; emit(); } },
  {
    id: 'find.open', title: 'Find in Terminal',
    run: () => { const s = store.focusedSurface(); if (s.kind === 'terminal') { state.find = s.id; emit(false); } },
  },
  { id: 'terminal.clear', title: 'Clear Scrollback', run: () => terminals.get(store.focusedSurface().id)?.term.clear() },
  { id: 'font.bigger', title: 'Increase Font Size', run: () => font(state.settings.fontSize + 1) },
  { id: 'font.smaller', title: 'Decrease Font Size', run: () => font(state.settings.fontSize - 1) },
  { id: 'font.reset', title: 'Reset Font Size', run: () => font(13) },
  { id: 'theme.toggle', title: 'Toggle Light / Dark Theme', run: () => store.updateSettings({ theme: state.settings.theme === 'light' ? 'dark' : 'light' }) },
  { id: 'settings.open', title: 'Open Settings', run: () => show('settings') },
  ...([
    ['workspace', 'Terminals'], ['map', 'Project Workflow'], ['profiles', 'Agent Profiles'], ['dashboard', 'Dashboard'], ['terminals', 'Terminal Table'],
    ['resources', 'Resources'], ['network', 'Communication Network'], ['activity', 'Activity Timeline'],
    ['history', 'Search Terminal History'], ['snapshots', 'Snapshots'], ['files', 'Files'], ['git', 'Git'],
  ] as const).map(([view, title]) => ({ id: `view.${view}`, title: `Show ${title}`, run: () => show(view) })),
  {
    id: 'snapshot.take', title: 'Take Workspace Snapshot…',
    run: () => { state.prompt = { title: 'Snapshot name', value: `Checkpoint ${new Date().toLocaleTimeString()}`, ok: (name) => { snapshots.take(name); } }; emit(false); },
  },
];

export function run(id: string) {
  // Without a project folder there is no session or terminal to act on.
  if (!store.hasFolders() && !/^(project\.new|settings\.open|theme\.toggle|font\.)/.test(id)) return;
  // Terminal commands bring the terminal view back first.
  if (state.view !== 'workspace' && !['workspace.next', 'workspace.prev'].includes(id) && /^(workspace|surface|split|pane|browser|find|terminal)\./.test(id)) show('workspace');
  const n = /^(workspace|surface)\.([1-9])$/.exec(id);
  if (n) {
    const i = Number(n[2]);
    if (n[1] === 'workspace') {
      const w = i === 9 ? state.workspaces.at(-1) : state.workspaces[i - 1];
      if (w) store.selectWorkspace(w.id);
    } else {
      const list = store.focusedPane().surfaces;
      const s = i === 9 ? list.at(-1) : list[i - 1];
      if (s) store.selectSurface(s);
    }
    return;
  }
  commands.find((c) => c.id === id)?.run();
}
