import { useEffect, useState } from 'react';
import type { AgentCli, AgentProfile, Settings as S, SshHost, TerminalProfile } from '../../shared/types';
import * as agentsApi from '../agents';
import { bridge } from '../bridge';
import { commands } from '../commands';
import { data, loadKv, save } from '../data';
import { chord, defaultKeys, keysFor } from '../keys';
import { uid } from '../layout';
import * as plugins from '../plugins';
import * as store from '../store';
import { emit, state, useStore } from '../store';
import { svc } from '../svc';
import { ask, Btn, confirm, report, View } from './common';

const set = (patch: Partial<S>) => store.updateSettings(patch);
const envText = (env?: Record<string, string>) => Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
const parseEnv = (text: string) => Object.fromEntries(text.split('\n').map((l) => l.split(/=(.*)/s)).filter((p) => /^\w+$/.test(p[0].trim()) && p.length > 1).map((p) => [p[0].trim(), p[1]]));

function Field({ label, value, onSave, area, placeholder }: { label: string; value: string; onSave: (v: string) => void; area?: boolean; placeholder?: string }) {
  return (
    <label className="field">{label}
      {area
        ? <textarea rows={3} defaultValue={value} key={value} placeholder={placeholder} onBlur={(e) => e.target.value !== value && onSave(e.target.value)} />
        : <input defaultValue={value} key={value} placeholder={placeholder} onBlur={(e) => e.target.value !== value && onSave(e.target.value)} />}
    </label>
  );
}
const Check = ({ label, on, change }: { label: string; on: boolean; change: (v: boolean) => void }) =>
  <label className="inline block"><input type="checkbox" checked={on} onChange={(e) => change(e.target.checked)} />{label}</label>;

function General() {
  const s = state.settings;
  const num = (label: string, key: 'fontSize' | 'scrollback' | 'historyDays' | 'approvalTimeout' | 'autoSnapshotMinutes' | 'workflowConcurrency', min: number, max: number) =>
    <Field label={label} value={String(s[key])} onSave={(v) => set({ [key]: Math.min(max, Math.max(min, Number(v) || s[key])) })} />;
  return (
    <div className="form">
      <h2>Appearance</h2>
      <label className="field">Theme<select value={s.theme} onChange={(e) => set({ theme: e.target.value as S['theme'] })}><option value="dark">Dark</option><option value="light">Light</option><option value="system">Match Windows</option></select></label>
      <Field label="Terminal font" value={s.fontFamily} onSave={(v) => set({ fontFamily: v || s.fontFamily })} />
      {num('Font size', 'fontSize', 8, 32)}
      <label className="field">Accent color<input type="color" value={s.accentColor} onChange={(e) => set({ accentColor: e.target.value })} /></label>
      <h2>Terminals</h2>
      <label className="field">Default shell<select value={s.defaultShell || state.shells[0]?.id} onChange={(e) => set({ defaultShell: e.target.value })}>{state.shells.map((sh) => <option key={sh.id} value={sh.id}>{sh.name}</option>)}</select></label>
      {num('Scrollback lines', 'scrollback', 100, 100000)}
      <Check label="Keep terminal processes running when the window closes (background session host)" on={s.persistentSessions} change={(v) => set({ persistentSessions: v })} />
      <p className="hint">Applies to terminals opened from now on. Processes do not survive signing out or restarting Windows.</p>
      <Btn danger onClick={() => confirm('Quit and end all sessions?', 'Every running terminal process is ended.', () => svc('quitAll'))}>Quit and end all sessions</Btn>
      <h2>Notifications and agents</h2>
      <Check label="Windows notifications when the window is not focused" on={s.desktopNotifications} change={(v) => set({ desktopNotifications: v })} />
      <Check label="Move notifying workspaces to the top" on={s.reorderOnNotification} change={(v) => set({ reorderOnNotification: v })} />
      <Check label="Resume Claude Code sessions after a restart (needs hooks)" on={s.resumeAgents} change={(v) => set({ resumeAgents: v })} />
      <Check label="Answer Claude Code permission requests from the inbox (needs hooks)" on={s.inboxApprovals} change={(v) => set({ inboxApprovals: v })} />
      {num('Seconds to wait before Claude Code asks in the terminal instead', 'approvalTimeout', 10, 590)}
      <p className="hint">Install hooks by running “termix hooks setup” in any Termix terminal.</p>
      {num('Workflow tasks running at once', 'workflowConcurrency', 1, 10)}
      <h2>History and snapshots</h2>
      <Check label="Save terminal output to searchable history (may include secrets printed on screen)" on={s.historyEnabled} change={(v) => set({ historyEnabled: v })} />
      {num('Keep history for (days)', 'historyDays', 1, 3650)}
      {num('Automatic snapshot every (minutes, 0 = off)', 'autoSnapshotMinutes', 0, 1440)}
      <h2>Tools</h2>
      <Field label="External editor command (code, cursor)" value={s.externalEditor} onSave={(v) => set({ externalEditor: v })} />
      <Field label="Browser search URL (%s is the query)" value={s.searchUrl} onSave={(v) => set({ searchUrl: v.includes('%s') ? v : s.searchUrl })} />
      <Btn onClick={() => bridge.invoke('settings:open')}>Edit settings.json</Btn>
      <p className="hint">Termix {state.version}</p>
    </div>
  );
}

