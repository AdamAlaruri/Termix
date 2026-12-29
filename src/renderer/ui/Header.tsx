// The top bar: navigation buttons, global search and, in the Tauri build, the window controls.
import { useEffect, useState } from 'react';
import { bridge } from '../bridge';
import { run } from '../commands';
import { keysFor } from '../keys';
import * as store from '../store';
import { state, useStore } from '../store';
import { Icon } from './icons';
import { TopButtons } from './Sidebar';

const tauri = (window as any).__TAURI__?.window?.getCurrentWindow();

/** The same three actions under Tauri and Electron. */
const appWindow = tauri ? {
  minimize: () => tauri.minimize(),
  toggle: () => tauri.toggleMaximize(),
  close: () => tauri.close(),
  watch(set: (maximized: boolean) => void) {
    const update = () => tauri.isMaximized().then(set);
    update();
    const off: Promise<() => void> = tauri.onResized(update);
    return () => void off.then((f) => f());
  },
} : {
  minimize: () => bridge.send('window:minimize'),
  toggle: () => bridge.send('window:toggle-maximize'),
  close: () => bridge.send('window:close'),
  // The header is never unmounted, so this listener is registered once.
  watch(set: (maximized: boolean) => void) {
    bridge.invoke<boolean>('window:is-maximized').then(set);
    bridge.on('window:maximized', set);
    return undefined;
  },
};

// Drawn on the same 16px grid, with the same round stroke, as the rest of the icons.
const glyphs = {
  minimize: <path d="M3.5 8.5h9" />,
  maximize: <rect x="3.5" y="3.5" width="9" height="9" rx="2.2" />,
  restore: <><rect x="3" y="5.5" width="7.5" height="7.5" rx="1.8" /><path d="M5.8 3.2h4.9a2.1 2.1 0 0 1 2.1 2.1v4.9" /></>,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
};

function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => appWindow.watch(setMaximized), []);
  const button = (label: string, glyph: keyof typeof glyphs, onClick: () => void) => (
    <button className={`window-button ${glyph}`} title={label} aria-label={label} onClick={onClick}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{glyphs[glyph]}</svg>
    </button>
  );
  return (
    <div className="window-controls">
      {button('Minimize', 'minimize', appWindow.minimize)}
      {button(maximized ? 'Restore' : 'Maximize', maximized ? 'restore' : 'maximize', appWindow.toggle)}
      {button('Close', 'close', appWindow.close)}
    </div>
  );
}

export function Header() {
  useStore();
  const w = store.active();
  const title = w ? store.workspaceTitle(w) : 'Welcome';
  const project = w ? store.activeProject() : undefined;
  useEffect(() => { document.title = `${title} — Termix`; }, [title]);
  // data-tauri-drag-region only acts on the element that carries it, so controls stay clickable.
  return (
    <header className="header" data-tauri-drag-region>
      <div className="header-side" data-tauri-drag-region>
        {w && <TopButtons />}
        {project
          ? <span className="header-project" data-tauri-drag-region title={project.dir}><Icon name={project.icon || 'folder'} size={14} /><span className="header-title ellipsis" data-tauri-drag-region>{project.name}</span></span>
          : <span className="header-title ellipsis" data-tauri-drag-region>{title}</span>}
      </div>
      {w && <button className="search-trigger" onClick={() => run('search.open')}>
        <Icon name="search" size={14} />
        <span className="ellipsis">{state.view === 'workspace' ? 'Search projects, terminals, agents, commands' : 'Search Termix'}</span>
        <kbd>{keysFor('search.open')}</kbd>
      </button>}
      <div className="header-side end" data-tauri-drag-region>
        <WindowControls />
      </div>
    </header>
  );
}
