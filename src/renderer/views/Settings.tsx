// Settings: a category list, cards of settings, and search across all of them.
import { ReactNode, useEffect, useState } from 'react';
import { defaultSettings, Settings as S, SshHost, TerminalProfile } from '../../shared/types';
import { bridge } from '../bridge';
import { commands, folderDialog } from '../commands';
import { data, loadKv, save } from '../data';
import { chord, keysFor } from '../keys';
import { uid } from '../layout';
import * as plugins from '../plugins';
import * as store from '../store';
import { emit, state, useStore } from '../store';
import { svc } from '../svc';
import { Icon, ProviderLogo } from '../ui/icons';
import { Btn, confirm, report } from './common';
import { Card, Segmented, Select, Setting, TextInput, Toggle } from './controls';
import { editProfile, envText, parseEnv, setModel } from './Profiles';

const set = (patch: Partial<S>) => store.updateSettings(patch);
const goto = (view: string) => { state.view = view; emit(false); };

interface Item { section: string; group: string; label: string; description: string; keys: (keyof S)[]; control: () => ReactNode }

const toggle = (key: 'desktopNotifications' | 'reorderOnNotification' | 'resumeAgents' | 'persistentSessions' | 'historyEnabled', label: string) =>
  () => <Toggle label={label} on={state.settings[key]} change={(v) => set({ [key]: v })} />;
type NumberKey = 'fontSize' | 'scrollback' | 'historyDays' | 'autoSnapshotMinutes' | 'workflowConcurrency' | 'sidebarWidth';
const num = (key: NumberKey, label: string, min: number, max: number) =>
  () => <TextInput type="number" aria-label={label} value={String(state.settings[key])} save={(v) => set({ [key]: Math.min(max, Math.max(min, v.trim() === '' ? state.settings[key] : Number(v))) })} />;
const text = (key: 'fontFamily' | 'externalEditor' | 'searchUrl', label: string, valid: (v: string) => boolean = (v) => !!v.trim()) =>
  () => <TextInput aria-label={label} value={state.settings[key]} save={(v) => (valid(v) ? set({ [key]: v }) : emit(false))} />;

const item = (section: string, group: string, label: string, description: string, keys: (keyof S)[], control: () => ReactNode): Item => ({ section, group, label, description, keys, control });
const flag = (section: string, group: string, key: Parameters<typeof toggle>[0], label: string, description: string) => item(section, group, label, description, [key], toggle(key, label));

const items: Item[] = [
  flag('General', 'Notifications', 'desktopNotifications', 'Windows notifications', 'Show a notification when the window is not focused.'),
  item('General', 'Tools', 'External editor', 'Command used to open files, such as code or cursor.', ['externalEditor'], text('externalEditor', 'External editor')),
  item('General', 'Tools', 'Browser search URL', '%s is replaced by what you typed in the address bar.', ['searchUrl'], text('searchUrl', 'Browser search URL', (v) => v.includes('%s'))),

  item('Appearance', 'Theme', 'Theme', 'Match Windows follows your system setting.', ['theme'], () => <Segmented value={state.settings.theme} change={(theme) => set({ theme })} options={[['dark', 'Dark'], ['light', 'Light'], ['system', 'Match Windows']]} />),
  item('Appearance', 'Theme', 'Accent color', 'Used for focus, selection and primary buttons.', ['accentColor'], () => <AccentPicker />),
  item('Appearance', 'Layout', 'Sidebar width', 'In pixels. You can also drag its edge.', ['sidebarWidth'], num('sidebarWidth', 'Sidebar width', 180, 420)),

  item('Terminal', 'Shell and text', 'Default shell', 'Used for new terminals and workspaces.', ['defaultShell'], () => <Select label="Default shell" value={state.settings.defaultShell || state.shells[0]?.id || ''} change={(defaultShell) => set({ defaultShell })} options={state.shells.map((sh): [string, string] => [sh.id, sh.name])} />),
  item('Terminal', 'Shell and text', 'Terminal font', 'A font installed on this computer.', ['fontFamily'], text('fontFamily', 'Terminal font')),
  item('Terminal', 'Shell and text', 'Font size', 'Between 8 and 32.', ['fontSize'], num('fontSize', 'Font size', 8, 32)),
  item('Terminal', 'Sessions', 'Scrollback lines', 'How many lines each terminal keeps.', ['scrollback'], num('scrollback', 'Scrollback lines', 100, 100000)),
  flag('Terminal', 'Sessions', 'persistentSessions', 'Keep processes running', 'Terminals opened from now on survive closing the window. They do not survive signing out or restarting Windows.'),

  flag('Agents', 'Claude Code', 'resumeAgents', 'Resume sessions after a restart', 'Needs Claude Code to be connected, below.'),

  flag('Workspaces', 'Sidebar', 'reorderOnNotification', 'Move notifying workspaces to the top', 'Starred and pinned workspaces stay where they are.'),
  item('Workspaces', 'Snapshots', 'Automatic snapshot interval', 'Minutes between layout checkpoints. 0 turns them off.', ['autoSnapshotMinutes'], num('autoSnapshotMinutes', 'Automatic snapshot interval', 0, 1440)),

  item('Workflow', 'Runs', 'Tasks running at once', 'Between 1 and 10.', ['workflowConcurrency'], num('workflowConcurrency', 'Tasks running at once', 1, 10)),

  flag('Privacy & Security', 'Terminal history', 'historyEnabled', 'Save searchable history', 'Terminal output is written to this computer. It may include secrets printed on screen.'),
  item('Privacy & Security', 'Terminal history', 'Keep history for', 'Days.', ['historyDays'], num('historyDays', 'Keep history for', 1, 3650)),
];

