// The split-pane area. Surface hosts live in one flat layer and are only moved, never re-parented,
// so terminals keep their state and web pages do not reload when the layout changes.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PaneNode, Surface, Workspace } from '../../shared/types';
import { statusOf as agentStatus } from '../agents';
import { bridge } from '../bridge';
import { assignment } from '../team';
import { closeSurfaces, renameSurface, run } from '../commands';
import { keysFor } from '../keys';
import * as layout from '../layout';
import * as store from '../store';
import { emit, MenuItem, state, useStore } from '../store';
import * as terminals from '../terminals';
import { Webview, webviews } from '../webviews';
import { Icon } from './icons';

const TAB_HEIGHT = 30;

function openMenu(e: React.MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  state.menu = { x: e.clientX, y: e.clientY, items };
  emit(false);
}

function tabMenu(w: Workspace, pane: PaneNode, id: string): MenuItem[] {
  const i = pane.surfaces.indexOf(id);
  const close = (label: string, ids: string[]) => ({ label, disabled: !ids.length, run: () => closeSurfaces(ids) });
  return [
    { label: 'Rename Tab…', keys: keysFor('surface.rename'), run: () => renameSurface(id) },
    {},
    close('Close Tab', [id]),
    close('Close Tabs to Left', pane.surfaces.slice(0, i)),
    close('Close Tabs to Right', pane.surfaces.slice(i + 1)),
    close('Close Other Tabs', pane.surfaces.filter((s) => s !== id)),
    {},
    {
      label: 'Move Tab to Pane', disabled: layout.panes(w.root).length < 2,
      sub: layout.panes(w.root).filter((p) => p !== pane).map((p) => ({ label: store.surfaceTitle(w.surfaces[p.active]), run: () => store.moveSurface(id, p.id) })),
    },
    { label: 'New Terminal Tab to Right', keys: keysFor('surface.new'), run: () => store.addSurface('terminal', { paneId: pane.id, index: i + 1 }) },
    { label: 'New Browser Tab to Right', run: () => store.addSurface('browser', { paneId: pane.id, index: i + 1 }) },
    {},
    { label: w.zoomedPane ? 'Unzoom Pane' : 'Zoom Pane', keys: keysFor('pane.zoom'), run: () => store.toggleZoom(pane.id) },
    {
      label: 'Mark Tab as Unread',
      run: () => {
        state.notifications.unshift({ id: layout.uid(), workspaceId: w.id, surfaceId: id, title: store.surfaceTitle(w.surfaces[id]), body: 'Marked as unread', time: Date.now(), read: false });
        emit();
      },
    },
  ];
}

function TabBar({ w, pane, focused }: { w: Workspace; pane: PaneNode; focused: boolean }) {
  const drop = (e: React.DragEvent, index?: number) => {
    const id = e.dataTransfer.getData('text/surface');
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    store.moveSurface(id, pane.id, index);
  };
  const allow = (e: React.DragEvent) => { if (e.dataTransfer.types.includes('text/surface')) e.preventDefault(); };
  const action = (icon: string, title: string, fn: () => void) => (
    <button className="tool" title={title} onClick={() => { store.focusPane(pane.id); fn(); }}><Icon name={icon} size={14} /></button>
  );
  return (
    <div className={`tabbar ${focused ? 'focused' : ''}`} onDragOver={allow} onDrop={(e) => drop(e)}>
      <div className="tabs">
        {pane.surfaces.map((id, i) => {
          const s = w.surfaces[id];
          const unread = store.unread((n) => n.surfaceId === id) > 0;
          const job = assignment(id);
          return (
            <div
              key={id}
              className={`tab ${pane.active === id ? 'active' : ''}`}
              data-surface={id}
              title={s.kind === 'browser' ? s.url : job ? `${job.agent}: ${job.task} (${job.state})\n${agentStatus(id)?.activity ?? ''}` : s.cwd}
              draggable
              onDragStart={(e) => { e.dataTransfer.setData('text/surface', id); setTimeout(() => document.body.classList.add('tab-drag'), 0); }}
              onDragEnd={() => document.body.classList.remove('tab-drag')}
              onDragOver={allow}
              onDrop={(e) => drop(e, i)}
              onClick={() => store.selectSurface(id)}
              onDoubleClick={() => renameSurface(id)}
              onAuxClick={(e) => { if (e.button === 1) closeSurfaces([id]); }}
              onContextMenu={(e) => openMenu(e, tabMenu(w, pane, id))}
            >
              <Icon name={s.kind === 'browser' ? 'globe' : /claude/i.test(state.meta[id]?.agent ?? '') ? 'claude' : 'terminal'} size={13} />
              <span className="ellipsis">{store.surfaceTitle(s)}{job && <small className={`tab-task st-${job.state}`}>{job.task}</small>}</span>
              {s.exitCode !== undefined && <span className="exit">{s.exitCode}</span>}
              {unread && <span className="tab-dot" />}
              <button className="tab-close" title="Close tab" onClick={(e) => { e.stopPropagation(); closeSurfaces([id]); }}><Icon name="close" size={11} /></button>
            </div>
          );
        })}
      </div>
      <div className="tab-actions" onDoubleClick={(e) => e.stopPropagation()}>
        {w.zoomedPane === pane.id && action('zoom', 'Unzoom pane', () => store.toggleZoom(pane.id))}
        {action('terminal', `New terminal tab (${keysFor('surface.new')})`, () => run('surface.new'))}
        {action('globe', 'New browser tab', () => run('browser.tab'))}
        {action('splitRight', `Split right (${keysFor('split.right')})`, () => run('split.right'))}
        {action('splitDown', `Split down (${keysFor('split.down')})`, () => run('split.down'))}
        {state.shells.length > 1 && (
          <button
            className="tool" title="New tab with another shell"
            onClick={(e) => openMenu(e, state.shells.map((sh) => ({ label: sh.name, run: () => store.addSurface('terminal', { paneId: pane.id, shellId: sh.id }) })))}
          >
            <Icon name="down" size={12} />
          </button>
        )}
      </div>
    </div>
  );
}