function Shortcuts() {
  const [recording, setRecording] = useState('');
  const bind = (id: string, keys: string) => set({ keybindings: { ...state.settings.keybindings, [id]: keys } });
  return (
    <div className="form">
      <p className="hint">Click a shortcut, then press the new keys. Esc cancels, Backspace removes.</p>
      {commands.filter((c) => !c.id.startsWith('plugin')).map((c) => (
        <div className="list-row" key={c.id}>
          <span>{c.title}</span><span className="spacer" />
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
          {state.settings.keybindings[c.id] !== undefined && <Btn onClick={() => { const next = { ...state.settings.keybindings }; delete next[c.id]; set({ keybindings: next }); }}>Reset</Btn>}
        </div>
      ))}
      <p className="hint">{Object.keys(defaultKeys).length} default bindings.</p>
    </div>
  );
}

let pickedProfile = '';
export function Profiles() {
  useStore();
  const p = data.profiles.find((x) => x.id === pickedProfile) ?? data.profiles[0];
  const change = (patch: Partial<AgentProfile>) => { Object.assign(p, patch); save('profiles'); };
  const pick = (id: string) => { pickedProfile = id; emit(false); };
  const add = (profile: Partial<AgentProfile>) => {
    const next: AgentProfile = { name: 'New profile', description: '', cli: 'claude', ...profile, id: uid(), secrets: [] };
    data.profiles.push(next);
    save('profiles');
    pick(next.id);
  };
  return (
    <View title="Agent profiles" flush actions={<>
      <Btn onClick={() => add({})}>New</Btn>
      {p && <Btn onClick={() => add({ ...p, name: `${p.name} copy` })}>Duplicate</Btn>}
      {p && <Btn onClick={() => svc('exportJson', `${p.name}.json`, { ...p, secrets: undefined })}>Export</Btn>}
      <Btn onClick={() => svc<AgentProfile>('importJson').then((x) => { if (x?.name && x.cli) add(x); }).catch(report)}>Import</Btn>
      {p && <Btn danger onClick={() => confirm('Delete profile?', p.name, () => { (p.secrets ?? []).forEach((n) => svc('secretSet', p.id, n, '')); data.profiles = data.profiles.filter((x) => x !== p); save('profiles'); })}>Delete</Btn>}
    </>}>
      <div className="split-view list-detail">
        <div className="scroll">{data.profiles.map((x) => <div key={x.id} className={`list-row ${x === p ? 'picked' : ''}`} onClick={() => pick(x.id)}><b>{x.name}</b><span className="ellipsis muted">{x.description}</span><span className="spacer" /><span className="tag">{x.cli}</span></div>)}</div>
        {p && <div className="detail form" key={p.id}>
          <div className="toolbar"><Btn primary onClick={() => agentsApi.launch(p.id)}>Start agent</Btn><Btn onClick={() => ask('Task', '', (task) => agentsApi.launch(p.id, { task, split: true }))}>Start with task…</Btn></div>
          <Field label="Name" value={p.name} onSave={(v) => change({ name: v })} />
          <Field label="Description" value={p.description} onSave={(v) => change({ description: v })} />
          <label className="field">CLI<select value={p.cli} onChange={(e) => change({ cli: e.target.value as AgentCli })}>{['claude', 'codex', 'gemini', 'aider', 'opencode', 'custom'].map((c) => <option key={c}>{c}</option>)}</select></label>
          {p.cli === 'custom' && <Field label="Startup command ({task}, {model})" value={p.command ?? ''} onSave={(v) => change({ command: v })} />}
          <Field label="Working directory" value={p.cwd ?? ''} onSave={(v) => change({ cwd: v || undefined })} />
          <Field label="Model (if the CLI supports it)" value={p.model ?? ''} onSave={(v) => change({ model: v || undefined })} />
          <Field area label="Task instructions" value={p.instructions ?? ''} onSave={(v) => change({ instructions: v })} />
          <Field label="Allowed tools (Claude Code)" value={p.tools ?? ''} onSave={(v) => change({ tools: v || undefined })} placeholder="Read,Edit,Bash(npm test)" />
          <label className="field">Permission mode (Claude Code)<select value={p.permissions ?? ''} onChange={(e) => change({ permissions: e.target.value || undefined })}><option value="">CLI default</option><option value="default">Ask</option><option value="plan">Plan only</option><option value="acceptEdits">Accept edits</option></select></label>
          <label className="field">Hierarchy template<select value={p.template ?? ''} onChange={(e) => change({ template: e.target.value || undefined })}><option value="">none</option>{data.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <Field area label="Environment (NAME=value, not for secrets)" value={envText(p.env)} onSave={(v) => change({ env: parseEnv(v) })} />
          <h2>Secrets</h2>
          {(p.secrets ?? []).map((n) => <div className="list-row" key={n}><code>{n}</code><span className="muted">stored encrypted</span><span className="spacer" /><Btn onClick={() => svc('secretSet', p.id, n, '').then(() => change({ secrets: p.secrets!.filter((x) => x !== n) }), report)}>Remove</Btn></div>)}
          <form className="toolbar" onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const [name, value] = [...form.querySelectorAll('input')].map((i) => i.value);
            if (!/^\w+$/.test(name) || !value) return;
            svc('secretSet', p.id, name, value).then(() => { change({ secrets: [...new Set([...(p.secrets ?? []), name])] }); form.reset(); }, report);
          }}>
            <input placeholder="NAME (e.g. OPENAI_API_KEY)" /><input type="password" placeholder="Value" /><button className="btn" type="submit">Save secret</button>
          </form>
          <p className="hint">Secrets are encrypted with Windows data protection and added to the agent's environment at start.</p>
        </div>}
      </div>
    </View>
  );
}

