// Running a workflow in real terminals. The plan is the orchestrator's (see plans.ts); this hands each task
// to an agent in its own terminal once what it waits for is done. A task is finished only when that agent
// says so (`termix msg done`), and failed only when its terminal or agent is gone.
import type { AgentProfile, CanvasNode, Diagram } from '../shared/types';
import * as agentsApi from './agents';
import { bridge } from './bridge';
import { builtinProfiles, data, record, save } from './data';
import * as layout from './layout';
import * as metrics from './metrics';
import { briefing, nextUp, TeamTask } from './orchestrate';
import * as store from './store';
import { emit, state } from './store';
import { svc } from './svc';
import type { MessageIn } from './workflowModel';

const MAX_AT_ONCE = 4;
/** What the side of Agentic Workflows that is open is: see Orchestration. */
export const dock = { on: false };

const tasksOf = (d: Diagram) => d.nodes.filter((n) => n.kind === 'worker' || n.kind === 'terminal' || n.prompt || n.command !== undefined);
const depsOf = (d: Diagram, id: string) => d.edges.filter((e) => e.kind === 'depends' && e.to === id).map((e) => e.from);
const projectOf = (d: Diagram) => state.projects.find((p) => p.id === d.projectId);
const terminalOpen = (surface?: string) => !!surface && !!store.ownerOf(surface);

function profileFor(n: CanvasNode): AgentProfile {
  return data.profiles.find((p) => p.id === n.profileId && p.cli === 'claude')
    ?? data.profiles.find((p) => p.id === 'implementer' && p.cli === 'claude')
    ?? builtinProfiles.find((p) => p.id === 'lead')!;
}

export function teamState(n: CanvasNode): TeamTask['state'] {
  return n.status === 'working' || n.status === 'done' || n.status === 'failed' || n.status === 'skipped' ? n.status : 'waiting';
}

/** The assignment a terminal is working on, for its tab. */
export function assignment(surfaceId: string) {
  for (const d of data.diagrams) {
    if (!d.team) continue;
    const mine = tasksOf(d).filter((n) => n.surfaceId === surfaceId);
    const n = mine.find((x) => x.status === 'working') ?? mine.at(-1);
    if (n) return { agent: profileFor(n).name, task: n.name, state: teamState(n) };
  }
}

/** Keeps the live agent map saying what really happens. */
const flow = (projectId: string, words: string[]) => svc('flowAdjust', projectId, words).catch(() => {});

export function startTeam(d: Diagram) {
  const project = projectOf(d) ?? store.activeProject();
  d.projectId = project.id;
  for (const n of tasksOf(d)) { n.status = undefined; n.message = undefined; n.surfaceId = undefined; }
  d.team = { session: '', on: true, results: {} };
  const goal = d.orchestrator?.objective || d.name;
  void flow(project.id, ['plan', JSON.stringify({ goal, agents: [
    { id: 'orch', name: 'Orchestrator', role: 'orchestrator', task: goal },
    ...tasksOf(d).map((n) => ({ id: n.id, name: profileFor(n).name, role: 'terminal', task: n.name, parent: 'orch', deps: depsOf(d, n.id) })),
  ] })]);
  void flow(project.id, ['set', 'orch', 'working']);
  record({ type: 'task.assigned', title: `Started ${d.name} in terminals`, project: project.dir });
  save('diagrams');
  void tick();
}

export function stopTeam(d: Diagram) {
  if (!d.team) return;
  d.team.on = false;
  save('diagrams');
}

/** Terminals of one run as an even grid. */
function arrange(session: string) {
  const w = state.workspaces.find((x) => x.id === session);
  if (!w) return;
  w.root = layout.grid(layout.panes(w.root));
  w.zoomedPane = undefined;
  emit();
}

/** Types a command into a new terminal once its shell has printed something, so nothing is lost. */
async function type(surface: string, command: string) {
  for (let waited = 0; !metrics.activity[surface] && waited < 20_000; waited += 200) await new Promise((r) => setTimeout(r, 200));
  setTimeout(() => bridge.send('pty:write', surface, `${command}\r`), 800);
}

/** Terminals in which the agent's process has been seen running. */
const seen = new Set<string>();

