import { useState } from 'react';
import type { Project, Workspace } from '../../shared/types';
import { bridge } from '../bridge';
import { closeWorkspaces, openProject, renameWorkspace, run } from '../commands';
import { keysFor } from '../keys';
import * as layout from '../layout';
import * as store from '../store';
import { emit, MenuItem, state, useStore } from '../store';
import { Icon } from './icons';

const colors: [string, string][] = [
  ['Red', '#d0453c'], ['Orange', '#cc5a18'], ['Amber', '#bfa024'], ['Olive', '#8fbc3a'], ['Green', '#35b866'], ['Teal', '#27bdbd'],
  ['Blue', '#3a72d8'], ['Indigo', '#4a47c4'], ['Purple', '#8532b5'], ['Magenta', '#c02d6b'], ['Brown', '#c4761c'], ['Charcoal', '#7d93c4'],
];

export function TopButtons() {
  useStore();
  const count = store.unread(() => true);
  const button = (icon: string, command: string, title: string) => (
    <button className="tool" title={`${title} (${keysFor(command)})`} onClick={() => run(command)}><Icon name={icon} /></button>
  );
  return (
    <div className="top-buttons">
      {button('sidebar', 'sidebar.toggle', 'Toggle sidebar')}
      <button className="tool" title={`Notifications (${keysFor('notifications.show')})`} onClick={() => run('notifications.show')}>
        <Icon name="bell" />
        {count > 0 && <span className="dot-count">{count}</span>}
      </button>
      {button('plus', 'workspace.new', 'New session')}
      {button('back', 'workspace.prev', 'Previous session')}
      {button('forward', 'workspace.next', 'Next session')}
    </div>
  );
}

function openMenu(e: React.MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  state.menu = { x: e.clientX, y: e.clientY, items };
  emit(false);
}

function sessionMenu(w: Workspace): MenuItem[] {
  const siblings = store.sessionsOf(w.projectId);
  const i = siblings.indexOf(w);
  return [
    { label: w.starred ? 'Unstar' : 'Star', run: () => store.toggleStar(w.id) },
    { label: w.pinned ? 'Unpin' : 'Pin to Top of Project', run: () => store.togglePin(w.id) },
    { label: 'Rename Session…', keys: keysFor('workspace.rename'), run: () => renameWorkspace(w.id) },
    { label: 'Duplicate Session', run: () => store.change({ op: 'sessionDuplicate', id: w.id }) },
    {
      label: 'Session Color', sub: [
        { label: 'Clear Color', run: () => { w.color = undefined; emit(); } },
        {},
        ...colors.map(([label, swatch]) => ({ label, swatch, run: () => { w.color = swatch; emit(); } })),
      ],
    },
    { label: 'Workflow Map', run: () => store.selectWorkspace(w.id, 'map') },
    { label: 'Reopen Closed Tab', keys: keysFor('surface.reopen'), disabled: !w.closed?.length, run: () => { store.selectWorkspace(w.id, 'workspace'); store.reopenClosed(w.id); } },
    { label: 'Open Folder in Explorer', run: () => bridge.send('open:folder', store.focusedSurface(w).cwd) },
    {},
    { label: 'Move Up', disabled: i <= 0, run: () => store.moveWorkspace(w.id, i - 1) },
    { label: 'Move Down', disabled: i === siblings.length - 1, run: () => store.moveWorkspace(w.id, i + 1) },
    { label: 'Mark as Read', disabled: !store.unread((n) => n.workspaceId === w.id), run: () => store.markWorkspace(w.id, true) },
    { label: 'Mark as Unread', run: () => store.markWorkspace(w.id, false) },
    {},
    { label: 'Archive Session (ends its terminals)', run: () => archiveSession(w) },
    { label: 'Delete Session…', keys: keysFor('workspace.close'), run: () => closeWorkspaces([w.id]) },
  ];
}

function archiveSession(w: Workspace) {
  store.requestClose(Object.keys(w.surfaces), () => store.change({ op: 'sessionUpdate', id: w.id, patch: { archived: true } }));
}

