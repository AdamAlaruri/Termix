import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as agentsApi from '../agents';
import { data } from '../data';
import { pluginCommands } from '../plugins';
import { openHost, openProfile } from '../views/Settings';
import type { Settings } from '../../shared/types';
import { bridge } from '../bridge';
import { commands } from '../commands';
import { defaultKeys, keysFor } from '../keys';
import * as store from '../store';
import { emit, MenuItem, state, useStore } from '../store';

const close = () => { state.overlay = null; state.menu = null; state.prompt = null; emit(false); };

function MenuList({ items, x, y, parentWidth = 0 }: { items: MenuItem[]; x: number; y: number; parentWidth?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [open, setOpen] = useState<{ i: number; x: number; y: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect();
    setPos({
      x: x + r.width > innerWidth - 6 ? Math.max(6, x - r.width - parentWidth) : x,
      y: Math.max(6, Math.min(y, innerHeight - r.height - 6)),
    });
  }, [x, y, parentWidth]);
  return (
    <>
      <div className="menu" ref={ref} style={{ left: pos.x, top: pos.y }}>
        {items.map((item, i) => item.label === undefined ? <hr key={i} /> : (
          <button
            key={i}
            disabled={item.disabled}
            className={open?.i === i ? 'open' : ''}
            onMouseEnter={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setOpen(item.sub && !item.disabled ? { i, x: r.right + 2, y: r.top - 6, w: r.width + 4 } : null);
            }}
            onClick={() => { if (item.sub) return; close(); item.run?.(); }}
          >
            {item.swatch && <span className="swatch" style={{ background: item.swatch }} />}
            <span className="ellipsis">{item.label}</span>
            <kbd>{item.sub ? '›' : item.keys}</kbd>
          </button>
        ))}
      </div>
      {open && <MenuList key={open.i} items={items[open.i].sub!} x={open.x} y={open.y} parentWidth={open.w} />}
    </>
  );
}

interface Entry { title: string; hint?: string; run: () => void }

/** Fuzzy score: every query letter in order; word starts and runs count extra. 0 means no match. */
function score(query: string, text: string): number {
  const t = text.toLowerCase();
  let total = 1;
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const whole = t.indexOf(word);
    if (whole >= 0) { total += 100 + (whole === 0 || /\W/.test(t[whole - 1]) ? 50 : 0); continue; }
    let at = -1;
    for (const ch of word) {
      const next = t.indexOf(ch, at + 1);
      if (next < 0) return 0;
      total += next === at + 1 ? 8 : next === 0 || /\W/.test(t[next - 1]) ? 10 : 1;
      at = next;
    }
  }
  return total;
}

