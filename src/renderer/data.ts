// Persistent collections (stored in the local database), the activity log.
import type { ActivityEvent, AgentProfile, Diagram, SshHost, TerminalProfile, Workflow, WorkflowRun } from '../shared/types';
import { bridge } from './bridge';
import type { Team } from './team';
import { emit } from './store';
import { svc } from './svc';

export interface Template { id: string; name: string; nodes: Diagram['nodes']; edges: Diagram['edges'] }
export interface Panel { id: string; kind: string; span: number }

/** Ready-made configurations of a Claude Code session, one per job in a workflow. */
export const roles = [
  { id: 'orchestrator', role: 'Orchestrator', icon: 'organization', purpose: 'Plans the work and splits it into tasks', tools: 'Read,Glob,Grep', permissions: 'plan', instructions: 'You coordinate development work. Break objectives into small tasks, name their dependencies, and report what is blocked. Do not change code yourself.' },
  { id: 'lead', role: 'Lead Developer', icon: 'code', purpose: 'Owns the architecture and integrates the work', tools: 'Read,Glob,Grep,Edit,Write', permissions: 'acceptEdits', instructions: 'You lead development. Decide the structure, implement the parts that cross areas, integrate what others built, and keep the whole consistent.' },
  { id: 'frontend', role: 'Frontend Developer', icon: 'globe', purpose: 'Builds the client side', tools: 'Read,Glob,Grep,Edit,Write', permissions: 'acceptEdits', instructions: 'You implement the frontend. Follow the existing components and styles. Tell the backend developer exactly which data and endpoints you need.' },
  { id: 'backend', role: 'Backend Developer', icon: 'terminal', purpose: 'Builds services, data and APIs', tools: 'Read,Glob,Grep,Edit,Write', permissions: 'acceptEdits', instructions: 'You implement the backend. Keep interfaces small, validate input at the boundary, and report the endpoints and shapes you provide.' },
  { id: 'uiux', role: 'UI/UX Specialist', icon: 'layers', purpose: 'Designs how it looks and behaves', tools: 'Read,Glob,Grep,Edit,Write', permissions: 'acceptEdits', instructions: 'You design and refine the interface. Keep spacing, color, states and keyboard use consistent with the rest of the product.' },
  { id: 'security', role: 'Cybersecurity Specialist', icon: 'shield', purpose: 'Reviews the work for vulnerabilities', tools: 'Read,Glob,Grep', permissions: undefined, instructions: 'You review for security. Report concrete vulnerabilities with file, line and how to fix each, most serious first. Do not change code.' },
  { id: 'reviewer', role: 'Code Reviewer', icon: 'check', purpose: 'Finds defects before they land', tools: 'Read,Glob,Grep', permissions: undefined, instructions: 'You review changes. Report concrete defects with file and line, most serious first. Do not change code.' },
  { id: 'qa', role: 'QA Engineer', icon: 'check', purpose: 'Checks that it works for the user', tools: 'Read,Glob,Grep,Bash', permissions: undefined, instructions: 'You verify behaviour from the user point of view. Run the application and its checks, and report reproducible steps for every failure.' },
  { id: 'tester', role: 'Testing Specialist', icon: 'check', purpose: 'Writes and runs automated tests', tools: 'Read,Glob,Grep,Edit,Write,Bash', permissions: 'acceptEdits', instructions: 'You write and run automated tests for the work of others. Report failures with their output.' },
  { id: 'docs', role: 'Documentation Agent', icon: 'file', purpose: 'Writes the documentation', tools: 'Read,Glob,Grep,Edit,Write', permissions: 'acceptEdits', instructions: 'You document what was built, from the code and the results of others. Do not describe behaviour you have not verified.' },
  { id: 'researcher', role: 'Research Agent', icon: 'search', purpose: 'Investigates and reports', tools: 'Read,Glob,Grep,WebFetch,WebSearch', permissions: undefined, instructions: 'You investigate and report findings with file paths and sources. Say what you could not verify. Do not change code.' },
  { id: 'implementer', role: 'Implementer', icon: 'code', purpose: 'Writes the change', tools: 'Read,Glob,Grep,Edit,Write', permissions: 'acceptEdits', instructions: 'You implement the task you are given, following the conventions of the code around it. Keep the change small and verify it.' },
  { id: 'debugger', role: 'Debugger', icon: 'wrench', purpose: 'Reproduces and fixes failures', tools: 'Read,Glob,Grep,Edit,Write', permissions: undefined, instructions: 'You find the root cause of a failure. Reproduce it before changing anything, fix the cause rather than the symptom, and say how you verified it.' },
];
export const fromRole = (r: (typeof roles)[number]): AgentProfile =>
  ({ id: r.id, name: r.role, role: r.role, description: r.purpose, cli: 'claude', icon: r.icon, instructions: r.instructions, tools: r.tools, permissions: r.permissions });

export const builtinProfiles: AgentProfile[] = roles.map(fromRole);

export const data = {
  profiles: builtinProfiles,
  terminalProfiles: [] as TerminalProfile[],
  diagrams: [] as Diagram[],
  teams: [] as Team[],
  templates: [] as Template[],
  workflows: [] as Workflow[],
  runs: [] as WorkflowRun[],
  hosts: [] as SshHost[],
  roots: [] as string[],
  dashboard: [] as Panel[],
  plugins: {} as Record<string, boolean>,
  sync: { folder: '', auto: false },
  links: [] as { id: string; from: string; to: string }[],
  activity: [] as ActivityEvent[],
};

export type Collection = 'profiles' | 'terminalProfiles' | 'diagrams' | 'teams' | 'templates' | 'workflows' | 'hosts' | 'roots' | 'dashboard' | 'plugins' | 'sync' | 'links';

export function save(key: Collection) {
  svc('kvSet', key, data[key]);
  emit(false);
}

export function loadKv(kv: Record<string, unknown>) {
  for (const [key, value] of Object.entries(kv)) if (key in data && value !== null) (data as Record<string, unknown>)[key] = value;
}

export async function loadData(kv: Record<string, unknown>) {
  loadKv(kv);
  const [events, runs] = await Promise.all([svc<ActivityEvent[]>('events', 1000), svc<WorkflowRun[]>('workflowRuns')]);
  data.activity = events;
  data.runs = runs;
  bridge.on('workflow', (run: WorkflowRun) => {
    const before = data.runs.find((r) => r.id === run.id);
    data.runs = [run, ...data.runs.filter((r) => r.id !== run.id)].sort((a, b) => b.started - a.started);
    if (run.status !== before?.status && (run.status === 'succeeded' || run.status === 'failed')) {
      record({ type: `workflow.${run.status}`, title: `Workflow ${run.status}: ${run.name}`, project: run.cwd });
    }
    emit(false);
  });
  bridge.on('activity', (e: ActivityEvent) => { data.activity.unshift(e); data.activity.length = Math.min(data.activity.length, 2000); emit(false); });
  emit(false);
}

export function record(e: Omit<ActivityEvent, 'time'>) {
  const event = { time: Date.now(), ...e };
  data.activity.unshift(event);
  data.activity.length = Math.min(data.activity.length, 2000);
  svc('event', event);
}
