// Shown while there is no project folder to work in.
import { folderDialog } from '../commands';
import { keysFor } from '../keys';
import * as store from '../store';
import { state, useStore } from '../store';
import { show } from '../views/Shell';
import { Icon } from './icons';

export function Welcome() {
  useStore();
  const archived = state.projects.filter((p) => p.archived);
  return (
    <div className="welcome">
      <div className="welcome-card">
        <span className="welcome-mark"><Icon name="folder" size={26} /></span>
        <h1>Create your first project folder</h1>
        <p>A folder keeps its sessions, terminals, workflows and Claude Code together.</p>
        <button type="button" className="btn primary large" onClick={() => folderDialog()} autoFocus><Icon name="plus" size={15} />New Project</button>
        <span className="hint">{keysFor('project.new')}</span>
        <ul>
          <li><Icon name="terminal" size={16} /><b>Terminals</b><span>Splits and tabs that keep running</span></li>
          <li><Icon name="type-hierarchy" size={16} /><b>Workflows</b><span>A map of the project you can edit</span></li>
          <li><Icon name="claude" size={16} /><b>Claude Code</b><span>Sessions that build alongside you</span></li>
        </ul>
        {archived.length > 0 && (
          <div className="welcome-archived">
            <span className="hint">Or restore an archived folder</span>
            {archived.map((p) => <button type="button" className="btn" key={p.id} onClick={() => store.change({ op: 'projectUpdate', id: p.id, patch: { archived: false } })}><Icon name={p.icon} size={13} />{p.name}</button>)}
          </div>
        )}
      </div>
      <button type="button" className="btn welcome-settings" onClick={() => show('settings')}><Icon name="settings-gear" size={14} />Settings</button>
    </div>
  );
}
