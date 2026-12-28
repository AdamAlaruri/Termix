// Plugins run in Web Workers: no DOM, no app bridge, no network (content security policy).
// Everything they do is a message checked against the permissions in their manifest.
import type { PluginInfo } from '../shared/types';
import { bridge } from './bridge';
import { addInbox, data } from './data';
import * as store from './store';
import { emit, state } from './store';
import { svc } from './svc';
import { terminals } from './terminals';

interface Running { info: PluginInfo; worker: Worker; commands: { id: string; title: string }[]; panels: Record<string, string> }
export const running = new Map<string, Running>();
export let installed: PluginInfo[] = [];

const api = `
const __handlers = {};
let __seq = 0; const __waiting = {};
const __call = (method, ...args) => new Promise((resolve, reject) => { const id = ++__seq; __waiting[id] = { resolve, reject }; postMessage({ id, method, args }); });
const termix = {
  commands: { register: (id, title, fn) => { __handlers[id] = fn; return __call('commands.register', id, title); } },
  panels: { set: (title, text) => __call('panels.set', title, String(text)) },
  notify: (title, body) => __call('notify', title, body),
  terminals: { list: () => __call('terminals.list'), read: (id) => __call('terminals.read', id), write: (id, text) => __call('terminals.write', id, text) },
};
onmessage = (e) => {
  if (e.data.command) return __handlers[e.data.command]?.();
  const w = __waiting[e.data.id]; delete __waiting[e.data.id];
  e.data.error ? w?.reject(new Error(e.data.error)) : w?.resolve(e.data.result);
};
`;

const needs: Record<string, string> = {
  'commands.register': 'commands', 'panels.set': 'panels', notify: 'notifications',
  'terminals.list': 'terminals.read', 'terminals.read': 'terminals.read', 'terminals.write': 'terminals.write',
};

function handle(p: Running, method: string, args: any[]): unknown {
  if (!p.info.permissions.includes(needs[method])) throw new Error(`plugin lacks the "${needs[method]}" permission`);
  switch (method) {
    case 'commands.register': p.commands.push({ id: String(args[0]), title: String(args[1]) }); return emit(false);
    case 'panels.set': p.panels[String(args[0])] = String(args[1]).slice(0, 5000); return emit(false);
    case 'notify': addInbox({ category: 'info', title: `${p.info.name}: ${args[0]}`, body: String(args[1] ?? '') }); return;
    case 'terminals.list': return state.workspaces.flatMap((w) => Object.values(w.surfaces).filter((s) => s.kind === 'terminal').map((s) => ({ id: s.id, title: store.surfaceTitle(s), cwd: s.cwd })));
    case 'terminals.read': {
      const term = terminals.get(args[0])?.term;
      if (!term) throw new Error('not a terminal');
      const b = term.buffer.active;
      return Array.from({ length: term.rows }, (_, i) => b.getLine(b.baseY + i)?.translateToString(true) ?? '').join('\n').trimEnd();
    }
    case 'terminals.write': bridge.send('pty:write', String(args[0]), String(args[1])); return;
  }
}

function start(info: PluginInfo) {
  const worker = new Worker(URL.createObjectURL(new Blob([api, info.code], { type: 'text/javascript' })));
  const p: Running = { info, worker, commands: [], panels: {} };
  running.set(info.name, p);
  worker.onmessage = async (e) => {
    const { id, method, args } = e.data;
    try { worker.postMessage({ id, result: await handle(p, method, args) }); } catch (err) { worker.postMessage({ id, error: (err as Error).message }); }
  };
  worker.onerror = (e) => addInbox({ category: 'error', title: `Plugin ${info.name} failed`, body: e.message });
}

export async function reload() {
  for (const p of running.values()) p.worker.terminate();
  running.clear();
  installed = await svc<PluginInfo[]>('plugins');
  for (const info of installed) if (data.plugins[info.name] && !info.error) start(info);
  emit(false);
}

export const pluginCommands = () => [...running.values()].flatMap((p) => p.commands.map((c) => ({ title: `${p.info.name}: ${c.title}`, run: () => p.worker.postMessage({ command: c.id }) })));
