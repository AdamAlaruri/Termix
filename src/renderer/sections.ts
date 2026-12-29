// The sidebar's major sections: name, rail icon, and the views inside each.
export const sections: [string, string, [string, string][]][] = [
  ['Workspace', 'terminal', [['workspace', 'Terminals']]],
  ['Workflows', 'type-hierarchy', [['codebase', 'Codebase'], ['builder', 'Agentic Workflows'], ['map', 'Project Workflow'], ['profiles', 'Agent profiles']]],
  ['Command Center', 'dashboard', [['dashboard', 'Dashboard'], ['terminals', 'Table'], ['resources', 'Resources'], ['network', 'Network']]],
  ['Activity', 'pulse', [['activity', 'Timeline']]],
  ['History', 'history', [['history', 'Search'], ['snapshots', 'Snapshots']]],
  ['Files', 'files', [['files', 'Files'], ['git', 'Git']]],
  ['Settings', 'settings-gear', [['settings', 'Settings']]],
];

export const sectionOf = (view: string) => sections.find((s) => s[2].some((i) => i[0] === view))?.[0] ?? '';
