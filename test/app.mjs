// Drives the real Termix (Tauri) window over WebView2 remote debugging, with real shells.
// Uses a temporary data folder, so it never touches a real installation.
//   cargo build --manifest-path src-tauri/Cargo.toml && node test/app.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';

const exe = path.resolve(process.env.TERMIX_EXE ?? 'src-tauri/target/debug/termix-app.exe');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'termix-app-test-'));
const data = path.join(root, 'data');
const port = 9300 + (process.pid % 500);
const alpha = path.join(root, 'alpha');
const beta = path.join(root, 'beta');
for (const dir of [data, path.join(alpha, 'src'), path.join(alpha, 'docs'), beta]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(alpha, 'package.json'), '{"name":"alpha","dependencies":{"react":"1"}}');
fs.writeFileSync(path.join(alpha, 'src', 'a.js'), "import './b.js';\n");
fs.writeFileSync(path.join(alpha, 'src', 'b.js'), 'export default 1;\n');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
let app, browser, page;

async function until(what, fn, ms = 20_000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try { const v = await Promise.race([fn(), sleep(Math.max(1000, end - Date.now())).then(() => { throw new Error('the window stopped answering'); })]); if (v) return v; } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error(`timed out: ${what}${last ? ` (${last.message})` : ''}`);
}

async function start() {
  app = spawn(exe, [], {
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE/i.test(k))), TERMIX_USER_DATA: data, WEBVIEW2_USER_DATA_FOLDER: path.join(root, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
    stdio: 'ignore',
  });
  browser = await until('debug port', () => chromium.connectOverCDP(`http://127.0.0.1:${port}`), 60_000);
  page = await until('window', () => browser.contexts()[0].pages().find((p) => !p.url().startsWith('about:')));
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.locator('.sidebar .project').first().waitFor({ timeout: 60_000 });
  // The app may reopen on another view, with terminals mounted but hidden.
  await page.locator('.xterm').first().waitFor({ state: 'attached' });
}

async function stop() {
  const exited = new Promise((r) => app.once('exit', r));
  // Without /f this asks the window to close, the way the close button does.
  execFileSync('taskkill', ['/pid', String(app.pid)], { stdio: 'ignore' });
  const closed = await Promise.race([exited.then(() => true), sleep(15_000).then(() => false)]);
  await browser.close().catch(() => {});
  if (!closed) { app.kill(); await exited; }
  return closed;
}

const project = (name) => page.locator('.project', { has: page.locator('.project-head', { hasText: name }) });
const sessions = (name) => project(name).locator('.row.session');
const row = (name, label) => sessions(name).filter({ hasText: label });
const newSession = async (name) => {
  await project(name).locator('.project-head').hover();
  await project(name).locator('.project-head button[title="New session"]').click();
};
const visible = (selector) => page.locator(selector).filter({ visible: true });
const menuItem = (text) => page.locator('.menu').getByText(text, { exact: true }).first().click();
const answer = async (value) => {
  const dialog = page.locator('.dialog');
  await dialog.waitFor();
  if (value !== undefined) await dialog.locator('input').fill(value);
  await dialog.locator('button[type=submit]').click();
};

async function openProject(dir) {
  await page.evaluate((d) => {
    const original = window.bridge.invoke;
    window.bridge.invoke = (channel, ...args) => {
      if (channel !== 'dialog:folder') return original(channel, ...args);
      window.bridge.invoke = original;
      return Promise.resolve(d);
    };
  }, dir);
  await page.getByRole('button', { name: 'Open project' }).click();
  await project(path.basename(dir)).waitFor();
}

/** Types a command into the focused terminal and waits for the file it writes. */
async function shell(command, file, expected) {
  await visible('.xterm-helper-textarea').last().focus();
  await until(`${file} to say ${expected}`, async () => {
    if (fs.existsSync(file) && fs.readFileSync(file).toString().replace(/\0/g, '').includes(expected)) return true;
    await page.keyboard.press('Escape');
    await page.keyboard.type(command);
    await page.keyboard.press('Enter');
    await sleep(2500);
    return false;
  }, 45_000);
}

