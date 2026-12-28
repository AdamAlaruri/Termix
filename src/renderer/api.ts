// Handles requests from the `termix` CLI.
import { bridge } from './bridge';
import * as store from './store';
import { emit, state } from './store';
import { terminals } from './terminals';
import { webviews } from './webviews';

type Params = Record<string, any> & { words: string[] };

const keys: Record<string, string> = {
  enter: '\r', tab: '\t', escape: '\x1b', backspace: '\x7f', delete: '\x1b[3~',
  up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', 'ctrl-c': '\x03',
};

async function handle(method: string, p: Params): Promise<unknown> {
  const surfaceId: string = state.workspaces.some((w) => w.surfaces[p.surface]) ? p.surface : store.focusedSurface().id;
  const w = store.workspace(p.workspace) ?? store.ownerOf(surfaceId)!;
  const text = p.words.join(' ');
  const type = (id: string, command: string) => setTimeout(() => bridge.send('pty:write', id, `${command}\r`), 1000);

  switch (method) {
    case 'list-workspaces':
      return state.workspaces.map((x) => ({ id: x.id, title: store.workspaceTitle(x), cwd: x.cwd, active: x.id === state.activeWorkspace ? '*' : '' }));
    case 'current-workspace':
      return { id: state.activeWorkspace, title: store.workspaceTitle(store.active()) };
    case 'new-workspace': {
      const made = store.createWorkspace({ name: p.name, cwd: p.cwd, shellId: p.shell });
      if (p.command) type(store.focusedSurface(made).id, p.command);
      return made.id;
    }
    case 'select-workspace': store.selectWorkspace(w.id); return 'ok';
    case 'close-workspace': store.closeWorkspace(w.id); return 'ok';
    case 'rename-workspace': w.name = text || undefined; emit(); return 'ok';
    case 'new-split':
    case 'new-surface': {
      const paneId = store.paneOf(w, surfaceId)?.id;
      let made;
      if (method === 'new-split') {
        const dir = p.words[0];
        if (!['left', 'right', 'up', 'down'].includes(dir)) throw new Error('direction must be left, right, up or down');
        made = store.splitPane(dir as 'left', 'terminal', { workspaceId: w.id, paneId });
      } else made = store.addSurface('terminal', { workspaceId: w.id, paneId, shellId: p.shell });
      if (p.command) type(made.id, p.command);
      return made.id;
    }
    case 'list-surfaces':
      return Object.values(w.surfaces).map((s) => ({ id: s.id, kind: s.kind, title: store.surfaceTitle(s), cwd: s.cwd ?? s.url ?? '' }));
    case 'focus-surface': store.selectSurface(surfaceId); return 'ok';
    case 'close-surface': store.closeSurface(surfaceId); return 'ok';
    case 'send': bridge.send('pty:write', surfaceId, text.replace(/\\n/g, '\r').replace(/\\t/g, '\t')); return 'ok';
    case 'send-key': {
      const seq = keys[p.words[0]];
      if (!seq) throw new Error(`unknown key; use ${Object.keys(keys).join(', ')}`);
      bridge.send('pty:write', surfaceId, seq);
      return 'ok';
    }
    case 'read-screen': {
      const term = terminals.get(surfaceId)?.term;
      if (!term) throw new Error('not a terminal');
      const b = term.buffer.active;
      return Array.from({ length: term.rows }, (_, i) => b.getLine(b.baseY + i)?.translateToString(true) ?? '').join('\n').trimEnd();
    }
    case 'notify':
      store.notify(surfaceId, p.body ?? p.subtitle ?? text, p.title);
      return 'ok';
    case 'list-notifications':
      return state.notifications.map((n) => ({ id: n.id, title: n.title, body: n.body, read: n.read ? '' : 'unread' }));
    case 'clear-notifications': state.notifications = []; emit(); return 'ok';
    case 'set-status': {
      const [key, ...value] = p.words;
      if (!key || !value.length) throw new Error('usage: set-status KEY VALUE');
      w.status = [...w.status.filter((s) => s.key !== key), { key, value: value.join(' '), color: p.color }];
      emit();
      return 'ok';
    }
    case 'clear-status': w.status = w.status.filter((s) => s.key !== p.words[0]); emit(); return 'ok';
    case 'set-progress': {
      const value = Number(p.words[0]);
      if (!(value >= 0 && value <= 1)) throw new Error('progress is a number from 0 to 1');
      w.progress = { value, label: p.label };
      emit();
      return 'ok';
    }
    case 'clear-progress': w.progress = undefined; emit(); return 'ok';
    case 'log': w.log = { level: p.level ?? 'info', text }; emit(); return 'ok';
    case 'open-browser': {
      if (!/^https?:\/\//i.test(text)) throw new Error('URL must start with http:// or https://');
      return store.splitPane('right', 'browser', { workspaceId: w.id, paneId: store.paneOf(w, surfaceId)?.id, url: text }).id;
    }
    case 'browser': {
      if (p.words[0] !== 'eval') throw new Error('only "browser eval" is supported');
      const id = webviews.has(p.surface) ? p.surface : Object.keys(w.surfaces).find((s) => webviews.has(s));
      if (!id) throw new Error('no browser in this workspace');
      return webviews.get(id)!.executeJavaScript(p.words.slice(1).join(' '));
    }
    case 'claude-hook': return claudeHook(surfaceId, p.surface, p.event ?? {});
    default: throw new Error(`unknown command ${method}`);
  }
}

function claudeHook(surfaceId: string, from: string, event: Record<string, any>) {
  if (surfaceId !== from) return null; // that terminal is gone
  const session = String(event.session_id ?? '');
  const resume = /^[\w-]+$/.test(session) ? `claude --resume ${session}` : undefined;
  switch (event.hook_event_name) {
    case 'SessionStart': state.agentState[surfaceId] = 'Idle'; store.patchSurface(surfaceId, { resume }); break;
    case 'UserPromptSubmit': state.agentState[surfaceId] = 'Running'; store.patchSurface(surfaceId, { resume }); break;
    case 'Notification':
      state.agentState[surfaceId] = 'Needs input';
      store.notify(surfaceId, String(event.message ?? 'Claude Code needs your attention'));
      break;
    case 'Stop':
      state.agentState[surfaceId] = 'Idle';
      store.notify(surfaceId, String(event.last_assistant_message ?? 'Claude Code finished its turn').slice(0, 300));
      break;
    case 'SessionEnd': delete state.agentState[surfaceId]; store.patchSurface(surfaceId, { resume: undefined }); break;
  }
  emit();
  return null;
}

export function registerApi() {
  bridge.on('api', async (id: string, method: string, params: Params) => {
    try {
      bridge.send('api:reply', id, { result: (await handle(method, { ...params, words: params.words ?? [] })) ?? null });
    } catch (e) {
      bridge.send('api:reply', id, { error: (e as Error).message });
    }
  });
}