/** A new terminal saved before a message can be addressed to it. */
async function sendTask(projectId: string, surface: string, text: string) {
  for (let attempt = 0; ; attempt++) {
    store.saveSession();
    try { return await svc<string>('messageSend', projectId, surface, 'task', text); }
    catch (e) {
      if (attempt >= 10) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

async function assign(d: Diagram, n: CanvasNode) {
  const project = projectOf(d)!, team = d.team!, profile = profileFor(n);
  n.status = 'working';
  const shellId = state.shells.find((s) => s.id === 'pwsh' || s.id === 'powershell')?.id;
  const init = { shellId, cwd: state.workspaces.find((w) => w.id === n.session)?.cwd || project.dir, agentProfileId: profile.id };
  // A finished agent with the same profile takes the next job; otherwise a terminal is opened for it.
  const busy = new Set(tasksOf(d).filter((x) => x.status === 'working').map((x) => x.surfaceId));
  const idle = tasksOf(d).find((x) => x.status === 'done' && terminalOpen(x.surfaceId) && !busy.has(x.surfaceId) && profileFor(x).id === profile.id)?.surfaceId;
  let surface = idle;
  if (!surface) {
    let session = state.workspaces.find((w) => w.id === team.session);
    if (!session) {
      session = store.createWorkspace({ projectId: project.id, name: d.name, cwd: init.cwd, shellId, select: false });
      team.session = session.id;
      surface = Object.keys(session.surfaces)[0];
      Object.assign(session.surfaces[surface], { agentProfileId: profile.id });
    } else {
      surface = store.splitPane('right', 'terminal', { ...init, workspaceId: session.id }).id;
    }
    store.patchSurface(surface, { customTitle: profile.name });
    agentsApi.spawned.set(surface, profile.id);
  }
  n.surfaceId = surface;
  const title = (id: string) => d.nodes.find((x) => x.id === id)?.name ?? id;
  const others = tasksOf(d).filter((x) => x.id !== n.id).map((x) => ({ name: profileFor(x).name, task: x.name, surface: x.status === 'working' ? x.surfaceId : undefined }));
  const prompt = n.prompt ?? n.command ?? n.name;
  try {
    n.message = await sendTask(project.id, surface, `${n.name}\n${prompt}`);
  } catch (e) {
    n.status = 'failed';
    record({ type: 'agent.failed', title: `${profile.name} could not be given "${n.name}"`, detail: (e as Error).message, project: project.dir });
    return;
  }
  const text = briefing({
    objective: d.orchestrator?.objective ?? '', title: n.name, prompt, message: n.message, team: others,
    results: depsOf(d, n.id).filter((id) => team.results[id]).map((id) => ({ title: title(id), text: team.results[id] })),
  });
  if (idle) {
    bridge.send('pty:write', idle, text);
    setTimeout(() => bridge.send('pty:write', idle, '\r'), 300);
  } else {
    // Allowed to use the termix command without asking, so it can report back.
    const tools = [profile.tools, 'Bash(termix:*)', 'PowerShell(termix:*)'].filter(Boolean).join(',');
    arrange(team.session);
    void type(surface, agentsApi.commandFor({ ...profile, tools }, text));
  }
  await flow(project.id, ['claim', n.id, surface]);
  record({ type: 'task.handoff', title: `Orchestrator → ${profile.name}`, detail: n.name, project: project.dir });
}

let running = false;
/** Reads what agents reported and hands out whatever became possible. */
export async function tick() {
  if (running || !state.ready) return;
  running = true;
  try {
    for (const d of data.diagrams) {
      const team = d.team, project = projectOf(d);
      if (!team?.on || !project) continue;
      const messages = await svc<(MessageIn & { reply?: string })[]>('messages', project.id);
      let changed = false;
      const settle = (n: CanvasNode, status: 'done' | 'failed' | 'skipped', note = '') => {
        n.status = status;
        changed = true;
        void flow(project.id, ['set', n.id, status === 'skipped' ? 'done' : status, note.slice(0, 300)]);
      };
      for (const n of tasksOf(d)) {
        if (n.status !== 'working' || !n.message) continue;
        if (messages.some((m) => m.id === n.message && m.status === 'done')) {
          const said = messages.find((m) => m.reply === n.message)?.text ?? 'Done.';
          team.results[n.id] = said;
          settle(n, n.expect && !said.toLowerCase().includes(n.expect.toLowerCase()) ? 'failed' : 'done', said);
          continue;
        }
        const running = !!state.meta[n.surfaceId!]?.agent;
        if (running) seen.add(n.surfaceId!);
        const gone = !terminalOpen(n.surfaceId) ? 'Its terminal was closed'
          : agentsApi.statusOf(n.surfaceId!)?.status === 'Failed' ? 'The agent stopped with an error'
          : !running && seen.has(n.surfaceId!) ? 'The agent exited before reporting' : '';
        if (gone) { seen.delete(n.surfaceId!); settle(n, 'failed', gone); }
      }
      const tasks = tasksOf(d).map((n) => ({ id: n.id, title: n.name, deps: depsOf(d, n.id), state: teamState(n), when: n.when }));
      const next = nextUp(tasks, team.results, MAX_AT_ONCE);
      for (const id of next.skip) settle(d.nodes.find((n) => n.id === id)!, 'skipped', 'Skipped');
      for (const id of next.start) { await assign(d, d.nodes.find((n) => n.id === id)!); changed = true; }
      if (next.finished) {
        team.on = false;
        changed = true;
        const failed = tasksOf(d).some((n) => n.status !== 'done' && n.status !== 'skipped');
        void flow(project.id, ['set', 'orch', failed ? 'failed' : 'done']);
        record({ type: failed ? 'workflow.failed' : 'workflow.succeeded', title: `${d.name} ${failed ? 'failed' : 'finished'}`, project: project.dir });
      }
      if (changed) { save('diagrams'); emit(); }
    }
  } finally {
    running = false;
  }
}

export function watchTeams() { setInterval(() => void tick(), 1500); }
