// Codebase: every folder, file and declaration read from disk, what imports what, the notes on each and who
// changed it. Terminals read the same things with `termix code` and `termix memory`.
import { useCallback, useEffect, useRef, useState } from 'react';
import { codeLinks, codeTree, CodeFile, ROOT } from '../codeModel';
import * as store from '../store';
import { useStore } from '../store';
import { svc } from '../svc';
import { Icon } from '../ui/icons';
import { BOX, place, Placed } from '../workflowModel';
import { ask, Btn, clock, report, View } from './common';
import { fitTo, Surface, useCamera } from './Surface';

interface Note { id: string; scope: string; kind: string; text: string; author: string; time: number }
interface Edit { surface: string; path: string; time: number; who: string }
interface Part { id: string; label: string; kind: string; detail: string; hidden: boolean }

const RECENT = 30 * 60 * 1000;
/** Open folders and files per project. */
const opened = new Map<string, Set<string>>();

export function Codebase() {
  useStore();
  const project = store.activeProject();
  const [files, setFiles] = useState<CodeFile[] | null>(null);
  const [notes, setNotes] = useState<Note[]>([]);
  const [edits, setEdits] = useState<Edit[]>([]);
  const [parts, setParts] = useState<Part[]>([]);
  const [doc, setDoc] = useState<{ busy?: boolean; aiAt?: number; aiError?: string }>({});
  const [error, setError] = useState('');
  const [picked, setPicked] = useState('');
  const [query, setQuery] = useState('');
  const [, set] = useState(0);
  const ref = useRef<HTMLDivElement>(null);
  const current = useRef(project.id);
  current.current = project.id;
  const fitted = useRef('');
  const [camera, setCamera] = useCamera(`code:${project.id}`);

  const load = useCallback(async () => {
    const id = current.current;
    if (document.hidden) return;
    try {
      const [index, memory, changed, map] = await Promise.all([
        svc<{ files: CodeFile[] }>('codeIndex', id), svc<Note[]>('memoryList', id, ''), svc<Edit[]>('codeEdits', id), svc<{ nodes: Part[]; busy?: boolean; aiAt?: number; aiError?: string }>('mapGet', id, false),
      ]);
      if (current.current !== id) return;
      setFiles(index.files); setNotes(memory); setEdits(changed); setParts(map.nodes.filter((n) => n.kind === 'component' && !n.hidden)); setDoc(map); setError('');
    } catch (e) { if (current.current === id) setError((e as Error).message); }
  }, []);
  useEffect(() => {
    setFiles(null); setPicked(''); setQuery('');
    load();
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
  }, [project.id, load]);

  const tree = files ? codeTree(project.name, files) : [];
  let open = opened.get(project.id);
  if (!open && files) open = opened.set(project.id, new Set(files.length < 40 ? tree.filter((n) => n.kind === 'group').map((n) => n.id) : [])).get(project.id)!;
  const folded = new Set(tree.filter((n) => n.id !== ROOT && !open?.has(n.id)).map((n) => n.id));
  const board = place(tree, folded);
  const at = new Map(board.nodes.map((n) => [n.id, n]));
  const file = files?.find((f) => f.path === picked);
  const usedBy = file ? files!.filter((f) => f.imports.includes(file.path)).map((f) => f.path) : [];
  const recent = new Map<string, Set<string>>();
  for (const e of edits) if (Date.now() - e.time < RECENT) (recent.get(e.path) ?? recent.set(e.path, new Set()).get(e.path)!).add(e.surface);
  const conflicts = [...recent].filter(([, who]) => who.size > 1).map(([path]) => path);
  const noted = (path: string) => notes.filter((n) => n.text.includes(path));
  const links = files ? codeLinks(files, new Set(at.keys())) : [];
  const near = picked && at.has(picked) ? new Set([picked, ...links.flatMap((l) => (l.from === picked ? [l.to] : l.to === picked ? [l.from] : []))]) : null;
  const matches = query.trim() && files ? files.flatMap((f) => [
    ...(f.path.toLowerCase().includes(query.toLowerCase()) ? [{ path: f.path, label: f.path }] : []),
    ...f.symbols.filter((s) => s.name.toLowerCase().includes(query.toLowerCase())).map((s) => ({ path: f.path, label: `${s.name} · ${f.path}` })),
  ]).slice(0, 40) : [];

  const fit = () => { const next = fitTo(ref.current, board.width, board.height); if (next) setCamera(next); };
  useEffect(() => { if (files && fitted.current !== project.id) { fitted.current = project.id; requestAnimationFrame(fit); } });
  const toggle = (id: string) => { if (!open!.delete(id)) open!.add(id); set((n) => n + 1); };
  /** Opens the folders above a path and selects it. */
  const show = (path: string) => {
    const seg = path.split('/');
    for (let i = 1; i < seg.length; i++) open!.add(seg.slice(0, i).join('/'));
    setPicked(path); setQuery('');
    requestAnimationFrame(() => {
      const r = ref.current?.getBoundingClientRect();
      const n = place(tree, new Set(tree.filter((x) => x.id !== ROOT && !open!.has(x.id)).map((x) => x.id))).nodes.find((x) => x.id === path);
      if (r && n) setCamera({ zoom: 1, x: r.width / 2 - n.x - BOX.w / 2, y: r.height / 2 - n.y });
    });
  };
  const addNote = (path: string) => ask(`Note on ${path}`, '', (text) => { if (text.trim()) svc('memoryAdd', project.id, 'project', 'architecture', `${path}: ${text.trim()}`).then(load, report); });
  const line = (a: Placed, b: Placed) => {
    const y1 = a.y + BOX.h / 2, y2 = b.y + BOX.h / 2;
    // Same column: go round on the right rather than through the cards.
    if (a.x === b.x) return `M ${a.x + BOX.w} ${y1} C ${a.x + BOX.w + 46} ${y1} ${b.x + BOX.w + 46} ${y2} ${b.x + BOX.w} ${y2}`;
    const forward = b.x > a.x, x1 = forward ? a.x + BOX.w : a.x, x2 = forward ? b.x : b.x + BOX.w, bend = (x2 - x1) / 2;
    return `M ${x1} ${y1} C ${x1 + bend} ${y1} ${x2 - bend} ${y2} ${x2} ${y2}`;
  };
  const jump = (path: string) => <button type="button" className="map-rel" key={path} onClick={() => show(path)}><span className="ellipsis">{path}</span></button>;

  return (
    <View flush title="Codebase" actions={<>
      <span className="wf-summary">{files && <span>{files.length} files · {files.reduce((n, f) => n + f.imports.length, 0)} imports</span>}{conflicts.length > 0 && <span className="s-blocked"><i />{conflicts.length} possible conflict{conflicts.length === 1 ? '' : 's'}</span>}</span>
      <Btn onClick={() => { opened.delete(project.id); opened.set(project.id, new Set()); set((n) => n + 1); }}>Collapse all</Btn>
      <Btn onClick={load}><Icon name="reload" size={13} />Rescan</Btn>
      <span className="doc-status" title={doc.aiError}>
        <Icon name="claude" size={12} />
        {doc.busy ? 'Claude is documenting…' : doc.aiError ? 'Documentation failed' : doc.aiAt ? `Documented ${clock(doc.aiAt)}` : project.autoDocs ? 'Not documented yet' : 'Automatic documentation off'}
      </span>
      <Btn onClick={fit} title="Fit everything on screen"><Icon name="zoom" size={14} />Fit</Btn>
    </>}>
      {error && <div className="map-error" role="alert">{error}</div>}
      <div className="wf-wrap">
        <Surface camera={camera} setCamera={setCamera} hostRef={ref} focusing={!!near && near.size > 1} onBlank={() => setPicked('')} onKey={(k) => { if (k === 'Escape') setPicked(''); }}>
          <svg className="wf-edges" width={board.width + 80} height={board.height + 40}>
            {board.nodes.filter((n) => n.parent !== undefined && at.has(n.parent)).map((n) => <path key={`tree:${n.id}`} className="wf-tree" style={{ d: `path("${line(at.get(n.parent!)!, n)}")` }} />)}
            {links.map((l) => <path key={`${l.from}>${l.to}`} className={`wf-edge import ${picked === l.from || picked === l.to ? 'lit' : ''}`} style={{ d: `path("${line(at.get(l.from)!, at.get(l.to)!)}")` }}><title>{`${l.from} imports ${l.to}${l.count > 1 ? ` (${l.count})` : ''}`}</title></path>)}
          </svg>
          {board.nodes.map((n) => {
            const hot = n.kind === 'code' && recent.get(n.id);
            const count = n.kind === 'code' ? noted(n.id).length : 0;
            return (
              <div key={n.id} className={`wf-node k-${n.kind === 'task' ? 'symbol' : n.kind} s-${hot ? (hot.size > 1 ? 'blocked' : 'active') : 'idle'} ${picked === n.id ? 'on' : ''} ${near?.has(n.id) ? 'near' : ''}`}
                style={{ left: n.x, top: n.y, width: BOX.w, height: BOX.h }} title={n.id === ROOT ? n.label : n.id}>
                <button type="button" className="wf-body" onClick={() => setPicked(n.id)} onDoubleClick={() => n.children && n.id !== ROOT && toggle(n.id)}>
                  <span className="wf-icon"><Icon name={n.kind === 'group' || n.kind === 'project' ? 'folder' : 'code'} size={14} /></span>
                  <span className="wf-text"><b className="ellipsis">{n.label}</b><small className="ellipsis">{n.detail}{count > 0 && ` · ${count} note${count === 1 ? '' : 's'}`}</small></span>
                  <i className="wf-dot" />
                </button>
                {n.children > 0 && n.id !== ROOT && (
                  <button type="button" className="wf-fold wf-pick" aria-expanded={!folded.has(n.id)} aria-label={`${folded.has(n.id) ? 'Expand' : 'Collapse'} ${n.label}`} onClick={() => toggle(n.id)}>
                    {folded.has(n.id) ? n.children : <Icon name="chevron-down" size={11} />}
                  </button>
                )}
              </div>
            );
          })}
        </Surface>
        <aside className="wf-side">
          <div className="wf-pane">
            <input type="search" aria-label="Find a file or declaration" placeholder="Find a file, function or class" value={query} onChange={(e) => setQuery(e.target.value)} />
            {matches.map((m, i) => <button type="button" className="map-rel" key={i} onClick={() => show(m.path)}><span className="ellipsis">{m.label}</span></button>)}
            {!query.trim() && (file ? <>
              <h2>{file.path}</h2>
              <p className="map-detail">{file.lines} line{file.lines === 1 ? '' : 's'}{recent.get(file.path) ? ` · changed recently by ${[...new Set(edits.filter((e) => e.path === file.path && Date.now() - e.time < RECENT).map((e) => e.who))].join(', ')}` : ''}</p>
              <div className="map-do"><Btn primary onClick={() => addNote(file.path)}>Add note</Btn><Btn onClick={() => svc('reveal', `${project.dir}/${file.path}`)}>Show in Explorer</Btn></div>
              {noted(file.path).map((n) => <div className="map-note" key={n.id}><span><b>{n.kind}</b> · {n.author} · {clock(n.time)}</span><p>{n.text}</p></div>)}
              {file.imports.length > 0 && <><h3>Imports</h3>{file.imports.map(jump)}</>}
              {usedBy.length > 0 && <><h3>Imported by</h3>{usedBy.map(jump)}</>}
              {file.symbols.length > 0 && <><h3>Declares</h3>{file.symbols.map((s) => <div className="wf-symbol" key={`${s.name}:${s.line}`}><span className="ellipsis">{s.name}</span><small>{s.kind} · {s.line}</small></div>)}</>}
            </> : picked && picked !== ROOT && at.has(picked) ? <>
              <h2>{picked}</h2>
              <p className="map-detail">{at.get(picked)!.detail}</p>
              <div className="map-do"><Btn primary onClick={() => addNote(picked)}>Add note</Btn></div>
              {noted(picked).map((n) => <div className="map-note" key={n.id}><span><b>{n.kind}</b> · {clock(n.time)}</span><p>{n.text}</p></div>)}
            </> : <>
              <p className="map-detail">Dashed lines are imports. Pick a file to see what it declares, what it depends on and what depends on it.</p>
              {conflicts.length > 0 && <><h3>Possible conflicts</h3>{conflicts.map(jump)}</>}
              {edits.length > 0 && <><h3>Recently changed by agents</h3>{edits.slice(0, 8).map((e) => <button type="button" className="map-rel" key={`${e.surface}:${e.path}`} onClick={() => show(e.path)}><span className="ellipsis">{e.path}</span><small>{clock(e.time)}</small></button>)}</>}
              {parts.length > 0 && <><h3>Architecture</h3>{parts.map((p) => <div className="map-note" key={p.id}><span><b>{p.label}</b></span><p>{p.detail}</p></div>)}</>}
              <h3>Project documentation</h3>
              {notes.filter((n) => n.scope === 'project').slice(0, 30).map((n) => <div className="map-note" key={n.id}><span><b>{n.kind}</b> · {n.author} · {clock(n.time)}</span><p>{n.text}</p></div>)}
              {!notes.some((n) => n.scope === 'project') && <p className="map-detail">Nothing written yet. Agents add notes with termix memory add.</p>}
            </>)}
          </div>
        </aside>
      </div>
    </View>
  );
}
