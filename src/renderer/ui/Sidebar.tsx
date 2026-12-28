import { useState } from 'react';
import type { Workspace } from '../../shared/types';
import { bridge } from '../bridge';
import { closeWorkspaces, renameWorkspace, run } from '../commands';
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
      {button('plus', 'workspace.new', 'New workspace')}
      {button('back', 'workspace.prev', 'Previous workspace')}
      {button('forward', 'workspace.next', 'Next workspace')}
    </div>
  );
}

function menuFor(w: Workspace): MenuItem[] {
  const i = state.workspaces.indexOf(w);
  const others = (list: Workspace[]) => ({ disabled: !list.length, run: () => closeWorkspaces(list.map((x) => x.id)) });
  return [
    { label: w.starred ? 'Unstar' : 'Star', run: () => store.toggleStar(w.id) },
    { label: w.pinned ? 'Unpin Workspace' : 'Pin Workspace', run: () => store.togglePin(w.id) },
    { label: 'Rename Workspace…', keys: keysFor('workspace.rename'), run: () => renameWorkspace(w.id) },
    { label: 'Remove Custom Name', disabled: !w.name, run: () => { w.name = undefined; emit(); } },
    {
      label: 'Workspace Color', sub: [
        { label: 'Clear Color', run: () => { w.color = undefined; emit(); } },
        {},
        ...colors.map(([label, swatch]) => ({ label, swatch, run: () => { w.color = swatch; emit(); } })),
      ],
    },
    { label: 'Open Folder in Explorer', run: () => bridge.send('open:folder', store.focusedSurface(w).cwd) },
    {},
    { label: 'Move Up', disabled: i === 0, run: () => store.moveWorkspace(w.id, i - 1) },
    { label: 'Move Down', disabled: i === state.workspaces.length - 1, run: () => store.moveWorkspace(w.id, i + 1) },
    { label: 'Move to Top', disabled: i === 0, run: () => store.moveWorkspace(w.id, 0) },
    {},
    { label: 'Close Workspace', keys: keysFor('workspace.close'), run: () => closeWorkspaces([w.id]) },
    { label: 'Close Other Workspaces', ...others(state.workspaces.filter((x) => x !== w)) },
    { label: 'Close Workspaces Below', ...others(state.workspaces.slice(i + 1)) },
    { label: 'Close Workspaces Above', ...others(state.workspaces.slice(0, i)) },
    {},
    { label: 'Mark Workspace as Read', disabled: !store.unread((n) => n.workspaceId === w.id), run: () => store.markWorkspace(w.id, true) },
    { label: 'Mark Workspace as Unread', run: () => store.markWorkspace(w.id, false) },
  ];
}

