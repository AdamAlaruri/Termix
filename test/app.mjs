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

/** A stand-in for Claude Code, so building a drawing can be tested without spending anyone's plan. */
function fakeClaude() {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'claude.cmd'), '@node "%~dp0claude.js" %*\r\n');
  fs.writeFileSync(path.join(bin, 'claude.js'), `let q = '';
// In a terminal it behaves like an agent: it reports the task it was given, then waits for the next one.
if (process.stdin.isTTY) {
  const answer = (text) => { const id = /termix msg done (\\S+) '/.exec(text); if (id) require('child_process').execSync('termix msg done ' + id[1] + ' stubbed'); };
  answer(process.argv.join(' '));
  process.stdin.on('data', (d) => { q += d; if (/[\\r\\n]/.test(q)) { answer(q); q = ''; } });
} else process.stdin.on('data', (d) => (q += d)).on('end', () => {
  const line = q.split('\\n').find((l) => l.startsWith('Drawn nodes: '));
  if (!line) return console.log('VERIFIED');
  const nodes = JSON.parse(line.slice(13));
  console.log(JSON.stringify({ summary: 'Built in order.', tasks: nodes.map((n, i) => ({ id: 'x' + i, node: n.id, title: 'Do ' + n.name, prompt: 'work', deps: i ? ['x' + (i - 1)] : [], context: true })) }));
});`);
  return bin;
}

