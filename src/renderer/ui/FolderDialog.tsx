// Creating a project folder, and changing its name, icon and color afterwards.
import { useState } from 'react';
import { bridge } from '../bridge';
import { projectPalette } from '../projectColors';
import * as store from '../store';
import { state } from '../store';
import { Toggle } from '../views/controls';
import { Icon } from './icons';
import { close } from './Search';

export const folderColors = ['', ...projectPalette.map((c) => c[1])];
const icons = ['folder', 'code', 'globe', 'terminal', 'bot', 'sparkle', 'beaker', 'brain', 'layers', 'shield', 'wrench', 'palette', 'disk', 'cpu'];

export function FolderDialog({ id }: { id?: string }) {
  const p = id ? store.project(id) : undefined;
  const [name, setName] = useState(p?.name ?? '');
  const [icon, setIcon] = useState(p?.icon ?? 'folder');
  const [color, setColor] = useState(p?.color ?? '');
  const [dir, setDir] = useState(p?.dir ?? '');
  const [autoDocs, setAutoDocs] = useState(p?.autoDocs ?? true);
  const [busy, setBusy] = useState(false);
  const ready = !!name.trim() && !!dir && !busy;

  const choose = () => bridge.invoke<string | undefined>('dialog:folder').then((picked) => {
    if (!picked) return;
    setDir(picked);
    setName((n) => n || store.folderName(picked));
  });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    const ok = await store.change(p
      ? { op: 'projectUpdate', id: p.id, patch: { name, icon, color, dir, autoDocs } }
      : { op: 'projectCreate', name, icon, color, dir, shellId: state.settings.defaultShell || state.shells[0]?.id });
    // A failure has already put its own dialog on screen.
    if (!ok) return setBusy(false);
    if (!p) state.view = 'workspace';
    close();
  };

  return (
    <form className="dialog folder-dialog" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <div className="folder-head">
        <span className="folder-badge" style={{ ['--tint' as string]: color || 'var(--accent)' }}><Icon name={icon} size={22} /></span>
        <div>
          <h2>{p ? 'Customize project' : 'New project'}</h2>
          <p>Sessions, terminals, workflows and agents live inside it.</p>
        </div>
      </div>

      <label className="field">Location
        <button type="button" className="path-button" onClick={choose} autoFocus={!p}>
          <Icon name="folder" size={14} /><span className="ellipsis">{dir || 'Choose a folder on this computer…'}</span>
        </button>
      </label>
      <label className="field">Name
        <input value={name} maxLength={120} placeholder="My project" onChange={(e) => setName(e.target.value)} />
      </label>

      <div className="field">Icon
        <div className="picker" role="radiogroup" aria-label="Icon">
          {icons.map((i) => <button type="button" key={i} role="radio" aria-checked={i === icon} aria-label={i} className={i === icon ? 'on' : ''} onClick={() => setIcon(i)}><Icon name={i} size={15} /></button>)}
        </div>
      </div>
      <div className="field">Accent color
        <div className="swatches" role="radiogroup" aria-label="Accent color">
          {folderColors.map((c) => <button type="button" key={c} role="radio" aria-checked={c === color} aria-label={projectPalette.find((x) => x[1] === c)?.[0] ?? 'Automatic'} className={c === color ? 'on' : ''} style={{ background: c || 'var(--accent)' }} onClick={() => setColor(c)}>{c === color && <Icon name="check" size={12} />}</button>)}
          <input type="color" aria-label="Custom color" title="Custom color" value={color || state.settings.accentColor} onChange={(e) => setColor(e.target.value)} />
        </div>
      </div>

      {p && (
        <div className="field-row">
          <span><Icon name="claude" size={14} /> Claude documents this project automatically (uses your plan)</span>
          <Toggle label="Document with Claude automatically" on={autoDocs} change={setAutoDocs} />
        </div>
      )}

      <footer>
        <button type="button" onClick={close}>Cancel</button>
        <button type="submit" className="primary" disabled={!ready}>{p ? 'Save' : 'Create folder'}</button>
      </footer>
    </form>
  );
}