export function projectMenu(p: Project): MenuItem[] {
  const i = state.projects.indexOf(p);
  const patch = (value: Partial<Project>) => store.change({ op: 'projectUpdate', id: p.id, patch: value });
  const open = (view: string) => () => { const first = store.sessionsOf(p.id)[0]; if (first) store.selectWorkspace(store.active().projectId === p.id ? store.active().id : first.id, view); };
  return [
    { label: 'New Session', run: () => store.createWorkspace({ projectId: p.id }) },
    { label: 'Workflow Map', run: open('map') },
    { label: 'Project Settings', run: open('project') },
    { label: p.starred ? 'Unstar Project' : 'Star Project', run: () => patch({ starred: !p.starred }) },
    { label: 'Rename Project…', run: () => { state.prompt = { title: 'Rename project', value: p.name, ok: (name) => { patch({ name }); } }; emit(false); } },
    { label: 'Open Folder in Explorer', run: () => bridge.send('open:folder', p.dir) },
    {},
    { label: 'Move Up', disabled: i === 0, run: () => store.change({ op: 'projectMove', id: p.id, to: i - 1 }) },
    { label: 'Move Down', disabled: i === state.projects.length - 1, run: () => store.change({ op: 'projectMove', id: p.id, to: i + 1 }) },
    {},
    { label: 'Archive Project (ends its terminals)', run: () => store.requestClose(store.sessionsOf(p.id).flatMap((w) => Object.keys(w.surfaces)), () => patch({ archived: true })) },
    { label: 'Delete Project…', run: () => deleteProject(p) },
  ];
}

export function deleteProject(p: Project) {
  state.prompt = {
    title: `Delete project "${p.name}"?`,
    detail: 'Its sessions, layouts and maps are removed and their terminals closed. The folder and its files are not touched.',
    ok: () => { store.change({ op: 'projectDelete', id: p.id }); },
  };
  emit(false);
}

function Row({ w, label }: { w: Workspace; label?: string }) {
  const [over, setOver] = useState(false);
  const count = store.unread((n) => n.workspaceId === w.id);
  const selected = w.id === state.activeWorkspace;
  const latest = state.notifications.find((n) => n.workspaceId === w.id && !n.read);
  const ids = layout.panes(w.root).flatMap((p) => p.surfaces).filter((id) => w.surfaces[id].kind === 'terminal');
  const ports = [...new Set(ids.flatMap((id) => state.meta[id]?.ports ?? []))].slice(0, 6);
  const states = ids.map((id) => state.agentState[id]).filter(Boolean);
  const agentState = ['Needs input', 'Running', 'Idle'].find((s) => states.includes(s));
  const agent = ids.map((id) => state.meta[id]?.agent).find(Boolean);
  const dir = store.focusedSurface(w).cwd;
  const git = dir ? state.git[dir] : undefined;

  return (
    <div
      className={`row session ${selected ? 'selected' : ''} ${over ? 'drop' : ''}`}
      style={w.color ? ({ '--row-color': w.color } as React.CSSProperties) : undefined}
      data-workspace={w.id}
      draggable
      onDragStart={(e) => e.dataTransfer.setData('text/workspace', w.id)}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('text/workspace') || e.dataTransfer.types.includes('text/surface')) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        document.body.classList.remove('tab-drag');
        const tab = e.dataTransfer.getData('text/surface');
        if (tab) return store.moveToWorkspace(tab, w.id);
        const moved = store.workspace(e.dataTransfer.getData('text/workspace'));
        if (moved && moved.projectId === w.projectId) store.moveWorkspace(moved.id, store.sessionsOf(w.projectId).indexOf(w));
      }}
      onClick={() => store.selectWorkspace(w.id)}
      onDoubleClick={() => renameWorkspace(w.id)}
      onContextMenu={(e) => openMenu(e, sessionMenu(w))}
    >
      <div className="row-title">
        {count > 0 && <span className="badge">{count}</span>}
        {w.pinned && <Icon name="pin" size={12} />}
        <span className="ellipsis">{label ?? store.workspaceTitle(w)}</span>
        {(agent || agentState) && <span className={`row-dot ${agentState === 'Needs input' ? 'waiting' : ''}`} title={`${agent ?? 'Claude Code'} · ${agentState ?? 'Running'}`} />}
        <button
          className={`row-star ${w.starred ? 'on' : ''}`} title={w.starred ? 'Remove from Starred' : 'Add to Starred'} aria-pressed={!!w.starred}
          onClick={(e) => { e.stopPropagation(); store.toggleStar(w.id); }} onDoubleClick={(e) => e.stopPropagation()}
        ><Icon name={w.starred ? 'star-full' : 'star-empty'} size={13} /></button>
        <button className="row-close" title="Session menu" onClick={(e) => openMenu(e, sessionMenu(w))}><Icon name="ellipsis" size={13} /></button>
      </div>
      {latest && <div className="row-note">{latest.body}</div>}
      {w.status.length > 0 && <div className="pills">{w.status.map((s) => <span key={s.key} className="pill" style={{ color: s.color }}>{s.value}</span>)}</div>}
      {w.progress && (
        <div className="progress" title={w.progress.label}>
          <div style={{ width: `${w.progress.value * 100}%` }} />
          {w.progress.label && <span>{w.progress.label}</span>}
        </div>
      )}
      {w.log && <div className={`row-log ${w.log.level}`}>{w.log.text}</div>}
      {/* Details for the selected session only, so a long list stays readable. */}
      {selected && !label && (git?.branch || ports.length > 0) && (
        <div className="row-path">
          {git?.branch && <>{git.branch}{git.dirty ? '*' : ''} </>}
          {git?.pr && <a onClick={(e) => { e.stopPropagation(); store.splitPane('right', 'browser', { workspaceId: w.id, url: git.pr!.url }); }}>PR #{git.pr.number} </a>}
          {ports.map((port) => <a key={port} onClick={(e) => { e.stopPropagation(); store.splitPane('right', 'browser', { workspaceId: w.id, url: `http://localhost:${port}` }); }}>:{port} </a>)}
        </div>
      )}
    </div>
  );
}