const sections: [string, string, string][] = [
  ['General', 'sliders', 'Notifications and external tools.'],
  ['Appearance', 'palette', 'Theme, color and layout.'],
  ['Terminal', 'terminal', 'Shells, fonts, sessions and terminal profiles.'],
  ['AI Models', 'cpu', 'The model each agent profile uses.'],
  ['Agents', 'bot', 'How Termix works with coding agents.'],
  ['Workspaces', 'sidebar', 'Ordering and snapshots.'],
  ['Workflow', 'type-hierarchy', 'How workflows run.'],
  ['Keyboard Shortcuts', 'keyboard', 'Click a shortcut, then press the new keys.'],
  ['Integrations', 'plug', 'SSH hosts, plugins and sync.'],
  ['Privacy & Security', 'shield', 'What is stored, and where.'],
  ['Advanced', 'wrench', 'Configuration file and session control.'],
];

/** The navigation, in clusters. */
const clusters: [string, string[]][] = [
  ['Personal', ['General', 'Appearance', 'Keyboard Shortcuts']],
  ['Workspace', ['Terminal', 'Workspaces', 'Workflow']],
  ['AI', ['Agents', 'AI Models']],
  ['System', ['Integrations', 'Privacy & Security', 'Advanced']],
];

const accents = ['#3478f6', '#6b5fd6', '#a14bc4', '#c02d6b', '#d0453c', '#cc5a18', '#35b866', '#27bdbd'];
const AccentPicker = () => (
  <div className="swatches" role="radiogroup" aria-label="Accent color">
    {accents.map((c) => <button type="button" key={c} role="radio" aria-checked={c === state.settings.accentColor} aria-label={c} className={c === state.settings.accentColor ? 'on' : ''} style={{ background: c }} onClick={() => set({ accentColor: c })}>{c === state.settings.accentColor && <Icon name="check" size={12} />}</button>)}
    <input type="color" aria-label="Custom accent color" title="Custom color" value={state.settings.accentColor} onChange={(e) => set({ accentColor: e.target.value })} />
  </div>
);

/** Extra search terms for panels that are not single settings. */
const panels: [string, string, string][] = [
  ['Terminal', 'Terminal profiles', 'shell executable arguments startup environment'],
  ['AI Models', 'Models', 'claude codex gemini aider model provider'],
  ['Agents', 'Agent profiles', 'instructions tools permissions'],
  ['Agents', 'Shared memory and terminal messaging', 'amp context connect hooks claude communication'],
  ['Keyboard Shortcuts', 'Keyboard shortcuts', 'keybindings hotkeys keys'],
  ['Integrations', 'SSH hosts', 'remote openssh connect'],
  ['Integrations', 'Plugins', 'extensions'],
  ['Integrations', 'Sync', 'backup cloud folder export'],
  ['Advanced', 'Configuration file', 'json settings.json'],
  ['Advanced', 'Quit and end all sessions', 'kill processes stop'],
];

