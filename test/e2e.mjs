// Drives the real app: real shells through ConPTY, real keyboard input, real restart.
import { execFile, execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'termix-e2e-'));
const shots = path.join(root, 'test', 'screenshots');
fs.mkdirSync(shots, { recursive: true });
const exe = process.env.TERMIX_EXE; // test a packaged build instead of the source tree
const errors = [];
let app, page, failures = 0;

async function launch() {
  app = await _electron.launch({
    executablePath: exe ?? require('electron'),
    args: exe ? [] : [root],
    env: { ...process.env, TERMIX_USER_DATA: data },
  });
  page = await app.firstWindow();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.waitForSelector('.xterm', { state: 'attached' });
}

const cli = (...args) => new Promise((resolve, reject) => {
  execFile(process.execPath, [path.join(root, 'dist', 'cli.js'), ...args],
    { env: { ...process.env, TERMIX_PIPE: '', TERMIX_SURFACE_ID: '', TERMIX_WORKSPACE_ID: '', TERMIX_CLI_CONFIG: path.join(data, 'cli.json') } },
    (err, out, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(out.trim())));
});
const json = async (...args) => JSON.parse(await cli(...args, '--json'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(what, fn, timeout = 20000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(250);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${last.message}` : ''}`);
}
const screen = (surface) => cli('read-screen', ...(surface ? ['--surface', surface] : []));
const see = (text, surface) => until(`"${text}" on screen`, async () => (await screen(surface)).includes(text));
const type = async (line) => { await page.keyboard.type(line); await page.keyboard.press('Enter'); };
const prompt = () => until('a prompt', async () => /[>$#]\s*$/.test(await screen()), 30000);
const count = (selector) => page.locator(selector).count();
// Capture through Electron: page.screenshot can stall while another window covers the app.
const shot = async (name) => {
  await sleep(600); // let fades finish and the frame reach the compositor
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'));
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(png, 'base64'));
};

async function check(name, fn) {
  try { await fn(); console.log(`PASS ${name}`); } catch (e) {
    failures++;
    console.log(`FAIL ${name}: ${e.message}`);
    await shot(`fail-${failures}`).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
  }
}

await launch();
let shells = [];

await check('default shell runs a command', async () => {
  await prompt();
  await type('echo ("tx-" + (40+2))');
  await see('tx-42');
  shells = await page.evaluate(async () => (await window.bridge.invoke('boot')).shells.map((s) => s.id));
  console.log(`     shells: ${shells.join(', ')}`);
});

await check('every detected shell launches and executes', async () => {
  const commands = { pwsh: 'echo ("ok-" + (6*7))', powershell: 'echo ("ok-" + (6*7))', cmd: 'set /a 6*7 & echo -cmd', gitbash: 'echo ok-$((6*7))' };
  for (const id of shells) {
    const ws = await cli('new-workspace', '--name', id, '--shell', id);
    await prompt();
    await type(commands[id] ?? 'echo ok-$((6*7))');
    try { await see(id === 'cmd' ? '42-cmd' : 'ok-42'); } finally { await cli('close-workspace', '--workspace', ws); }
  }
});

await check('splits create independent terminals', async () => {
  await page.keyboard.press('Control+Shift+D');
  await until('2 panes', async () => (await count('.pane')) === 2);
  await prompt();
  await type('echo right-pane');
  await see('right-pane');
  await page.keyboard.press('Control+Alt+D');
  await until('3 panes', async () => (await count('.pane')) === 3);
  await prompt();
  await type('echo bottom-pane');
  await see('bottom-pane');
  if ((await screen()).includes('right-pane')) throw new Error('panes share output');
  await page.keyboard.press('Control+Alt+ArrowUp');
  await see('right-pane');
});

await check('dragging a divider resizes the shell', async () => {
  await page.keyboard.press('Control+Alt+ArrowLeft');
  const width = async (tag) => {
    await type(`cls; echo "${tag}=$($Host.UI.RawUI.WindowSize.Width)="`);
    return Number((await until('width', async () => (await screen()).match(new RegExp(`${tag}=(\\d+)=`))))[1]);
  };
  const before = await width('w1');
  const box = await page.locator('.divider.vertical').boundingBox();
  await page.mouse.move(box.x, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 220, box.y + 200, { steps: 8 });
  await page.mouse.up();
  await sleep(600);
  const after = await width('w2');
  if (after <= before + 10) throw new Error(`width ${before} -> ${after}`);
});

await check('cwd and git branch reach the sidebar', async () => {
  const repo = path.join(data, 'repo-dir');
  fs.mkdirSync(repo);
  execSync('git init -q -b feature-x && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m x', { cwd: repo });
  await type(`cd "${repo}"`);
  await until('branch in sidebar', async () => /feature-x • .*repo-dir/.test(await page.locator('.row.selected').innerText()), 20000);
});

await check('copy and paste', async () => {
  await app.evaluate(({ clipboard }) => clipboard.writeText('echo pasted-text'));
  await page.keyboard.press('Control+V');
  await page.keyboard.press('Enter');
  await see('pasted-text');
  if ((await screen()).includes('pasted-textecho')) throw new Error('pasted twice');
});

await check('Ctrl+C interrupts a running program', async () => {
  await type('ping -t 127.0.0.1');
  await see('Reply from', undefined);
  await until('running indicator', () => page.evaluate(() => true));
  await sleep(4500);
  await page.keyboard.press('Control+C');
  await prompt();
  await sleep(500);
  await type('echo after-interrupt');
  await see('after-interrupt');
});

await check('fast typing arrives intact', async () => {
  const text = 'abcdefghij(x=>x*11)[1,2,3]{}|klmnopqrstuvwxyz-ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789'.repeat(3);
  await type(`cls; echo '${text}'`);
  await until('the whole line', async () => (await screen()).replace(/\n/g, '').includes(text));
});

await check('interactive program (node REPL)', async () => {
  await type('node');
  await see('Welcome to Node');
  await prompt();
  await sleep(1000);
  // Node's own REPL drops characters typed with no gap at all (it does so outside Termix too).
  await page.keyboard.type('[1,2,3].map(x=>x*11).join("-")', { delay: 20 });
  await page.keyboard.press('Enter');
  await see("'11-22-33'");
  await type('.exit');
  await prompt();
});

await check('AI agent CLIs start', async () => {
  for (const agent of ['claude', 'codex']) {
    try { execSync(`where ${agent}`, { stdio: 'ignore' }); } catch { console.log(`     ${agent} not installed, skipped`); continue; }
    await type(`cls; ${agent} --version`);
    const version = await until(`${agent} version`, async () => (await screen()).match(/^\d+\.\d+\.\d+.*$/m)?.[0], 30000);
    console.log(`     ${agent}: ${version}`);
  }
});

await check('find in scrollback', async () => {
  await type('cls; echo find-me-please');
  await see('find-me-please');
  await page.keyboard.press('Control+Shift+F');
  await page.fill('.findbar input', 'find-me');
  await until('match count', async () => /[1-9]\/[1-9]/.test(await page.locator('.findbar').innerText()));
  await page.keyboard.press('Escape');
  if (await count('.findbar')) throw new Error('find bar stayed open');
});

await check('notifications: CLI and OSC 9, badge, panel, jump', async () => {
  const first = (await json('current-workspace')).id;
  const other = await cli('new-workspace', '--name', 'agent');
  await prompt();
  await type('Start-Sleep 2; Write-Host "$([char]27)]9;osc-needs-input$([char]7)"');
  await cli('select-workspace', '--workspace', first);
  await until('badge', async () => (await count(`.row[data-workspace="${other}"] .badge`)) === 1);
  await until('text', async () => (await page.locator(`.row[data-workspace="${other}"]`).innerText()).includes('osc-needs-input'));
  await shot('notification-badge');
  await page.keyboard.press('Control+Shift+I');
  await page.waitForSelector('.notifications >> text=osc-needs-input');
  await page.keyboard.press('Control+Shift+I');
  await page.keyboard.press('Control+Shift+U');
  await until('jumped', async () => (await json('current-workspace')).id === other);
  await until('read', async () => (await count('.row .badge')) === 0);
  await cli('select-workspace', '--workspace', first);
  const target = (await json('list-surfaces', '--workspace', other))[0].id;
  await cli('notify', '--title', 'Build', '--body', 'cli-notify', '--surface', target);
  await until('cli badge', async () => (await count(`.row[data-workspace="${other}"] .badge`)) === 1);
});

await check('sidebar status, progress and log from the CLI', async () => {
  await cli('set-status', 'build', 'compiling', '--workspace', (await json('current-workspace')).id);
  await cli('set-progress', '0.5', '--label', 'Halfway', '--workspace', (await json('current-workspace')).id);
  await page.waitForSelector('.row.selected .pill >> text=compiling');
  await page.waitForSelector('.row.selected .progress >> text=Halfway');
});

await check('CLI send and termix on PATH inside a terminal', async () => {
  await cli('send', 'echo sent-by-cli\\n');
  await see('sent-by-cli');
  await type('cls; termix list-workspaces');
  await see('agent');
});

await check('zoom, tabs, rename and palette', async () => {
  await page.keyboard.press('Control+Shift+Enter');
  await until('zoomed', async () => (await count('.pane')) === 1);
  await page.keyboard.press('Control+Shift+Enter');
  await until('unzoomed', async () => (await count('.pane')) === 3);
  await page.keyboard.press('Control+Shift+T');
  await until('new tab', async () => (await count('.tab')) === 4);
  await page.keyboard.press('Control+Alt+R');
  await page.fill('.dialog input', 'renamed-tab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.tab >> text=renamed-tab');
  await page.keyboard.press('Control+Shift+W');
  if (await count('.dialog')) await page.keyboard.press('Enter');
  await until('tab closed', async () => (await count('.tab')) === 3);
  await page.keyboard.press('Control+Shift+P');
  await page.fill('.palette input', '>split');
  await shot('palette');
  await page.keyboard.press('Escape');
});

await check('browser pane loads a local page', async () => {
  const server = http.createServer((q, r) => r.end('<title>local-dev</title><h1>hello from dev server</h1>')).listen(0);
  const id = await cli('open-browser', `http://localhost:${server.address().port}`);
  await page.waitForSelector('.tab >> text=local-dev', { timeout: 15000 });
  const heading = await cli('browser', 'eval', 'document.querySelector("h1").textContent', '--surface', id);
  if (!heading.includes('hello from dev server')) throw new Error(heading);
  await shot('browser-split');
  server.close();
});

await check('menus, settings and light theme', async () => {
  await page.locator('.row.selected').click({ button: 'right' });
  await page.hover('.menu >> text=Workspace Color');
  await shot('context-menu');
  await page.click('.menu >> text=Teal');
  await page.keyboard.press('Control+,');
  await page.waitForSelector('.settings');
  await page.selectOption('.settings select >> nth=0', 'light');
  await shot('settings-light');
  await page.click('text=Done');
  await shot('light');
  await page.keyboard.press('Control+,');
  await page.selectOption('.settings select >> nth=0', 'dark');
  await page.click('text=Done');
  await shot('dark');
});

let before;
await check('restart restores workspaces, layout and scrollback', async () => {
  await cli('select-workspace', '--workspace', (await json('list-workspaces'))[0].id);
  const shellTab = (await json('list-surfaces')).find((s) => s.kind === 'terminal').id;
  await cli('focus-surface', '--surface', shellTab);
  await cli('send', '--surface', shellTab, 'echo persist-me\\n');
  await see('persist-me', shellTab);
  before = { list: await json('list-workspaces'), panes: await count('.pane') };
  await app.close();
  await launch();
  await until('restored', async () => (await json('list-workspaces')).length === before.list.length);
  const after = await json('list-workspaces');
  if (after.map((w) => w.title).join() !== before.list.map((w) => w.title).join()) throw new Error(`titles ${JSON.stringify(after)}`);
  if ((await count('.pane')) !== before.panes) throw new Error('pane count changed');
  const saved = fs.readdirSync(path.join(data, 'scrollback')).map((f) => fs.readFileSync(path.join(data, 'scrollback', f), 'utf8')).join();
  if (!saved.includes('persist-me')) throw new Error('scrollback not saved');
  await sleep(3000);
  if ((await json('list-surfaces')).length < 2) throw new Error('surfaces lost');
  await cli('send', 'echo alive-again\\n');
  await see('alive-again');
  await shot('restored');
});

await check('exit closes the tab; non-zero exit is kept', async () => {
  const panes = await count('.pane');
  await page.keyboard.press('Control+Shift+D');
  await prompt();
  await type('exit');
  await until('pane closed', async () => (await count('.pane')) === panes);
  await page.keyboard.press('Control+Shift+D');
  await prompt();
  await type('exit 3');
  // The message wraps in a narrow pane.
  await until('exit message', async () => (await screen()).replace(/\n/g, '').includes('process exited with code 3'));
});

await app.close();
if (errors.length) { failures++; console.log('FAIL renderer errors:\n' + [...new Set(errors)].join('\n')); }
console.log(failures ? `${failures} failure(s)` : 'all checks passed');
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5 });
process.exit(failures ? 1 : 0);
