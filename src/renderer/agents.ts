// Agent registry. Status comes from three kinds of evidence, and each entry says which:
// reported (the agent's own hooks), measured (its process), inferred (deduced from those).
import type { Agent, AgentProfile, AgentStatus, SurfaceMeta, NoteCategory } from '../shared/types';
import { bridge } from './bridge';
import { data, record, save } from './data';
import { uid } from './layout';
import * as store from './store';
import { emit, state } from './store';
import { svc } from './svc';

export const agents = new Map<string, Agent>();
export const spawned = new Map<string, string>(); // surface -> profile it was launched from

const where = (surfaceId: string) => {
  const w = store.ownerOf(surfaceId);
  return { workspaceId: w?.id, surfaceId, project: w?.surfaces[surfaceId]?.cwd };
};

function ensure(surfaceId: string, name: string): Agent {
  let a = agents.get(surfaceId);
  if (!a) {
    const profile = data.profiles.find((p) => p.id === spawned.get(surfaceId));
    a = { id: surfaceId, surfaceId, name: profile?.name ?? name, status: 'Unknown', source: 'measured', started: Date.now(), lastActivity: Date.now() };
    agents.set(surfaceId, a);
    record({ type: 'agent.started', title: `${a.name} started`, agent: a.name, ...where(surfaceId) });
  }
  return a;
}

function set(a: Agent, status: AgentStatus, source: Agent['source']) {
  a.status = status;
  a.source = source;
  a.lastActivity = Date.now();
}

function drop(id: string, why: string) {
  const a = agents.get(id);
  if (!a) return;
  agents.delete(id);
  for (const child of [...agents.values()].filter((c) => c.parentId === id)) agents.delete(child.id);
  record({ type: 'agent.ended', title: `${a.name} ${why}`, agent: a.name, ...where(a.surfaceId) });
}

/** A running process is only evidence that the CLI is open, not that it is working. */
export function syncProcesses(meta: Record<string, SurfaceMeta>) {
  for (const [surfaceId, m] of Object.entries(meta)) if (m.agent) ensure(surfaceId, m.agent);
  for (const a of [...agents.values()]) {
    if (a.parentId) continue;
    if (!store.ownerOf(a.surfaceId)) drop(a.id, 'closed');
    else if (!meta[a.surfaceId]?.agent && state.meta[a.surfaceId]?.agent) drop(a.id, 'exited');
  }
}

export function statusOf(surfaceId: string): Agent | undefined { return agents.get(surfaceId); }

const TESTS = /\b(test|jest|vitest|pytest|cargo (test|check|clippy)|tsc|lint|go test)\b/i;
const short = (path: unknown) => String(path ?? '').split(/[\\/]/).slice(-2).join('/') || 'a file';

