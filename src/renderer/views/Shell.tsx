// Navigation rail and the view shown over the terminal area.
import { useStore, emit, state } from '../store';
import { data } from '../data';
import { run } from '../commands';
import { Canvas } from './Canvas';
import { Dashboard, Focus, Network, Resources, Terminals } from './Command';
import { Files } from './Files';
import { Git } from './Git';
import { Activity, History, Inbox, Snapshots } from './Records';
import { Profiles, SettingsView } from './Settings';
import { Workflows } from './Workflows';

export const views: Record<string, () => React.ReactNode> = {
  canvas: Canvas, workflows: Workflows, dashboard: Dashboard, terminals: Terminals, resources: Resources, network: Network,
  inbox: Inbox, focus: Focus, activity: Activity, history: History, snapshots: Snapshots, files: Files, git: Git, profiles: Profiles, settings: SettingsView,
};

const sections: [string, string, [string, string][]][] = [
  ['Workspace', '▣', [['workspace', 'Terminals']]],
  ['Canvas', '⬡', [['canvas', 'Diagrams'], ['workflows', 'Workflows'], ['profiles', 'Agent profiles']]],
  ['Command Center', '◫', [['dashboard', 'Dashboard'], ['terminals', 'Table'], ['resources', 'Resources'], ['network', 'Network']]],
  ['Agent Inbox', '✉', [['inbox', 'Inbox'], ['focus', 'Focus mode']]],
  ['Activity', '≡', [['activity', 'Timeline']]],
  ['History', '⟲', [['history', 'Search'], ['snapshots', 'Snapshots']]],
  ['Projects', '▤', [['files', 'Files'], ['git', 'Git']]],
  ['Settings', '⚙', [['settings', 'Settings']]],
];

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
          {icon}{name === 'Agent Inbox' && waiting > 0 && <span className="dot-count">{waiting}</span>}
        </button>
      ))}
      <span className="spacer" />
      <button title="Command palette" onClick={() => run('palette.commands')}>⌘</button>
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