function TerminalProfiles() {
  const change = (p: TerminalProfile, patch: Partial<TerminalProfile>) => { Object.assign(p, patch); save('terminalProfiles'); };
  return (
    <div className="form">
      <Btn onClick={() => { data.terminalProfiles.push({ id: uid(), name: 'New profile', shellId: state.shells[0]?.id }); save('terminalProfiles'); }}>Add terminal profile</Btn>
      {data.terminalProfiles.map((p) => (
        <div className="card" key={p.id}>
          <Field label="Name" value={p.name} onSave={(v) => change(p, { name: v })} />
          <label className="field">Shell<select value={p.path !== undefined ? '' : p.shellId} onChange={(e) => change(p, e.target.value ? { shellId: e.target.value, path: undefined } : { shellId: undefined, path: '' })}>
            {state.shells.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}<option value="">Custom executable</option>
          </select></label>
          {p.path !== undefined && <Field label="Executable path" value={p.path} onSave={(v) => change(p, { path: v })} />}
          <Field label="Arguments" value={p.args ?? ''} onSave={(v) => change(p, { args: v })} />
          <Field label="Working directory" value={p.cwd ?? ''} onSave={(v) => change(p, { cwd: v || undefined })} />
          <Field label="Startup command" value={p.startCommand ?? ''} onSave={(v) => change(p, { startCommand: v || undefined })} />
          <Field area label="Environment (NAME=value)" value={envText(p.env)} onSave={(v) => change(p, { env: parseEnv(v) })} />
          <div className="toolbar">
            <Btn primary onClick={() => openProfile(p)}>Open</Btn>
            <Btn danger onClick={() => confirm('Delete profile?', p.name, () => { data.terminalProfiles = data.terminalProfiles.filter((x) => x !== p); save('terminalProfiles'); })}>Delete</Btn>
          </div>
        </div>
      ))}
    </div>
  );
}

export function openProfile(p: TerminalProfile) {
  state.view = 'workspace';
  store.addSurface('terminal', { profileId: p.id, shellId: p.shellId, cwd: p.cwd, startCommand: p.startCommand });
}

export function openHost(h: SshHost) {
  state.view = 'workspace';
  const w = store.createWorkspace({ name: h.name, profileId: `ssh:${h.id}` });
  emit();
  return w;
}