export const settingsIndex = () => [
  ...items.map((i) => ({ section: i.section, label: i.label, keywords: i.description })),
  ...panels.map(([section, label, keywords]) => ({ section, label, keywords })),
];

let current = 'General';
let target = '';
export function openSetting(section: string, label = '') {
  current = section;
  target = label;
  state.view = 'settings';
  emit(false);
}

function Shortcuts({ filter }: { filter: string }) {
  const [recording, setRecording] = useState('');
  const bind = (id: string, keys: string) => set({ keybindings: { ...state.settings.keybindings, [id]: keys } });
  const list = commands.filter((c) => !c.id.startsWith('plugin') && `${c.title} ${keysFor(c.id)}`.toLowerCase().includes(filter));
  return (
    <Card icon="keyboard" title="Keyboard shortcuts" description="Esc cancels, Backspace removes.">
      {list.map((c) => (
        <Setting key={c.id} label={c.title}>
          {state.settings.keybindings[c.id] !== undefined && <Btn onClick={() => { const next = { ...state.settings.keybindings }; delete next[c.id]; set({ keybindings: next }); }}>Reset</Btn>}
          <button
            className="key-button" data-recording={recording === c.id || undefined}
            onClick={() => setRecording(c.id)} onBlur={() => setRecording('')}
            onKeyDown={(e) => {
              if (recording !== c.id) return;
              e.preventDefault();
              e.stopPropagation();
              if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
              if (e.key === 'Escape') return setRecording('');
              if (e.key === 'Backspace') bind(c.id, '');
              else if (e.ctrlKey || e.altKey) bind(c.id, chord(e.nativeEvent));
              else return;
              setRecording('');
            }}
          >
            {recording === c.id ? 'Press keys…' : keysFor(c.id) || 'none'}
          </button>
        </Setting>
      ))}
    </Card>
  );
}

export function openProfile(p: TerminalProfile) {
  if (!store.hasFolders()) return folderDialog();
  state.view = 'workspace';
  store.addSurface('terminal', { profileId: p.id, shellId: p.shellId, cwd: p.cwd, startCommand: p.startCommand });
}

export function openHost(h: SshHost) {
  if (!store.hasFolders()) return folderDialog();
  state.view = 'workspace';
  const w = store.createWorkspace({ name: h.name, profileId: `ssh:${h.id}` });
  emit();
  return w;
}

const Row = ({ label, value, save: onSave, area }: { label: string; value: string; save: (v: string) => void; area?: boolean }) =>
  <Setting label={label} stacked={area}><TextInput aria-label={label} area={area} value={value} save={onSave} /></Setting>;

function TerminalProfiles() {
  const change = (p: TerminalProfile, patch: Partial<TerminalProfile>) => { Object.assign(p, patch); save('terminalProfiles'); };
  return (
    <Card icon="terminal" title="Terminal profiles" description="Saved shells with their own folder, arguments and startup command.">
      {data.terminalProfiles.map((p) => (
        <details className="entry" key={p.id}>
          <summary><b>{p.name}</b><span className="spacer" /><Btn onClick={(e) => { e.preventDefault(); openProfile(p); }}>Open</Btn></summary>
          <Row label="Name" value={p.name} save={(v) => change(p, { name: v })} />
          <Setting label="Shell">
            <Select label="Shell" value={p.path !== undefined ? '' : p.shellId ?? ''} change={(shellId) => change(p, shellId ? { shellId, path: undefined } : { shellId: undefined, path: '' })} options={[...state.shells.map((x): [string, string] => [x.id, x.name]), ['', 'Custom executable']]} />
          </Setting>
          {p.path !== undefined && <Row label="Executable path" value={p.path} save={(v) => change(p, { path: v })} />}
          <Row label="Arguments" value={p.args ?? ''} save={(v) => change(p, { args: v })} />
          <Row label="Working directory" value={p.cwd ?? ''} save={(v) => change(p, { cwd: v || undefined })} />
          <Row label="Startup command" value={p.startCommand ?? ''} save={(v) => change(p, { startCommand: v || undefined })} />
          <Row area label="Environment (NAME=value)" value={envText(p.env)} save={(v) => change(p, { env: parseEnv(v) })} />
          <div className="panel-actions"><Btn danger onClick={() => confirm('Delete profile?', p.name, () => { data.terminalProfiles = data.terminalProfiles.filter((x) => x !== p); save('terminalProfiles'); })}>Delete profile</Btn></div>
        </details>
      ))}
      <div className="panel-actions"><Btn onClick={() => { data.terminalProfiles.push({ id: uid(), name: 'New profile', shellId: state.shells[0]?.id }); save('terminalProfiles'); }}><Icon name="plus" size={13} />Add terminal profile</Btn></div>
    </Card>
  );
}

