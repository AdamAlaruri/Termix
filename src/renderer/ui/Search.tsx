// Global search and command palette: one list over everything, grouped by category.
import { useEffect, useRef, useState } from 'react';
import * as agentsApi from '../agents';
import { bridge } from '../bridge';
import { commands } from '../commands';
import { data } from '../data';
import { keysFor } from '../keys';
import { pluginCommands } from '../plugins';
import * as store from '../store';
import { emit, state } from '../store';
import { openTeam } from '../views/Orchestration';
import { editProfile } from '../views/Profiles';
import { openHost, openProfile, openSetting, settingsIndex } from '../views/Settings';
import { Icon } from './icons';

interface Entry { category: string; icon: string; title: string; hint?: string; keywords?: string; run: () => void }

/** Menus and panels leave the way they came in: an inert copy plays the reverse while the real one is gone. */
function fadeOut() {
  const scrim = document.querySelector<HTMLElement>('.scrim:not(.ghost)');
  if (!scrim || state.prompt || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const ghost = scrim.cloneNode(true) as HTMLElement;
  ghost.classList.add('ghost');
  ghost.inert = true;
  document.body.append(ghost);
  setTimeout(() => ghost.remove(), 130);
}

export const close = () => { fadeOut(); state.overlay = null; state.menu = null; state.prompt = null; state.folder = null; emit(false); };

/** Fuzzy score: every query letter in order; word starts and runs count extra. 0 means no match. */
function score(query: string, text: string): number {
  const t = text.toLowerCase();
  let total = 1;
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const whole = t.indexOf(word);
    if (whole >= 0) { total += 100 + (whole === 0 || /\W/.test(t[whole - 1]) ? 50 : 0); continue; }
    // Scattered letters only count when they start close together, so long paths do not match everything.
    let at = -1, first = -1;
    for (const ch of word) {
      const next = t.indexOf(ch, at + 1);
      if (next < 0) return 0;
      if (first < 0) first = next;
      total += next === at + 1 ? 8 : next === 0 || /\W/.test(t[next - 1]) ? 10 : 1;
      at = next;
    }
    if (at - first > word.length * 3) return 0;
  }
  return total;
}

function commandEntries(projectCommands: { name: string; command: string }[], cwd?: string): Entry[] {
  const runProject = (command: string) => {
    const target = store.focusedSurface();
    const go = () => bridge.send('pty:write', target.id, `${command}\r`);
    const key = `trusted:${cwd}:${command}`;
    if (localStorage.getItem(key)) return go();
    // termix.json comes from the folder, so show the command before running it the first time.
    state.prompt = { title: 'Run project command?', detail: `${command}\n\nFrom ${cwd}\\termix.json`, ok: () => { localStorage.setItem(key, '1'); go(); } };
    emit(false);
  };
  const command = (title: string, run: () => void, hint?: string, icon = 'chevron-right'): Entry => ({ category: 'Commands', icon, title, hint, run });
  return [
    ...projectCommands.map((p) => command(p.name, () => runProject(p.command), 'termix.json', 'play')),
    ...commands.filter((c) => !c.hidden).map((c) => command(c.title, c.run, keysFor(c.id))),
    ...state.shells.map((s) => command(`New Session: ${s.name}`, () => { store.createWorkspace({ shellId: s.id }); }, undefined, 'plus')),
    ...data.terminalProfiles.map((p) => command(`New Terminal: ${p.name}`, () => openProfile(p), undefined, 'terminal')),
    ...data.hosts.map((h) => command(`Connect SSH: ${h.name}`, () => { openHost(h); }, undefined, 'globe')),
    ...pluginCommands().map((c) => command(c.title, c.run)),
    command('Open File…', () => {
      state.prompt = { title: 'File path (optionally :line)', value: `${cwd ?? ''}\\`, ok: (v) => {
        const m = /^(.*?)(?::(\d+))?$/.exec(v.trim())!;
        state.openFile = { path: m[1], line: m[2] ? Number(m[2]) : undefined };
        state.view = 'files';
        emit(false);
      } };
      emit(false);
    }, undefined, 'files'),
  ];
}