function ProjectGroup({ p, query }: { p: Project; query: string }) {
  const [over, setOver] = useState(false);
  const all = store.sessionsOf(p.id);
  const matches = query && !p.name.toLowerCase().includes(query) ? all.filter((w) => store.workspaceTitle(w).toLowerCase().includes(query)) : all;
  if (query && !matches.length) return null;
  const open = query ? true : p.expanded;
  const current = store.active().projectId === p.id;
  const count = store.unread((n) => all.some((w) => w.id === n.workspaceId));
  const toggle = () => store.change({ op: 'projectUpdate', id: p.id, patch: { expanded: !p.expanded } });
  const rows = [...matches].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
  return (
    <div className={`project ${current ? 'current' : ''}`}>
      <div
        className={`project-head ${over ? 'drop' : ''}`} title={p.dir} draggable
        onDragStart={(e) => e.dataTransfer.setData('text/project', p.id)}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('text/project')) { e.preventDefault(); setOver(true); } }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { setOver(false); const id = e.dataTransfer.getData('text/project'); if (id !== p.id) store.change({ op: 'projectMove', id, to: state.projects.indexOf(p) }); }}
        onClick={toggle}
        onContextMenu={(e) => openMenu(e, projectMenu(p))}
      >
        <Icon name={open ? 'chevron-down' : 'chevron-right'} size={13} />
        <Icon name={p.icon} size={14} />
        <span className="ellipsis">{p.name}</span>
        {!open && count > 0 && <span className="badge">{count}</span>}
        {p.starred && <span className="project-star"><Icon name="star-full" size={11} /></span>}
        <button className="row-close" title="New session" onClick={(e) => { e.stopPropagation(); store.createWorkspace({ projectId: p.id }); }}><Icon name="plus" size={13} /></button>
        <button className="row-close" title="Project menu" onClick={(e) => openMenu(e, projectMenu(p))}><Icon name="ellipsis" size={13} /></button>
      </div>
      {open && <div className="sessions">{rows.map((w) => <Row key={w.id} w={w} />)}</div>}
    </div>
  );
}