function Hosts() {
  const change = (h: SshHost, patch: Partial<SshHost>) => { Object.assign(h, patch); save('hosts'); };
  return (
    <div className="form">
      <Btn onClick={() => { data.hosts.push({ id: uid(), name: 'New host', host: '' }); save('hosts'); }}>Add SSH host</Btn>
      <p className="hint">Connections use Windows OpenSSH: keys, ssh-agent, known_hosts verification and password prompts work as they do in any terminal. Termix stores no SSH passwords. Over SSH, agent status comes only from terminal notifications; the file explorer and process monitor cover this computer.</p>
      {data.hosts.map((h) => (
        <div className="card" key={h.id}>
          <Field label="Name" value={h.name} onSave={(v) => change(h, { name: v })} />
          <Field label="Host" value={h.host} onSave={(v) => change(h, { host: v.trim() })} />
          <Field label="User" value={h.user ?? ''} onSave={(v) => change(h, { user: v.trim() || undefined })} />
          <Field label="Port" value={String(h.port ?? '')} onSave={(v) => change(h, { port: Number(v) || undefined })} />
          <Field label="Identity file" value={h.identity ?? ''} onSave={(v) => change(h, { identity: v.trim() || undefined })} />
          <Field label="Remote project directory" value={h.remoteDir ?? ''} onSave={(v) => change(h, { remoteDir: v.trim() || undefined })} />
          <div className="toolbar">
            <Btn primary disabled={!h.host} onClick={() => openHost(h)}>Connect</Btn>
            <Btn danger onClick={() => confirm('Delete host?', h.name, () => { data.hosts = data.hosts.filter((x) => x !== h); save('hosts'); })}>Delete</Btn>
          </div>
        </div>
      ))}
    </div>
  );
}

function Plugins() {
  useEffect(() => { plugins.reload(); }, []);
  return (
    <div className="form">
      <div className="toolbar"><Btn onClick={() => svc('pluginsFolder')}>Open plugins folder</Btn><Btn onClick={() => plugins.reload()}>Reload</Btn></div>
      {plugins.installed.map((p) => (
        <div className="card" key={p.dir}>
          <b>{p.name} {p.version}</b><span className="muted">{p.error ?? p.description}</span>
          {!p.error && <Check label={`Enabled. Permissions: ${p.permissions.join(', ') || 'none'}`} on={!!data.plugins[p.name]} change={(v) => {
            const apply = () => { data.plugins = { ...data.plugins, [p.name]: v }; save('plugins'); plugins.reload(); };
            if (v) confirm(`Enable ${p.name}?`, `It will be able to use: ${p.permissions.join(', ') || 'nothing'}.\nOnly enable plugins you trust, especially with terminals.write.`, apply); else apply();
          }} />}
        </div>
      ))}
      {!plugins.installed.length && <p className="hint">No plugins installed. See docs/PLUGINS.md and examples/plugins.</p>}
      {[...plugins.running.values()].flatMap((r) => Object.entries(r.panels).map(([title, text]) => <div className="card" key={title}><b>{title}</b><pre className="output">{text}</pre></div>))}
    </div>
  );
}

function Sync() {
  const change = (patch: Partial<typeof data.sync>) => { data.sync = { ...data.sync, ...patch }; save('sync'); };
  return (
    <div className="form">
      <p className="hint">Optional. Writes termix-sync.json to a folder you choose, such as one your cloud drive syncs. It holds settings, profiles, hosts, templates, diagrams, workflows, workspace names and layouts. Terminal output, history and secrets are never included. Plain environment values in profiles are included.</p>
      <div className="list-row"><span>{data.sync.folder || 'No folder chosen'}</span><span className="spacer" /><Btn onClick={() => bridge.invoke<string | undefined>('dialog:folder').then((folder) => folder && change({ folder }))}>Choose folder</Btn></div>
      <Check label="Write automatically every 5 minutes" on={data.sync.auto} change={(auto) => change({ auto })} />
      <div className="toolbar">
        <Btn disabled={!data.sync.folder} onClick={() => svc('syncPush', data.sync.folder).catch(report)}>Push now</Btn>
        <Btn disabled={!data.sync.folder} onClick={() => confirm('Replace local configuration?', 'Settings, profiles, diagrams and workflows are replaced by the synced copy. Running terminals are not touched.', () =>
          svc<{ settings: S; kv: Record<string, unknown>; workspaces?: typeof state.workspaces }>('syncPull', data.sync.folder).then((r) => {
            store.updateSettings(r.settings);
            loadKv(r.kv);
            for (const w of r.workspaces ?? []) if (!state.workspaces.some((x) => x.id === w.id)) state.workspaces.push({ ...w, status: [] });
            emit();
          }, report))}>Pull now</Btn>
      </div>
    </div>
  );
}

const tabs = { General, Shortcuts, 'Terminal profiles': TerminalProfiles, 'SSH hosts': Hosts, Plugins, Sync };
let tab: keyof typeof tabs = 'General';
export function SettingsView() {
  useStore();
  const Body = tabs[tab];
  return (
    <View title="Settings" actions={(Object.keys(tabs) as (keyof typeof tabs)[]).map((t) => <Btn key={t} primary={t === tab} onClick={() => { tab = t; emit(false); }}>{t}</Btn>)}>
      <Body />
    </View>
  );
}
