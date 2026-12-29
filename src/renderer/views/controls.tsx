// Form controls shared by Settings and Agent profiles.
import { ReactNode } from 'react';
import { Icon } from '../ui/icons';
import { emit, state } from '../store';

export const Toggle = ({ on, change, label }: { on: boolean; change: (v: boolean) => void; label: string }) =>
  <button type="button" role="switch" aria-checked={on} aria-label={label} className={`toggle ${on ? 'on' : ''}`} onClick={() => change(!on)}><i /></button>;

export function Segmented<T extends string>({ value, options, change }: { value: T; options: [T, string][]; change: (v: T) => void }) {
  return (
    <div className="segmented">
      {options.map(([v, label]) => <button type="button" key={v} className={v === value ? 'on' : ''} aria-pressed={v === value} onClick={() => change(v)}>{label}</button>)}
    </div>
  );
}

/** Compact text navigation: the current item is underlined, nothing is boxed. */
export function Tabs<T extends string>({ value, options, change, label }: { value: T; options: [T, string, number?][]; change: (v: T) => void; label: string }) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {options.map(([v, text, count]) => (
        <button type="button" role="tab" key={v} aria-selected={v === value} className={v === value ? 'on' : ''} onClick={() => change(v)}>
          {text}{!!count && <em>{count}</em>}
        </button>
      ))}
    </div>
  );
}

/** A labelled line: description on the left, control on the right. */
export function Setting({ label, description, children, stacked }: { label: string; description?: string; children: ReactNode; stacked?: boolean }) {
  return (
    <div className={`setting ${stacked ? 'stacked' : ''}`} data-setting={label}>
      <div className="setting-text">
        <span>{label}</span>
        {description && <p>{description}</p>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

export function Card({ icon, title, description, children, collapsed }: { icon?: string; title: string; description?: string; children: ReactNode; collapsed?: boolean }) {
  const head = (
    <>
      {icon && <span className="card-icon"><Icon name={icon} size={15} /></span>}
      <div className="card-title">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
    </>
  );
  // `collapsed` makes a card that starts closed.
  return collapsed
    ? <details className="panel"><summary>{head}<Icon name="chevron-down" size={14} /></summary><div className="panel-rows">{children}</div></details>
    : <section className="panel"><header>{head}</header><div className="panel-rows">{children}</div></section>;
}

/** Commits on blur or Enter, so half-typed values are never saved. */
export function TextInput({ value, save, area, ...rest }: { value: string; save: (v: string) => void; area?: boolean; placeholder?: string; type?: string; rows?: number; 'aria-label'?: string }) {
  const commit = (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { if (e.target.value !== value) save(e.target.value); };
  return area
    ? <textarea key={value} rows={3} defaultValue={value} onBlur={commit} {...rest} />
    : <input key={value} defaultValue={value} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} {...rest} />;
}

/** The one dropdown: a button that opens the app's own menu, so every list of choices looks the same. */
export function Select<T extends string>({ value, options, change, label, placeholder }: {
  value: T; options: [T, string][]; change: (v: T) => void; label: string; placeholder?: string;
}) {
  const current = options.find((o) => o[0] === value);
  return (
    <button type="button" className="select" aria-label={label} aria-haspopup="menu"
      onClick={(e) => {
        // Placed under the button, so it opens in the same spot by mouse or keyboard.
        const r = e.currentTarget.getBoundingClientRect();
        state.menu = { x: r.left, y: r.bottom + 4, items: options.map(([v, text]) => ({ label: text, keys: v === value ? '✓' : '', run: () => change(v) })) };
        emit(false);
      }}>
      <span className="ellipsis">{current?.[1] ?? placeholder ?? 'Choose…'}</span><Icon name="chevron-down" size={13} />
    </button>
  );
}