export function Sidebar() {
  useStore();
  const [query, setQuery] = useState('');
  const [showArchive, setShowArchive] = useState(false);
  const width = state.settings.sidebarWidth;
  const q = query.trim().toLowerCase();
  const starred = q ? [] : state.workspaces.filter((w) => w.starred);
  const starredProjects = q ? [] : state.projects.filter((p) => p.starred && !p.archived);
  const projects = state.projects.filter((p) => !p.archived);
  const oldProjects = state.projects.filter((p) => p.archived);
  const oldSessions = state.archived.filter((w) => w.archived);
  const drag = (e: React.PointerEvent) => {
    const handle = e.currentTarget as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const left = handle.parentElement!.getBoundingClientRect().left;
    const move = (m: PointerEvent) => store.updateSettings({ sidebarWidth: Math.min(420, Math.max(180, m.clientX - left)) }, false);
    const up = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('lostpointercapture', up);
      store.updateSettings({});
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('lostpointercapture', up);
  };
  return (
    <aside className="sidebar" style={{ width }}>
      <div className="sidebar-search">
        <Icon name="search" size={13} />
        <input value={query} placeholder="Search projects and sessions" spellCheck={false} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQuery('')} />
      </div>
      <div className="rows">
        {(starred.length > 0 || starredProjects.length > 0) && (
          <>
            <h3 className="rows-title"><Icon name="star-full" size={12} />Starred</h3>
            {starredProjects.map((p) => (
              <div key={p.id} className="row session" onClick={() => store.sessionsOf(p.id)[0] && store.selectWorkspace(store.sessionsOf(p.id)[0].id)} onContextMenu={(e) => openMenu(e, projectMenu(p))}>
                <div className="row-title"><Icon name={p.icon} size={13} /><span className="ellipsis">{p.name}</span></div>
              </div>
            ))}
            {starred.map((w) => <Row key={w.id} w={w} label={`${store.project(w.projectId)?.name} / ${store.workspaceTitle(w)}`} />)}
          </>
        )}
        <h3 className="rows-title">Projects</h3>
        {projects.map((p) => <ProjectGroup key={p.id} p={p} query={q} />)}
        {(oldProjects.length > 0 || oldSessions.length > 0) && (
          <>
            <button className="rows-title archive-toggle" onClick={() => setShowArchive(!showArchive)}>
              <Icon name={showArchive ? 'chevron-down' : 'chevron-right'} size={12} />Archived ({oldProjects.length + oldSessions.length})
            </button>
            {showArchive && oldProjects.map((p) => (
              <div key={p.id} className="row session archived" title="Restore project" onClick={() => store.change({ op: 'projectUpdate', id: p.id, patch: { archived: false } })} onContextMenu={(e) => openMenu(e, [{ label: 'Delete Project…', run: () => deleteProject(p) }])}>
                <div className="row-title"><Icon name={p.icon} size={13} /><span className="ellipsis">{p.name}</span></div>
              </div>
            ))}
            {showArchive && oldSessions.map((w) => (
              <div key={w.id} className="row session archived" title="Restore session (starts new terminals)" onClick={() => store.change({ op: 'sessionUpdate', id: w.id, patch: { archived: false } })} onContextMenu={(e) => openMenu(e, [{ label: 'Delete Session', run: () => store.change({ op: 'sessionDelete', id: w.id }) }])}>
                <div className="row-title"><span className="ellipsis">{store.project(w.projectId)?.name} / {w.name ?? 'Session'}</span></div>
              </div>
            ))}
          </>
        )}
      </div>
      <div className="sidebar-foot">
        <button className="foot-button" onClick={() => openProject()} title={`Open a folder as a project (${keysFor('project.new')})`}><Icon name="plus" size={15} />Open project</button>
        <button className="tool" title="Settings and shortcuts" onClick={() => run('settings.open')}><Icon name="settings-gear" size={16} /></button>
      </div>
      <div className="sidebar-resize" onPointerDown={drag} />
    </aside>
  );
}
