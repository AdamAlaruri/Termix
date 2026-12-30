// Agentic workflows on the project's own terminals. A workflow belongs to one terminal tab, whose agent is
// the Orchestrator. It opens a terminal per agent with `termix team spawn`, and everyone talks through
// `termix msg`. The hierarchy, tasks and state are saved, so a restart picks up where it was.
import type { AgentProfile } from '../shared/types';
import * as agentsApi from './agents';
import { bridge } from './bridge';
import { builtinProfiles, data, record, save } from './data';
import { uid } from './layout';
import * as layout from './layout';
import * as metrics from './metrics';
import * as store from './store';
import { emit, state } from './store';
import { svc } from './svc';

export const ORCHESTRATOR = 'orchestrator';
export type AgentState = 'idle' | 'working' | 'done' | 'failed';
export const stateText: Record<AgentState, string> = { idle: 'Not started', working: 'Working', done: 'Done', failed: 'Failed' };

export interface TeamAgent {
  id: string; name: string; profileId: string;
  /** The agent it reports to; the Orchestrator when it is top level. */
  parent: string;
  duty: string;
  surface?: string; task?: string; message?: string; state: AgentState; result?: string;
}
export interface Team {
  id: string; projectId: string;
  /** The Orchestrator's terminal. */
  surface: string;
  prompt: string; plan: string; agents: TeamAgent[];
  /** When the Orchestrator was briefed; 0 while the hierarchy is still being built. */
  started: number;
}
export interface TeamMessage { id: string; sender: string; target: string; type: string; text: string; time: number; status: string; reply?: string; seen?: number }

const save_ = () => save('teams');
export const teamsOf = (projectId: string) => data.teams.filter((t) => t.projectId === projectId);
export const teamAt = (surface: string) => data.teams.find((t) => t.surface === surface || t.agents.some((a) => a.surface === surface));
export const isOpen = (surface?: string) => !!surface && !!store.ownerOf(surface);

export function newTeam(projectId: string, surface: string): Team {
  const team: Team = { id: uid(), projectId, surface, prompt: '', plan: '', agents: [], started: 0 };
  data.teams.push(team);
  save_();
  return team;
}

export function removeTeam(team: Team) {
  data.teams = data.teams.filter((t) => t !== team);
  save_();
}

export function addAgent(team: Team, profile: AgentProfile, parent = ORCHESTRATOR) {
  // Short readable ids, since agents type them.
  const base = profile.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'agent';
  let id = base;
  for (let n = 2; id === ORCHESTRATOR || team.agents.some((a) => a.id === id); n++) id = `${base}-${n}`;
  team.agents.push({ id, name: profile.name, profileId: profile.id, parent, duty: profile.description, state: 'idle' });
  save_();
}

/** Removes an agent and hands its reports to whoever it reported to. */
export function removeAgent(team: Team, id: string) {
  const gone = team.agents.find((a) => a.id === id);
  if (!gone) return;
  team.agents = team.agents.filter((a) => a !== gone);
  for (const a of team.agents) if (a.parent === id) a.parent = gone.parent;
  save_();
}