function Hosts() {
  const change = (h: SshHost, patch: Partial<SshHost>) => { Object.assign(h, patch); save('hosts'); };
  return (
    <Card icon="globe" title="SSH hosts" description="Uses Windows OpenSSH, so keys, ssh-agent and known_hosts work as usual. Termix stores no SSH passwords.">
      {data.hosts.map((h) => (
        <details className="entry" key={h.id}>
          <summary><b>{h.name}</b><span className="muted">{h.host}</span><span className="spacer" /><Btn disabled={!h.host} onClick={(e) => { e.preventDefault(); openHost(h); }}>Connect</Btn></summary>
          <Row label="Name" value={h.name} save={(v) => change(h, { name: v })} />
          <Row label="Host" value={h.host} save={(v) => change(h, { host: v.trim() })} />
          <Row label="User" value={h.user ?? ''} save={(v) => change(h, { user: v.trim() || undefined })} />
          <Row label="Port" value={String(h.port ?? '')} save={(v) => change(h, { port: Number(v) || undefined })} />
          <Row label="Identity file" value={h.identity ?? ''} save={(v) => change(h, { identity: v.trim() || undefined })} />
          <Row label="Remote project directory" value={h.remoteDir ?? ''} save={(v) => change(h, { remoteDir: v.trim() || undefined })} />
          <div className="panel-actions"><Btn danger onClick={() => confirm('Delete host?', h.name, () => { data.hosts = data.hosts.filter((x) => x !== h); save('hosts'); })}>Delete host</Btn></div>
        </details>
      ))}
      <div className="panel-actions"><Btn onClick={() => { data.hosts.push({ id: uid(), name: 'New host', host: '' }); save('hosts'); }}><Icon name="plus" size={13} />Add SSH host</Btn></div>
    </Card>
  );
}

function Plugins() {
  useEffect(() => { plugins.reload(); }, []);
  return (
    <Card icon="plug" title="Plugins" description="Only enable plugins you trust.">
      {plugins.installed.map((p) => (
        <Setting key={p.dir} label={`${p.name} ${p.version}`} description={p.error ?? `${p.description ?? ''} Permissions: ${p.permissions.join(', ') || 'none'}`}>
          {!p.error && <Toggle label={p.name} on={!!data.plugins[p.name]} change={(v) => {
            const apply = () => { data.plugins = { ...data.plugins, [p.name]: v }; save('plugins'); plugins.reload(); };
            if (v) confirm(`Enable ${p.name}?`, `It will be able to use: ${p.permissions.join(', ') || 'nothing'}.\nOnly enable plugins you trust, especially with terminals.write.`, apply); else apply();
          }} />}
        </Setting>
      ))}
      {!plugins.installed.length && <p className="hint pad">No plugins installed. See docs/PLUGINS.md and examples/plugins.</p>}
      {[...plugins.running.values()].flatMap((r) => Object.entries(r.panels).map(([title, output]) => <div className="pad" key={title}><b>{title}</b><pre className="output">{output}</pre></div>))}
      <div className="panel-actions"><Btn onClick={() => svc('pluginsFolder')}>Open plugins folder</Btn><Btn onClick={() => plugins.reload()}>Reload</Btn></div>
    </Card>
  );
}

