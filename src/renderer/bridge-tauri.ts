// Loaded before the app under Tauri: provides the same `window.bridge` the Electron preload did,
// and stands in for Electron's <webview> with a native child webview laid over a placeholder.
const tauri = (window as any).__TAURI__;

(window as any).bridge = {
  send: (channel: string, ...args: unknown[]) => void tauri.core.invoke('send', { channel, args }),
  invoke: (channel: string, ...args: unknown[]) => tauri.core.invoke('call', { channel, args }),
  on: (channel: string, fn: (...args: unknown[]) => void) => void tauri.event.listen(channel, (e: { payload: unknown[] }) => fn(...e.payload)),
};

const browser = (label: string, action: string, arg: unknown = null) => tauri.core.invoke('browser', { label, action, arg });
const panes = new Map<string, (type: string, data: string) => void>();
tauri.event.listen('browser:event', (e: { payload: [string, string, string] }) => panes.get(e.payload[0])?.(e.payload[1], e.payload[2]));
void browser('', 'closeAll'); // left over from before a reload of the UI

/** A native webview draws above the page, so it is hidden whenever anything overlaps its place. */
function visibleRect(el: HTMLElement) {
  const r = el.getBoundingClientRect();
  if (!el.isConnected || r.width < 24 || r.height < 24) return undefined;
  const steps = [0, 0.25, 0.5, 0.75, 1];
  const clear = steps.every((fx) => steps.every((fy) => document.elementFromPoint(r.left + 8 + (r.width - 16) * fx, r.top + 8 + (r.height - 16) * fy) === el));
  return clear ? { x: r.left, y: r.top, width: r.width, height: r.height } : undefined;
}

let serial = 0;
function pane(el: any) {
  const label = `browser-${Date.now()}-${++serial}`;
  const stack: string[] = [];
  let at = -1;
  let wanted = 'about:blank';
  let created = false;
  let shown = '';
  let queue: Promise<unknown> = Promise.resolve();
  const run = (action: string, arg?: unknown) => (queue = queue.then(() => browser(label, action, arg)).catch((e) => console.warn(e)));
  const fire = (type: string, detail: object = {}) => el.dispatchEvent(Object.assign(new Event(type), detail));
  panes.set(label, (type, data) => {
    if (type === 'title') return fire('page-title-updated', { title: data });
    if (type === 'stop') { fire('dom-ready'); return fire('did-stop-loading'); }
    fire('did-start-loading');
    if (data === stack[at]) return;
    if (data === stack[at - 1]) at--;
    else if (data === stack[at + 1]) at++;
    else { stack.splice(at + 1, stack.length, data); at = stack.length - 1; }
    wanted = data;
    fire('did-navigate', { url: data });
  });
  el.style.cssText = 'display:block;flex:1;width:100%;height:100%';
  const timer = setInterval(() => {
    const rect = visibleRect(el);
    const next = rect ? JSON.stringify(rect) : '';
    if (next === shown) return;
    shown = next;
    if (!rect) run('hide');
    else if (created) run('show', rect);
    else { created = true; run('open', { ...rect, url: wanted }); }
  }, 80);
  const go = (url: string) => { wanted = url; if (created) run('navigate', url); };
  const set = el.setAttribute.bind(el);
  el.setAttribute = (name: string, value: string) => { set(name, value); if (name === 'src') go(value); };
  const remove = el.remove.bind(el);
  Object.assign(el, {
    remove: () => { clearInterval(timer); panes.delete(label); if (created) run('close'); remove(); },
    focus: () => void run('focus'),
    loadURL: async (url: string) => go(url),
    getURL: () => stack[at] ?? wanted,
    canGoBack: () => at > 0,
    canGoForward: () => at < stack.length - 1,
    goBack: () => void run('back'),
    goForward: () => void run('forward'),
    reload: () => void run('reload'),
    stop: () => { void run('stop'); fire('did-stop-loading'); },
    openDevTools: () => void run('devtools'),
    executeJavaScript: (code: string) => (created ? queue.then(() => browser(label, 'eval', code)) : Promise.reject(new Error('open the browser pane first'))),
  });
  return el;
}

const create: any = Document.prototype.createElement;
(Document.prototype as any).createElement = function (this: Document, tag: string, options?: ElementCreationOptions) {
  const el = create.call(this, tag, options);
  return String(tag).toLowerCase() === 'webview' ? pane(el) : el;
};
