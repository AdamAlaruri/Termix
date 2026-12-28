import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, Notification, shell } from 'electron';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Boot, Session, Settings, SpawnOptions } from '../shared/types';
import { Db } from './db';
import { HistoryIndexer } from './history';
import { MetaWatcher } from './meta';
import { launchSpec, PtyManager } from './pty';
import { handlers, profileEnv, publicKv, spawnProfile } from './services';
import { WorkflowEngine } from './workflow';
import { detectShells } from './shells';
import { Store, writeAtomic } from './store';

if (process.env.TERMIX_USER_DATA) app.setPath('userData', process.env.TERMIX_USER_DATA);
app.setAppUserModelId('dev.termix.app');

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start);

async function start() {
  const dir = app.getPath('userData');
  const store = new Store(dir);
  const shells = detectShells();
  // Stable across restarts: processes kept alive by the session host still hold it.
  const tokenFile = path.join(dir, 'token');
  if (!fs.existsSync(tokenFile)) writeAtomic(tokenFile, randomBytes(24).toString('hex'));
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  const pipeName = `\\\\.\\pipe\\termix-${createHash('sha1').update(dir).digest('hex').slice(0, 12)}`;
  writeAtomic(path.join(dir, 'cli.json'), JSON.stringify({ pipe: pipeName, token }));

  const cliJs = path.join(__dirname, 'cli.js').replace('app.asar', 'app.asar.unpacked');
  const binDir = writeShims(path.join(dir, 'bin'), cliJs, path.join(dir, 'cli.json'));

  let win: BrowserWindow;
  const send = (channel: string, ...args: unknown[]) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
  };

  const db = new Db(dir);
  const history = new HistoryIndexer(db);
  history.enabled = store.settings().historyEnabled;
  db.prune(store.settings().historyDays);
  const pty = new PtyManager(
    (id, data) => { history.output(id, data); send('pty:data', id, data); },
    (id, code) => send('pty:exit', id, code),
  );
  const unpacked = (f: string) => path.join(__dirname, f).replace('app.asar', 'app.asar.unpacked');
  const alive = await pty.connect(unpacked('ptyhost.js'), `${pipeName}-host`, tokenFile).catch((e) => { console.error('session host:', e); return [] as string[]; });
  const meta = new MetaWatcher(() => pty.pids(), (m) => send('meta', m));
  const workflows = new WorkflowEngine(
    db,
    (profile) => ({ ...process.env, ...profileEnv(db, profile) }),
    (run) => send('workflow', run),
    (e) => { db.addEvent(e); send('activity', e); },
    () => store.settings().workflowConcurrency,
  );

  const settings = store.settings();
  nativeTheme.themeSource = settings.theme;
  const chrome = () => (nativeTheme.shouldUseDarkColors
    ? { color: '#222120' }
    : { color: '#fbfbfb' });

  Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 400,
    show: false,
    backgroundColor: chrome().color,
    icon: path.join(__dirname, 'icon.png'),
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
      backgroundThrottling: false,
    },
  });
  restoreBounds(win, path.join(dir, 'window.json'));

  // The renderer draws the window controls.
  ipcMain.on('window:minimize', () => win.minimize());
  ipcMain.on('window:toggle-maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
  ipcMain.on('window:close', () => win.close());
  ipcMain.handle('window:is-maximized', () => win.isMaximized());
  win.on('maximize', () => send('window:maximized', true));
  win.on('unmaximize', () => send('window:maximized', false));

  // The app UI never navigates; browser panes are locked down.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-attach-webview', (_e, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    if (!/^(https?:|about:blank)/i.test(params.src ?? '')) params.src = 'about:blank';
  });
  win.webContents.on('did-attach-webview', (_e, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) send('browser:open', url);
      return { action: 'deny' };
    });
    // Keys pressed inside a web page do not reach the app, so forward the modified ones.
    contents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !(input.control || input.alt)) return;
      const editing = input.control && !input.shift && !input.alt && /^[acvxzyrf]$/i.test(input.key);
      if (editing || (input.control && input.alt && input.key.length === 1)) return;
      if (!input.shift && !input.alt && !/^(\d|Tab)$/.test(input.key)) return;
      event.preventDefault();
      send('browser:key', { key: input.key, code: input.code, ctrlKey: input.control, shiftKey: input.shift, altKey: input.alt });
    });
  });

  ipcMain.handle('boot', (): Boot => ({
    settings: store.settings(),
    session: store.session(),
    scrollback: store.scrollback(),
    shells,
    home: os.homedir(),
    windowsBuild: Number(os.release().split('.')[2] ?? 0),
    alive,
    kv: publicKv(db),
    version: app.getVersion(),
  }));
  ipcMain.handle('pty:spawn', async (_e, o: SpawnOptions & { agentProfileId?: string }) => {
    try {
      const spec = launchSpec(shells, o, spawnProfile(db, o.profileId, o.agentProfileId), {
        PATH: `${binDir};${process.env.PATH ?? process.env.Path ?? ''}`,
        TERMIX_SURFACE_ID: o.surfaceId,
        TERMIX_WORKSPACE_ID: o.workspaceId,
        TERMIX_PIPE: pipeName,
        TERMIX_TOKEN: token,
      });
      return await pty.spawn(o.surfaceId, spec, o.cols, o.rows, store.settings().persistentSessions);
    } catch (err) { return { error: String(err) }; }
  });
  let killOnQuit = false;
  const svc = handlers({
    db, store, history, workflows, dir, window: () => win,
    pids: () => [...pty.pids().values()],
    quitAll: () => { killOnQuit = true; win.close(); },
  });
  ipcMain.handle('svc', async (_e, method: string, ...args: unknown[]) => {
    if (!Object.hasOwn(svc, method)) return { error: 'unknown method' };
    try { return { result: await svc[method](...args) }; } catch (e) { return { error: (e as Error).message }; }
  });
  ipcMain.on('pty:write', (_e, id: string, data: string) => pty.write(id, data));
  ipcMain.on('pty:resize', (_e, id: string, c: number, r: number) => pty.resize(id, c, r));
  ipcMain.on('pty:kill', (_e, id: string) => pty.kill(id));
  ipcMain.on('session:save', (_e, s: Session) => store.saveSession(s));
  ipcMain.on('scrollback:save', (_e, map: Record<string, string>, keep: string[]) => store.saveScrollback(map, keep));
  ipcMain.on('settings:save', (_e, s: Settings) => {
    store.saveSettings(s);
    history.enabled = s.historyEnabled;
    nativeTheme.themeSource = s.theme;
  });
  ipcMain.handle('settings:open', () => {
    if (!fs.existsSync(store.settingsPath)) store.saveSettings(store.settings());
    return shell.openPath(store.settingsPath);
  });
  ipcMain.handle('git', (_e, cwd: string) => meta.git(cwd));
  ipcMain.handle('clipboard:read', () => clipboard.readText());
  ipcMain.on('clipboard:write', (_e, text: string) => clipboard.writeText(text));
  ipcMain.on('open:external', (_e, url: string) => { if (/^https?:/i.test(url)) shell.openExternal(url); });
  ipcMain.on('open:folder', (_e, p: string) => {
    try { if (fs.statSync(p).isDirectory()) shell.openPath(p); } catch { /* gone */ }
  });
  ipcMain.handle('dialog:folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
    return r.canceled ? undefined : r.filePaths[0];
  });
  ipcMain.handle('project:commands', (_e, cwd: string) => {
    try {
      const json = JSON.parse(fs.readFileSync(path.join(cwd, 'termix.json'), 'utf8'));
      return (json.commands ?? []).filter((c: { name?: unknown; command?: unknown }) => typeof c.name === 'string' && typeof c.command === 'string');
    } catch { return []; }
  });
  ipcMain.on('notify', (_e, n: { title: string; body: string; workspaceId: string; surfaceId: string }) => {
    if (win.isFocused()) return;
    win.flashFrame(true);
    if (!Notification.isSupported()) return;
    const toast = new Notification({ title: n.title, body: n.body });
    toast.on('click', () => {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      send('notification:open', n.workspaceId, n.surfaceId);
    });
    toast.show();
  });
  win.on('focus', () => { win.flashFrame(false); send('window:focus', true); });
  win.on('blur', () => send('window:focus', false));

  // CLI pipe: one JSON request per line, answered by the renderer (it owns the state).
  const pending = new Map<string, (r: { result?: unknown; error?: string }) => void>();
  ipcMain.on('api:reply', (_e, id: string, reply) => { pending.get(id)?.(reply); pending.delete(id); });
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.length > 1e6) return socket.destroy();
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        let req: { token?: string; method?: string; params?: unknown };
        try { req = JSON.parse(line); } catch { socket.write('{"error":"invalid JSON"}\n'); continue; }
        if (req.token !== token) { socket.write('{"error":"bad token"}\n'); continue; }
        const id = randomUUID();
        // A permission request waits for a person, so it gets longer than an ordinary call.
        const hook = req.method === 'claude-hook' && (req.params as { event?: { hook_event_name?: string } })?.event?.hook_event_name === 'PermissionRequest';
        const timeout = setTimeout(() => { pending.delete(id); socket.write('{"error":"timeout"}\n'); }, hook ? 600_000 : 8000);
        pending.set(id, (reply) => { clearTimeout(timeout); socket.write(`${JSON.stringify(reply)}\n`); });
        send('api', id, req.method, req.params ?? {});
      }
    });
  });
  server.on('error', (err) => console.error('pipe:', err.message));
  server.listen(pipeName);

  app.on('second-instance', () => { if (win.isMinimized()) win.restore(); win.focus(); });

  // Let the renderer save layout and scrollback before the window goes away.
  let flushed = false;
  win.on('close', (e) => {
    if (flushed) return;
    e.preventDefault();
    const finish = () => {
      if (flushed) return;
      flushed = true;
      saveBounds(win, path.join(dir, 'window.json'));
      win.close();
    };
    ipcMain.once('flushed', finish);
    send('flush');
    setTimeout(finish, 2500);
  });
  app.on('window-all-closed', () => {
    meta.stop();
    workflows.stopAll();
    history.flush();
    pty.close(killOnQuit || !store.settings().persistentSessions);
    db.close();
    server.close();
    app.quit();
  });

  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'index.html'));
  meta.start();
}

/** `termix` command for shells inside (cmd, PowerShell, bash) that runs the CLI with Electron's Node. */
function writeShims(binDir: string, cliJs: string, cliConfig: string): string {
  fs.mkdirSync(binDir, { recursive: true });
  const exe = process.execPath;
  fs.writeFileSync(path.join(binDir, 'termix.cmd'),
    `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\nset "TERMIX_CLI_CONFIG=${cliConfig}"\r\n"${exe}" "${cliJs}" %*\r\n`);
  const sh = (p: string) => p.replace(/\\/g, '/');
  fs.writeFileSync(path.join(binDir, 'termix'),
    `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 TERMIX_CLI_CONFIG='${sh(cliConfig)}' exec '${sh(exe)}' '${sh(cliJs)}' "$@"\n`);
  return binDir;
}

function restoreBounds(win: BrowserWindow, file: string) {
  try {
    const b = JSON.parse(fs.readFileSync(file, 'utf8'));
    win.setBounds(b.bounds);
    if (b.maximized) win.maximize();
  } catch { /* first run */ }
}

function saveBounds(win: BrowserWindow, file: string) {
  writeAtomic(file, JSON.stringify({ bounds: win.getNormalBounds(), maximized: win.isMaximized() }));
}
