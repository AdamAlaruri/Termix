// The sidebar's major sections: name, rail icon, and the views inside each.
export const sections: [string, string, [string, string][]][] = [
  ['Workspace', 'terminal', [['workspace', 'Terminals']]],
  ['Workflows', 'type-hierarchy', [['map', 'Map'], ['canvas', 'Runner'], ['profiles', 'Agent profiles']]],
  ['Command Center', 'dashboard', [['dashboard', 'Dashboard'], ['terminals', 'Table'], ['resources', 'Resources'], ['network', 'Network']]],
  ['Agent Inbox', 'inbox', [['inbox', 'Inbox'], ['focus', 'Focus mode']]],
  ['Activity', 'pulse', [['activity', 'Timeline']]],
  ['History', 'history', [['history', 'Search'], ['snapshots', 'Snapshots']]],
  ['Projects', 'files', [['project', 'Project settings'], ['files', 'Files'], ['git', 'Git']]],
  ['Settings', 'settings-gear', [['settings', 'Settings']]],
];

export const sectionOf = (view: string) => sections.find((s) => s[2].some((i) => i[0] === view))?.[0] ?? '';
