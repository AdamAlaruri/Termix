// Agent profiles: one quiet list; a profile opens to show how it is configured.
// Changes are saved as they are made.
import type { AgentProfile } from '../../shared/types';
import * as agentsApi from '../agents';
import { data, fromRole, roles, save } from '../data';
import { uid } from '../layout';
import { emit, state, useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import { ask, Btn, confirm, report, View } from './common';
import { Select, Setting, Toggle } from './controls';

export const envText = (env?: Record<string, string>) => Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
export const parseEnv = (text: string) => Object.fromEntries(text.split('\n').map((l) => l.split(/=(.*)/s)).filter((p) => /^\w+$/.test(p[0].trim()) && p.length > 1).map((p) => [p[0].trim(), p[1]]));

const modes: [string, string, string][] = [['', 'Default', 'Claude Code’s own setting.'], ['default', 'Ask first', 'Asks before anything not switched on below.'], ['plan', 'Plan only', 'Reads and proposes; changes nothing.'], ['acceptEdits', 'Accept edits', 'File edits go through without asking.']];
const models: [string, string][] = [['', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];
/** Claude Code tool names behind each switch. */
const capabilities: [string, string[]][] = [
  ['Read files', ['Read', 'Glob', 'Grep']],
  ['Edit files', ['Edit', 'Write']],
  ['Run commands', ['Bash']],
  ['Use the web', ['WebFetch', 'WebSearch']],
];
/** Splits a tool list on commas outside parentheses, as in Read,Bash(git log, -p). */
const toolList = (s = '') => (s.match(/(?:\([^)]*\)|[^,(])+/g) ?? []).map((t) => t.trim()).filter(Boolean);

let picked = '';

export function editProfile(id: string) {
  picked = id;
  state.view = 'profiles';
  emit(false);
}

function Detail({ p, duplicate, remove }: { p: AgentProfile; duplicate: () => void; remove: () => void }) {
  const set = (patch: Partial<AgentProfile>) => {
    for (const [key, value] of Object.entries(patch)) if (value === undefined || value === '') delete p[key as keyof AgentProfile]; else Object.assign(p, { [key]: value });
    p.name ??= 'Agent';
    p.description ??= '';
    save('profiles');
  };
  const tools = toolList(p.tools);
  const claude = p.cli === 'claude';
  const role = roles.find((r) => r.role === p.role);
  const text = (key: 'name' | 'description' | 'cwd' | 'command' | 'tools' | 'model', placeholder: string, label: string) =>
    <input key={`${p.id}-${key}-${p[key] ?? ''}`} aria-label={label} placeholder={placeholder} defaultValue={p[key] ?? ''} onBlur={(e) => { if (e.target.value !== (p[key] ?? '')) set({ [key]: e.target.value }); }} />;

  const section = (title: string, children: React.ReactNode) => <details className="profile-section"><summary>{title}</summary><div>{children}</div></details>;

  return (
    <div className="profile-body">
      <input key={`${p.id}-${p.name}`} aria-label="Name" defaultValue={p.name} onBlur={(e) => e.target.value.trim() && set({ name: e.target.value.trim() })} />
      {text('description', 'Responsibility, in one line', 'Purpose')}
      {!claude && <p className="hint">This profile runs “{p.cli}”, which Termix no longer offers. <button type="button" className="link-btn" onClick={() => set({ cli: 'claude', model: undefined, command: undefined })}>Switch it to Claude Code</button></p>}

      {section('Role and instructions', <>
        <Select label="Role" value={p.role ?? ''} change={(v) => { const r = roles.find((x) => x.role === v); set({ role: r?.role, icon: r?.icon }); }} options={[['', 'No role'], ...roles.map((r): [string, string] => [r.role, r.role])]} />
        <textarea rows={6} key={`${p.id}-${p.instructions ?? ''}`} aria-label="System instructions" placeholder="How this agent should work." defaultValue={p.instructions ?? ''} onBlur={(e) => { if (e.target.value !== (p.instructions ?? '')) set({ instructions: e.target.value }); }} />
        {role && (p.instructions !== role.instructions || p.tools !== role.tools || p.permissions !== role.permissions) && <button type="button" className="link-btn" onClick={() => set({ instructions: role.instructions, tools: role.tools, permissions: role.permissions, description: role.purpose })}>Reset to the {role.role} defaults</button>}
      </>)}

      {claude && section('Model and permissions', <>
        <Setting label="Model">
          <Select label="Model" value={p.model ?? ''} change={(v) => set({ model: v })} options={p.model && !models.some(([v]) => v === p.model) ? [...models, [p.model, p.model]] : models} />
        </Setting>
        <Setting label="Permission mode" description={modes.find((m) => m[0] === (p.permissions ?? ''))?.[2]}>
          <Select label="Permission mode" value={p.permissions ?? ''} change={(v) => set({ permissions: v })} options={modes.map(([v, label]): [string, string] => [v, label])} />
        </Setting>
        {capabilities.map(([label, names]) => (
          <Setting label={`${label} without asking`} key={label}>
            <Toggle label={label} on={names.every((n) => tools.includes(n))} change={(on) => set({ tools: [...tools.filter((t) => !names.includes(t)), ...(on ? names : [])].join(',') })} />
          </Setting>
        ))}
      </>)}

      {section('Advanced', <>
        {claude && <Setting stacked label="Exact model id">{text('model', 'Claude Code default', 'Model id')}</Setting>}
        {claude && <Setting stacked label="Tool rules">{text('tools', 'Read,Edit,Bash(npm test)', 'Tool rules')}</Setting>}
        {p.cli === 'custom' && <Setting stacked label="Startup command" description="{task} and {model} are replaced.">{text('command', 'my-agent {task}', 'Startup command')}</Setting>}
        <Setting stacked label="Working directory">{text('cwd', 'Folder of the focused terminal', 'Working directory')}</Setting>
        <Setting stacked label="Environment variables" description="One NAME=value per line, stored as plain text.">
          <textarea rows={3} key={`${p.id}-${envText(p.env)}`} aria-label="Environment variables" defaultValue={envText(p.env)} onBlur={(e) => { const env = parseEnv(e.target.value); p.env = Object.keys(env).length ? env : undefined; save('profiles'); }} />
        </Setting>
        <Secrets p={p} />
      </>)}

      <div className="profile-actions">
        <Btn primary onClick={() => agentsApi.launch(p.id)}>Start session</Btn>
        <Btn disabled={['aider', 'opencode'].includes(p.cli)} onClick={() => ask('Task', '', (task) => agentsApi.launch(p.id, { task, split: true }))}>Start with task…</Btn>
        <span className="spacer" />
        <Btn onClick={duplicate}>Duplicate</Btn>
        <Btn danger onClick={remove}>Delete</Btn>
      </div>
    </div>
  );
}

/** Secrets are written to the encrypted store at once; they are never part of the draft. */
function Secrets({ p }: { p: AgentProfile }) {
  const update = (names: string[]) => {
    p.secrets = names;
    save('profiles');
  };
  const add = (box: HTMLElement) => {
    const [name, value] = [...box.querySelectorAll('input')];
    if (!/^\w+$/.test(name.value) || !value.value) return report('Give the secret a name using letters, digits and _, and a value.');
    svc('secretSet', p.id, name.value, value.value).then(() => { update([...new Set([...(p.secrets ?? []), name.value])]); name.value = value.value = ''; }, report);
  };
  return (
    <Setting stacked label="Secrets" description="Encrypted with Windows data protection and added to the agent’s environment at start. Saved immediately.">
      {(p.secrets ?? []).map((n) => (
        <div className="list-row" key={n}><code>{n}</code><span className="muted">stored encrypted</span><span className="spacer" /><Btn onClick={() => svc('secretSet', p.id, n, '').then(() => update(p.secrets!.filter((x) => x !== n)), report)}>Remove</Btn></div>
      ))}
      <div className="toolbar" onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(e.currentTarget); } }}>
        <input placeholder="NAME (e.g. OPENAI_API_KEY)" aria-label="Secret name" />
        <input type="password" placeholder="Value" aria-label="Secret value" />
        <Btn onClick={(e) => add(e.currentTarget.parentElement!)}>Add secret</Btn>
      </div>
    </Setting>
  );
}

