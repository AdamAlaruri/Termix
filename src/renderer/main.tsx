import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { Boot, SurfaceMeta } from '../shared/types';
import { registerApi } from './api';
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
      {state.sidebarVisible && <Sidebar />}
      <main>
        <header className="titlebar">
          {!state.sidebarVisible && <TopButtons />}
          <span className="folder"><Icon name="folder" size={15} /></span>
          <span className="ellipsis">{title}</span>
        </header>
        <Stage />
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
  if (!command || (state.prompt && command !== 'palette.commands')) return;
  e.preventDefault();
  e.stopPropagation();
  run(command);
}

async function boot() {
  store.init(await bridge.invoke<Boot>('boot'));

  bridge.on('pty:data', (id: string, data: string) => terminals.terminals.get(id)?.term.write(data));
  bridge.on('pty:exit', (id: string, code: number) => terminals.exited(id, code));
  bridge.on('meta', (meta: Record<string, SurfaceMeta>) => {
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
  createRoot(document.getElementById('root')!).render(<App />);
  pollGit();
}

boot();
