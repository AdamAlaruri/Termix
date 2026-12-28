// Terminal rendering layer: one xterm.js instance per terminal surface.
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { SerializeAddon } from '@xterm/addon-serialize';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import { ITheme, Terminal } from '@xterm/xterm';
import { bridge } from './bridge';
import { isShortcut } from './keys';
import * as store from './store';
import { state } from './store';
import { svc } from './svc';

export interface Handle {
  term: Terminal;
  fit: FitAddon;
  search: SearchAddon;
  serialize: SerializeAddon;
  webgl?: WebglAddon;
  observer: ResizeObserver;
  submittedAt: number;
  dead: boolean;
  /** True while output recorded before the window reopened is being redrawn. */
  replaying?: boolean;
}

export const terminals = new Map<string, Handle>();

const dark: ITheme = {
  background: '#272823', foreground: '#e3e3dd', cursor: '#f4f4ee', cursorAccent: '#272823', selectionBackground: '#55574d',
  black: '#3b3c35', red: '#e5677a', green: '#8fc56b', yellow: '#d9b95f', blue: '#6c9ef8', magenta: '#a98be0', cyan: '#62c4cf', white: '#d4d4ce',
  brightBlack: '#7b7d72', brightRed: '#ff8093', brightGreen: '#a8dc84', brightYellow: '#f0d27a', brightBlue: '#8cb6ff', brightMagenta: '#c3a6f5', brightCyan: '#80dfe9', brightWhite: '#f8f8f2',
};
const light: ITheme = {
  background: '#ffffff', foreground: '#1f1f1f', cursor: '#1f1f1f', cursorAccent: '#ffffff', selectionBackground: '#b9d3fb',
  black: '#1f1f1f', red: '#c4314b', green: '#2e7d32', yellow: '#8a6100', blue: '#1f5fd0', magenta: '#7b3fb5', cyan: '#00798a', white: '#bdbdbd',
  brightBlack: '#6b6b6b', brightRed: '#d83b55', brightGreen: '#388e3c', brightYellow: '#9a6d00', brightBlue: '#2b6fe6', brightMagenta: '#8e4cc9', brightCyan: '#008ca0', brightWhite: '#8a8a8a',
};

export const isDark = () => (state.settings.theme === 'system' ? matchMedia('(prefers-color-scheme: dark)').matches : state.settings.theme === 'dark');

export async function copySelection(id: string) {
  const text = terminals.get(id)?.term.getSelection();
  if (text) bridge.send('clipboard:write', text);
}

export async function paste(id: string) {
  const text = await bridge.invoke<string>('clipboard:read');
  if (text) terminals.get(id)?.term.paste(text);
}

export function create(surfaceId: string, host: HTMLElement) {
  const owner = store.ownerOf(surfaceId)!;
  const surface = owner.surfaces[surfaceId];
  const s = state.settings;
  const term = new Terminal({
    allowProposedApi: true,
    cursorBlink: true,
    fontFamily: s.fontFamily,
    fontSize: s.fontSize,
    lineHeight: 1.1,
    scrollback: s.scrollback,
    theme: isDark() ? dark : light,
    windowsPty: { backend: 'conpty', buildNumber: state.windowsBuild },
    linkHandler: { activate: (e, url) => openLink(surfaceId, e, url) },
  });
  const fit = new FitAddon();
  const search = new SearchAddon();
  const serialize = new SerializeAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  term.loadAddon(serialize);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  term.loadAddon(new WebLinksAddon((e, url) => openLink(surfaceId, e, url)));
  term.open(host);
  const handle: Handle = { term, fit, search, serialize, observer: new ResizeObserver(() => refit(surfaceId)), submittedAt: 0, dead: false };
  terminals.set(surfaceId, handle);
  handle.observer.observe(host);
  fit.fit();

  term.attachCustomKeyEventHandler((e) => handleKey(surfaceId, e));
  term.onData((data) => {
    if (handle.replaying) return;
    if (handle.dead) {
      if (data === '\r') start(surfaceId);
      return;
    }
    if (data.includes('\r')) handle.submittedAt = Date.now();
    bridge.send('pty:write', surfaceId, data);
  });
  term.onResize(({ cols, rows }) => bridge.send('pty:resize', surfaceId, cols, rows));
  term.onBell(() => { if (!handle.replaying) store.notify(surfaceId, 'Bell'); });
  registerFileLinks(surfaceId, term);
  term.onTitleChange((title) => {
    // Shells set their own executable path as the title at start-up; the directory is more useful.
    store.patchSurface(surfaceId, { title: /^([a-z]:\\|administrator: ).*\.exe$/i.test(title) ? '' : title });
  });
  registerOsc(surfaceId, handle);

  const old = state.restored[surfaceId];
  delete state.restored[surfaceId];
  if (old && !state.alive.has(surfaceId)) {
    // ConPTY clears the screen on start, so push the restored text up into scrollback.
    term.write(`${old}\x1b[0m\r\n\x1b[2m-- previous session --\x1b[0m${'\r\n'.repeat(term.rows)}\x1b[H`, () => start(surfaceId, true));
  } else {
    start(surfaceId, true);
  }
}

