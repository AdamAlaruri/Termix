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
}

export interface PaneNode { type: 'pane'; id: string; surfaces: string[]; active: string }
export interface SplitNode { type: 'split'; id: string; dir: 'row' | 'col'; ratio: number; a: LayoutNode; b: LayoutNode }
export type LayoutNode = PaneNode | SplitNode;

export interface StatusPill { key: string; value: string; color?: string }

export interface Workspace {
  id: string;
  name?: string;
  color?: string;
  pinned?: boolean;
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
  keybindings: {},
};

export interface Shell { id: string; name: string; path: string; args: string[] }

export interface Session {
  version: 1;
  workspaces: Workspace[];
  activeWorkspace: string;
  sidebarVisible: boolean;
}

export interface SurfaceMeta { agent?: string; busy: boolean; ports: number[] }
export interface GitMeta { branch?: string; dirty?: boolean; pr?: { number: number; state: string; url: string } }

export interface Boot {
  settings: Settings;
  session?: Session;
  scrollback: Record<string, string>;
  shells: Shell[];
  home: string;
  windowsBuild: number;
}

export interface SpawnOptions {
  surfaceId: string;
  workspaceId: string;
  shellId?: string;
  cwd?: string;
  cols: number;
  rows: number;
}
