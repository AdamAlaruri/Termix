import { state } from './store';

export const defaultKeys: Record<string, string> = {
  'workspace.new': 'Ctrl+Shift+N',
  'workspace.close': 'Ctrl+Alt+W',
  'workspace.rename': 'Ctrl+Shift+R',
  'workspace.next': 'Ctrl+Shift+PageDown',
  'workspace.prev': 'Ctrl+Shift+PageUp',
  'surface.new': 'Ctrl+Shift+T',
  'surface.close': 'Ctrl+Shift+W',
  'surface.rename': 'Ctrl+Alt+R',
  'surface.next': 'Ctrl+Tab',
  'surface.prev': 'Ctrl+Shift+Tab',
  'split.right': 'Ctrl+Shift+D',
  'split.down': 'Ctrl+Alt+D',
  'pane.left': 'Ctrl+Alt+Left',
  'pane.right': 'Ctrl+Alt+Right',
  'pane.up': 'Ctrl+Alt+Up',
  'pane.down': 'Ctrl+Alt+Down',
  'pane.growLeft': 'Alt+Shift+Left',
  'pane.growRight': 'Alt+Shift+Right',
  'pane.growUp': 'Alt+Shift+Up',
  'pane.growDown': 'Alt+Shift+Down',
  'pane.zoom': 'Ctrl+Shift+Enter',
  'pane.flash': 'Ctrl+Shift+H',
  'browser.open': 'Ctrl+Shift+L',
  'sidebar.toggle': 'Ctrl+Shift+B',
  'palette.commands': 'Ctrl+Shift+P',
  'palette.workspaces': 'Ctrl+Shift+O',
  'notifications.show': 'Ctrl+Shift+I',
  'notifications.jump': 'Ctrl+Shift+U',
  'find.open': 'Ctrl+Shift+F',
  'terminal.clear': 'Ctrl+Shift+K',
  'font.bigger': 'Ctrl+=',
  'font.smaller': 'Ctrl+-',
  'font.reset': 'Ctrl+0',
  'settings.open': 'Ctrl+,',
};
for (let i = 1; i <= 9; i++) {
  defaultKeys[`workspace.${i}`] = `Ctrl+${i}`;
  defaultKeys[`surface.${i}`] = `Alt+${i}`;
}

export function chord(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey'>): string {
  let key = e.key;
  const code = /^(?:Key([A-Z])|Digit(\d))$/.exec(e.code);
  if (code) key = code[1] ?? code[2];
  else if (e.code === 'Equal') key = '=';
  else if (e.code === 'Minus') key = '-';
  else if (e.code === 'Comma') key = ',';
  else key = key.replace(/^Arrow/, '');
  return `${e.ctrlKey ? 'Ctrl+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${key}`;
}

export const keysFor = (command: string) => state.settings.keybindings[command] ?? defaultKeys[command] ?? '';

export function commandFor(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey'>): string | undefined {
  const pressed = chord(e);
  return Object.keys(defaultKeys).find((id) => keysFor(id) === pressed);
}

export const isShortcut = (e: KeyboardEvent) => commandFor(e) !== undefined;