async function start(surfaceId: string, restoring = false) {
  const handle = terminals.get(surfaceId);
  const owner = store.ownerOf(surfaceId);
  if (!handle || !owner) return;
  const surface = owner.surfaces[surfaceId];
  handle.dead = false;
  store.patchSurface(surfaceId, { exitCode: undefined });
  const result = await bridge.invoke<{ error?: string; cwd: string; shellId: string; attached?: boolean; replay?: string }>('pty:spawn', {
    surfaceId, workspaceId: owner.id, shellId: surface.shellId, cwd: surface.cwd, cols: handle.term.cols, rows: handle.term.rows,
    profileId: surface.profileId, agentProfileId: surface.agentProfileId,
  });
  if (!terminals.has(surfaceId)) return void bridge.send('pty:kill', surfaceId); // closed while starting
  if (result.error) {
    if (!terminals.has(surfaceId)) return;
    handle.dead = true;
    handle.term.write(`\x1b[31mCould not start the shell: ${result.error}\x1b[0m\r\nPress Enter to retry.\r\n`);
    return;
  }
  surface.shellId = result.shellId;
  svc('historyDescribe', surfaceId, { workspaceId: owner.id, project: surface.cwd ?? result.cwd, title: store.surfaceTitle(surface) });
  if (result.attached) {
    handle.replaying = true;
    handle.term.write(result.replay ?? '', () => {
      handle.replaying = false;
      // A size change makes ConPTY repaint the current screen.
      const { cols, rows } = handle.term;
      bridge.send('pty:resize', surfaceId, cols, rows + 1);
      setTimeout(() => bridge.send('pty:resize', surfaceId, cols, rows), 60);
    });
  } else {
    surface.cwd = result.cwd;
    const command = restoring && surface.resume && state.settings.resumeAgents ? surface.resume : surface.startCommand;
    delete surface.startCommand;
    if (command) setTimeout(() => bridge.send('pty:write', surfaceId, `${command}\r`), 1200);
  }
  store.emit();
}