async function start() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE/i.test(k)));
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  env[key] = `${fakeClaude()};${env[key]}`;
  app = spawn(exe, [], {
    env: { ...env, TERMIX_USER_DATA: data, WEBVIEW2_USER_DATA_FOLDER: path.join(root, 'webview'), WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` },
    stdio: 'ignore',
  });
  browser = await until('debug port', () => chromium.connectOverCDP(`http://127.0.0.1:${port}`), 60_000);
  page = await until('window', () => browser.contexts()[0].pages().find((p) => !p.url().startsWith('about:')));
  page.setDefaultTimeout(15_000);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.locator('.sidebar .project, .welcome').first().waitFor({ timeout: 60_000 });
  // The app may reopen on another view, with terminals mounted but hidden.
  if (!(await page.locator('.welcome').count())) await page.locator('.xterm').first().waitFor({ state: 'attached' });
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
  await page.getByRole('button', { name: 'New Project', exact: true }).click();
  await page.locator('.folder-dialog .path-button').click();
  await page.locator('.folder-dialog button[type=submit]:enabled').click();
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

const card = (kind, text) => page.locator(`.wf-node.k-${kind}`, { hasText: text });
const fit = () => page.getByRole('button', { name: 'Fit' }).click().then(() => sleep(500));
/** Fits the map first: a card outside the window cannot be clicked. */
const pick = async (kind, text) => { await fit(); await card(kind, text).first().locator('.wf-body').click(); };
const openCode = async () => { await fit(); const fold = page.getByRole('button', { name: 'Expand Codebase' }); if (await fold.count()) await fold.click(); };

try {
  await start();
  await page.locator('.welcome').waitFor();
  assert.equal(await page.locator('.sidebar, .rail, .xterm').count(), 0, 'no default folder or workspace');
  await shot('welcome');
  await page.locator('.welcome-settings').click();
  await page.locator('.settings-layout').waitFor();
  await page.keyboard.press('Control+Shift+D'); // needs a folder: must do nothing
  step('first run shows the welcome screen and nothing else');
  await page.locator('.settings-head').waitFor();
  await page.locator('.settings-back').click();
  await page.locator('.welcome').waitFor();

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

  // ---------- project workflow ----------
  await row('alpha', 'frontend').click();
  await page.keyboard.press('Control+Alt+M');
  await card('terminal', '').first().waitFor();
  assert.ok((await card('terminal', '').count()) >= 3, 'the map shows the terminals of every session');
  assert.ok((await card('session', '').count()) >= 3);
  await openCode();
  await card('code', 'src').waitFor();
  await pick('code', 'src');
  assert.equal(await page.getByRole('button', { name: /^(Part|Rename|Lock|Add note|Task)$/ }).count(), 0, 'the map cannot be edited');
  fs.mkdirSync(path.join(alpha, 'server'));
  fs.writeFileSync(path.join(alpha, 'server', 'index.js'), '1;\n');
  await until('the new folder reaches the map by itself', async () => (await card('code', 'server').count()) === 1, 40_000);
  await fit();
  await shot('map');
  step('one read-only map shows sessions, terminals and code, and updates itself');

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
  await menuItem('Customize Project…');
  await page.locator('.folder-dialog').waitFor();
  await page.locator('.folder-dialog [aria-label="beaker"]').click();
  await page.locator('.folder-dialog [aria-label="Teal"]').click();
  await shot('folder-dialog');
  await page.locator('.folder-dialog button[type=submit]').click();
  await until('folder customized', async () => { const p = state().projects.find((x) => x.name === 'alpha'); return p.color === '#3fae9f' && p.icon === 'beaker'; });
  step('a folder icon and color can be changed later');

  // ---------- tasks, terminal communication, notifications and small windows ----------
  await row('alpha', 'frontend').first().click();
  await page.keyboard.press('Control+Alt+1');
  await shell('termix notify "Review ready" > note.txt', path.join(alpha, 'docs', 'note.txt'), 'ok');
  assert.equal(await page.locator('.rail button[title*="Inbox"]').count(), 0, 'there is no inbox');

  await page.keyboard.press('Control+Alt+M');
  await page.locator('.subnav button', { hasText: 'Agentic Workflows' }).click();
  await page.locator('.tabs button', { hasText: 'Workflows' }).click();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await menuItem('Plan a task list');
  await answer('Release');
  for (const title of ['Investigate', 'Build']) {
    await page.getByRole('button', { name: 'Task', exact: true }).click();
    await answer(title);
    await page.locator('.live-card', { hasText: title }).waitFor();
    await page.locator('.wf-side').getByRole('button', { name: 'Close' }).click();
  }
  await page.locator('.live-card', { hasText: 'Build' }).click();
  await page.locator('.orch-pick button', { hasText: 'Investigate' }).click();
  await page.locator('.live-card', { hasText: 'Investigate' }).first().click();
  await page.getByRole('button', { name: 'Terminal', exact: true }).click();
  await page.locator('.menu').getByText(/backend/).first().click();
  await page.getByRole('button', { name: 'Hand to this terminal' }).click();
  await page.getByRole('button', { name: 'Hand over again' }).waitFor();
  await shot('task-handed');
  await page.getByRole('button', { name: 'Go to terminal' }).click();
  const docs = (f) => path.join(alpha, 'docs', f);
  const out = (f) => `"${docs(f)}"`;
  await shell(`termix msg done ((termix msg --json | ConvertFrom-Json)[0].id) finished; if ($?) { 'handled' > ${out('done.txt')} }`, docs('done.txt'), 'handled');
  await shell(`termix memory add --kind decision Use SQLite for storage; termix brief > ${out('brief.txt')}`, docs('brief.txt'), 'Use SQLite');
  await shell(`termix peers > ${out('peers.txt')}`, docs('peers.txt'), ' ');
  await page.keyboard.press('Control+Alt+M');
  await card('task', 'Investigate').and(page.locator('.s-done')).waitFor();
  await page.locator('.wf-side .tabs button', { hasText: 'Activity' }).click();
  await page.locator('.wf-side .map-change', { hasText: 'Investigate' }).first().waitFor();
  await fit();
  await shot('messages');
  await page.locator('.rail button[title*="Activity"]').click();
  await page.locator('.tl-row').first().waitFor();
  await shot('activity');
  step('a task handed to a terminal is answered from it, and shows on the map and in activity');

  await page.keyboard.press('Control+,');
  await page.locator('.settings-nav button', { hasText: 'Agents' }).click();
  await page.locator('.link-state.ok', { hasText: 'Connected' }).first().waitFor();
  await shot('settings-shared');
  await page.keyboard.press('Control+Alt+M');

  for (const [width, height] of [[900, 600], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    for (const [rail_, sub] of [['Workflows', 'Agent profiles'], ['Workflows', 'Project Workflow'], ['Workflows', 'Agentic Workflows'], ['Command Center', 'Dashboard'], ['Files', 'Files']]) {
      await page.locator(`.rail button[title*="${rail_}"]`).click();
      await sleep(700);
      await page.locator('.subnav button', { hasText: sub }).click();
      await shot(`size-${width}-${sub.replace(/\W+/g, '-')}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, `${sub} overflows at ${width}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  assert.deepEqual(errors, []);
  step('settings and small and large windows work');

  // ---------- codebase and agentic workflows ----------
  fs.writeFileSync(path.join(alpha, 'server', 'util.js'), 'export function helper() {}\n');
  fs.writeFileSync(path.join(alpha, 'server', 'index.js'), "import { helper } from './util';\nhelper();\n");
  await page.keyboard.press('Control+Alt+M');
  await page.locator('.subnav button', { hasText: 'Codebase' }).click();
  await page.locator('input[aria-label="Find a file or declaration"]').fill('helper');
  await page.locator('.wf-side .map-rel', { hasText: 'helper' }).click();
  await page.locator('.wf-side h3', { hasText: 'Imported by' }).waitFor();
  await page.locator('.wf-side').getByRole('button', { name: 'Add note' }).click();
  await answer('shared helper');
  await page.locator('.wf-side .map-note', { hasText: 'shared helper' }).waitFor();
  assert.ok((await page.locator('.wf-edge.import').count()) >= 1, 'imports are drawn');
  await shot('codebase');
  await page.keyboard.press('Control+Alt+1');
  await row('alpha', 'frontend').first().click();
  await shell('termix code server/util.js > code.txt', path.join(alpha, 'docs', 'code.txt'), 'imported by: server/index.js');
  step('the codebase tab maps files and imports, and terminals can read it with its notes');

  // ---------- the live agent map ----------
  fs.writeFileSync(path.join(alpha, 'docs', 'plan.json'), JSON.stringify({ goal: 'Add login', agents: [
    { id: 'lead', name: 'Orchestrator', role: 'orchestrator', task: 'Coordinate the login feature' },
    { id: 'impl', name: 'Implementer', role: 'subagent', parent: 'lead', task: 'Write the code' },
    { id: 'sec', name: 'Security audit', role: 'subagent', parent: 'lead', deps: ['impl'], task: 'Audit the session handling' },
    { id: 'test', name: 'Testing', role: 'terminal', parent: 'lead', deps: ['impl'], task: 'Cover the flow with tests' },
  ] }));
  fs.writeFileSync(path.join(alpha, 'docs', 'spawn.json'), JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Task', tool_use_id: 'toolu_1', tool_input: { description: 'Implement [flow:impl]' } }));
  await shell('Get-Content plan.json | termix flow plan; Get-Content spawn.json | termix claude-hook; termix flow > flow.txt', path.join(alpha, 'docs', 'flow.txt'), 'impl [working]');
  await page.keyboard.press('Control+Alt+M');
  await page.locator('.subnav button', { hasText: 'Agentic Workflows' }).click();
  await page.locator('.tabs button', { hasText: 'Map' }).click();
  await page.locator('.orch-card.role-orchestrator .orch-sub', { hasText: 'Security audit' }).waitFor();
  await page.locator('.orch-card', { hasText: 'Testing' }).locator('.orch-head').click();
  await page.locator('.orch-side h3', { hasText: 'Waits for' }).waitFor();
  await until('lines drawn', async () => (await page.locator('.orch-lines path').count()) >= 2);
  await shot('orchestration');
  await page.keyboard.press('Control+Alt+1');
  await row('alpha', 'frontend').first().click();
  step('Claude publishes its agents and they show live, with subagents inside their terminal');

  await page.keyboard.press('Control+Alt+M');
  await page.locator('.subnav button', { hasText: 'Agentic Workflows' }).click();
  await page.locator('.tabs button', { hasText: 'Workflows' }).click();
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await menuItem('Draw a workflow');
  await page.locator('.wf-palette button', { hasText: 'Cybersecurity Specialist' }).waitFor();
  for (const part of [/^Agent$/, /^Validation$/]) await page.locator('.wf-palette button', { hasText: part }).click();
  const drawn = page.locator('.wf-node.drawn');
  await until('two parts', async () => (await drawn.count()) === 2);
  // Parts dropped by click land apart; connect the first to the second by dragging its port.
  const port = await drawn.first().locator('.wf-port').boundingBox();
  const into = await drawn.nth(1).boundingBox();
  await page.mouse.move(port.x + 7, port.y + 7);
  await page.mouse.down();
  await page.mouse.move(into.x + 40, into.y + 20, { steps: 8 });
  await page.mouse.up();
  await until('connected', async () => (await page.locator('.wf-hit').count()) === 1);
  await page.getByRole('button', { name: 'Build with Claude' }).click();
  await page.locator('[aria-label="Proposed implementation"]', { hasText: 'Checked' }).waitFor();
  await page.getByRole('button', { name: 'Implement', exact: true }).click();
  await page.locator('.live-card', { hasText: 'Do Agent' }).waitFor(); // implementing lands on the Run tab
  await page.getByRole('button', { name: 'Run in background' }).click();
  await answer();
  await until('the built workflow finishes', async () => (await page.locator('.live-card.st-succeeded').count()) === 2, 40_000);
  await shot('builder');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await answer();
  await until('the team finishes in terminals', async () => (await page.locator('.run-progress', { hasText: '2 of 2' }).count()) === 1 && (await page.locator('.tag.succeeded, .tag.running').count()) >= 0 && (await page.getByRole('button', { name: 'Stop handing out' }).count()) === 0, 60_000);
  await page.locator('.tabs button', { hasText: 'Terminals' }).click();
  await page.locator('.workflow-dock').waitFor();
  await page.locator('.tab-task.st-done').first().waitFor();
  await page.locator('.project .row.session.selected .row-title', { hasText: /workflow/i }).waitFor(); // the team has its own session
  assert.equal(await visible('.tab-task').count(), 1, 'the second task reused the finished agent');
  await shot('team-terminals');
  await page.locator('.workflow-dock button', { hasText: 'Map' }).click();
  await page.locator('.orch-card', { hasText: 'Implementer' }).first().waitFor();
  await shot('team-map');
  await page.keyboard.press('Control+Alt+1');
  await row('alpha', 'frontend').first().click();
  await page.keyboard.press('Control+Alt+M');
  await page.locator('.subnav button', { hasText: 'Project Workflow' }).click();
  await card('task', 'Do Agent').waitFor();
  assert.deepEqual(errors, []);
  step('a drawn workflow is built, checked, run and shown on the map');

  // ---------- every route ----------
  const rail = page.locator('.rail button:not([title="Command palette"])');
  const routes = await rail.count();
  for (let i = 0; i < routes; i++) {
    await rail.nth(i).click();
    await sleep(800); // the section transition keeps the old view on screen for a moment
    const tabs_ = page.locator('.subnav button');
    for (let j = 0; j < Math.max(1, await tabs_.count()); j++) {
      if (await tabs_.count()) await tabs_.nth(j).click();
      const name = (await tabs_.count()) ? await tabs_.nth(j).innerText() : (await rail.nth(i).getAttribute('title')) ?? `route-${i}`;
      await shot(`route-${i}-${j}-${name.replace(/\W+/g, '-').slice(0, 30)}`);
      assert.equal(await page.locator('.boundary').count(), 0, `${name} crashed`);
      assert.deepEqual(errors, [], `${name} logged errors`);
    }
  }
  step(`all ${routes} navigation routes render`);

  await page.keyboard.press('Control+,');
  await page.locator('.settings-layout').waitFor();
  const cats = page.locator('.settings-nav button');
  for (let i = 0; i < await cats.count(); i++) {
    await cats.nth(i).click();
    await page.locator('.settings-head h1').waitFor();
    await shot(`settings-${i}`);
  }
  await cats.filter({ hasText: 'Appearance' }).click();
  for (const theme of ['Light', 'Dark']) {
    await page.locator('.segmented button', { hasText: theme }).click();
    await shot(`theme-${theme}`);
  }
  await page.locator('.swatches button').nth(1).click();
  await page.locator('.settings-search input').fill('font');
  await page.locator('.setting').first().waitFor();
  await page.locator('.settings-search input').fill('zzzz');
  await page.locator('.settings-body .empty').waitFor();
  await page.locator('.settings-search input').fill('');
  assert.equal(await page.locator('.boundary').count(), 0);
  step('every settings category, the theme, accent and search work');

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

  // ---------- restart ----------
  await sleep(2000);
  const saved = state();
  assert.ok(await stop(), 'window closes when asked');
  await start();
  await until('sessions back', async () => (await sessions('alpha').count()) === 4 && (await sessions('beta').count()) === 1);
  assert.equal(await row('alpha', 'frontend').locator('.row-star.on').count() >= 1, true);
  assert.deepEqual(state().sessions.map((s) => s.id), saved.sessions.map((s) => s.id));
  await row('alpha', 'frontend').first().click();
  await page.keyboard.press('Control+Alt+1');
  await until('layout restored', async () => (await visible('.xterm').count()) === 3);
  await shell('echo "mark=$termixMark." > reattached.txt', path.join(alpha, 'docs', 'reattached.txt'), 'mark=');
  await page.keyboard.press('Control+Alt+M');
  await page.locator('.subnav button', { hasText: 'Codebase' }).click();
  await page.locator('input[aria-label="Find a file or declaration"]').fill('helper');
  await page.locator('.wf-side .map-rel', { hasText: 'helper' }).click();
  await page.locator('.wf-side .map-note', { hasText: 'shared helper' }).waitFor();
  step('restart restores projects, sessions, layouts, stars and documentation notes');
  await page.keyboard.press('Control+Alt+1');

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

  await page.keyboard.press('Control+Alt+1');
  while (await page.locator('.project').count()) {
    const left = await page.locator('.project').count();
    await page.locator('.project-head').first().click({ button: 'right' });
    await menuItem('Delete Project…');
    await answer();
    await until('folder gone', async () => (await page.locator('.project').count()) < left);
  }
  await page.locator('.welcome').waitFor();
  await openProject(alpha);
  await visible('.xterm').first().waitFor();
  step('deleting every folder returns to the welcome screen, and creating one works again');

  assert.deepEqual(errors, []);
  step('no uncaught errors or console errors');
} catch (e) {
  console.error(`FAILED: ${e.stack}`);
  if (errors.length) console.error('page errors:', errors);
  // For a freeze, show whether the page still answers and draws.
  const alive = await Promise.race([page?.evaluate(() => new Promise((r) => { const out = { visibility: document.visibilityState, frame: false, switching: document.documentElement.className, view: document.querySelector('.view-head h1')?.textContent }; requestAnimationFrame(() => r({ ...out, frame: true })); setTimeout(() => r(out), 2000); })).catch((x) => x.message), sleep(5000).then(() => 'no answer')]);
  console.error('page:', alive);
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
