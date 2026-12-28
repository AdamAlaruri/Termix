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
import { Icon } from '../ui/icons';

export const views: Record<string, () => React.ReactNode> = {
  canvas: Canvas, dashboard: Dashboard, terminals: Terminals, resources: Resources, network: Network,
  inbox: Inbox, focus: Focus, activity: Activity, history: History, snapshots: Snapshots, files: Files, git: Git, profiles: Profiles, settings: SettingsView,
};

const sections: [string, string, [string, string][]][] = [
  ['Workspace', 'terminal', [['workspace', 'Terminals']]],
  ['Workflows', 'type-hierarchy', [['canvas', 'Workflow map'], ['profiles', 'Agent profiles']]],
  ['Command Center', 'dashboard', [['dashboard', 'Dashboard'], ['terminals', 'Table'], ['resources', 'Resources'], ['network', 'Network']]],
  ['Agent Inbox', 'inbox', [['inbox', 'Inbox'], ['focus', 'Focus mode']]],
  ['Activity', 'pulse', [['activity', 'Timeline']]],
  ['History', 'history', [['history', 'Search'], ['snapshots', 'Snapshots']]],
  ['Projects', 'files', [['files', 'Files'], ['git', 'Git']]],
  ['Settings', 'settings-gear', [['settings', 'Settings']]],
];

export function show(view: string) {
  state.view = view;
  state.overlay = null;
  emit(false);
  // The terminals stay mounted under a view, so replay the reveal on them by hand.
  const stage = view === 'workspace' ? document.querySelector('.stage') : null;
  stage?.classList.remove('reveal');
  requestAnimationFrame(() => stage?.classList.add('reveal'));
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