function entriesFor(projectCommands: { name: string; command: string }[], cwd?: string): Entry[] {
  const terminals = state.workspaces.flatMap((w) => Object.values(w.surfaces).map((s) => ({ w, s })));
  const projects = [...new Set(terminals.map(({ s }) => s.cwd).filter(Boolean) as string[])];
  return [
    ...projects.map((dir): Entry => ({
      category: 'Projects', icon: 'folder', title: store.folderName(dir), hint: store.shortPath(dir), keywords: dir,
      run: () => {
        const found = terminals.find((t) => t.s.cwd === dir)!;
        store.selectSurface(found.s.id);
      },
    })),
    ...state.workspaces.map((w): Entry => ({
      category: 'Workspaces', icon: w.starred ? 'star-full' : 'sidebar', title: `${store.project(w.projectId)?.name} / ${store.workspaceTitle(w)}`, hint: w.starred ? 'Starred' : undefined,
      run: () => store.selectWorkspace(w.id),
    })),
    ...terminals.map(({ w, s }): Entry => ({
      category: 'Terminals', icon: s.kind === 'browser' ? 'globe' : 'terminal', title: store.surfaceTitle(s), hint: store.workspaceTitle(w), keywords: s.cwd ?? s.url,
      run: () => store.selectSurface(s.id),
    })),
    ...[...agentsApi.agents.values()].map((a): Entry => ({
      category: 'Agents', icon: /claude/i.test(a.name) ? 'claude' : 'bot', title: a.name, hint: a.status, keywords: a.task, run: () => store.selectSurface(a.surfaceId),
    })),
    ...data.profiles.flatMap((p): Entry[] => [
      { category: 'Agents', icon: p.cli === 'claude' ? 'claude' : p.icon ?? 'bot', title: `Start ${p.name}`, hint: p.cli, keywords: `${p.description} ${p.role ?? ''}`, run: () => { agentsApi.launch(p.id); } },
      { category: 'Agents', icon: 'sliders', title: `Edit ${p.name}`, hint: 'Profile', run: () => editProfile(p.id) },
    ]),
    ...data.teams.map((t): Entry => ({ category: 'Workflows', icon: 'type-hierarchy', title: t.prompt.slice(0, 60) || 'Agentic workflow', hint: `${t.agents.length} agents`, run: () => openTeam(t.surface) })),
    ...settingsIndex().map((x): Entry => ({ category: 'Settings', icon: 'settings-gear', title: x.label, hint: x.section, keywords: x.keywords, run: () => openSetting(x.section, x.label) })),
    ...commandEntries(projectCommands, cwd),
  ];
}

const initial = { search: '', switcher: '', palette: '>' };

export function Search({ mode }: { mode: keyof typeof initial }) {
  const [text, setText] = useState(initial[mode]);
  const [index, setIndex] = useState(0);
  const [project, setProject] = useState<{ name: string; command: string }[]>([]);
  const list = useRef<HTMLDivElement>(null);
  const cwd = store.focusedSurface().cwd;
  useEffect(() => { if (cwd) bridge.invoke<{ name: string; command: string }[]>('project:commands', cwd).then(setProject); }, [cwd]);

  const commandMode = text.startsWith('>');
  const query = (commandMode ? text.slice(1) : text).trim();
  const all = entriesFor(project, cwd).filter((e) => {
    if (commandMode) return e.category === 'Commands';
    if (mode === 'switcher') return e.category === 'Workspaces' || e.category === 'Terminals';
    return query ? true : e.category === 'Workspaces' || e.category === 'Terminals' || e.category === 'Commands';
  });
  const scored = all
    .map((e) => ({ e, s: query ? Math.max(score(query, e.title) * 2, score(query, `${e.title} ${e.hint ?? ''} ${e.keywords ?? ''}`)) : 1 }))
    .filter((x) => x.s);
  // Categories appear in the order of their best match; entries stay together under one heading.
  const groups = new Map<string, typeof scored>();
  for (const x of [...scored].sort((a, b) => b.s - a.s)) groups.set(x.e.category, [...(groups.get(x.e.category) ?? []), x]);
  const limit = commandMode || mode === 'switcher' ? 200 : 6;
  const entries = [...groups.values()].flatMap((g) => g.slice(0, limit).map((x) => x.e));
  const at = Math.min(index, Math.max(0, entries.length - 1));
  useEffect(() => { list.current?.querySelector('button.active')?.scrollIntoView({ block: 'nearest' }); }, [at]);
  const choose = (e?: Entry) => { if (!e) return; close(); e.run(); };

  return (
    <div className="palette" role="dialog" aria-label="Search" onMouseDown={(e) => e.stopPropagation()}>
      <div className="palette-input">
        <Icon name="search" size={15} />
        <input
          autoFocus value={text} spellCheck={false}
          placeholder={mode === 'switcher' ? 'Go to a workspace or terminal' : 'Search, or type > for commands'}
          onChange={(e) => { setText(e.target.value); setIndex(0); }}
          onKeyDown={(e) => {
            const count = Math.max(1, entries.length);
            if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((at + 1) % count); }
            if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((at - 1 + count) % count); }
            if (e.key === 'Enter') choose(entries[at]);
            if (e.key === 'Escape') close();
          }}
        />
        <kbd>Esc</kbd>
      </div>
      <div className="results" ref={list}>
        {entries.map((e, i) => (
          <div key={`${e.category}:${e.title}:${i}`}>
            {(i === 0 || entries[i - 1].category !== e.category) && <h4>{e.category}</h4>}
            <button className={i === at ? 'active' : ''} onMouseMove={() => setIndex(i)} onClick={() => choose(e)}>
              <Icon name={e.icon} size={14} />
              <span className="ellipsis">{e.title}</span>
              {e.hint && <span className="result-hint ellipsis">{e.hint}</span>}
            </button>
          </div>
        ))}
        {!entries.length && <div className="empty">Nothing matches “{query}”</div>}
      </div>
    </div>
  );
}