function Sync() {
  const change = (patch: Partial<typeof data.sync>) => { data.sync = { ...data.sync, ...patch }; save('sync'); };
  const pull = () => confirm('Replace local configuration?', 'Settings, profiles, diagrams and workflows are replaced by the synced copy. Running terminals are not touched.', () =>
    svc<{ settings: S; kv: Record<string, unknown>; workspaces?: typeof state.workspaces }>('syncPull', data.sync.folder).then((r) => {
      store.updateSettings(r.settings);
      loadKv(r.kv);
      for (const w of r.workspaces ?? []) if (!state.workspaces.some((x) => x.id === w.id)) state.workspaces.push({ ...w, status: [] });
      emit();
    }, report));
  return (
    <Card icon="sync" title="Sync" description="Writes termix-sync.json to a folder you choose. Terminal output, history and secrets are never included; plain environment values are.">
      <Setting label="Folder" description={data.sync.folder || 'No folder chosen'}><Btn onClick={() => bridge.invoke<string | undefined>('dialog:folder').then((folder) => folder && change({ folder }))}>Choose folder</Btn></Setting>
      <Setting label="Write automatically every 5 minutes"><Toggle label="Sync automatically" on={data.sync.auto} change={(auto) => change({ auto })} /></Setting>
      <div className="panel-actions">
        <Btn disabled={!data.sync.folder} onClick={() => svc('syncPush', data.sync.folder).catch(report)}>Push now</Btn>
        <Btn disabled={!data.sync.folder} onClick={pull}>Pull now</Btn>
      </div>
    </Card>
  );
}

