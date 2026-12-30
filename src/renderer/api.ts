// Handles requests from the `termix` CLI.
import * as agentsApi from './agents';
import { bridge } from './bridge';
import { data } from './data';
import * as store from './store';
import { emit, state } from './store';
import { terminals } from './terminals';
import * as team from './team';
import { webviews } from './webviews';
import { svc } from './svc';

type Params = Record<string, any> & { words: string[] };

const keys: Record<string, string> = {
  enter: '\r', tab: '\t', escape: '\x1b', backspace: '\x7f', delete: '\x1b[3~',
  up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D', 'ctrl-c': '\x03',
};

// "termix workspace list" style spellings.
const aliases: Record<string, string> = {
  'workspace list': 'list-workspaces', 'workspace create': 'new-workspace', 'workspace switch': 'select-workspace', 'workspace close': 'close-workspace',
  'terminal list': 'list-surfaces', 'terminal create': 'new-surface', 'terminal split': 'new-split', 'terminal send': 'send', 'terminal read': 'read-screen',
  'browser open': 'open-browser', 'notification list': 'list-notifications', 'notification clear': 'clear-notifications',
};

async function handle(command: string, p: Params): Promise<unknown> {
  let method = command;
  const pair = `${command} ${p.words[0] ?? ''}`;
  if (aliases[pair]) { method = aliases[pair]; p = { ...p, words: p.words.slice(1) }; }
  if (!store.hasFolders()) throw new Error('Create a project folder in Termix first');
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
    case 'map': {
      const owner = w.projectId;
      store.saveSession();
      if (p.words[0] === 'show') return svc('mapGet', owner, false);
      if (p.words[0] === 'import') { await svc('mapImport', owner, p.data ?? ''); return 'map updated'; }
      if (p.words[0] === 'note') {
        const [, part = '', ...rest] = p.words as string[];
        const kinds = ['observation', 'detail', 'dependency', 'limitation', 'decision', 'attention', 'investigation'];
        const kind = kinds.includes(rest[0]) ? rest.shift()! : 'observation';
        const map = await svc<{ nodes: { id: string; label: string }[] }>('mapGet', owner, false);
        const node = map.nodes.find((n) => n.id === part) ?? map.nodes.find((n) => n.label.toLowerCase() === part.toLowerCase());
        if (!node || !rest.length) throw new Error('usage: map note <part> [kind] <text>. Parts are named as in "map show".');
        await svc('mapEdit', owner, { op: 'note', id: node.id, kind, text: rest.join(' '), author: 'claude' });
        return 'noted';
      }
      throw new Error('usage: map show|import|note');
    }
    case 'select-workspace': store.selectWorkspace(w.id); return 'ok';
    case 'close-workspace': await store.closeWorkspace(w.id); return 'ok';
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
    case 'claude-hook': return surfaceId === p.surface ? agentsApi.claudeHook(surfaceId, p.event ?? {}) : null;
    case 'team': return team.command(p.surface, p.words, p.data);
    case 'agent': {
      const [sub, ...rest] = p.words;
      const rows = () => [...agentsApi.agents.values()].map((a) => ({ id: a.id, name: a.name, status: a.status, source: a.source, task: a.task ?? '' }));
      if (sub === 'list') return rows();
      if (sub === 'status') return rows().find((r) => r.id === surfaceId) ?? 'no agent in this terminal';
      if (sub === 'send') { agentsApi.send(p.surface ?? '', p.to, rest.join(' ')); return 'ok'; }
      if (sub === 'launch') {
        const profile = data.profiles.find((x) => x.id === rest[0] || x.name === rest[0]);
        if (!profile) throw new Error(`unknown profile; use one of ${data.profiles.map((x) => x.id).join(', ')}`);
        return agentsApi.launch(profile.id, { task: rest.slice(1).join(' '), workspaceId: w.id })!.id;
      }
      throw new Error('usage: agent list|status|send --to ID TEXT|launch PROFILE [TASK]');
    }
    case 'file': {
      if (p.words[0] !== 'open') throw new Error('usage: file open PATH[:LINE]');
      const m = /^(.*?)(?::(\d+))?$/.exec(p.words.slice(1).join(' '))!;
      const path = await svc<string | undefined>('resolveFile', p.cwd ?? w.surfaces[surfaceId]?.cwd, m[1]);
      if (!path) throw new Error('file not found');
      state.openFile = { path, line: m[2] ? Number(m[2]) : undefined };
      state.view = 'files';
      emit(false);
      return 'ok';
    }
    case 'workflow': {
      if (p.words[0] === 'list') return data.diagrams.map((x) => ({ id: x.id, name: x.name, tasks: x.nodes.filter((n) => n.prompt || n.command).length }));
      if (p.words[0] === 'runs') return data.runs.map((r) => ({ id: r.id, name: r.name, status: r.status }));
      // Starting a workflow runs commands, so it stays a click in the app.
      if (p.words[0] === 'cancel') { await svc('workflowCancel', p.words[1]); return 'ok'; }
      throw new Error('usage: workflow list|runs|cancel RUN');
    }
    default: throw new Error(`unknown command ${method}`);
  }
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
