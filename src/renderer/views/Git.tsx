import { useEffect, useState } from 'react';
import * as agentsApi from '../agents';
import * as store from '../store';
import { state, useStore } from '../store';
import { svc } from '../svc';
import { ask, Btn, confirm, report, View } from './common';

interface Status {
  root: string;
  head: string;
  files: { index: string; work: string; path: string }[];
  commits: { hash: string; author: string; when: string; subject: string }[];
  branches: string[];
}

export function Git() {
  useStore();
  const dirs = [...new Set(state.workspaces.flatMap((w) => Object.values(w.surfaces).map((s) => s.cwd)).filter(Boolean) as string[])];
  const [dir, setDir] = useState(store.focusedSurface()?.cwd ?? dirs[0] ?? '');
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState('');
  const [diff, setDiff] = useState({ title: '', text: '' });
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');

  const load = () => svc<Status>('gitStatus', dir).then((s) => { setStatus(s); setError(''); }, (e) => { setStatus(undefined); setError(e.message); });
  useEffect(() => { setDiff({ title: '', text: '' }); load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [dir]);

  const run = (action: string, arg = '', then?: () => void) => {
    setBusy(action);
    svc<string>('git', status!.root, action, arg).then((out) => { then?.(); if (['fetch', 'pull', 'push'].includes(action)) setDiff({ title: action, text: out || 'Done.' }); }, report).finally(() => { setBusy(''); load(); });
  };
  const show = (action: string, arg: string) => svc<string>('git', status!.root, action, arg).then((text) => setDiff({ title: arg, text: text || 'No textual difference (new or binary file).' }), report);

  // Agents whose terminal is inside this repository share one working directory.
  const sharing = [...agentsApi.agents.values()].filter((a) => !a.parentId && status && (store.ownerOf(a.surfaceId)?.surfaces[a.surfaceId]?.cwd ?? '').toLowerCase().startsWith(status.root.toLowerCase()));
  const staged = status?.files.filter((f) => f.index !== ' ' && f.index !== '?') ?? [];
  const unstaged = status?.files.filter((f) => f.work !== ' ') ?? [];
  const file = (f: Status['files'][number], isStaged: boolean) => (
    <div className="list-row" key={`${isStaged}${f.path}`} onClick={() => show(isStaged ? 'diffStaged' : 'diff', f.path)}>
      <span className="mark">{isStaged ? f.index : f.work === '?' ? 'U' : f.work}</span><span className="ellipsis">{f.path}</span><span className="spacer" />
      <Btn onClick={(e) => { e.stopPropagation(); run(isStaged ? 'unstage' : 'stage', f.path); }}>{isStaged ? 'Unstage' : 'Stage'}</Btn>
      {!isStaged && f.work !== '?' && <Btn danger onClick={(e) => { e.stopPropagation(); confirm('Discard changes?', `${f.path}\n\nUncommitted changes to this file are lost and cannot be recovered.`, () => run('discard', f.path)); }}>Discard</Btn>}
    </div>
  );

  return (
    <View title="Git" flush actions={<>
      <select value={dir} onChange={(e) => setDir(e.target.value)}>{dirs.map((d) => <option key={d} value={d}>{store.shortPath(d)}</option>)}</select>
      {status && <>
        <select value="" onChange={(e) => e.target.value && confirm('Switch branch?', `Switch to ${e.target.value}. Terminals and agents in this folder will see the other branch.`, () => run('switch', e.target.value))}>
          <option value="">Switch branch…</option>{status.branches.map((b) => <option key={b}>{b}</option>)}
        </select>
        <Btn onClick={() => ask('New branch name', '', (b) => b && run('newBranch', b))}>New branch</Btn>
        <Btn disabled={!!busy} onClick={() => run('fetch')}>Fetch</Btn>
        <Btn disabled={!!busy} onClick={() => run('pull')}>Pull</Btn>
        <Btn disabled={!!busy} onClick={() => confirm('Push?', `Push ${status.head} to its upstream.`, () => run('push'))}>Push</Btn>
        <Btn onClick={() => svc('openInEditor', status.root).catch(report)}>Open repository</Btn>
      </>}
    </>}>
      {!status ? <div className="empty">{error || 'Loading…'}</div> : (
        <div className="split-view list-detail">
          <div className="scroll pad">
            <div className="list-row"><b>{status.head}</b></div>
            {sharing.length > 1 && <p className="warning">{sharing.length} agents ({sharing.map((a) => a.name).join(', ')}) share this working directory and can overwrite each other's changes.</p>}
            {sharing.length === 1 && <p className="hint">Agent here: {sharing[0].name}</p>}
            <h2>Staged ({staged.length})</h2>{staged.map((f) => file(f, true))}
            <div className="toolbar">
              <input style={{ flex: 1 }} placeholder="Commit message" value={message} onChange={(e) => setMessage(e.target.value)} />
              <Btn primary disabled={!staged.length || !message.trim() || !!busy} onClick={() => run('commit', message, () => setMessage(''))}>Commit</Btn>
            </div>
            <h2>Changes ({unstaged.length})</h2>{unstaged.map((f) => file(f, false))}
            <h2>Recent commits</h2>
            {status.commits.map((c) => <div className="list-row" key={c.hash} onClick={() => show('show', c.hash)}><code>{c.hash}</code><span className="ellipsis">{c.subject}</span><span className="spacer" /><span className="muted">{c.when}</span></div>)}
          </div>
          <div className="detail">
            <h2>{diff.title}</h2>
            <pre className="output diff">{diff.text.split('\n').map((l, i) => <div key={i} className={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : l.startsWith('@@') ? 'hunk' : ''}>{l || ' '}</div>)}</pre>
          </div>
        </div>
      )}
    </View>
  );
}