function registerOsc(surfaceId: string, handle: Handle) {
  const { term } = handle;
  const cwd = (path: string) => {
    store.patchSurface(surfaceId, { cwd: path });
    svc('historyDescribe', surfaceId, { workspaceId: store.ownerOf(surfaceId)?.id, project: path, title: path });
  };
  term.parser.registerOscHandler(633, (data) => {
    if (data.startsWith('E;') && !handle.replaying) {
      try { svc('historyCommand', surfaceId, new TextDecoder().decode(Uint8Array.from(atob(data.slice(2)), (c) => c.charCodeAt(0)))); } catch { /* not base64 */ }
    }
    return true;
  });
  term.parser.registerOscHandler(9, (data) => {
    if (data.startsWith('9;')) cwd(data.slice(2).replace(/^"|"$/g, ''));
    else if (!/^\d+(;|$)/.test(data) && !handle.replaying) store.notify(surfaceId, data);
    return true;
  });
  term.parser.registerOscHandler(7, (data) => {
    try {
      const path = decodeURIComponent(new URL(data).pathname);
      if (/^\/[a-z]:/i.test(path)) cwd(path.slice(1).replace(/\//g, '\\'));
    } catch { /* not a URL */ }
    return true;
  });
  term.parser.registerOscHandler(99, (data) => {
    const i = data.indexOf(';');
    if (i >= 0 && data.slice(i + 1) && !handle.replaying) store.notify(surfaceId, data.slice(i + 1));
    return true;
  });
  term.parser.registerOscHandler(777, (data) => {
    const [kind, title, ...body] = data.split(';');
    if (kind === 'notify' && !handle.replaying) store.notify(surfaceId, body.join(';') || title, body.length ? title : undefined);
    return true;
  });
  term.parser.registerOscHandler(133, (data) => {
    if (data.startsWith('D') && handle.submittedAt) {
      const seconds = Math.round((Date.now() - handle.submittedAt) / 1000);
      handle.submittedAt = 0;
      const code = Number(data.split(';')[1] ?? 0);
      if (seconds >= 10) store.notify(surfaceId, `Command ${code ? `failed (exit ${code})` : 'finished'} after ${seconds}s`, undefined, code ? 'error' : 'completed');
    }
    return true;
  });
}

/** Ctrl+click on "src/app.ts:42" opens the file at that line. */
function registerFileLinks(surfaceId: string, term: Terminal) {
  const pattern = /((?:[A-Za-z]:[\\/])?[\w.\-\\/@]*[\w-]\.[A-Za-z]\w{0,7}):(\d+)/g;
  term.registerLinkProvider({
    provideLinks(y, done) {
      const text = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? '';
      done([...text.matchAll(pattern)].map((m) => ({
        text: m[0],
        range: { start: { x: m.index + 1, y }, end: { x: m.index + m[0].length, y } },
        activate: async (e: MouseEvent) => {
          if (!e.ctrlKey) return;
          const path = await svc<string | undefined>('resolveFile', store.ownerOf(surfaceId)?.surfaces[surfaceId]?.cwd, m[1]);
          if (!path) return;
          state.openFile = { path, line: Number(m[2]) };
          state.view = 'files';
          store.emit(false);
        },
      })));
    },
  });
}

function openLink(surfaceId: string, e: MouseEvent, url: string) {
  if (!e.ctrlKey || !/^https?:/i.test(url)) return;
  if (e.shiftKey) return bridge.send('open:external', url);
  const w = store.ownerOf(surfaceId)!;
  store.splitPane('right', 'browser', { workspaceId: w.id, paneId: store.paneOf(w, surfaceId)?.id, url });
}

function handleKey(id: string, e: KeyboardEvent): boolean {
  if (isShortcut(e)) return false; // handled by the app
  if (e.type !== 'keydown') return !(e.key === 'Enter' && e.shiftKey);
  const term = terminals.get(id)!.term;
  const ctrl = e.ctrlKey && !e.altKey;
  if (ctrl && e.code === 'KeyC' && (e.shiftKey || term.hasSelection())) {
    e.preventDefault();
    copySelection(id);
    term.clearSelection();
    return false;
  }
  if ((ctrl && e.code === 'KeyV') || (e.shiftKey && e.code === 'Insert')) {
    e.preventDefault();
    paste(id);
    return false;
  }
  if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey) {
    // Claude Code and Codex treat Esc+Enter as "new line".
    e.preventDefault();
    bridge.send('pty:write', id, '\x1b\r');
    return false;
  }
  return true;
}

export function refit(id: string) {
  const h = terminals.get(id);
  if (!h?.term.element?.parentElement?.clientWidth) return;
  h.fit.fit();
}

/** WebGL contexts are limited, so only visible terminals get one. */
export function setVisible(id: string, visible: boolean) {
  const h = terminals.get(id);
  if (!h) return;
  if (visible && !h.webgl) {
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => { webgl.dispose(); h.webgl = undefined; });
      h.term.loadAddon(webgl);
      h.webgl = webgl;
    } catch { /* falls back to the DOM renderer */ }
  } else if (!visible && h.webgl) {
    h.webgl.dispose();
    h.webgl = undefined;
  }
}

export function exited(id: string, code: number) {
  const h = terminals.get(id);
  if (!h) return;
  if (code === 0) return store.closeSurface(id);
  h.dead = true;
  h.term.write(`\r\n\x1b[2m[process exited with code ${code} - press Enter to restart]\x1b[0m\r\n`);
  store.patchSurface(id, { exitCode: code });
  store.notify(id, `Process exited with code ${code}`, undefined, 'error');
}

const text = (h: Handle) => h.serialize.serialize({ scrollback: 2000, excludeAltBuffer: true, excludeModes: true }).replace(/(\r\n|\x1b\[\d*[A-Z]|\s)+$/, '');

store.onSnapshot((id) => { const h = terminals.get(id); return h && text(h).slice(-20_000); });

export function dispose(id: string) {
  const h = terminals.get(id);
  if (!h) return;
  // Unarchiving a session in the same run brings its output back.
  if (store.ownerOf(id) === undefined) { const t = text(h); if (t) state.restored[id] = t; }
  state.alive.delete(id);
  dirty.delete(id);
  terminals.delete(id);
  bridge.send('pty:kill', id);
  h.observer.disconnect();
  h.term.dispose();
}

export function applySettings() {
  const s = state.settings;
  for (const [id, h] of terminals) {
    h.term.options = { fontFamily: s.fontFamily, fontSize: s.fontSize, scrollback: s.scrollback, theme: isDark() ? dark : light };
    refit(id);
  }
}

/** Terminals with output since the last save. */
export const dirty = new Set<string>();

export function saveScrollback() {
  const map: Record<string, string> = {};
  for (const id of dirty) {
    const h = terminals.get(id);
    const t = h && text(h);
    if (t) map[id] = t;
  }
  dirty.clear();
  const keep = [...state.workspaces, ...state.archived].flatMap((w) => Object.keys(w.surfaces));
  bridge.send('scrollback:save', map, keep);
}
