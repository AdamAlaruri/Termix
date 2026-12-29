export type SurfaceKind = 'terminal' | 'browser';

export interface Surface {
  id: string;
  kind: SurfaceKind;
  title: string;
  customTitle?: string;
  cwd?: string;
  shellId?: string;
  url?: string;
  /** Command that resumes an agent session after restart. */
  resume?: string;
  exitCode?: number;
  /** Terminal profile this tab was opened from. */
  profileId?: string;
  agentProfileId?: string;
  startCommand?: string;
}

export interface PaneNode { type: 'pane'; id: string; surfaces: string[]; active: string }
export interface SplitNode { type: 'split'; id: string; dir: 'row' | 'col'; ratio: number; a: LayoutNode; b: LayoutNode }
export type LayoutNode = PaneNode | SplitNode;

export interface StatusPill { key: string; value: string; color?: string }

/** A project groups sessions that work on one folder. */
export interface Project {
  id: string;
  name: string;
  icon: string;
  /** `#rrggbb`, or empty for the app accent. */
  color: string;
  dir: string;
  starred: boolean;
  archived: boolean;
  expanded: boolean;
  autoDocs: boolean;
}

/** What the Rust side keeps: every project and session. */
export interface WorkspaceState {
  projects: Project[];
  sessions: Workspace[];
  activeSession: string;
  sidebarVisible: boolean;
}

export interface ClosedTab { surface: Surface; text?: string }

/** A session: one working environment within a project. */
export interface Workspace {
  id: string;
  projectId: string;
  archived?: boolean;
  view?: string;
  closed?: ClosedTab[];
  name?: string;
  color?: string;
  pinned?: boolean;
  starred?: boolean;
  cwd: string;
  shellId?: string;
  root: LayoutNode;
  focusedPane: string;
  zoomedPane?: string;
  surfaces: Record<string, Surface>;
  status: StatusPill[];
  progress?: { value: number; label?: string };
  log?: { level: string; text: string };
}

export interface Notification {
  id: string;
  workspaceId: string;
  surfaceId: string;
  title: string;
  body: string;
  time: number;
  read: boolean;
}

export interface Settings {
  theme: 'dark' | 'light' | 'system';
  fontFamily: string;
  fontSize: number;
  defaultShell: string;
  scrollback: number;
  desktopNotifications: boolean;
  resumeAgents: boolean;
  reorderOnNotification: boolean;
  sidebarWidth: number;
  accentColor: string;
  persistentSessions: boolean;
  historyEnabled: boolean;
  historyDays: number;
  searchUrl: string;
  autoSnapshotMinutes: number;
  workflowConcurrency: number;
  externalEditor: string;
  /** command id -> "Ctrl+Shift+D"; empty string unbinds. */
  keybindings: Record<string, string>;
}

export const defaultSettings: Settings = {
  theme: 'dark',
  fontFamily: "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
  fontSize: 13,
  defaultShell: '',
  scrollback: 10000,
  desktopNotifications: true,
  resumeAgents: true,
  reorderOnNotification: false,
  sidebarWidth: 220,
  accentColor: '#3478f6',
  persistentSessions: true,
  historyEnabled: true,
  historyDays: 30,
  searchUrl: 'https://duckduckgo.com/?q=%s',
  autoSnapshotMinutes: 15,
  workflowConcurrency: 3,
  externalEditor: 'code',
  keybindings: {},
};

export interface Shell { id: string; name: string; path: string; args: string[] }

export interface ProcInfo { pid: number; ppid: number; name: string; cmd: string; cpu: number; mem: number }
/** Whole-machine figures. null where Windows reports nothing. Sizes in bytes, rates in bytes per second. */
export interface SystemStats {
  cpu: number | null; memTotal: number; memUsed: number; drives: { name: string; total: number; free: number }[];
  diskRead: number | null; diskWrite: number | null; netDown: number | null; netUp: number | null;
  gpu: number | null; vramUsed: number | null; vramTotal: number | null;
}

export interface SurfaceMeta { agent?: string; busy: boolean; ports: number[]; cpu: number; mem: number; procs: ProcInfo[] }
export interface GitMeta { branch?: string; dirty?: boolean; pr?: { number: number; state: string; url: string } }

export interface Boot {
  settings: Settings;
  workspace: WorkspaceState;
  /** Set when saved data had to be recovered. */
  notice?: string | null;
  scrollback: Record<string, string>;
  shells: Shell[];
  home: string;
  windowsBuild: number;
  /** Surfaces whose process survived from an earlier run of the window. */
  alive: string[];
  kv: Record<string, unknown>;
  version: string;
}

export interface SpawnOptions {
  surfaceId: string;
  workspaceId: string;
  shellId?: string;
  cwd?: string;
  cols: number;
  rows: number;
  profileId?: string;
  agentProfileId?: string;
}

