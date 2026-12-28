// Persistent collections (stored in the local database), the inbox and the activity log.
import type { ActivityEvent, AgentProfile, Diagram, InboxItem, NoteCategory, SshHost, TerminalProfile, Workflow, WorkflowRun } from '../shared/types';
import { bridge } from './bridge';
import { uid } from './layout';
import { emit, state } from './store';
import { svc } from './svc';

export interface Template { id: string; name: string; nodes: Diagram['nodes']; edges: Diagram['edges'] }
export interface Panel { id: string; kind: string; span: number }

const profile = (name: string, description: string, instructions: string): AgentProfile =>
  ({ id: name.toLowerCase().replace(/\W+/g, '-'), name, description, cli: 'claude', instructions });

const builtinProfiles: AgentProfile[] = [
  profile('Frontend Developer', 'UI components and styling', 'You are a frontend developer. Work on UI components, accessibility and styling.'),
  profile('Backend Developer', 'Services, APIs and data', 'You are a backend developer. Work on APIs, services and data handling.'),
  profile('Researcher', 'Investigates and reports', 'You are a researcher. Investigate and report findings with sources. Do not change code.'),
  profile('Code Reviewer', 'Reviews changes', 'You are a code reviewer. Report concrete defects with file and line. Do not change code.'),
  profile('Security Auditor', 'Looks for vulnerabilities', 'You are a security auditor. Report vulnerabilities and how to fix them. Do not change code.'),
  profile('Testing Engineer', 'Writes and runs tests', 'You are a testing engineer. Write and run tests and report failures honestly.'),
  profile('Documentation Writer', 'Writes documentation', 'You are a documentation writer. Keep documentation accurate and concise.'),
  profile('Database Engineer', 'Schemas and queries', 'You are a database engineer. Work on schemas, migrations and query performance.'),
];

export const data = {
  profiles: builtinProfiles,
  terminalProfiles: [] as TerminalProfile[],
  diagrams: [] as Diagram[],
  templates: [] as Template[],
  workflows: [] as Workflow[],
  runs: [] as WorkflowRun[],
  hosts: [] as SshHost[],
  roots: [] as string[],
  dashboard: [] as Panel[],
  focusOrder: ['approval', 'question', 'error', 'blocked', 'completed', 'working'] as string[],
  plugins: {} as Record<string, boolean>,
  sync: { folder: '', auto: false },
  links: [] as { id: string; from: string; to: string }[],
  inbox: [] as InboxItem[],
  activity: [] as ActivityEvent[],
};

export type Collection = 'profiles' | 'terminalProfiles' | 'diagrams' | 'templates' | 'workflows' | 'hosts' | 'roots' | 'dashboard' | 'focusOrder' | 'plugins' | 'sync' | 'links';

export function save(key: Collection) {
  svc('kvSet', key, data[key]);
  emit(false);
}

export function loadKv(kv: Record<string, unknown>) {
  for (const [key, value] of Object.entries(kv)) if (key in data && value !== null) (data as Record<string, unknown>)[key] = value;
}

export async function loadData(kv: Record<string, unknown>) {
  loadKv(kv);
  const [inbox, events, runs] = await Promise.all([svc<InboxItem[]>('inbox'), svc<ActivityEvent[]>('events', 1000), svc<WorkflowRun[]>('workflowRuns')]);
  // A permission request from an earlier run can no longer be answered.
  for (const item of inbox) if (item.requestId && !item.answer) item.answer = 'expired';
  data.inbox = inbox;
  data.activity = events;
  data.runs = runs;
  bridge.on('workflow', (run: WorkflowRun) => {
    const before = data.runs.find((r) => r.id === run.id);
    data.runs = [run, ...data.runs.filter((r) => r.id !== run.id)].sort((a, b) => b.started - a.started);
    if (run.status !== before?.status && (run.status === 'succeeded' || run.status === 'failed')) {
      addInbox({ category: run.status === 'failed' ? 'error' : 'completed', title: `Workflow ${run.status}`, body: run.name, project: run.cwd });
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

export function addInbox(item: Partial<InboxItem> & { category: NoteCategory; title: string; body: string }): InboxItem {
  const w = item.workspaceId ? state.workspaces.find((x) => x.id === item.workspaceId) : undefined;
  const full: InboxItem = { id: uid(), time: Date.now(), read: false, dismissed: false, project: w?.cwd, ...item };
  data.inbox.unshift(full);
  data.inbox.length = Math.min(data.inbox.length, 1000);
  svc('inboxPut', full);
  emit(false);
  return full;
}

export function updateInbox(item: InboxItem, patch: Partial<InboxItem>) {
  Object.assign(item, patch);
  svc('inboxPut', item);
  emit(false);
}
