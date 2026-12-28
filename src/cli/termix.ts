// `termix` command line: talks to the running app over its named pipe.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const help = `termix <command> [options]

  list-workspaces                     new-workspace [--name N] [--cwd DIR] [--shell ID] [--command C]
  select-workspace --workspace ID     close-workspace --workspace ID
  current-workspace                   rename-workspace NAME
  new-split <left|right|up|down> [--command C]
  new-surface [--shell ID] [--command C]  list-surfaces
  focus-surface --surface ID          close-surface [--surface ID]
  send [--surface ID] TEXT            send-key [--surface ID] <enter|tab|escape|backspace|up|down|left|right|ctrl-c>
  read-screen [--surface ID]
  notify --title T [--subtitle S] [--body B]
  list-notifications                  clear-notifications
  set-status KEY VALUE [--color #hex] clear-status KEY
  set-progress 0..1 [--label L]       clear-progress
  log [--level info|success|warning|error] MESSAGE
  open-browser URL                    browser eval JAVASCRIPT [--surface ID]
  workspace list|create|switch|close  terminal list|create|split|send|read
  agent list|status                   agent launch PROFILE [TASK]
  agent send --to ID TEXT             file open PATH[:LINE]
  workflow list|runs|cancel RUN       browser open URL
  claude-hook                         (reads a Claude Code hook event on stdin)
  hooks setup                         add Claude Code hooks to ~/.claude/settings.json

  --json                              raw JSON output
`;

function connection(): { pipe: string; token: string } | undefined {
  if (process.env.TERMIX_PIPE && process.env.TERMIX_TOKEN) return { pipe: process.env.TERMIX_PIPE, token: process.env.TERMIX_TOKEN };
  const file = process.env.TERMIX_CLI_CONFIG ?? path.join(process.env.APPDATA ?? '', 'Termix', 'cli.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return undefined; }
}

function request(method: string, params: Record<string, unknown>): Promise<unknown> {
  const c = connection();
  if (!c) return Promise.reject(new Error('Termix is not running'));
  return new Promise((resolve, reject) => {
    const socket = net.connect(c.pipe);
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('error', () => reject(new Error('cannot connect to Termix')));
    socket.on('connect', () => socket.write(`${JSON.stringify({ token: c.token, method, params })}\n`));
    socket.on('data', (d) => {
      buffer += d;
      if (!buffer.includes('\n')) return;
      socket.end();
      const reply = JSON.parse(buffer.split('\n')[0]);
      if (reply.error) reject(new Error(reply.error));
      else resolve(reply.result);
    });
  });
}

function parse(argv: string[]) {
  const flags: Record<string, string> = {};
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { words.push(...argv.slice(i + 1)); break; }
    if (a === '--json') flags.json = '1';
    else if (a.startsWith('--') && i + 1 < argv.length) flags[a.slice(2)] = argv[++i];
    else words.push(a);
  }
  return { flags, words };
}

async function readStdin() {
  let data = '';
  for await (const chunk of process.stdin) data += chunk;
  return data;
}

function setupHooks() {
  const file = path.join(os.homedir(), '.claude', 'settings.json');
  let settings: { hooks?: Record<string, { matcher?: string; hooks: { type: string; command: string }[] }[]> } = {};
  if (fs.existsSync(file)) {
    settings = JSON.parse(fs.readFileSync(file, 'utf8')); // throws rather than overwrite a file we cannot read
    fs.copyFileSync(file, `${file}.termix-backup`);
  }
  settings.hooks ??= {};
  const command = 'command -v termix >/dev/null 2>&1 && termix claude-hook || true';
  // PermissionRequest only answers when "inbox approvals" is on in Termix; otherwise it returns at once.
  for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'Stop', 'StopFailure', 'SessionEnd']) {
    const list = (settings.hooks[event] ??= []);
    if (!list.some((m) => m.hooks.some((h) => h.command === command))) list.push({ hooks: [{ type: 'command', command }] });
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`);
  console.log(`Claude Code hooks added to ${file}`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === 'help' || command === '--help') return console.log(help);
  if (command === 'hooks' && rest[0] === 'setup') return setupHooks();

  const { flags, words } = parse(rest);
  const params: Record<string, unknown> = {
    ...flags,
    words,
    cwd: flags.cwd ?? (command === 'file' ? process.cwd() : undefined),
    // Commands act on the calling terminal unless told otherwise.
    surface: flags.surface ?? process.env.TERMIX_SURFACE_ID,
    workspace: flags.workspace ?? process.env.TERMIX_WORKSPACE_ID,
  };

  if (command === 'claude-hook') {
    if (!process.env.TERMIX_SURFACE_ID) return; // not inside Termix
    try { params.event = JSON.parse(await readStdin()); } catch { return; }
    const out = await request(command, params).catch(() => undefined); // never break the agent
    if (out && typeof out === 'object') console.log(JSON.stringify(out));
    return;
  }

  const result = await request(command, params);
  if (flags.json) console.log(JSON.stringify(result, null, 2));
  else if (typeof result === 'string') console.log(result);
  else if (Array.isArray(result)) for (const r of result) console.log(Object.values(r as object).join('  '));
  else if (result !== undefined && result !== null) console.log(JSON.stringify(result));
}

main().catch((e) => { console.error(`termix: ${e.message}`); process.exitCode = 1; });