function Palette({ mode }: { mode: 'palette' | 'switcher' }) {
  const [text, setText] = useState(mode === 'palette' ? '>' : '');
  const [index, setIndex] = useState(0);
  const [project, setProject] = useState<{ name: string; command: string }[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const cwd = store.focusedSurface().cwd;
  useEffect(() => { if (cwd) bridge.invoke<{ name: string; command: string }[]>('project:commands', cwd).then(setProject); }, [cwd]);

  const runProject = (command: string) => {
    const target = store.focusedSurface();
    const go = () => bridge.send('pty:write', target.id, `${command}\r`);
    const key = `trusted:${cwd}:${command}`;
    if (localStorage.getItem(key)) return go();
    // termix.json comes from the folder, so show the command before running it the first time.
    state.prompt = { title: 'Run project command?', detail: `${command}\n\nFrom ${cwd}\\termix.json`, ok: () => { localStorage.setItem(key, '1'); go(); } };
    emit(false);
  };

  const commandMode = text.startsWith('>');
  const query = (commandMode ? text.slice(1) : text).trim();
  const entries: Entry[] = (commandMode
    ? ([
        ...project.map((p) => ({ title: p.name, hint: 'termix.json', run: () => runProject(p.command) })),
        ...commands.filter((c) => !c.hidden).map((c) => ({ title: c.title, hint: keysFor(c.id), run: c.run })),
        ...state.shells.map((s) => ({ title: `New Workspace: ${s.name}`, run: () => store.createWorkspace({ shellId: s.id }) })),
        ...data.profiles.map((p) => ({ title: `Create Agent: ${p.name}`, run: () => { agentsApi.launch(p.id); } })),
        ...data.terminalProfiles.map((p) => ({ title: `New Terminal: ${p.name}`, run: () => openProfile(p) })),
        ...data.hosts.map((h) => ({ title: `Connect SSH: ${h.name}`, run: () => { openHost(h); } })),
        ...pluginCommands(),
        { title: 'Open File…', run: () => { state.prompt = { title: 'File path (optionally :line)', value: `${cwd ?? ''}\\`, ok: (v) => {
          const m = /^(.*?)(?::(\d+))?$/.exec(v.trim())!;
          state.openFile = { path: m[1], line: m[2] ? Number(m[2]) : undefined };
          state.view = 'files';
          emit(false);
        } }; emit(false); } },
      ] as Entry[])
    : state.workspaces.flatMap((w) => Object.values(w.surfaces).map((s) => ({
        title: `${store.workspaceTitle(w)} — ${store.surfaceTitle(s)}`, hint: store.shortPath(s.cwd), run: () => store.selectSurface(s.id),
      })))
  ).map((e) => ({ e, s: score(query, `${e.title} ${commandMode ? '' : e.hint ?? ''}`) })).filter((x) => x.s).sort((a, b) => b.s - a.s).map((x) => x.e);
  const at = Math.min(index, Math.max(0, entries.length - 1));
  useEffect(() => { list.current?.children[at]?.scrollIntoView({ block: 'nearest' }); }, [at]);
  const choose = (e?: Entry) => { if (!e) return; close(); e.run(); };

  return (
    <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
      <input
        autoFocus value={text} spellCheck={false} placeholder="Search tabs, or type > for commands"
        onChange={(e) => { setText(e.target.value); setIndex(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((at + 1) % Math.max(1, entries.length)); }
          if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((at - 1 + entries.length) % Math.max(1, entries.length)); }
          if (e.key === 'Enter') choose(entries[at]);
          if (e.key === 'Escape') close();
        }}
      />
      <div className="results" ref={list}>
        {entries.map((e, i) => (
          <button key={i} className={i === at ? 'active' : ''} onMouseMove={() => setIndex(i)} onClick={() => choose(e)}>
            <span className="ellipsis">{e.title}</span>
            {e.hint && <kbd>{e.hint}</kbd>}
          </button>
        ))}
        {!entries.length && <div className="empty">No results</div>}
      </div>
    </div>
  );
}

function Notifications() {
  const ago = (t: number) => {
    const s = Math.round((Date.now() - t) / 1000);
    return s < 60 ? 'now' : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
  };
  return (
    <div className="notifications" onMouseDown={(e) => e.stopPropagation()}>
      <header>
        <b>Notifications</b>
        <button onClick={() => store.jumpToUnread()}>Jump to unread</button>
        <button onClick={() => { state.notifications = []; emit(); }}>Clear all</button>
      </header>
      <div>
        {state.notifications.map((n) => (
          <button key={n.id} className={n.read ? '' : 'unread'} onClick={() => { n.read = true; state.overlay = null; store.selectSurface(n.surfaceId); }}>
            <span className="note-head"><i /><span className="ellipsis">{n.title}</span><time>{ago(n.time)}</time></span>
            <span className="note-body">{n.body}</span>
          </button>
        ))}
        {!state.notifications.length && <div className="empty">No notifications</div>}
      </div>
    </div>
  );
}

