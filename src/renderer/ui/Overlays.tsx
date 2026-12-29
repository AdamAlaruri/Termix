import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import * as store from '../store';
import { emit, MenuItem, state, useStore } from '../store';
import { FolderDialog } from './FolderDialog';
import { close, Search } from './Search';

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
  const open = state.overlay || state.menu || state.prompt || state.folder;
  // Menus take no focus, so Escape is caught at the window.
  useEffect(() => {
    if (!state.menu) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } };
    addEventListener('keydown', onKey, true);
    return () => removeEventListener('keydown', onKey, true);
  }, [state.menu]);
  if (!open) return null;
  return (
    <div
      className={`scrim ${state.prompt || state.folder || (state.overlay && state.overlay !== 'notifications') ? 'dim' : ''}`}
      onMouseDown={close}
      onContextMenu={(e) => { e.preventDefault(); close(); }}
    >
      {state.prompt ? <Prompt /> : state.folder ? <FolderDialog key={state.folder.id ?? 'new'} id={state.folder.id} /> : (
        <>
          {state.overlay && state.overlay !== 'notifications' && <Search key={state.overlay} mode={state.overlay} />}
          {state.overlay === 'notifications' && <Notifications />}
          {state.menu && <div onMouseDown={(e) => e.stopPropagation()}><MenuList items={state.menu.items} x={state.menu.x} y={state.menu.y} /></div>}
        </>
      )}
    </div>
  );
}
