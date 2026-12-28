// Agent profiles: a list, a sectioned editor that saves on request, and a preview of what will run.
import type { AgentCli, AgentProfile } from '../../shared/types';
import * as agentsApi from '../agents';
import { data, save } from '../data';
import { uid } from '../layout';
import { emit, state, useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import { ask, Btn, confirm, report, View } from './common';
import { Card, Segmented, Setting, Toggle } from './controls';

export const envText = (env?: Record<string, string>) => Object.entries(env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n');
export const parseEnv = (text: string) => Object.fromEntries(text.split('\n').map((l) => l.split(/=(.*)/s)).filter((p) => /^\w+$/.test(p[0].trim()) && p.length > 1).map((p) => [p[0].trim(), p[1]]));

const clis: [AgentCli, string][] = [['claude', 'Claude Code (Anthropic)'], ['codex', 'Codex (OpenAI)'], ['gemini', 'Gemini CLI (Google)'], ['aider', 'Aider'], ['opencode', 'OpenCode'], ['custom', 'Custom command']];
const avatars = ['bot', 'sparkle', 'brain', 'code', 'beaker', 'search', 'wrench', 'shield', 'cpu', 'organization', 'user', 'terminal'];
const tints = ['#3478f6', '#8532b5', '#c02d6b', '#d0453c', '#cc5a18', '#35b866', '#27bdbd', '#7d93c4'];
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
/** Unsaved edits, kept while the user looks at something else. */
const drafts = new Map<string, AgentProfile>();

export function editProfile(id: string) {
  picked = id;
  state.view = 'profiles';
  emit(false);
}

export function setModel(p: AgentProfile, model: string) {
  p.model = model.trim() || undefined;
  const draft = drafts.get(p.id);
  if (draft) draft.model = p.model;
  save('profiles');
}

const clone = (p: AgentProfile): AgentProfile => JSON.parse(JSON.stringify(p));
/** Undefined and empty values count as the same, so typing and erasing leaves a profile unchanged. */
const same = (a: AgentProfile, b: AgentProfile) => {
  const norm = (p: AgentProfile) => JSON.stringify(Object.entries(p).filter(([, v]) => v !== undefined && v !== '' && !(typeof v === 'object' && !Object.keys(v as object).length)).sort());
  return norm(a) === norm(b);
};

export const Avatar = ({ p, size = 28 }: { p: AgentProfile; size?: number }) =>
  <span className="avatar" style={{ width: size, height: size, ['--tint' as string]: p.color ?? '#3478f6' }}><Icon name={p.icon ?? 'bot'} size={Math.round(size * 0.55)} /></span>;

function Editor({ p }: { p: AgentProfile }) {
  const draft = drafts.get(p.id) ?? p;
  const dirty = drafts.has(p.id) && !same(draft, p);
  const set = (patch: Partial<AgentProfile>) => {
    const next = { ...clone(draft), ...patch };
    drafts.set(p.id, next);
    emit(false);
  };
  const commit = () => {
    const next = drafts.get(p.id);
    if (!next) return;
    for (const key of Object.keys(p) as (keyof AgentProfile)[]) if (next[key] === undefined) delete p[key];
    Object.assign(p, next, { name: next.name.trim() || p.name });
    drafts.delete(p.id);
    save('profiles');
  };
  const cancel = () => { drafts.delete(p.id); emit(false); };
  const input = (key: 'name' | 'description' | 'role' | 'model' | 'cwd' | 'command' | 'tools', placeholder = '') =>
    <input value={draft[key] ?? ''} placeholder={placeholder} aria-label={key} onChange={(e) => set({ [key]: e.target.value })} />;
  const tools = toolList(draft.tools);
  const claude = draft.cli === 'claude';
  const takesTask = !['aider', 'opencode'].includes(draft.cli);

  return (
    <form className="profile-editor" onSubmit={(e) => { e.preventDefault(); commit(); }}>
      <div className="profile-scroll">
        <div className="profile-preview">
          <Avatar p={draft} size={44} />
          <div>
            <h2 className="ellipsis">{draft.name || 'Unnamed agent'}</h2>
            <p className="ellipsis">{[draft.role, clis.find((c) => c[0] === draft.cli)?.[1], draft.model].filter(Boolean).join(' · ')}</p>
          </div>
          <span className="spacer" />
          <Btn disabled={dirty} title={dirty ? 'Save your changes first' : undefined} onClick={() => agentsApi.launch(p.id)}><Icon name="play" size={13} />Start</Btn>
          <Btn disabled={dirty || !takesTask} onClick={() => ask('Task', '', (task) => agentsApi.launch(p.id, { task, split: true }))}>Start with task…</Btn>
        </div>

        <Card icon="user" title="Agent identity" description="How this agent appears in lists, search and the workflow map.">
          <Setting label="Name">{input('name', 'Code reviewer')}</Setting>
          <Setting label="Role" description="A short job title.">{input('role', 'Reviewer')}</Setting>
          <Setting label="Description">{input('description', 'What this agent is for')}</Setting>
          <Setting label="Avatar">
            <div className="picker">{avatars.map((a) => <button type="button" key={a} aria-label={a} className={(draft.icon ?? 'bot') === a ? 'on' : ''} onClick={() => set({ icon: a })}><Icon name={a} size={15} /></button>)}</div>
          </Setting>
          <Setting label="Color">
            <div className="picker">{tints.map((c) => <button type="button" key={c} aria-label={c} className={(draft.color ?? tints[0]) === c ? 'on swatch-button' : 'swatch-button'} style={{ background: c }} onClick={() => set({ color: c })} />)}</div>
          </Setting>
        </Card>

        <Card icon="cpu" title="Model configuration" description="Which command-line agent runs, and with which model. Temperature and context size are set inside each CLI.">
          <Setting label="Provider"><select value={draft.cli} onChange={(e) => set({ cli: e.target.value as AgentCli })}>{clis.map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></Setting>
          <Setting label="Model" description="Leave empty for the CLI’s default.">{input('model', 'CLI default')}</Setting>
          {draft.cli === 'custom' && <Setting label="Startup command" description="{task} and {model} are replaced.">{input('command', 'my-agent --model {model} {task}')}</Setting>}
        </Card>

        <Card icon="shield" title="Capabilities" description={claude ? 'Switches pre-approve tools: the agent uses them without asking you first. Off means it asks.' : 'This CLI manages its own tool permissions.'}>
          {claude ? (
            <>
              {capabilities.map(([label, description, names]) => (
                <Setting key={label} label={label} description={description}>
                  <Toggle label={label} on={names.every((n) => tools.includes(n))} change={(on) => set({ tools: [...tools.filter((t) => !names.includes(t)), ...(on ? names : [])].join(',') || undefined })} />
                </Setting>
              ))}
              <Setting label="Tool rules" description="The exact list passed to Claude Code, for narrower rules.">{input('tools', 'Read,Edit,Bash(npm test)')}</Setting>
              <Setting label="Permission mode">
                <Segmented value={draft.permissions ?? ''} change={(v) => set({ permissions: v || undefined })} options={[['', 'CLI default'], ['default', 'Ask'], ['plan', 'Plan only'], ['acceptEdits', 'Accept edits']]} />
              </Setting>
            </>
          ) : <p className="hint pad">No switches apply to this provider.</p>}
        </Card>

        <Card icon="sliders" title="Behavior" description="Instructions and execution preferences.">
          <Setting stacked label="System instructions" description={claude ? 'Appended to Claude Code’s system prompt.' : takesTask ? 'Sent in front of the task.' : 'This CLI does not take instructions from Termix.'}>
            <textarea rows={5} value={draft.instructions ?? ''} disabled={!takesTask && !claude} aria-label="instructions" placeholder="Review changes for bugs and explain each finding." onChange={(e) => set({ instructions: e.target.value })} />
          </Setting>
          <Setting label="Hierarchy template" description="The workflow template this agent leads.">
            <select value={draft.template ?? ''} onChange={(e) => set({ template: e.target.value || undefined })}><option value="">None</option>{data.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          </Setting>
        </Card>

        <Card icon="wrench" title="Advanced" description="Working directory, environment variables and secrets." collapsed>
          <Setting label="Working directory">{input('cwd', 'Folder of the focused terminal')}</Setting>
          <Setting stacked label="Environment variables" description="One NAME=value per line. Stored as plain text, so put keys under Secrets.">
            {/* Keyed by the saved value, so half-typed lines are not rewritten while typing. */}
            <textarea rows={3} key={envText(p.env)} defaultValue={envText(draft.env)} aria-label="environment" onChange={(e) => set({ env: parseEnv(e.target.value) })} />
          </Setting>
          <Secrets p={p} />
        </Card>

        <Card icon="terminal" title="Command preview" description="What Termix types into the new terminal.">
          <pre className="output">{agentsApi.commandFor(draft) || 'No command set'}</pre>
        </Card>
      </div>

      <footer className="profile-footer">
        <span className="hint">{dirty ? 'Unsaved changes' : 'All changes saved'}</span>
        <span className="spacer" />
        <Btn disabled={!dirty} onClick={cancel}>Cancel</Btn>
        <button type="submit" className="btn primary" disabled={!dirty}>Save</button>
      </footer>
    </form>
  );
}

/** Secrets are written to the encrypted store at once; they are never part of the draft. */
function Secrets({ p }: { p: AgentProfile }) {
  const update = (names: string[]) => {
    p.secrets = names;
    const draft = drafts.get(p.id);
    if (draft) draft.secrets = names;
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
    drafts.delete(p.id);
    data.profiles = data.profiles.filter((x) => x !== p);
    save('profiles');
  });
  return (
    <View title="Agent profiles" flush actions={<>
      <Btn onClick={() => add({})}><Icon name="plus" size={13} />New</Btn>
      {p && <Btn onClick={() => add({ ...p, name: `${p.name} copy` })}><Icon name="copy" size={13} />Duplicate</Btn>}
      {p && <Btn onClick={() => svc('exportJson', `${p.name}.json`, { ...p, secrets: undefined })}>Export</Btn>}
      <Btn onClick={() => svc<AgentProfile>('importJson').then((x) => { if (x?.name && x.cli) add(x); }).catch(report)}>Import</Btn>
      {p && <Btn danger onClick={remove}><Icon name="trash" size={13} />Delete</Btn>}
    </>}>
      <div className="profiles">
        <div className="profile-list">
          {data.profiles.map((x) => (
            <button key={x.id} className={x === p ? 'on' : ''} onClick={() => pick(x.id)}>
              <Avatar p={x} />
              <span><b className="ellipsis">{x.name}</b><small className="ellipsis">{x.role || x.description || x.cli}</small></span>
              {drafts.has(x.id) && !same(drafts.get(x.id)!, x) && <i className="unsaved" title="Unsaved changes" />}
            </button>
          ))}
        </div>
        {p ? <Editor key={p.id} p={p} /> : <div className="empty">No agent profiles yet.</div>}
      </div>
    </View>
  );
}
