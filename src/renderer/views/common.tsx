import { Icon } from '../ui/icons';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { emit, MenuItem, state } from '../store';

export function menu(e: React.MouseEvent, items: MenuItem[]) {
  e.preventDefault();
  e.stopPropagation();
  state.menu = { x: e.clientX, y: e.clientY, items };
  emit(false);
}

export function ask(title: string, value: string | undefined, ok: (v: string) => void, detail?: string) {
  state.prompt = { title, value, detail, ok };
  emit(false);
}
export const confirm = (title: string, detail: string, ok: () => void) => ask(title, undefined, ok, detail);
export const report = (e: unknown) => confirm('Something went wrong', e instanceof Error ? e.message : String(e), () => {});

export function View({ title, actions, children, flush }: { title: string; actions?: ReactNode; children: ReactNode; flush?: boolean }) {
  return (
    <div className="view">
      <div className="view-head"><h1>{title}</h1><div className="view-actions">{actions}</div></div>
      <div className={flush ? 'view-body flush' : 'view-body'}>{children}</div>
    </div>
  );
}

export const Btn = ({ children, primary, danger, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean; danger?: boolean }) =>
  <button type="button" {...p} className={`btn ${primary ? 'primary' : ''} ${danger ? 'danger' : ''}`}>{children}</button>;

/** Renders only the rows in view; rows have a fixed height. */
export function VirtualList<T>({ items, height, render, empty }: { items: T[]; height: number; render: (item: T, i: number) => ReactNode; empty: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, h: 600 });
  useEffect(() => {
    const el = ref.current!;
    const update = () => setView({ top: el.scrollTop, h: el.clientHeight });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    update();
    return () => { observer.disconnect(); el.removeEventListener('scroll', update); };
  }, []);
  const first = Math.max(0, Math.floor(view.top / height) - 5);
  const last = Math.min(items.length, Math.ceil((view.top + view.h) / height) + 5);
  return (
    <div className="vlist" ref={ref}>
      {!items.length && (typeof empty === 'string' ? <div className="empty">{empty}</div> : empty)}
      <div style={{ height: items.length * height, position: 'relative' }}>
        {items.slice(first, last).map((item, i) => (
          <div key={first + i} style={{ position: 'absolute', top: (first + i) * height, height, left: 0, right: 0 }}>{render(item, first + i)}</div>
        ))}
      </div>
    </div>
  );
}

export const timeOfDay = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
export function dayLabel(t: number) {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(t).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
}
/** A newest-first list with a heading row before each day, for VirtualList. */
export function byDay<T extends { time: number }>(items: T[]) {
  const out: ({ day: string; item?: undefined } | { day?: undefined; item: T })[] = [];
  let last = '';
  for (const item of items) {
    const day = dayLabel(item.time);
    if (day !== last) out.push({ day: (last = day) });
    out.push({ item });
  }
  return out;
}

export function EmptyState({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return <div className="empty-state"><span className="page-icon"><Icon name={icon} size={20} /></span><b>{title}</b>{children && <p>{children}</p>}</div>;
}

export const clock = (t: number) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};
export const bytes = (n: number) => (n > 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(0)} MB`);
