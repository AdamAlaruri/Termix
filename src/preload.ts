import { contextBridge, ipcRenderer } from 'electron';

const incoming = ['pty:data', 'pty:exit', 'meta', 'window:focus', 'api', 'flush', 'browser:open', 'browser:key', 'notification:open', 'workflow', 'activity', 'window:maximized'];
const oneWay = ['pty:write', 'pty:resize', 'pty:kill', 'session:save', 'scrollback:save', 'settings:save', 'clipboard:write', 'open:external', 'open:folder', 'notify', 'api:reply', 'flushed', 'window:minimize', 'window:toggle-maximize', 'window:close'];
const invokes = ['boot', 'pty:spawn', 'git', 'clipboard:read', 'settings:open', 'dialog:folder', 'project:commands', 'svc', 'window:is-maximized'];

function check(list: string[], channel: string) {
  if (!list.includes(channel)) throw new Error(`blocked channel ${channel}`);
}

contextBridge.exposeInMainWorld('bridge', {
  send: (channel: string, ...args: unknown[]) => { check(oneWay, channel); ipcRenderer.send(channel, ...args); },
  invoke: (channel: string, ...args: unknown[]) => { check(invokes, channel); return ipcRenderer.invoke(channel, ...args); },
  on: (channel: string, fn: (...args: unknown[]) => void) => {
    check(incoming, channel);
    ipcRenderer.on(channel, (_e, ...args) => fn(...args));
  },
});
