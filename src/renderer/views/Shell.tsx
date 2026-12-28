// Navigation rail and the view shown over the terminal area.
import { useStore, emit, state } from '../store';
import { data } from '../data';
import { sections } from '../sections';
import { run } from '../commands';
import { Canvas } from './Canvas';
import { Dashboard, Focus, Network, Terminals } from './Command';
import { Resources } from './Resources';
import { Files } from './Files';
import { Git } from './Git';
import { Activity, History, Inbox, Snapshots } from './Records';
import { Profiles } from './Profiles';
import { SettingsView } from './Settings';
import { MapView } from './MapView';
import { ProjectSettings } from './ProjectSettings';
import { Icon } from '../ui/icons';

export const views: Record<string, () => React.ReactNode> = {
  map: MapView, project: ProjectSettings, canvas: Canvas, dashboard: Dashboard, terminals: Terminals, resources: Resources, network: Network,
  inbox: Inbox, focus: Focus, activity: Activity, history: History, snapshots: Snapshots, files: Files, git: Git, profiles: Profiles, settings: SettingsView,
};

export function show(view: string) {
  state.view = view;
  state.overlay = null;
  emit(false);
}

export function Rail() {
  useStore();
  const waiting = data.inbox.filter((i) => !i.read && !i.dismissed && (i.category === 'approval' || i.category === 'question' || i.category === 'error')).length;
  return (
    <nav className="rail">
      {sections.map(([name, icon, items]) => (
        <button key={name} title={name} className={items.some((i) => i[0] === state.view) ? 'on' : ''} onClick={() => show(items[0][0])}>
          <Icon name={icon} size={19} />{name === 'Agent Inbox' && waiting > 0 && <span className="dot-count">{waiting}</span>}
        </button>
      ))}
      <span className="spacer" />
      <button title="Command palette" onClick={() => run('palette.commands')}><Icon name="search" size={19} /></button>
    </nav>
  );
}

export function ViewHost() {
  useStore();
  const Body = views[state.view];
  if (!Body) return null;
  const items = sections.find((s) => s[2].some((i) => i[0] === state.view))![2];
  return (
    <div className="view-host">
      {items.length > 1 && <div className="subnav">{items.map(([id, label]) => <button key={id} className={id === state.view ? 'on' : ''} onClick={() => show(id)}>{label}</button>)}</div>}
      <Body key={state.view} />
    </div>
  );
}