/** One plain sentence for the tool an agent is about to use. */
export function toolActivity(tool: string, input: Record<string, unknown>): string {
  const command = String(input.command ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  switch (tool) {
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `Editing ${short(input.file_path ?? input.notebook_path)}`;
    case 'Write': return `Writing ${short(input.file_path)}`;
    case 'Read': return `Reading ${short(input.file_path)}`;
    case 'Grep': case 'Glob': return `Analyzing the codebase for ${String(input.pattern ?? '').slice(0, 60)}`;
    case 'Bash': case 'PowerShell':
      if (/\btermix\s+msg\b/.test(command)) return 'Communicating with another agent';
      return TESTS.test(command) ? `Running tests: ${command}` : `Running ${command}`;
    case 'Task': case 'Agent': return `Delegating: ${String(input.description ?? input.subagent_type ?? 'a subtask')}`;
    case 'WebFetch': case 'WebSearch': return 'Looking something up on the web';
    case 'TodoWrite': return 'Planning its next steps';
    default: return `Using ${tool}`;
  }
}

export async function claudeHook(surfaceId: string, event: Record<string, any>): Promise<unknown> {
  const kind = String(event.hook_event_name);
  const session = String(event.session_id ?? '');
  const resume = /^[\w-]+$/.test(session) ? `claude --resume ${session}` : undefined;
  const a = ensure(surfaceId, 'Claude Code');
  a.sessionId = session;
  const note = (category: NoteCategory, body: string, title = a.name) => {
    store.notify(surfaceId, body, title, category);
  };
  const refreshTokens = async () => {
    if (!event.transcript_path) return;
    const tokens = await svc<Agent['tokens']>('usage', String(event.transcript_path)).catch(() => undefined);
    if (tokens) { a.tokens = tokens; emit(false); }
  };

  switch (kind) {
    case 'SessionStart': set(a, 'Idle', 'reported'); a.activity = 'Ready'; store.patchSurface(surfaceId, { resume }); break;
    case 'UserPromptSubmit':
      set(a, 'Working', 'reported');
      a.task = String(event.prompt ?? '').slice(0, 300) || a.task;
      a.error = undefined;
      a.activity = 'Reading the request';
      store.patchSurface(surfaceId, { resume });
      record({ type: 'task.assigned', title: `Task for ${a.name}`, detail: a.task, agent: a.name, ...where(surfaceId) });
      break;
    case 'PreToolUse':
    case 'PostToolUse': {
      const input = event.tool_input ?? {};
      if (event.tool_name === 'Task' || event.tool_name === 'Agent') {
        const id = `${surfaceId}:${event.tool_use_id ?? input.description ?? uid()}`;
        if (kind === 'PreToolUse') {
          const child: Agent = {
            id, surfaceId, parentId: surfaceId, name: String(input.subagent_type ?? 'Subagent'), task: String(input.description ?? input.prompt ?? '').slice(0, 200),
            status: 'Working', source: 'reported', started: Date.now(), lastActivity: Date.now(),
          };
          agents.set(id, child);
          record({ type: 'subagent.started', title: `${a.name} → ${child.name}`, detail: child.task, agent: a.name, ...where(surfaceId) });
        } else {
          const child = agents.get(id);
          if (child) {
            set(child, 'Completed', 'reported');
            record({ type: 'subagent.completed', title: `${child.name} → ${a.name}`, detail: child.task, agent: a.name, ...where(surfaceId) });
          }
        }
      }
      set(a, 'Working', 'reported');
      if (kind === 'PreToolUse') a.activity = toolActivity(String(event.tool_name), input);
      if (kind === 'PostToolUse' && /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(String(event.tool_name))) {
        const file = String(input.file_path ?? input.notebook_path ?? '');
        record({ type: 'file.edited', title: `${event.tool_name === 'Write' ? 'Wrote' : 'Edited'} ${short(file)}`, detail: file, agent: a.name, ...where(surfaceId) });
      }
      if (event.tool_name === 'Bash' && kind === 'PostToolUse') record({ type: 'command', title: String(input.command ?? '').slice(0, 200), agent: a.name, ...where(surfaceId) });
      break;
    }
    case 'PermissionRequest': {
      set(a, 'Needs Attention', 'reported');
      a.activity = `Waiting for your permission to use ${event.tool_name}`;
      const detail = `${event.tool_name}: ${JSON.stringify(event.tool_input ?? {}).slice(0, 600)}`;
      record({ type: 'agent.input', title: `${a.name} asks for permission`, detail, agent: a.name, ...where(surfaceId) });
      // Claude Code asks in the terminal; the bell points there.
      note('approval', `Permission needed: ${detail}`);
      break;
    }
    case 'Notification': {
      const message = String(event.message ?? 'Claude Code needs your attention');
      const approval = /permission/i.test(message);
      set(a, approval ? 'Needs Attention' : 'Waiting', 'reported');
      a.activity = message;
      record({ type: 'agent.input', title: `${a.name} needs input`, detail: message, agent: a.name, ...where(surfaceId) });
      note(approval ? 'approval' : 'question', message);
      break;
    }
    case 'Stop':
      set(a, 'Completed', 'reported');
      a.activity = 'Finished its turn, waiting for you';
      for (const c of agents.values()) if (c.parentId === surfaceId && c.status === 'Working') set(c, 'Completed', 'inferred');
      record({ type: 'task.completed', title: `${a.name} finished its turn`, detail: a.task, agent: a.name, ...where(surfaceId) });
      note('completed', String(event.last_assistant_message ?? 'Claude Code finished its turn').slice(0, 300));
      await refreshTokens();
      break;
    case 'StopFailure':
      set(a, 'Failed', 'reported');
      a.error = String(event.error ?? 'The turn ended with an error');
      a.activity = `Error: ${a.error}`;
      record({ type: 'agent.failed', title: `${a.name} failed`, detail: a.error, agent: a.name, ...where(surfaceId) });
      note('error', a.error);
      break;
    case 'SessionEnd': drop(surfaceId, 'ended its session'); store.patchSurface(surfaceId, { resume: undefined }); break;
  }
  emit();
  return null;
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The command typed into a new terminal for a profile. Written for PowerShell quoting. */
export function commandFor(p: AgentProfile, task = ''): string {
  const text = [p.instructions, task].filter(Boolean).join(' ').replace(/\r?\n/g, ' ');
  const model = p.model ? ` --model ${quote(p.model)}` : '';
  switch (p.cli) {
    case 'claude':
      return `claude${model}${p.instructions ? ` --append-system-prompt ${quote(p.instructions)}` : ''}${p.tools ? ` --allowedTools ${quote(p.tools)}` : ''}${p.permissions ? ` --permission-mode ${quote(p.permissions)}` : ''}${task ? ` ${quote(task)}` : ''}`;
    case 'codex': return `codex${model}${text ? ` ${quote(text)}` : ''}`;
    case 'gemini': return `gemini${model}${text ? ` -i ${quote(text)}` : ''}`;
    case 'aider': return `aider${model}`;
    case 'opencode': return `opencode${model}`;
    default: return (p.command ?? '').replace(/\{task\}/g, () => quote(task)).replace(/\{model\}/g, p.model ?? '');
  }
}

export function launch(profileId: string, opts: { task?: string; cwd?: string; split?: boolean; workspaceId?: string } = {}) {
  const p = data.profiles.find((x) => x.id === profileId);
  if (!p) return;
  const shellId = state.shells.find((s) => s.id === 'pwsh' || s.id === 'powershell')?.id;
  const init = { shellId, cwd: opts.cwd || p.cwd, agentProfileId: p.id, startCommand: commandFor(p, opts.task), workspaceId: opts.workspaceId };
  state.view = 'workspace';
  const surface = opts.split ? store.splitPane('right', 'terminal', init) : store.addSurface('terminal', init);
  spawned.set(surface.id, p.id);
  store.patchSurface(surface.id, { customTitle: p.name });
  record({ type: 'agent.created', title: `${p.name} created`, detail: opts.task, agent: p.name, ...where(surface.id) });
  return surface;
}

/** A message one terminal sends to another through the CLI: an observed handoff. */
export function send(from: string, to: string, text: string) {
  if (!store.ownerOf(to)) throw new Error('unknown target terminal');
  bridge.send('pty:write', to, `${text}\r`);
  const name = (id: string) => agents.get(id)?.name ?? (store.ownerOf(id) ? store.surfaceTitle(store.ownerOf(id)!.surfaces[id]) : 'CLI');
  record({ type: 'task.handoff', title: `${name(from)} → ${name(to)}`, detail: JSON.stringify({ from: name(from), to: name(to), text: text.slice(0, 500) }), ...where(to) });
}

export function removeLink(id: string) { data.links = data.links.filter((l) => l.id !== id); save('links'); }