export function Profiles() {
  useStore();
  const pick = (id: string) => { picked = id; emit(false); };
  const add = (profile: Partial<AgentProfile>) => {
    const next: AgentProfile = { name: 'New agent', description: '', cli: 'claude', ...profile, id: uid(), secrets: [] };
    data.profiles.push(next);
    save('profiles');
    pick(next.id);
  };
  const remove = (p: AgentProfile) => confirm('Delete profile?', p.name, () => {
    (p.secrets ?? []).forEach((n) => svc('secretSet', p.id, n, ''));
    data.profiles = data.profiles.filter((x) => x !== p);
    save('profiles');
  });
  const missing = roles.filter((r) => !data.profiles.some((x) => x.role === r.role));
  return (
    <View title="Agent profiles" actions={<>
      {missing.length > 0 && <Select label="Add a role" placeholder="Add a role" value="" change={(v) => { const r = roles.find((x) => x.role === v); if (r) add(fromRole(r)); }} options={missing.map((r): [string, string] => [r.role, r.role])} />}
      <Btn onClick={() => add({})}><Icon name="plus" size={13} />New</Btn>
    </>}>
      <div className="profiles">
        {data.profiles.map((p) => (
          <section key={p.id} className={picked === p.id ? 'profile on' : 'profile'}>
            <button type="button" className="profile-head" aria-expanded={picked === p.id} onClick={() => pick(picked === p.id ? '' : p.id)}>
              <span><b>{p.name}</b>{p.description && <small className="ellipsis">{p.description}</small>}</span>
              <Icon name="chevron-down" size={13} />
            </button>
            {picked === p.id && <Detail p={p} duplicate={() => add({ ...p, name: `${p.name} copy` })} remove={() => remove(p)} />}
          </section>
        ))}
      </div>
    </View>
  );
}
