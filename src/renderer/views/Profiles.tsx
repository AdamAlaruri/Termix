// Agent profiles: a board of Claude Code configurations by role, and the selected one in detail.
// Changes are saved as they are made.
import type { AgentProfile } from '../../shared/types';
import * as agentsApi from '../agents';
import { data, fromRole, roles, save } from '../data';
import { uid } from '../layout';
import * as store from '../store';
import { emit, state, useStore } from '../store';
import { svc } from '../svc';
import { Icon, ProviderLogo } from '../ui/icons';
import { ask, Btn, confirm, report, View } from './common';
import { Setting, Toggle } from './controls';

export const envText = (env?: Record<string, string>) => Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
export const parseEnv = (text: string) => Object.fromEntries(text.split('\n').map((l) => l.split(/=(.*)/s)).filter((p) => /^\w+$/.test(p[0].trim()) && p.length > 1).map((p) => [p[0].trim(), p[1]]));

const tints = ['#8a8a85', '#3478f6', '#8532b5', '#c02d6b', '#d0453c', '#cc5a18', '#35b866', '#27bdbd'];
const modes: [string, string, string][] = [['', 'Default', 'Claude Code’s own setting.'], ['default', 'Ask first', 'Asks before anything not switched on below.'], ['plan', 'Plan only', 'Reads and proposes; changes nothing.'], ['acceptEdits', 'Accept edits', 'File edits go through without asking.']];
const models: [string, string][] = [['', 'Default'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']];
/** Claude Code tool names behind each switch. */
const capabilities: [string, string, string[]][] = [
  ['Read files', 'Read and search the project without asking.', ['Read', 'Glob', 'Grep']],
  ['Edit files', 'Create and change files without asking.', ['Edit', 'Write']],
  ['Terminal commands', 'Run any shell command without asking. Enable with care.', ['Bash']],
  ['Web access', 'Fetch and search web pages without asking.', ['WebFetch', 'WebSearch']],
];
/** Splits a tool list on commas outside parentheses, as in Read,Bash(git log, -p). */
const toolList = (s = '') => (s.match(/(?:\([^)]*\)|[^,(])+/g) ?? []).map((t) => t.trim()).filter(Boolean);

let picked = '';

export function editProfile(id: string) {
  picked = id;
  state.view = 'profiles';
  emit(false);
}

export function setModel(p: AgentProfile, model: string) {
  p.model = model.trim() || undefined;
  save('profiles');
}

export const Avatar = ({ p, size = 28 }: { p: AgentProfile; size?: number }) =>
  <span className="avatar" style={{ width: size, height: size, ['--tint' as string]: p.color ?? tints[0] }}>{p.cli === 'claude' || p.cli === 'gemini' ? <ProviderLogo cli={p.cli} size={Math.round(size * 0.55)} /> : <Icon name={p.icon ?? 'bot'} size={Math.round(size * 0.55)} />}</span>;

/** Running now, in a terminal or a workflow task; otherwise free. */
function availability(p: AgentProfile): [string, string] {
  const open = [...agentsApi.spawned].filter(([surface, id]) => id === p.id && store.ownerOf(surface)).length;
  if (open) return ['busy', open === 1 ? 'Running in a terminal' : `Running in ${open} terminals`];
  const working = data.runs.some((r) => r.status === 'running' && data.diagrams.find((d) => d.id === r.workflowId)?.nodes.some((n) => n.profileId === p.id && r.tasks[n.id]?.status === 'running'));
  return working ? ['busy', 'Working on a task'] : ['ok', 'Available'];
}
/** The terminals it is running in, and the projects it is running or planned in. */
function placesOf(p: AgentProfile) {
  const surfaces = [...agentsApi.spawned].flatMap(([surface, id]) => { const w = id === p.id ? store.ownerOf(surface) : undefined; return w ? [{ w, title: store.surfaceTitle(w.surfaces[surface]) }] : []; });
  const planned = data.diagrams.filter((d) => d.nodes.some((n) => n.profileId === p.id)).map((d) => d.projectId);
  const projects = [...new Set([...surfaces.map((s) => s.w.projectId), ...planned])].flatMap((id) => state.projects.find((x) => x.id === id) ?? []);
  return { terminals: surfaces.map((s) => s.title), projects };
}
const modelLabel = (p: AgentProfile) => models.find(([v]) => v === p.model)?.[1] ?? p.model!;
const workflowsOf = (p: AgentProfile) => data.diagrams.filter((d) => d.nodes.some((n) => n.profileId === p.id)).map((d) => d.name);
const abilities = (p: AgentProfile) => { const tools = toolList(p.tools); return capabilities.filter(([, , names]) => names.every((n) => tools.includes(n))).map(([label]) => label); };

function Detail({ p }: { p: AgentProfile }) {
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

  return (
    <aside className="agent-detail" aria-label={`Settings of ${p.name}`}>
      <header>
        <Avatar p={p} size={34} />
        <div>
          <input className="agent-name" key={`${p.id}-${p.name}`} aria-label="Name" defaultValue={p.name} onBlur={(e) => e.target.value.trim() && set({ name: e.target.value.trim() })} />
          {text('description', 'What this agent is for', 'Purpose')}
        </div>
      </header>
      <div className="agent-actions">
        <Btn primary onClick={() => agentsApi.launch(p.id)}><Icon name="play" size={13} />Start session</Btn>
        <Btn disabled={['aider', 'opencode'].includes(p.cli)} onClick={() => ask('Task', '', (task) => agentsApi.launch(p.id, { task, split: true }))}>Start with task…</Btn>
      </div>
      {!claude && <p className="agent-legacy">This profile runs “{p.cli}”, which Termix no longer offers. <button type="button" className="link-btn" onClick={() => set({ cli: 'claude', model: undefined, command: undefined })}>Switch it to Claude Code</button></p>}

      <h3>Role</h3>
      <div className="role-row">
        {roles.map((r) => <button type="button" key={r.role} className={p.role === r.role ? 'on' : ''} aria-pressed={p.role === r.role} title={r.purpose} onClick={() => set({ role: r.role, icon: r.icon })}><Icon name={r.icon} size={14} />{r.role}</button>)}
      </div>
      {role && <p className="agent-explain">{role.purpose}. {(p.instructions !== role.instructions || p.tools !== role.tools || p.permissions !== role.permissions) && <button type="button" className="link-btn" onClick={() => set({ instructions: role.instructions, tools: role.tools, permissions: role.permissions, description: role.purpose })}>Reset to the {role.role} defaults</button>}</p>}

      <h3>Instructions</h3>
      <textarea rows={5} key={`${p.id}-${p.instructions ?? ''}`} aria-label="System instructions" placeholder="How this agent should work." defaultValue={p.instructions ?? ''} onBlur={(e) => { if (e.target.value !== (p.instructions ?? '')) set({ instructions: e.target.value }); }} />

      {claude && <>
        <h3>Allowed without asking</h3>
        {capabilities.map(([label, description, names]) => (
          <div className="agent-toggle" key={label}>
            <span>{label}<small>{description}</small></span>
            <Toggle label={label} on={names.every((n) => tools.includes(n))} change={(on) => set({ tools: [...tools.filter((t) => !names.includes(t)), ...(on ? names : [])].join(',') })} />
          </div>
        ))}

        <h3>Permission mode</h3>
        <div className="orch-pick">{modes.map(([v, label]) => <button type="button" key={v} className={(p.permissions ?? '') === v ? 'on' : ''} aria-pressed={(p.permissions ?? '') === v} onClick={() => set({ permissions: v })}>{label}</button>)}</div>
        <p className="agent-explain">{modes.find((m) => m[0] === (p.permissions ?? ''))?.[2] ?? p.permissions}</p>

        <h3>Model</h3>
        <div className="orch-pick"><span className="provider"><ProviderLogo cli={p.cli} size={16} /></span>{models.map(([v, label]) => <button type="button" key={v} className={(p.model ?? '') === v ? 'on' : ''} aria-pressed={(p.model ?? '') === v} onClick={() => set({ model: v })}>{label}</button>)}</div>
      </>}

      <details className="agent-advanced">
        <summary>Advanced</summary>
        {claude && <Setting stacked label="Exact model id" description="Overrides the choice above.">{text('model', 'Claude Code default', 'Model id')}</Setting>}
        {claude && <Setting stacked label="Tool rules" description="The list passed to Claude Code, for narrower rules.">{text('tools', 'Read,Edit,Bash(npm test)', 'Tool rules')}</Setting>}
        {p.cli === 'custom' && <Setting stacked label="Startup command" description="{task} and {model} are replaced.">{text('command', 'my-agent {task}', 'Startup command')}</Setting>}
        <Setting stacked label="Working directory">{text('cwd', 'Folder of the focused terminal', 'Working directory')}</Setting>
        <Setting stacked label="Environment variables" description="One NAME=value per line. Stored as plain text, so put keys under Secrets.">
          <textarea rows={3} key={`${p.id}-${envText(p.env)}`} aria-label="Environment variables" defaultValue={envText(p.env)} onBlur={(e) => { const env = parseEnv(e.target.value); p.env = Object.keys(env).length ? env : undefined; save('profiles'); }} />
        </Setting>
        <Secrets p={p} />
        <Setting stacked label="Avatar color">
          <div className="picker">{tints.map((c) => <button type="button" key={c} aria-label={c} className={(p.color ?? tints[0]) === c ? 'on swatch-button' : 'swatch-button'} style={{ background: c }} onClick={() => set({ color: c })} />)}</div>
        </Setting>
        <Setting stacked label="Command Termix will run"><pre className="output">{agentsApi.commandFor(p) || 'No command set'}</pre></Setting>
      </details>
    </aside>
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
  const p = data.profiles.find((x) => x.id === picked) ?? data.profiles[0];
  const pick = (id: string) => { picked = id; emit(false); };
  const add = (profile: Partial<AgentProfile>) => {
    const next: AgentProfile = { name: 'New agent', description: '', cli: 'claude', ...profile, id: uid(), secrets: [] };
    data.profiles.push(next);
    save('profiles');
    pick(next.id);
  };
  const remove = () => confirm('Delete profile?', p.name, () => {
    (p.secrets ?? []).forEach((n) => svc('secretSet', p.id, n, ''));
    data.profiles = data.profiles.filter((x) => x !== p);
    save('profiles');
  });
  const missing = roles.filter((r) => !data.profiles.some((x) => x.role === r.role));
  return (
    <View title="Agent profiles" flush actions={<>
      <Btn onClick={() => add({})}><Icon name="plus" size={13} />New</Btn>
      {p && <Btn onClick={() => add({ ...p, name: `${p.name} copy` })}><Icon name="copy" size={13} />Duplicate</Btn>}
      {p && <Btn danger onClick={remove}><Icon name="trash" size={13} />Delete</Btn>}
    </>}>
      <div className="agents">
        <div className="agent-board">
          <div className="agent-grid">
            {data.profiles.map((x) => {
              const [tone, label] = availability(x);
              const used = workflowsOf(x), can = abilities(x), at = placesOf(x);
              return (
                <button type="button" key={x.id} className={`agent-card ${x === p ? 'on' : ''}`} aria-pressed={x === p} onClick={() => pick(x.id)}>
                  <span className="agent-card-head"><Avatar p={x} size={26} /><span><b className="ellipsis">{x.name}</b><small>{x.cli === 'claude' ? 'Claude Code' : x.cli}{x.role ? ` · ${x.role}` : ''}</small></span></span>
                  <span className="agent-purpose">{x.description || 'No purpose written yet.'}</span>
                  <span className="agent-can">{can.length ? can.map((c) => <i key={c}>{c}</i>) : <i>Asks before acting</i>}</span>
                  <dl className="agent-facts">
                    <dt>Model</dt><dd><ProviderLogo cli={x.cli} size={12} /><span className="ellipsis">{modelLabel(x)}</span></dd>
                    <dt>Project</dt><dd>{at.projects.length ? <><i className="project-dot" style={{ background: at.projects[0].color }} /><span className="ellipsis">{at.projects.map((y) => y.name).join(', ')}</span></> : 'Not assigned'}</dd>
                    <dt>Terminal</dt><dd><span className="ellipsis">{at.terminals.join(', ') || 'None'}</span></dd>
                  </dl>
                  <span className="agent-foot"><span className={`dot ${tone}`} />{label}<em className="ellipsis">{used.length ? used.join(', ') : ''}</em></span>
                </button>
              );
            })}
          </div>
          {missing.length > 0 && <>
            <h3>Add a role</h3>
            <div className="role-row">{missing.map((r) => <button type="button" key={r.role} title={r.purpose} onClick={() => add(fromRole(r))}><Icon name={r.icon} size={14} />{r.role}</button>)}</div>
          </>}
        </div>
        {p && <Detail key={p.id} p={p} />}
      </div>
    </View>
  );
}