export interface TerminalProfile {
  id: string;
  name: string;
  /** Built-in shell id, or empty when `path` is set. */
  shellId?: string;
  path?: string;
  args?: string;
  cwd?: string;
  env?: Record<string, string>;
  startCommand?: string;
}

export type AgentCli = 'claude' | 'codex' | 'gemini' | 'aider' | 'opencode' | 'custom';

export interface AgentProfile {
  id: string;
  name: string;
  description: string;
  cli: AgentCli;
  command?: string;
  cwd?: string;
  env?: Record<string, string>;
  /** Names of env values held encrypted by the main process. */
  secrets?: string[];
  model?: string;
  instructions?: string;
  tools?: string;
  permissions?: string;
  template?: string;
  icon?: string;
  color?: string;
  role?: string;
}

export type AgentStatus = 'Working' | 'Waiting' | 'Needs Attention' | 'Blocked' | 'Idle' | 'Completed' | 'Failed' | 'Paused' | 'Unknown';
export type Source = 'reported' | 'measured' | 'inferred';

export interface Agent {
  id: string;
  surfaceId: string;
  parentId?: string;
  name: string;
  status: AgentStatus;
  source: Source;
  task?: string;
  /** What it is doing right now, from the last thing it reported. */
  activity?: string;
  error?: string;
  started: number;
  lastActivity: number;
  sessionId?: string;
  tokens?: { input: number; output: number; cacheRead: number };
}

export type NoteCategory = 'attention' | 'approval' | 'question' | 'error' | 'completed' | 'info';

export interface ActivityEvent {
  id?: number;
  time: number;
  type: string;
  title: string;
  detail?: string;
  workspaceId?: string;
  surfaceId?: string;
  agent?: string;
  project?: string;
}

export interface WorkflowTask {
  id: string;
  title: string;
  kind: 'agent' | 'shell';
  profileId?: string;
  /** Prompt for an agent task, command line for a shell task. */
  input: string;
  cwd?: string;
  deps: string[];
  retries: number;
  /** Success also requires the output to contain this text. */
  expect?: string;
  timeoutMin?: number;
  when?: { task: string; contains: string; not?: boolean };
}

export interface Workflow { id: string; name: string; /** Whose memory its agents read and add to. */ projectId?: string; tasks: WorkflowTask[] }

/** The orchestrator of one workflow: what it was asked, what it did, and the plan awaiting approval. */
export interface Orchestration {
  objective: string;
  log: { time: number; text: string }[];
  proposal?: import('../renderer/orchestrate').Plan;
}

export type TaskStatus = 'pending' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'skipped';
export interface TaskRun { id: string; status: TaskStatus; attempts: number; started?: number; ended?: number; exitCode?: number; output: string }
export interface WorkflowRun {
  id: string;
  workflowId: string;
  name: string;
  started: number;
  ended?: number;
  status: 'running' | 'paused' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  workflow: Workflow;
  cwd: string;
  tasks: Record<string, TaskRun>;
}

export type NodeKind = 'project' | 'orchestrator' | 'manager' | 'worker' | 'terminal' | 'researcher' | 'testing' | 'git' | 'workflow' | 'custom' | 'group' | 'condition' | 'parallel' | 'input' | 'output';

export interface CanvasNode {
  /** The session this task is assigned to, its phase, and whether it receives earlier results. */
  session?: string;
  group?: string;
  context?: boolean;
  /** The task message that handed this to a terminal; answering it finishes the task. */
  message?: string;
  /** Run only if an earlier task's output does (or does not) contain a text. */
  when?: { task: string; contains: string; not?: boolean };
  retries?: number;
  expect?: string;
  timeoutMin?: number;
  id: string;
  kind: NodeKind;
  name: string;
  x: number;
  y: number;
  w?: number;
  h?: number;
  description?: string;
  priority?: 'low' | 'normal' | 'high';
  status?: string;
  project?: string;
  surfaceId?: string;
  profileId?: string;
  prompt?: string;
  command?: string;
  color?: string;
  meta?: string;
  parentId?: string;
  collapsed?: boolean;
}

/** `parent` is organisational only. `depends` runs `to` after `from` succeeds. */
export interface CanvasEdge { id: string; from: string; to: string; kind: 'parent' | 'depends' | 'talks' }
export interface Diagram {
  /** Set for project workflows; sessionId narrows one to a session. */
  projectId?: string;
  /** A drawing in Agentic Workflows: what the user wants, not something that runs. */
  design?: boolean;
  sessionId?: string;
  orchestrator?: Orchestration;
  /** A run in real terminals: the session holding them, and what each finished task reported. */
  team?: { session: string; on: boolean; results: Record<string, string> }; id: string; name: string; nodes: CanvasNode[]; edges: CanvasEdge[]; pan: { x: number; y: number }; zoom: number }

export interface SshHost { id: string; name: string; host: string; user?: string; port?: number; identity?: string; remoteDir?: string }

export interface PluginInfo { name: string; version: string; description?: string; permissions: string[]; dir: string; code: string; error?: string }
