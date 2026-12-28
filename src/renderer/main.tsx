import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { Boot, SurfaceMeta } from '../shared/types';
import * as agentsApi from './agents';
import { registerApi } from './api';
import { data, loadData } from './data';
import * as metrics from './metrics';
import * as plugins from './plugins';
import * as snapshots from './snapshots';
import { svc } from './svc';
import { Rail, ViewHost } from './views/Shell';
import { bridge } from './bridge';
import { run } from './commands';
import { commandFor } from './keys';
import * as store from './store';
import { emit, state, useStore } from './store';
import * as terminals from './terminals';
import { Icon } from './ui/icons';
import { Overlays } from './ui/Overlays';
import { Sidebar, TopButtons } from './ui/Sidebar';
import { Stage } from './ui/Stage';

function App() {
  useStore();
  const { theme, fontFamily, fontSize, scrollback, accentColor } = state.settings;
  useEffect(() => {
    const apply = () => {
      document.documentElement.dataset.theme = terminals.isDark() ? 'dark' : 'light';
      terminals.applySettings();
    };
    document.documentElement.style.setProperty('--accent', accentColor);
    apply();
    const media = matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme, fontFamily, fontSize, scrollback, accentColor]);

  const w = store.active();
  const title = store.workspaceTitle(w);
  useEffect(() => { document.title = `${title} — Termix`; }, [title]);

  return (
    <div className="app">
      <Rail />
      {state.sidebarVisible && state.view === 'workspace' && <Sidebar />}
      <main>
        <header className="titlebar">
          {!state.sidebarVisible && <TopButtons />}
          <span className="folder"><Icon name="folder" size={15} /></span>
          <span className="ellipsis">{title}</span>
        </header>
        <Stage />
        <ViewHost />
      </main>
      <Overlays />
    </div>
  );
}

/** Keeps branch and PR information fresh for every directory that has a terminal. */
async function pollGit() {
  const dirs = new Set(state.workspaces.flatMap((w) => Object.values(w.surfaces)).map((s) => s.cwd).filter(Boolean) as string[]);
  let changed = false;
  for (const dir of dirs) {
    const info = await bridge.invoke('git', dir);
    if (JSON.stringify(info) !== JSON.stringify(state.git[dir])) { state.git[dir] = info as object; changed = true; }
  }
  if (changed) emit(false);
  setTimeout(pollGit, 3000);
}

function onKey(e: KeyboardEvent) {
  const command = commandFor(e);
  // Editor and form fields keep their own keys while another view is open.
  if (command && state.view !== 'workspace' && !e.altKey && (e.target as HTMLElement).closest?.('.cm-editor, input, textarea') && !/^(palette|view)\./.test(command)) return;
  if (!command || (state.prompt && command !== 'palette.commands')) return;
  e.preventDefault();
  e.stopPropagation();
  run(command);
}

async function boot() {
  const info = await bridge.invoke<Boot>('boot');
  store.init(info);
  await loadData(info.kv);

  bridge.on('pty:data', (id: string, chunk: string) => {
    metrics.activity[id] = Date.now();
    terminals.terminals.get(id)?.term.write(chunk);
  });
  bridge.on('pty:exit', (id: string, code: number) => terminals.exited(id, code));
  bridge.on('meta', (meta: Record<string, SurfaceMeta>) => {
    metrics.sample(meta);
    agentsApi.syncProcesses(meta);
    if (JSON.stringify(meta) === JSON.stringify(state.meta)) return;
    // An agent that has exited no longer has a state.
    for (const id of Object.keys(state.agentState)) if (state.meta[id]?.agent && !meta[id]?.agent) delete state.agentState[id];
    state.meta = meta;
    emit(false);
  });
  bridge.on('window:focus', (focused: boolean) => {
    state.windowFocused = focused;
    store.markSeen();
    emit(false);
  });
  bridge.on('browser:open', (url: string) => store.addSurface('browser', { url }));
  bridge.on('browser:key', (e: KeyboardEvent) => { const c = commandFor(e); if (c) run(c); });
  bridge.on('notification:open', (_workspace: string, surface: string) => store.selectSurface(surface));
  bridge.on('flush', () => {
    store.saveSession();
    terminals.saveScrollback();
    bridge.send('flushed');
  });
  registerApi();

  window.addEventListener('keydown', onKey, true);
  // Dropping a file on a terminal must not navigate the window.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
  setInterval(terminals.saveScrollback, 15_000);
  // Automatic checkpoints and configuration sync.
  let minutes = 0;
  setInterval(() => {
    minutes++;
    const every = state.settings.autoSnapshotMinutes;
    if (every && minutes % every === 0) snapshots.take('Automatic checkpoint', '', true);
    if (data.sync.auto && data.sync.folder && minutes % 5 === 0) svc('syncPush', data.sync.folder).catch(() => {});
  }, 60_000);
  if (info.alive.length) {
    state.notifications.unshift({ id: 'reconnected', workspaceId: state.activeWorkspace, surfaceId: '', title: 'Sessions reconnected', body: `${info.alive.length} terminal process(es) were still running.`, time: Date.now(), read: false });
    emit(false);
  }
  plugins.reload();
  createRoot(document.getElementById('root')!).render(<App />);
  pollGit();
}

boot();