function TerminalHost({ id, visible, focused }: { id: string; visible: boolean; focused: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    terminals.create(id, ref.current!);
    return () => terminals.dispose(id);
  }, [id]);
  useEffect(() => terminals.setVisible(id, visible), [id, visible]);
  // Covered by another view: release the GPU context.
  useEffect(() => { if (state.view !== 'workspace') terminals.setVisible(id, false); else if (visible) terminals.setVisible(id, true); }, [state.view]);
  useEffect(() => {
    if (visible && focused && state.view === 'workspace' && !state.overlay && !state.prompt && state.find !== id) terminals.terminals.get(id)?.term.focus();
  });
  return <div className="term" ref={ref} />;
}

function toUrl(input: string) {
  const text = input.trim();
  if (/^(https?:|about:)/i.test(text)) return text;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(text)) return `http://${text}`;
  if (/^[^\s]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(text)) return `https://${text}`;
  return state.settings.searchUrl.replace('%s', encodeURIComponent(text));
}

const visited = (): string[] => JSON.parse(localStorage.getItem('browser-history') ?? '[]');

function Browser({ surface, focused }: { surface: Surface; focused: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<Webview>(null);
  const input = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState(surface.url ?? '');
  const [nav, setNav] = useState({ back: false, forward: false });
  const [loading, setLoading] = useState(false);

  useLayoutEffect(() => {
    const web = document.createElement('webview') as Webview;
    web.setAttribute('partition', 'persist:browser');
    web.setAttribute('allowpopups', '');
    web.setAttribute('src', surface.url || 'about:blank');
    const navigated = () => {
      const url = web.getURL();
      if (url === 'about:blank') return;
      setAddress(url);
      setNav({ back: web.canGoBack(), forward: web.canGoForward() });
      store.patchSurface(surface.id, { url });
      localStorage.setItem('browser-history', JSON.stringify([url, ...visited().filter((u) => u !== url)].slice(0, 300)));
    };
    web.addEventListener('did-start-loading', () => setLoading(true));
    web.addEventListener('did-stop-loading', () => setLoading(false));
    web.addEventListener('did-navigate', navigated);
    web.addEventListener('did-navigate-in-page', navigated);
    web.addEventListener('page-title-updated', (e) => store.patchSurface(surface.id, { title: (e as Event & { title: string }).title }));
    web.addEventListener('focus', () => {
      // A page can take focus by itself while loading; only a click in it moves the pane focus.
      if (!web.matches(':hover')) return;
      const w = store.ownerOf(surface.id);
      const pane = w && store.paneOf(w, surface.id);
      if (pane) store.focusPane(pane.id);
    });
    host.current!.appendChild(web);
    view.current = web;
    webviews.set(surface.id, web);
    if (!surface.url) setTimeout(() => input.current?.focus(), 50);
    return () => { webviews.delete(surface.id); web.remove(); };
  }, [surface.id]);

  const go = (e: React.FormEvent) => {
    e.preventDefault();
    if (!address.trim()) return;
    view.current!.loadURL(toUrl(address)).catch(() => {});
    view.current!.focus();
  };

  return (
    <div className="browser">
      <form className="address" onSubmit={go}>
        <button type="button" className="tool" title="Back" disabled={!nav.back} onClick={() => view.current!.goBack()}><Icon name="back" size={14} /></button>
        <button type="button" className="tool" title="Forward" disabled={!nav.forward} onClick={() => view.current!.goForward()}><Icon name="forward" size={14} /></button>
        <button type="button" className="tool" title={loading ? 'Stop loading' : 'Reload'} onClick={() => (loading ? view.current!.stop() : view.current!.reload())}><Icon name={loading ? 'close' : 'reload'} size={14} /></button>
        <datalist id={`history-${surface.id}`}>{visited().slice(0, 100).map((u) => <option key={u} value={u} />)}</datalist>
        <input list={`history-${surface.id}`} ref={input} value={address} placeholder="Search or enter address" spellCheck={false} onChange={(e) => setAddress(e.target.value)} onFocus={(e) => e.target.select()} autoFocus={focused && !surface.url} />
        <button type="button" className="tool" title="Developer tools" onClick={() => view.current!.openDevTools()}><Icon name="code" size={14} /></button>
        <button type="button" className="tool" title="Open in default browser" onClick={() => bridge.send('open:external', view.current!.getURL())}><Icon name="link-external" size={14} /></button>
      </form>
      {loading && <div className="loading" />}
      <div className="web" ref={host} />
    </div>
  );
}

function FindBar({ id }: { id: string }) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState({ index: -1, count: 0 });
  const handle = terminals.terminals.get(id)!;
  useEffect(() => {
    const sub = handle.search.onDidChangeResults((r) => setResult({ index: r.resultIndex, count: r.resultCount }));
    return () => { sub.dispose(); handle.search.clearDecorations(); };
  }, [handle]);
  const options = { decorations: { matchBackground: '#6b5a1e', activeMatchBackground: '#b8860b', matchOverviewRuler: '#d4a017', activeMatchColorOverviewRuler: '#ffcc00' } };
  const find = (forward: boolean, text = query) => (forward ? handle.search.findNext(text, options) : handle.search.findPrevious(text, options));
  const close = () => { state.find = null; emit(false); };
  return (
    <div className="findbar">
      <input
        autoFocus value={query} placeholder="Find" spellCheck={false}
        onChange={(e) => { setQuery(e.target.value); find(false, e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') find(e.shiftKey);
          if (e.key === 'Escape') close();
        }}
      />
      <span>{query ? `${result.count ? result.index + 1 : 0}/${result.count}` : ''}</span>
      <button className="tool" title="Previous match (Enter)" onClick={() => find(false)}><Icon name="up" size={13} /></button>
      <button className="tool" title="Next match (Shift+Enter)" onClick={() => find(true)}><Icon name="down" size={13} /></button>
      <button className="tool" title="Close (Esc)" onClick={close}><Icon name="close" size={12} /></button>
    </div>
  );
}

function terminalMenu(id: string): MenuItem[] {
  const has = terminals.terminals.get(id)?.term.hasSelection();
  return [
    { label: 'Copy', keys: 'Ctrl+C', disabled: !has, run: () => terminals.copySelection(id) },
    { label: 'Paste', keys: 'Ctrl+V', run: () => terminals.paste(id) },
    { label: 'Select All', run: () => terminals.terminals.get(id)?.term.selectAll() },
    {},
    { label: 'Split Right', keys: keysFor('split.right'), run: () => run('split.right') },
    { label: 'Split Down', keys: keysFor('split.down'), run: () => run('split.down') },
    { label: 'Split Left', run: () => run('split.left') },
    { label: 'Split Up', run: () => run('split.up') },
    { label: 'Zoom Pane', keys: keysFor('pane.zoom'), run: () => store.toggleZoom() },
    {},
    { label: 'Find…', keys: keysFor('find.open'), run: () => run('find.open') },
    { label: 'Clear Scrollback', keys: keysFor('terminal.clear'), run: () => run('terminal.clear') },
    { label: 'Open Folder in Explorer', run: () => bridge.send('open:folder', store.focusedSurface().cwd) },
    {},
    { label: 'Rename Tab…', keys: keysFor('surface.rename'), run: () => renameSurface(id) },
    { label: 'Reopen Closed Tab', keys: keysFor('surface.reopen'), disabled: !store.active().closed?.length, run: () => store.reopenClosed() },
    { label: 'Close Tab', keys: keysFor('surface.close'), run: () => closeSurfaces([id]) },
  ];
}

export function Stage() {
  useStore();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const measure = () => setSize({ w: ref.current!.clientWidth, h: ref.current!.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(ref.current!);
    measure();
    return () => observer.disconnect();
  }, []);

  const area = { x: 0, y: 0, ...size };
  const panes: React.ReactNode[] = [];
  const dividers: React.ReactNode[] = [];
  const places = new Map<string, { rect: layout.Rect; visible: boolean; focused: boolean; pane: PaneNode }>();

  const mounted = state.workspaces.filter((w) => state.opened.has(w.id));
  for (const w of mounted) {
    const shown = w.id === state.activeWorkspace;
    const computed = layout.compute(w.root, area);
    for (const { pane, rect: tiled } of computed.panes) {
      const zoomed = w.zoomedPane === pane.id;
      const rect = zoomed ? area : tiled;
      const visible = shown && (!w.zoomedPane || zoomed);
      const focused = shown && w.focusedPane === pane.id;
      for (const id of pane.surfaces) places.set(id, { rect, visible: visible && pane.active === id, focused, pane });
      if (!visible) continue;
      const active = pane.active;
      const unread = pane.surfaces.some((id) => store.unread((n) => n.surfaceId === id) > 0);
      panes.push(
        <div key={pane.id} data-pane={pane.id} className="pane" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
          <div onMouseDown={() => store.focusPane(pane.id)}><TabBar w={w} pane={pane} focused={focused} /></div>
          <div className="dropzones">
            {(['left', 'right', 'up', 'down'] as const).map((side) => (
              <div
                key={side} className={`dropzone ${side}`}
                onDragOver={(e) => { if (e.dataTransfer.types.includes('text/surface')) e.preventDefault(); }}
                onDrop={(e) => { e.preventDefault(); document.body.classList.remove('tab-drag'); store.dockSurface(e.dataTransfer.getData('text/surface'), pane.id, side); }}
              />
            ))}
          </div>
          {unread && <div className="ring" />}
          {state.flash[active] > Date.now() - 1000 && <div key={state.flash[active]} className="ring flash" />}
          {state.find === active && terminals.terminals.has(active) && <FindBar key={active} id={active} />}
        </div>,
      );
    }
    if (shown && !w.zoomedPane) {
      for (const { split, rect, area: bounds } of computed.dividers) {
        const row = split.dir === 'row';
        const drag = (e: React.PointerEvent) => {
          const target = e.currentTarget as HTMLElement;
          const origin = ref.current!.getBoundingClientRect();
          target.setPointerCapture(e.pointerId);
          document.body.classList.add('dragging');
          // At most one layout per frame.
          let frame = 0;
          let ratio = split.ratio;
          const apply = () => { frame = 0; w.root = layout.setRatio(w.root, split.id, ratio); emit(); };
          const move = (m: PointerEvent) => {
            ratio = row ? (m.clientX - origin.x - bounds.x) / bounds.w : (m.clientY - origin.y - bounds.y) / bounds.h;
            frame ||= requestAnimationFrame(apply);
          };
          const up = () => {
            document.body.classList.remove('dragging');
            target.removeEventListener('pointermove', move);
            target.removeEventListener('lostpointercapture', up);
            if (frame) { cancelAnimationFrame(frame); apply(); }
          };
          target.addEventListener('pointermove', move);
          target.addEventListener('lostpointercapture', up);
        };
        dividers.push(
          <div
            key={split.id} className={`divider ${row ? 'vertical' : 'horizontal'}`}
            style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
            onPointerDown={drag}
            onDoubleClick={() => { w.root = layout.setRatio(w.root, split.id, 0.5); emit(); }}
          />,
        );
      }
    }
  }

  // Stable order: React must never move an existing host (a moved webview reloads).
  const surfaces = mounted.flatMap((w) => Object.values(w.surfaces)).sort((a, b) => a.id.localeCompare(b.id));
  const order = useRef<string[]>([]);
  const alive = new Set(surfaces.map((s) => s.id));
  order.current = [...order.current.filter((id) => alive.has(id)), ...surfaces.map((s) => s.id).filter((id) => !order.current.includes(id))];
  const byId = new Map(surfaces.map((s) => [s.id, s]));

  return (
    <div className="stage" ref={ref}>
      {size.w > 0 && order.current.map((id) => {
        const surface = byId.get(id)!;
        const at = places.get(id)!;
        const { rect } = at;
        return (
          <div
            key={id}
            className={`surface ${at.visible ? '' : 'hidden'}`}
            data-surface={id}
            style={{ left: rect.x, top: rect.y + TAB_HEIGHT, width: rect.w, height: Math.max(0, rect.h - TAB_HEIGHT) }}
            onMouseDown={() => store.focusPane(at.pane.id)}
            onContextMenu={surface.kind === 'terminal' ? (e) => { store.focusPane(at.pane.id); openMenu(e, terminalMenu(id)); } : undefined}
          >
            {surface.kind === 'terminal'
              ? <TerminalHost id={id} visible={at.visible} focused={at.focused} />
              : <Browser surface={surface} focused={at.focused && at.visible} />}
          </div>
        );
      })}
      {panes}
      {dividers}
    </div>
  );
}