const state = () => JSON.parse(fs.readFileSync(path.join(data, 'workspace.json'), 'utf8'));
const metrics = () => page.evaluate(() => ({ nodes: document.getElementsByTagName('*').length, heapMB: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1e6), terminals: document.querySelectorAll('.xterm').length }));
/** Set TERMIX_SHOTS to a folder to keep pictures of the main screens. */
const shot = async (name) => process.env.TERMIX_SHOTS && (await sleep(600), await page.screenshot({ path: path.join(process.env.TERMIX_SHOTS, `${name}.png`) }));
const step = (name) => console.log(`ok - ${name}`);

try {
  await start();
  step('app starts with one project and a live terminal');

  await openProject(alpha);
  await openProject(beta);
  step('opening folders creates projects');

  await newSession('alpha');
  await newSession('alpha');
  await until('three alpha sessions', async () => (await sessions('alpha').count()) === 3);
  await sessions('alpha').nth(0).dblclick();
  await answer('frontend');
  await sessions('alpha').nth(1).dblclick();
  await answer('backend');
  step('sessions can be created and renamed');

  await row('alpha', 'frontend').click();
  await shell('echo FRONT > front.txt', path.join(alpha, 'front.txt'), 'FRONT');
  await shell('$termixMark = "kept-front"; cd docs; echo IN-DOCS > here.txt', path.join(alpha, 'docs', 'here.txt'), 'IN-DOCS');
  await row('alpha', 'backend').first().click();
  await shell('echo "mark=$termixMark." > back.txt', path.join(alpha, 'back.txt'), 'mark=.');
  await row('alpha', 'frontend').click();
  await shell('echo "mark=$termixMark." > again.txt', path.join(alpha, 'docs', 'again.txt'), 'mark=kept-front.');
  step('sessions keep separate shells, directories and state across switching');

  await page.keyboard.press('Control+Shift+D');
  await page.keyboard.press('Control+Alt+D');
  await until('three panes', async () => (await visible('.xterm').count()) === 3);
  await shell('echo SPLIT > split.txt', path.join(alpha, 'docs', 'split.txt'), 'SPLIT');
  step('splits run real processes in the inherited directory');

  await row('alpha', 'frontend').hover();
  await row('alpha', 'frontend').locator('.row-star').click();
  await row('alpha', 'backend').first().click({ button: 'right' });
  await menuItem('Duplicate Session');
  await until('duplicate', async () => (await sessions('alpha').count()) === 4);
  const copy = sessions('alpha').filter({ hasText: 'backend' }).last();
  await copy.click({ button: 'right' });
  await menuItem('Archive Session (ends its terminals)');
  if (await page.locator('.dialog').count()) await answer();
  await until('archived', async () => (await sessions('alpha').count()) === 3);
  await page.locator('.archive-toggle').click();
  await page.locator('.row.archived').first().click();
  await until('restored', async () => (await sessions('alpha').count()) === 4);
  await sessions('alpha').last().click({ button: 'right' });
  await menuItem('Delete Session…');
  await answer();
  await until('deleted', async () => (await sessions('alpha').count()) === 3);
  step('star, duplicate, archive, restore and delete');

  const tabs = () => visible('.tabbar .tab').count();
  const before_ = await tabs();
  await page.keyboard.press('Control+Shift+T');
  await until('new tab', async () => (await tabs()) === before_ + 1);
  await page.keyboard.press('Control+Shift+W');
  if (await page.locator('.dialog').count()) await answer();
  await until('tab closed', async () => (await tabs()) === before_);
  await page.keyboard.press('Control+Alt+T');
  await until('tab reopened', async () => (await tabs()) === before_ + 1);
  await shell('termix map show > map.json', path.join(alpha, 'map.json'), 'nodes');
  step('a closed tab reopens, and the termix CLI reads the map');

  // ---------- workflow map ----------
  await row('alpha', 'frontend').click();
  await page.keyboard.press('Control+Alt+M');
  await page.locator('.map-node.terminal').first().waitFor();
  assert.ok((await page.locator('.map-node.terminal').count()) >= 3, 'session map shows its terminals');
  await page.locator('.segmented button', { hasText: 'Project:' }).click();
  await page.locator('.map-node.component', { hasText: 'src' }).waitFor();
  await page.getByRole('button', { name: 'Node', exact: true }).click();
  await answer('Release plan');
  const mine = page.locator('.map-node', { hasText: 'Release plan' });
  await mine.waitFor();
  const src = page.locator('.map-node.component', { hasText: 'src' });
  await src.click({ button: 'right' });
  await menuItem('Rename…');
  await answer('Source code');
  const renamed = page.locator('.map-node', { hasText: 'Source code' });
  await renamed.waitFor();
  const before = await renamed.boundingBox();
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 80, before.y + before.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await renamed.click({ button: 'right' });
  await menuItem('Lock (never regenerate or move)');
  await page.locator('.map-node.locked').waitFor();
  const place = await renamed.evaluate((el) => [el.style.left, el.style.top]);
  fs.mkdirSync(path.join(alpha, 'server'));
  fs.writeFileSync(path.join(alpha, 'server', 'index.js'), '1;\n');
  await page.getByRole('button', { name: 'Rescan' }).click();
  await page.locator('.map-node.component', { hasText: 'server' }).waitFor();
  assert.deepEqual(await renamed.evaluate((el) => [el.style.left, el.style.top]), place);
  assert.equal(await mine.count(), 1);
  await shot('map');
  step('maps generate, take edits, and regeneration keeps them');

  // ---------- stress ----------
  await page.keyboard.press('Control+Alt+1');
  await row('alpha', 'backend').first().click();
  for (let i = 0; i < 6; i++) await page.keyboard.press(i % 2 ? 'Control+Alt+D' : 'Control+Shift+D');
  const count = await visible('.xterm').count();
  assert.ok(count >= 6, `many splits (${count})`);
  const cdp = await page.context().newCDPSession(page);
  const collected = async () => (await cdp.send('HeapProfiler.collectGarbage'), metrics());
  const start0 = await collected();
  const all = page.locator('.project .row.session');
  for (let i = 0; i < 150; i++) {
    await all.nth(i % (await all.count())).click();
    if (i % 7 === 0) await page.keyboard.press('Control+Alt+M');
    if (i % 11 === 0) await page.keyboard.press('Control+Shift+B').then(() => page.keyboard.press('Control+Shift+B'));
    if (i % 13 === 0) await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800 + (i % 5) * 120, height: 600 + (i % 3) * 100, deviceScaleFactor: 0, mobile: false });
    if (i % 25 === 0) await project('beta').locator('.project-head').click();
    if (i % 25 === 0) await project('beta').locator('.project-head').click();
  }
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  for (let i = 0; i < 12; i++) {
    await newSession('beta');
  }
  for (let i = 0; i < 12; i++) {
    const left = await sessions('beta').count();
    await sessions('beta').last().click({ button: 'right' });
    await menuItem('Delete Session…');
    await answer();
    await until('session gone', async () => (await sessions('beta').count()) === left - 1);
  }
  await until('beta back to one session', async () => (await sessions('beta').count()) === 1);
  const t = Date.now();
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.ok(Date.now() - t < 2000, 'UI still paints promptly');
  await row('alpha', 'frontend').click();
  await page.keyboard.press('Control+Alt+1');
  await shell('echo ALIVE > alive.txt', path.join(alpha, 'docs', 'alive.txt'), 'ALIVE');
  const end = await collected();
  console.log('   before stress', start0, 'after', end);
  assert.ok(end.heapMB < start0.heapMB * 2 + 10 && end.nodes < start0.nodes * 1.5, 'memory and DOM stay bounded');
  assert.equal(await page.locator('.boundary').count(), 0, 'no crashed regions');
  step('150 rapid switches, resizes and 12 create/delete cycles leave the app responsive');

  await shot('terminals');
  await row('alpha', 'frontend').first().click({ button: 'right' });
  await shot('session-menu');
  await page.keyboard.press('Escape');
  await project('alpha').locator('.project-head').click({ button: 'right' });
  await menuItem('Project Settings');
  await shot('project-settings');
  await page.keyboard.press('Control+Alt+1');

  // Minimise, keep a terminal busy while hidden, restore.
  await shell('echo BEFORE > min.txt', path.join(alpha, 'docs', 'min.txt'), 'BEFORE');
  await page.keyboard.type('1..3000 | % { "line $_" }');
  await page.keyboard.press('Enter');
  await page.evaluate(() => window.bridge.send('window:minimize'));
  await sleep(4000);
  execFileSync('powershell', ['-NoProfile', '-Command', `Add-Type -Name W -Namespace T -MemberDefinition '[DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c);'; [T.W]::ShowWindow((Get-Process -Id ${app.pid}).MainWindowHandle, 9)`], { stdio: 'ignore' });
  await sleep(1000);
  await shell('echo AFTER > restored.txt', path.join(alpha, 'docs', 'restored.txt'), 'AFTER');
  step('minimise with output flowing, then restore');

  // Costs a real Claude Code run, so only on request.
  if (process.env.TERMIX_TEST_AI) {
    await page.keyboard.press('Control+Alt+M');
    await page.locator('.segmented button', { hasText: 'Project:' }).click();
    await page.getByRole('button', { name: 'Update with Claude' }).click();
    await page.getByRole('button', { name: 'Update with Claude' }).waitFor({ timeout: 320_000 });
    const problem = await page.locator('.map-error').allTextContents();
    assert.deepEqual(problem, []);
    await page.locator('.map-node', { hasText: 'Source code' }).waitFor();
    await page.locator('.map-node.locked').waitFor();
    await shot('map-claude');
    console.log('   nodes after Claude:', await page.locator('.map-node b').allTextContents());
    step('Claude Code updates the map and leaves manual edits alone');
  }

  // ---------- restart ----------
  await sleep(2000);
  const saved = state();
  assert.ok(await stop(), 'window closes when asked');
  await start();
  await until('sessions back', async () => (await sessions('alpha').count()) === 3 && (await sessions('beta').count()) === 1);
  assert.equal(await row('alpha', 'frontend').locator('.row-star.on').count() >= 1, true);
  assert.deepEqual(state().sessions.map((s) => s.id), saved.sessions.map((s) => s.id));
  await row('alpha', 'frontend').first().click();
  await page.keyboard.press('Control+Alt+1');
  await until('layout restored', async () => (await visible('.xterm').count()) === 3);
  await shell('echo "mark=$termixMark." > reattached.txt', path.join(alpha, 'docs', 'reattached.txt'), 'mark=');
  await page.keyboard.press('Control+Alt+M');
  await page.locator('.segmented button', { hasText: 'Project:' }).click();
  await page.locator('.map-node.locked', { hasText: 'Source code' }).waitFor();
  await page.locator('.map-node', { hasText: 'Release plan' }).waitFor();
  step('restart restores projects, sessions, layouts, stars and map edits');

  await project('beta').locator('.project-head').click({ button: 'right' });
  await menuItem('Delete Project…');
  await answer();
  await until('project gone', async () => (await project('beta').count()) === 0);
  assert.ok(fs.existsSync(beta), 'the folder itself is untouched');
  step('deleting a project removes it and leaves its folder');

  // ---------- recovery from a damaged state file ----------
  assert.ok(await stop());
  fs.writeFileSync(path.join(data, 'workspace.json'), '{ this is not json');
  await start();
  await until('recovered from backup', async () => (await sessions('alpha').count()) === 3);
  if (await page.locator('.dialog').count()) await answer();
  step('a corrupt workspace file is recovered from its backup');

  assert.deepEqual(errors, []);
  step('no uncaught errors or console errors');
} catch (e) {
  console.error(`FAILED: ${e.stack}`);
  if (errors.length) console.error('page errors:', errors);
  // For a freeze, show where the page's script is stuck.
  try {
    const cdp = await page.context().newCDPSession(page);
    const paused = new Promise((r) => cdp.once('Debugger.paused', r));
    await cdp.send('Debugger.enable');
    cdp.send('Debugger.pause').catch(() => {});
    const hit = await Promise.race([paused, sleep(8000)]);
    console.error('script stack:', hit ? hit.callFrames.slice(0, 15).map((f) => `${f.functionName || '?'} ${f.location.lineNumber}:${f.location.columnNumber}`) : 'no script running');
  } catch (x) { console.error('no debugger:', x.message); }
  await page?.screenshot({ path: path.join(root, 'failure.png'), timeout: 5000 }).catch((x) => console.error('no screenshot:', x.message.split('\n')[0]));
  console.error(`kept for inspection: ${root}`);
  process.exitCode = 1;
} finally {
  if (app && app.exitCode === null) app.kill();
  await browser?.close().catch(() => {});
  // The session host outlives the window by design; end the one this test started, and only that one.
  try {
    execFileSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process -Filter "name='termix-app.exe'" | Where-Object { $_.CommandLine -like '*--ptyhost*' -and $_.CommandLine -like '*${path.basename(root)}*' } | ForEach-Object { taskkill /t /f /pid $_.ProcessId }`], { stdio: 'ignore' });
  } catch { /* already gone */ }
  if (!process.exitCode) fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