function SettingsDialog() {
  const s = state.settings;
  const set = (patch: Partial<Settings>) => store.updateSettings(patch);
  return (
    <div className="dialog settings" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <h2>Settings</h2>
      <label>Theme
        <select autoFocus value={s.theme} onChange={(e) => set({ theme: e.target.value as Settings['theme'] })}>
          <option value="dark">Dark</option><option value="light">Light</option><option value="system">Match Windows</option>
        </select>
      </label>
      <label>Default shell
        <select value={s.defaultShell || state.shells[0]?.id} onChange={(e) => set({ defaultShell: e.target.value })}>
          {state.shells.map((sh) => <option key={sh.id} value={sh.id}>{sh.name}</option>)}
        </select>
      </label>
      <label>Terminal font<input defaultValue={s.fontFamily} onBlur={(e) => set({ fontFamily: e.target.value.trim() || s.fontFamily })} /></label>
      <label>Font size<input type="number" min={8} max={32} value={s.fontSize} onChange={(e) => { const n = Number(e.target.value); if (n >= 8 && n <= 32) set({ fontSize: n }); }} /></label>
      <label>Scrollback lines<input type="number" min={100} max={100000} step={1000} defaultValue={s.scrollback} onBlur={(e) => set({ scrollback: Math.min(100000, Math.max(100, Number(e.target.value) || s.scrollback)) })} /></label>
      <label>Accent color<input type="color" value={s.accentColor} onChange={(e) => set({ accentColor: e.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={s.desktopNotifications} onChange={(e) => set({ desktopNotifications: e.target.checked })} />Windows notifications when the window is not focused</label>
      <label className="check"><input type="checkbox" checked={s.reorderOnNotification} onChange={(e) => set({ reorderOnNotification: e.target.checked })} />Move notifying workspaces to the top</label>
      <label className="check"><input type="checkbox" checked={s.resumeAgents} onChange={(e) => set({ resumeAgents: e.target.checked })} />Resume agent sessions on restart (needs hooks)</label>
      <h3>Keyboard shortcuts</h3>
      <div className="shortcuts">
        {commands.filter((c) => defaultKeys[c.id]).map((c) => <div key={c.id}><span>{c.title}</span><kbd>{keysFor(c.id)}</kbd></div>)}
        <div><span>Go to workspace 1–9</span><kbd>Ctrl+1…9</kbd></div>
        <div><span>Go to tab 1–9</span><kbd>Alt+1…9</kbd></div>
      </div>
      <footer>
        <button onClick={() => bridge.invoke('settings:open')}>Edit settings.json</button>
        <button className="primary" onClick={close}>Done</button>
      </footer>
    </div>
  );
}

function Prompt() {
  const prompt = state.prompt!;
  const [value, setValue] = useState(prompt.value ?? '');
  const submit = (e: React.FormEvent) => { e.preventDefault(); close(); prompt.ok(value); };
  return (
    <form className="dialog" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <h2>{prompt.title}</h2>
      {prompt.detail && <p>{prompt.detail}</p>}
      {prompt.value !== undefined && <input autoFocus value={value} onFocus={(e) => e.target.select()} onChange={(e) => setValue(e.target.value)} />}
      <footer>
        <button type="button" onClick={close}>Cancel</button>
        <button type="submit" className="primary" autoFocus={prompt.value === undefined}>OK</button>
      </footer>
    </form>
  );
}

export function Overlays() {
  useStore();
  const open = state.overlay || state.menu || state.prompt;
  if (!open) return null;
  return (
    <div
      className={`scrim ${state.prompt || state.overlay === 'settings' ? 'dim' : ''}`}
      onMouseDown={close}
      onContextMenu={(e) => { e.preventDefault(); close(); }}
    >
      {state.prompt ? <Prompt /> : (
        <>
          {(state.overlay === 'palette' || state.overlay === 'switcher') && <Palette key={state.overlay} mode={state.overlay} />}
          {state.overlay === 'notifications' && <Notifications />}
          {state.overlay === 'settings' && <SettingsDialog />}
          {state.menu && <div onMouseDown={(e) => e.stopPropagation()}><MenuList items={state.menu.items} x={state.menu.x} y={state.menu.y} /></div>}
        </>
      )}
    </div>
  );
}