function Row({ w }: { w: Workspace }) {
  const [over, setOver] = useState(false);
  const count = store.unread((n) => n.workspaceId === w.id);
  const latest = state.notifications.find((n) => n.workspaceId === w.id);
  const ids = layout.panes(w.root).flatMap((p) => p.surfaces).filter((id) => w.surfaces[id].kind === 'terminal');
  const dirs = [...new Set([store.focusedSurface(w).cwd, ...ids.map((id) => w.surfaces[id].cwd)].filter(Boolean) as string[])].slice(0, 3);
  const ports = [...new Set(ids.flatMap((id) => state.meta[id]?.ports ?? []))].slice(0, 6);
  const prs = dirs.map((d) => state.git[d]?.pr).filter((p, i, all) => p && all.findIndex((q) => q?.url === p.url) === i);
  const states = ids.map((id) => state.agentState[id]).filter(Boolean);
  const agentState = ['Needs input', 'Running', 'Idle'].find((s) => states.includes(s));
  const agent = ids.map((id) => state.meta[id]?.agent).find(Boolean);

  return (
    <div
      className={`row ${w.id === state.activeWorkspace ? 'selected' : ''} ${over ? 'drop' : ''}`}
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
        store.moveWorkspace(e.dataTransfer.getData('text/workspace'), state.workspaces.indexOf(w));
      }}
      onClick={() => store.selectWorkspace(w.id)}
      onDoubleClick={() => renameWorkspace(w.id)}
      onContextMenu={(e) => { e.preventDefault(); state.menu = { x: e.clientX, y: e.clientY, items: menuFor(w) }; emit(false); }}
    >
      <div className="row-title">
        {count > 0 && <span className="badge">{count}</span>}
        {w.pinned && <Icon name="pin" size={12} />}
        <span className="ellipsis">{store.workspaceTitle(w)}</span>
        <button
          className={`row-star ${w.starred ? 'on' : ''}`} title={w.starred ? 'Remove from Starred' : 'Add to Starred'} aria-pressed={!!w.starred}
          onClick={(e) => { e.stopPropagation(); store.toggleStar(w.id); }} onDoubleClick={(e) => e.stopPropagation()}
        ><Icon name={w.starred ? 'star-full' : 'star-empty'} size={13} /></button>
        <button className="row-close" title="Close workspace" onClick={(e) => { e.stopPropagation(); closeWorkspaces([w.id]); }}><Icon name="close" size={12} /></button>
      </div>
      {latest && <div className="row-note">{latest.body}</div>}
      {(agent || agentState) && (
        <div className={`row-agent ${agentState === 'Needs input' ? 'waiting' : ''}`}>
          {[agent ?? 'Claude Code', agentState ?? 'Running'].join(' · ')}
        </div>
      )}
      {w.status.length > 0 && (
        <div className="pills">{w.status.map((s) => <span key={s.key} className="pill" style={{ color: s.color }}>{s.value}</span>)}</div>
      )}
      {w.progress && (
        <div className="progress" title={w.progress.label}>
          <div style={{ width: `${w.progress.value * 100}%` }} />
          {w.progress.label && <span>{w.progress.label}</span>}
        </div>
      )}
      {w.log && <div className={`row-log ${w.log.level}`}>{w.log.text}</div>}
      {/* A folder that only repeats the title adds nothing. */}
      {dirs.filter((d) => state.git[d]?.branch || dirs.length > 1 || store.folderName(d) !== store.workspaceTitle(w)).map((d) => (
        <div className="row-path" key={d} title={d}>
          {state.git[d]?.branch && <>{state.git[d].branch}{state.git[d].dirty ? '*' : ''} • </>}
          {store.shortPath(d).replace(/\\/g, ' / ')}
        </div>
      ))}
      {prs.map((p) => (
        <div className="row-path" key={p!.url}>
          <a onClick={(e) => { e.stopPropagation(); store.splitPane('right', 'browser', { workspaceId: w.id, url: p!.url }); }}>PR #{p!.number}</a> {p!.state.toLowerCase()}
        </div>
      ))}
      {ports.length > 0 && (
        <div className="row-path">
          {ports.map((port, i) => (
            <span key={port}>
              {i > 0 && ', '}
              <a onClick={(e) => { e.stopPropagation(); store.splitPane('right', 'browser', { workspaceId: w.id, url: `http://localhost:${port}` }); }}>:{port}</a>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function Sidebar() {
  useStore();
  const width = state.settings.sidebarWidth;
  const starred = state.workspaces.filter((w) => w.starred);
  const others = state.workspaces.filter((w) => !w.starred);
  const drag = (e: React.PointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const left = e.currentTarget.parentElement!.getBoundingClientRect().left;
    const move = (m: PointerEvent) => store.updateSettings({ sidebarWidth: Math.min(420, Math.max(180, m.clientX - left)) }, false);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      store.updateSettings({});
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <aside className="sidebar" style={{ width }}>
      <div className="rows" onDoubleClick={(e) => { if (e.target === e.currentTarget) store.createWorkspace({}); }}>
        {starred.length > 0 && (
          <>
            <h3 className="rows-title"><Icon name="star-full" size={12} />Starred</h3>
            {starred.map((w) => <Row key={w.id} w={w} />)}
          </>
        )}
        {others.length > 0 && <h3 className="rows-title">Workspaces</h3>}
        {others.map((w) => <Row key={w.id} w={w} />)}
      </div>
      <div className="sidebar-foot">
        <button className="foot-button" onClick={() => run('workspace.new')}><Icon name="plus" size={15} />New workspace</button>
        <button className="tool" title="Settings and shortcuts" onClick={() => run('settings.open')}><Icon name="settings-gear" size={16} /></button>
      </div>
      <div className="sidebar-resize" onPointerDown={drag} />
    </aside>
  );
}