function Models() {
  return (
    <Card icon="cpu" title="Models" description="Leave a model empty to use the CLI’s default. API keys go under each profile’s secrets, which are encrypted.">
      {data.profiles.map((p) => (
        <Setting key={p.id} label={p.name} description={p.cli}>
          <span className="provider-slot"><ProviderLogo cli={p.cli} size={18} /></span>
          {p.cli === 'claude'
            ? <Select label={`Model for ${p.name}`} value={p.model ?? ''} change={(v) => { setModel(p, v); emit(false); }} options={[['', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku'], ...(p.model && !['opus', 'sonnet', 'haiku'].includes(p.model) ? [[p.model, p.model] as [string, string]] : [])]} />
            : <TextInput aria-label={`Model for ${p.name}`} placeholder="CLI default" value={p.model ?? ''} save={(v) => { setModel(p, v); emit(false); }} />}
          <Btn onClick={() => editProfile(p.id)}>Edit</Btn>
        </Setting>
      ))}
      {!data.profiles.length && <p className="hint pad">No agent profiles yet.</p>}
    </Card>
  );
}

/** Whether terminals can share memory and messages, checked against this computer. */
function SharedContext() {
  const [status, setStatus] = useState<{ hooks: boolean; cli: boolean }>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { svc<{ hooks: boolean; cli: boolean }>('memoryStatus').then(setStatus, report); }, []);
  const connect = () => confirm('Connect Claude Code?', 'Termix adds its hooks to your Claude Code settings (~/.claude/settings.json). Claude Code in a Termix terminal then receives project memory and messages on its own.', () => {
    setBusy(true);
    svc<boolean>('connectHooks').then((hooks) => setStatus((s) => s && { ...s, hooks }), report).finally(() => setBusy(false));
  });
  const link = (ok: boolean | undefined, yes: string, no: string) =>
    <span className={`link-state ${ok === undefined ? '' : ok ? 'ok' : 'off'}`}><i />{ok === undefined ? 'Checking…' : ok ? yes : no}</span>;
  return (
    <Card icon="plug" title="Shared memory and terminal messaging" description="Built into Termix. Project, session and terminal memory stay in Termix’s own database on this computer.">
      <Setting label="Project memory" description="Decisions, conventions and discoveries, kept apart per project, session and terminal.">{link(status && true, 'Ready', '')}</Setting>
      <Setting label="Terminal communication" description="Agents use the termix command to message each other and hand over tasks.">{link(status?.cli, 'Connected', 'termix command not found beside the app')}</Setting>
      <Setting label="Claude Code" description="With hooks, an agent is given the shared context and new messages without being asked.">
        {link(status?.hooks, 'Connected', 'Not connected')}
        {status && !status.hooks && <Btn primary disabled={busy || !status.cli} onClick={connect}>Connect</Btn>}
      </Setting>
      <div className="panel-actions"><Btn disabled={!store.hasFolders()} onClick={() => goto('map')}>Open Project Workflow</Btn></div>
    </Card>
  );
}

function extra(section: string, filter: string): ReactNode {
  switch (section) {
    case 'Terminal': return <TerminalProfiles />;
    case 'AI Models': return <Models />;
    case 'Agents': return <><SharedContext /><Card icon="bot" title="Agent profiles" description="Identity, model, capabilities and instructions for each agent."><div className="panel-actions"><Btn onClick={() => goto('profiles')}>Manage agent profiles</Btn></div></Card></>;
    case 'Keyboard Shortcuts': return <Shortcuts filter={filter} />;
    case 'Integrations': return <><Hosts /><Plugins /><Sync /></>;
    case 'Advanced': return (
      <>
        <Card icon="files" title="Configuration file" description={`Termix ${state.version}`}>
          <div className="panel-actions"><Btn onClick={() => bridge.invoke('settings:open')}>Edit settings.json</Btn></div>
        </Card>
        <Card icon="warning" title="Sessions" description="Ends every running terminal process and closes Termix." collapsed>
          <div className="panel-actions"><Btn danger onClick={() => confirm('Quit and end all sessions?', 'Every running terminal process is ended.', () => svc('quitAll'))}>Quit and end all sessions</Btn></div>
        </Card>
      </>
    );
    default: return null;
  }
}

export function SettingsView() {
  useStore();
  const [query, setQuery] = useState('');
  const filter = query.trim().toLowerCase();
  const matches = filter ? items.filter((i) => `${i.section} ${i.group} ${i.label} ${i.description}`.toLowerCase().includes(filter)) : items.filter((i) => i.section === current);
  const panelSections = filter ? [...new Set(panels.filter((p) => p.join(' ').toLowerCase().includes(filter)).map((p) => p[0]))] : [current];
  const groups = [...new Set(matches.map((i) => (filter ? `${i.section} · ${i.group}` : i.group)))];
  const [, icon, about] = sections.find((s) => s[0] === current)!;
  const keys = items.filter((i) => i.section === current).flatMap((i) => i.keys).concat(current === 'Keyboard Shortcuts' ? ['keybindings'] : []);
  const changed = keys.filter((k) => JSON.stringify(state.settings[k]) !== JSON.stringify(defaultSettings[k]));

  useEffect(() => {
    if (!target) return;
    const el = [...document.querySelectorAll('[data-setting], .panel-title-anchor')].find((x) => x.getAttribute('data-setting') === target);
    el?.scrollIntoView({ block: 'center' });
    el?.classList.add('found');
    setTimeout(() => el?.classList.remove('found'), 1600);
    target = '';
  });

  return (
    <div className="view">
      <div className="settings-layout">
        <nav className="settings-nav">
          {!store.hasFolders() && <button type="button" className="settings-back" onClick={() => { state.view = 'workspace'; emit(false); }}><Icon name="back" size={15} />Back</button>}
          <label className="settings-search">
            <Icon name="search" size={14} />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search settings" aria-label="Search settings" spellCheck={false} />
          </label>
          {clusters.map(([cluster, names]) => (
            <div className="nav-group" key={cluster}>
              <span className="nav-label">{cluster}</span>
              {names.map((name) => (
                <button key={name} className={!filter && name === current ? 'on' : ''} aria-current={!filter && name === current ? 'page' : undefined} onClick={() => { current = name; setQuery(''); emit(false); }}>
                  <Icon name={name === 'Agents' ? 'bot' : sections.find((s) => s[0] === name)![1]} size={15} />{name}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="settings-body" key={filter ? 'search' : current}>
          <div className="settings-head">
            <span className="page-icon"><Icon name={filter ? 'search' : icon} size={20} /></span>
            <div>
              <h1>{filter ? `Results for “${query.trim()}”` : current}</h1>
              <p>{filter ? 'Across every category.' : about}</p>
            </div>
            <span className="spacer" />
            <span className="hint">Changes save automatically</span>
            {!filter && keys.length > 0 && <Btn disabled={!changed.length} onClick={() => confirm(`Reset ${current}?`, 'Settings in this category return to their defaults.', () => set(Object.fromEntries(keys.map((k) => [k, defaultSettings[k]]))))}>Reset to defaults</Btn>}
          </div>
          {groups.map((g) => (
            <Card key={g} title={g}>
              {matches.filter((i) => (filter ? `${i.section} · ${i.group}` : i.group) === g).map((i) => <Setting key={i.label} label={i.label} description={i.description}>{i.control()}</Setting>)}
            </Card>
          ))}
          {panelSections.map((s) => <div className="settings-extra" key={s}>{extra(s, filter && s === 'Keyboard Shortcuts' && !/key|shortcut/.test(filter) ? filter : '')}</div>)}
          {filter && !matches.length && !panelSections.length && <div className="empty">No setting matches.</div>}
        </div>
      </div>
    </div>
  );
}