/** One line that survives being typed into a PowerShell prompt. */
const line = (s: string) => s.replace(/["“”]/g, "'").replace(/[‘’‚‛]/g, "'").replace(/\s+/g, ' ').trim();

const profileOf = (id: string): AgentProfile =>
  data.profiles.find((p) => p.id === id && p.cli === 'claude') ?? data.profiles.find((p) => p.id === 'implementer' && p.cli === 'claude') ?? builtinProfiles[0];

const roster = (team: Team) => team.agents.map((a) =>
  `[${a.id}] ${a.name}, reports to ${a.parent}: ${a.duty || 'no responsibility written'}`).join('; ') || 'no agents';

const SHARED = 'Shared knowledge: before you touch code, run termix docs WORDS (what was recorded about files, with out-of-date entries marked), termix peers and termix code PATH, and read only what concerns you. After you create, change or fix a file, run termix docs set PATH followed by what it does now and why, based on the code itself. Record decisions and blockers with termix memory add.';

export function orchestratorBrief(team: Team): string {
  return line(`You are the Orchestrator of this Termix agentic workflow, terminal ${team.surface}. You coordinate and review; you do not implement.
    The agents you can use: ${roster(team)}.
    Commands: termix team (hierarchy, tasks and state); termix team plan (your execution plan on stdin); termix team spawn ID followed by the full task (opens that agent's terminal in this project, or gives a running one more work);
    termix team wait (waits for reports; run it again until everything you delegated is answered); termix msg send --to TERMINAL_ID --type info TEXT; termix msg done MESSAGE_ID RESULT.
    ${SHARED}
    Your job: analyse the request, split it, decide which agents are needed, their order and dependencies and who must talk to whom; spawn an agent only when what it depends on is ready, and put in its task everything it needs, including other agents' results and terminal ids;
    answer questions and blockers, settle conflicting changes, review every result yourself, and finish only after checking the original request point by point. Never claim work is done without having read it.
    THIS MESSAGE IS PLANNING ONLY: record the plan with termix team plan, tell the user briefly what it is, and stop. Spawn agents only after the user sends the implementation prompt in this terminal.
    The request to plan: ${team.prompt.length > 1500 ? 'read it in full with termix team, under Request' : team.prompt}`);
}

function agentBrief(team: Team, a: TeamAgent): string {
  const parent = team.agents.find((x) => x.id === a.parent);
  return line(`You are ${a.name} [${a.id}] in a Termix agentic workflow. Responsibility: ${a.duty || a.name}.
    You report to ${parent ? `${parent.name}${parent.surface ? ` (terminal ${parent.surface})` : ''}` : `the Orchestrator (terminal ${team.surface})`}. Team: ${roster(team)}. Terminal ids: termix team.
    Talk to others with termix msg send --to TERMINAL_ID --type info|discovery|blocker|request|task TEXT, and check termix msg inbox between steps. Report progress and blockers early; do not guess when another agent can answer.
    ${SHARED}
    Your task is message ${a.message}: read it now with termix msg inbox.
    When it is finished and verified, run termix msg done ${a.message} followed by a short factual result: what changed, in which files, and what is left.`);
}

const shell = () => state.shells.find((s) => s.id === 'pwsh' || s.id === 'powershell')?.id;
const withTermix = (p: AgentProfile): AgentProfile =>
  ({ ...p, tools: [p.tools, 'Bash(termix:*)', 'PowerShell(termix:*)'].filter(Boolean).join(',') });

/** Types into a terminal once its shell has printed something, so nothing is lost. */
async function type(surface: string, text: string) {
  for (let waited = 0; !metrics.activity[surface] && waited < 20_000; waited += 200) await new Promise((r) => setTimeout(r, 200));
  bridge.send('pty:write', surface, text);
  // Enter goes on its own: an agent's prompt would treat it as part of a paste.
  setTimeout(() => bridge.send('pty:write', surface, '\r'), 500);
}

const agentRunning = (surface: string) => !!state.meta[surface]?.agent;

/** Briefs the Orchestrator in its terminal: as a prompt if an agent is running there, else by starting one. */
export function start(team: Team) {
  const owner = store.ownerOf(team.surface);
  if (!owner || !team.prompt.trim() || !team.agents.length) return false;
  team.started = Date.now();
  team.plan = '';
  const brief = orchestratorBrief(team);
  const profile = profileOf(ORCHESTRATOR);
  // Plan mode would keep it from running the commands it coordinates with.
  const command = agentRunning(team.surface) ? brief : agentsApi.commandFor(withTermix({ ...profile, permissions: undefined, instructions: '' }), brief);
  store.patchSurface(team.surface, { customTitle: 'Orchestrator' });
  agentsApi.spawned.set(team.surface, profile.id);
  store.selectSurface(team.surface);
  void type(team.surface, command);
  void svc('flowAdjust', team.projectId, ['plan', JSON.stringify({ goal: team.prompt.slice(0, 300), agents: [
    { id: ORCHESTRATOR, name: 'Orchestrator', role: 'orchestrator', task: team.prompt.slice(0, 300) },
    ...team.agents.map((a) => ({ id: a.id, name: a.name, role: 'terminal', task: a.duty, parent: a.parent })),
  ] })]).then(() => svc('flowAdjust', team.projectId, ['claim', ORCHESTRATOR, team.surface])).catch(() => {});
  record({ type: 'task.assigned', title: 'Orchestrator briefed', detail: team.prompt.slice(0, 300), project: state.projects.find((p) => p.id === team.projectId)?.dir });
  save_();
  return true;
}

/** A new terminal saved before a message can be addressed to it. */
async function send(projectId: string, to: string, kind: string, text: string, from: string) {
  for (let attempt = 0; ; attempt++) {
    store.saveSession();
    try { return await svc<string>('messageSend', projectId, to, kind, text, from); }
    catch (e) {
      if (attempt >= 10) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

async function spawn(team: Team, caller: string, id: string, task: string) {
  const a = team.agents.find((x) => x.id === id);
  if (!a) throw new Error(`no agent "${id}" in this workflow; see termix team`);
  const lead = team.agents.find((x) => x.surface === caller);
  if (caller !== team.surface && a.parent !== lead?.id) throw new Error('only the Orchestrator, or the agent it reports to, can start this agent');
  if (!task.trim()) throw new Error('say what the task is: termix team spawn ID TASK');
  const host = store.ownerOf(team.surface);
  if (!host) throw new Error('the Orchestrator terminal is closed');
  const project = state.projects.find((p) => p.id === team.projectId)!;
  const running = isOpen(a.surface) && agentRunning(a.surface!);
  if (!running) {
    const profile = profileOf(a.profileId);
    const surface = isOpen(a.surface) ? a.surface! : store.splitPane('right', 'terminal', { workspaceId: host.id, shellId: shell(), cwd: project.dir, agentProfileId: profile.id }).id;
    a.surface = surface;
    store.patchSurface(surface, { customTitle: a.name });
    agentsApi.spawned.set(surface, profile.id);
    host.root = layout.grid(layout.panes(host.root));
    host.zoomedPane = undefined;
    emit();
  }
  a.task = task;
  a.result = undefined;
  a.state = 'working';
  a.message = await send(team.projectId, a.surface!, 'task', task, caller);
  if (!running) void type(a.surface!, agentsApi.commandFor(withTermix(profileOf(a.profileId)), agentBrief(team, a)));
  void svc('flowAdjust', team.projectId, ['claim', a.id, a.surface!]).catch(() => {});
  void svc('flowAdjust', team.projectId, ['set', a.id, 'working', task.slice(0, 300)]).catch(() => {});
  record({ type: 'task.handoff', title: `Orchestrator → ${a.name}`, detail: task.slice(0, 500), project: project.dir });
  save_();
  return `${a.name} is ${running ? 'given the task in' : 'starting in'} terminal ${a.surface}. Task message ${a.message}. Run termix team wait for its report.`;
}

function describe(team: Team, caller: string): string {
  const me = caller === team.surface ? 'the Orchestrator' : team.agents.find((a) => a.surface === caller)?.name ?? 'not a member';
  return [
    `Agentic workflow. You are ${me}.`,
    `Request: ${team.prompt}`,
    `Plan: ${team.plan || 'not recorded yet'}`,
    `[${ORCHESTRATOR}] Orchestrator, terminal ${team.surface}`,
    ...team.agents.map((a) => `[${a.id}] ${a.name}, reports to ${a.parent}, ${stateText[a.state]}${a.surface && isOpen(a.surface) ? `, terminal ${a.surface}` : ''}. ${a.duty}${a.task ? ` | task: ${a.task.slice(0, 200)}` : ''}${a.result ? ` | result: ${a.result.slice(0, 300)}` : ''}`),
  ].join('\n');
}

/** The `termix team` commands. */
export async function command(caller: string, words: string[], input?: string): Promise<string> {
  const team = teamAt(caller);
  if (!team?.started) throw new Error('This terminal is not part of a started workflow. Start one in Termix under Agentic Workflows; the Orchestrator is mandatory.');
  const [sub, ...rest] = words;
  if (!sub || sub === 'show') return describe(team, caller);
  if (sub === 'plan') {
    if (caller !== team.surface) throw new Error('only the Orchestrator records the plan');
    const plan = (input || rest.join(' ')).trim();
    if (!plan) throw new Error('send the plan on stdin or after the command');
    team.plan = plan.slice(0, 8000);
    save_();
    return 'plan recorded';
  }
  if (sub === 'spawn') return spawn(team, caller, rest[0], rest.slice(1).join(' '));
  throw new Error('usage: team | team plan | team spawn ID TASK | team wait');
}

/** What a terminal's tab says about its part in a workflow. */
export function assignment(surfaceId: string) {
  const team = teamAt(surfaceId);
  if (!team?.started) return;
  if (team.surface === surfaceId) return { agent: 'Orchestrator', task: 'Coordinating', state: 'working' as AgentState };
  const a = team.agents.find((x) => x.surface === surfaceId)!;
  return { agent: a.name, task: a.task ?? a.duty, state: a.state };
}

const nudged = new Set<string>();
const seen = new Set<string>();
let running = false;

/** Reads what agents reported, and wakes a member that is idle while a message waits for it. */
async function tick() {
  if (running || !state.ready) return;
  running = true;
  try {
    for (const team of data.teams) {
      if (!team.started || !state.projects.some((p) => p.id === team.projectId)) continue;
      const messages = await svc<TeamMessage[]>('messages', team.projectId);
      let changed = false;
      for (const a of team.agents) {
        if (a.state !== 'working' || !a.message) continue;
        const sent = messages.find((m) => m.id === a.message);
        if (sent?.status === 'done') {
          a.state = 'done';
          a.result = messages.find((m) => m.reply === a.message)?.text ?? 'Done.';
          changed = true;
          void svc('flowAdjust', team.projectId, ['set', a.id, 'done', a.result.slice(0, 300)]).catch(() => {});
          continue;
        }
        if (a.surface && agentRunning(a.surface)) seen.add(a.surface);
        const gone = !isOpen(a.surface) ? 'its terminal was closed' : !agentRunning(a.surface!) && seen.has(a.surface!) ? 'its agent exited before reporting' : '';
        if (gone) {
          seen.delete(a.surface!);
          a.state = 'failed';
          a.result = gone;
          changed = true;
          void svc('flowAdjust', team.projectId, ['set', a.id, 'failed', gone]).catch(() => {});
          if (isOpen(team.surface) && a.surface) await svc('messageSend', team.projectId, team.surface, 'blocker', `${a.name} [${a.id}] stopped: ${gone}. Task: ${a.task}`, a.surface).catch(() => {});
        }
      }
      const members = [team.surface, ...team.agents.map((a) => a.surface)].filter((s): s is string => !!s && isOpen(s) && agentRunning(s));
      for (const surface of members) {
        const status = agentsApi.statusOf(surface)?.status;
        if (status !== 'Completed' && status !== 'Waiting' && status !== 'Idle') continue;
        const waiting = messages.filter((m) => m.target === surface && !m.seen && m.time > team.started && Date.now() - m.time > 4000 && !nudged.has(m.id));
        if (!waiting.length) continue;
        waiting.forEach((m) => nudged.add(m.id));
        void type(surface, 'New workflow messages arrived. Run termix msg inbox and act on them.');
      }
      if (changed) { save_(); emit(); }
    }
  } finally {
    running = false;
  }
}

export function watchTeams() {
  // Which profile each terminal runs is otherwise forgotten over a restart.
  for (const t of data.teams) for (const a of t.agents) if (a.surface) agentsApi.spawned.set(a.surface, a.profileId);
  setInterval(() => void tick(), 1500);
}
