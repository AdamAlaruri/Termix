import { bridge } from '../bridge';
import * as store from '../store';
import { state, useStore } from '../store';
import { deleteProject } from '../ui/Sidebar';
import { Icon } from '../ui/icons';
import { Btn, View } from './common';

export const projectIcons = ['folder', 'terminal', 'code', 'sparkle', 'bot', 'brain', 'beaker', 'globe', 'server', 'cpu', 'disk', 'layers', 'shield', 'palette', 'wrench', 'organization'];

export function ProjectSettings() {
  useStore();
  const p = store.activeProject();
  const patch = (value: Record<string, unknown>) => store.change({ op: 'projectUpdate', id: p.id, patch: value });
  const archived = state.archived.filter((w) => w.projectId === p.id);
  return (
    <View title={`Project settings — ${p.name}`}>
      <div className="project-form" key={p.id}>
        <label>Name
          <input defaultValue={p.name} key={p.name} onBlur={(e) => e.target.value.trim() && e.target.value !== p.name && patch({ name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        </label>
        <label>Icon
          <div className="icon-picker">
            {projectIcons.map((icon) => <button type="button" key={icon} title={icon} className={icon === p.icon ? 'on' : ''} onClick={() => patch({ icon })}><Icon name={icon} size={16} /></button>)}
          </div>
        </label>
        <label>Folder
          <div className="row-actions">
            <input readOnly value={p.dir} />
            <Btn onClick={async () => { const dir = await bridge.invoke<string | undefined>('dialog:folder'); if (dir) patch({ dir }); }}>Choose…</Btn>
            <Btn onClick={() => bridge.send('open:folder', p.dir)}>Open</Btn>
          </div>
        </label>
        <label className="check"><input type="checkbox" checked={p.aiMaps} onChange={(e) => patch({ aiMaps: e.target.checked })} />
          Let Claude Code update this project's workflow maps when the project changes (uses your Claude plan; at most every 10 minutes while a map is open)
        </label>
        <label className="check"><input type="checkbox" checked={p.starred} onChange={(e) => patch({ starred: e.target.checked })} />Starred</label>
        {archived.length > 0 && (
          <label>Archived sessions
            {archived.map((w) => (
              <div className="row-actions" key={w.id}>
                <span className="ellipsis">{w.name ?? 'Session'}</span>
                <Btn onClick={() => store.change({ op: 'sessionUpdate', id: w.id, patch: { archived: false } })}>Restore</Btn>
                <Btn danger onClick={() => store.change({ op: 'sessionDelete', id: w.id })}>Delete</Btn>
              </div>
            ))}
          </label>
        )}
        <div className="row-actions">
          <Btn onClick={() => store.requestClose(store.sessionsOf(p.id).flatMap((w) => Object.keys(w.surfaces)), () => patch({ archived: true }))}>Archive project</Btn>
          <Btn danger onClick={() => deleteProject(p)}>Delete project…</Btn>
        </div>
      </div>
    </View>
  );
}
