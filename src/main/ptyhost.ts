// Session host: owns the ConPTY processes in a separate background process so they outlive the window.
// Protocol: one JSON message per line over a named pipe, authenticated with a token from a file only this user can read.
import fs from 'node:fs';
import net from 'node:net';
import * as nodePty from 'node-pty';

const [pipe, tokenFile] = process.argv.slice(2);
const token = fs.readFileSync(tokenFile, 'utf8').trim();
const limit = 400_000;

interface Session { proc: nodePty.IPty; ring: string; shellId: string; cwd: string }
const sessions = new Map<string, Session>();
let client: net.Socket | undefined;
let idle: NodeJS.Timeout | undefined;

const send = (msg: object) => client?.write(`${JSON.stringify(msg)}\n`);

function watchIdle() {
  clearTimeout(idle);
  if (!client && !sessions.size) idle = setTimeout(() => process.exit(0), 30_000);
}

function kill(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  try { s.proc.kill(); } catch { /* already gone */ }
}

function handle(m: any) {
  const s = sessions.get(m.id);
  switch (m.type) {
    case 'spawn': {
      if (s) return send({ type: 'spawned', req: m.req, pid: s.proc.pid, shellId: s.shellId, cwd: s.cwd, attached: true, replay: s.ring });
      try {
        const proc = nodePty.spawn(m.file, m.args, { name: 'xterm-256color', cols: m.cols, rows: m.rows, cwd: m.cwd, env: m.env, useConpty: true });
        const session: Session = { proc, ring: '', shellId: m.shellId, cwd: m.cwd };
        sessions.set(m.id, session);
        proc.onData((data) => {
          session.ring = (session.ring + data).slice(-limit);
          send({ type: 'data', id: m.id, data });
        });
        proc.onExit(({ exitCode }) => {
          if (sessions.get(m.id) !== session) return;
          sessions.delete(m.id);
          send({ type: 'exit', id: m.id, code: exitCode });
          watchIdle();
        });
        send({ type: 'spawned', req: m.req, pid: proc.pid, shellId: m.shellId, cwd: m.cwd });
      } catch (err) {
        send({ type: 'spawned', req: m.req, error: String(err) });
      }
      return;
    }
    case 'write': s?.proc.write(m.data); return;
    case 'resize': try { s?.proc.resize(m.cols, m.rows); } catch { /* already gone */ } return;
    case 'kill': kill(m.id); return;
    case 'list': return send({ type: 'list', req: m.req, sessions: [...sessions].map(([id, x]) => ({ id, pid: x.proc.pid })) });
    case 'shutdown': for (const id of [...sessions.keys()]) kill(id); setTimeout(() => process.exit(0), 200); return;
  }
}

const server = net.createServer((socket) => {
  let buffer = '';
  let authed = false;
  socket.setEncoding('utf8');
  socket.on('error', () => {});
  socket.on('close', () => { if (client === socket) client = undefined; watchIdle(); });
  socket.on('data', (chunk) => {
    buffer += chunk;
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      let m: any;
      try { m = JSON.parse(line); } catch { return socket.destroy(); }
      if (!authed) {
        if (m.token !== token) return socket.destroy();
        authed = true;
        client?.destroy();
        client = socket;
        clearTimeout(idle);
        continue;
      }
      handle(m);
    }
  });
});
server.on('error', () => process.exit(0)); // another host already serves this pipe
server.listen(pipe, watchIdle);
