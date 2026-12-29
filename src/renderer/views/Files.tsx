// File explorer and lightweight editor.
import { FileIcon, Icon } from '../ui/icons';
import { autocompletion } from '@codemirror/autocomplete';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json, jsonParseLinter } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { linter, lintGutter } from '@codemirror/lint';
import { search } from '@codemirror/search';
import { EditorState, Extension } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { keymap } from '@codemirror/view';
import { basicSetup, EditorView } from 'codemirror';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { data, save } from '../data';
import * as store from '../store';
import { emit, MenuItem, state, useStore } from '../store';
import { svc } from '../svc';
import { isDark } from '../terminals';
import { bridge } from '../bridge';
import { ask, Btn, confirm, menu, report, View } from './common';
import { Select } from './controls';

interface Entry { name: string; path: string; dir: boolean }
interface Doc { path: string; kind: string; text: string; saved: string; mtime: number; state?: EditorState; preview?: boolean }

const docs: Doc[] = [];
let current = '';
const expanded = new Set<string>();
const listings = new Map<string, Entry[]>();
let gitMarks: Record<string, string> = {};

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const parent = (p: string) => p.replace(/[\\/][^\\/]+$/, '');
const roots = () => [...new Set([...data.roots, ...state.workspaces.map((w) => w.cwd)])].filter(Boolean);

const languages: Record<string, () => Extension> = {
  js: () => javascript(), jsx: () => javascript({ jsx: true }), ts: () => javascript({ typescript: true }), tsx: () => javascript({ typescript: true, jsx: true }),
  mjs: () => javascript(), cjs: () => javascript(), json: () => [json(), linter(jsonParseLinter()), lintGutter()], md: () => markdown(), py: () => python(),
  html: () => html(), css: () => css(), rs: () => rust(), yml: () => yaml(), yaml: () => yaml(), xml: () => xml(), svg: () => xml(),
};

async function load(dir: string) {
  try { listings.set(dir, await svc<Entry[]>('list', dir)); } catch { listings.set(dir, []); }
  emit(false);
}

async function marks(dir: string) {
  try {
    const g = await svc<{ root: string; files: { index: string; work: string; path: string }[] }>('gitStatus', dir);
    for (const f of g.files) gitMarks[`${g.root}\\${f.path.replace(/\//g, '\\')}`.toLowerCase()] = (f.work !== ' ' ? f.work : f.index).replace('?', 'U');
    emit(false);
  } catch { /* not a repository */ }
}

async function open(path: string, line?: number) {
  let doc = docs.find((d) => d.path === path);
  if (!doc) {
    const file = await svc<{ kind: string; text?: string; mtime: number }>('read', path);
    doc = { path, kind: file.kind, text: file.text ?? '', saved: file.text ?? '', mtime: file.mtime };
    docs.push(doc);
  }
  current = path;
  doc.preview = false;
  emit(false);
  if (line) setTimeout(() => goto(line), 60);
}

let view: EditorView | undefined;
function goto(line: number) {
  if (!view) return;
  const l = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
  view.dispatch({ selection: { anchor: l.from }, effects: EditorView.scrollIntoView(l.from, { y: 'center' }) });
  view.focus();
}

async function saveDoc(doc: Doc) {
  try {
    doc.mtime = await svc<number>('write', doc.path, doc.text, doc.mtime);
    doc.saved = doc.text;
    emit(false);
  } catch (e) { report(e); }
}

function Editor({ doc }: { doc: Doc }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const ext = doc.path.split('.').pop()!.toLowerCase();
    const extensions: Extension[] = [
      basicSetup, search({ top: true }), autocompletion(),
      keymap.of([{ key: 'Mod-s', run: () => { saveDoc(doc); return true; } }]),
      languages[ext]?.() ?? [],
      isDark() ? oneDark : [],
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        const dirty = doc.text !== doc.saved;
        doc.text = u.state.doc.toString();
        doc.state = u.state;
        if (dirty !== (doc.text !== doc.saved)) emit(false);
      }),
    ];
    view = new EditorView({ state: doc.state ?? EditorState.create({ doc: doc.text, extensions }), parent: host.current! });
    return () => { doc.state = view!.state; view!.destroy(); view = undefined; };
  }, [doc]);
  return <div className="cm-host" ref={host} />;
}

/** Headings, lists, code and emphasis; everything is rendered as text nodes, never as HTML. */
function Markdown({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const inline = (s: string) => s.split(/(`[^`]+`|\*\*[^*]+\*\*)/).map((p, i) => p.startsWith('`') ? <code key={i}>{p.slice(1, -1)}</code> : p.startsWith('**') ? <b key={i}>{p.slice(2, -2)}</b> : p);
  let code: string[] | null = null;
  text.split('\n').forEach((line, i) => {
    if (line.startsWith('```')) {
      if (code) { out.push(<pre className="output" key={i}>{code.join('\n')}</pre>); code = null; } else code = [];
    } else if (code) code.push(line);
    else if (/^#{1,6}\s/.test(line)) { const n = line.indexOf(' '); const H = `h${Math.min(n, 4)}` as 'h1'; out.push(<H key={i}>{inline(line.slice(n + 1))}</H>); }
    else if (/^\s*[-*]\s/.test(line)) out.push(<li key={i}>{inline(line.replace(/^\s*[-*]\s/, ''))}</li>);
    else if (line.trim()) out.push(<p key={i}>{inline(line)}</p>);
  });
  return <div className="markdown">{out}</div>;
}

function refresh(dir: string) { load(dir); gitMarks = {}; roots().forEach(marks); }

function entryMenu(e: Entry): MenuItem[] {
  const dir = e.dir ? e.path : parent(e.path);
  const make = (kind: 'File' | 'Folder') => ({ label: `New ${kind}…`, run: () => ask(`New ${kind.toLowerCase()}`, '', (name) => {
    if (name) svc('create', `${dir}\\${name}`, kind === 'Folder').then(() => { expanded.add(dir); refresh(dir); }, report);
  }) });
  return [
    make('File'), make('Folder'), {},
    { label: 'Rename…', run: () => ask('Rename', e.name, (name) => { if (name && name !== e.name) svc('rename', e.path, `${parent(e.path)}\\${name}`).then(() => refresh(parent(e.path)), report); }) },
    { label: 'Delete…', run: () => confirm('Move to Recycle Bin?', e.path, () => svc('trash', e.path).then(() => refresh(parent(e.path)), report)) },
    {},
    { label: 'Open in External Editor', run: () => svc('openInEditor', e.path).catch(report) },
    { label: 'Show in Explorer', run: () => svc('reveal', e.path) },
    { label: 'Open Terminal Here', run: () => { state.view = 'workspace'; store.addSurface('terminal', { cwd: dir }); } },
    { label: 'Copy Path', run: () => bridge.send('clipboard:write', e.path) },
  ];
}

function Tree({ dir, depth }: { dir: string; depth: number }) {
  return <>{(listings.get(dir) ?? []).map((e) => {
    const mark = gitMarks[e.path.toLowerCase()];
    return (
      <div key={e.path}>
        <div
          className={`tree-row ${current === e.path ? 'picked' : ''} ${mark ? 'changed' : ''}`} style={{ paddingLeft: 8 + depth * 14 }}
          draggable
          onDragStart={(ev) => ev.dataTransfer.setData('text/path', e.path)}
          onDragOver={(ev) => { if (e.dir) ev.preventDefault(); }}
          onDrop={(ev) => {
            const from = ev.dataTransfer.getData('text/path');
            if (!from || !e.dir || parent(from) === e.path || e.path.startsWith(from)) return;
            confirm('Move?', `${from}\n→ ${e.path}`, () => svc('rename', from, `${e.path}\\${base(from)}`).then(() => { refresh(parent(from)); load(e.path); }, report));
          }}
          onClick={() => {
            if (!e.dir) return void open(e.path).catch(report);
            if (expanded.delete(e.path)) emit(false);
            else { expanded.add(e.path); load(e.path); }
          }}
          onContextMenu={(ev) => menu(ev, entryMenu(e))}
        >
          <span className="tree-icon">{e.dir ? <Icon name={expanded.has(e.path) ? 'chevron-down' : 'chevron-right'} /> : <FileIcon name={e.name} />}</span>
          <span className="ellipsis">{e.name}</span>
          {mark && <span className="mark">{mark}</span>}
        </div>
        {e.dir && expanded.has(e.path) && <Tree dir={e.path} depth={depth + 1} />}
      </div>
    );
  })}</>;
}

const projectFor = (dir: string) => state.projects.find((p) => p.dir && dir.toLowerCase().startsWith(p.dir.toLowerCase()));
const rootName = (dir: string) => { const p = projectFor(dir); return p?.dir.toLowerCase() === dir.toLowerCase() ? p.name : store.shortPath(dir); };

export function Files() {
  useStore();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Entry[]>([]);
  const [root, setRoot] = useState('');
  const list = roots();
  const active = list.includes(root) ? root : store.active().cwd;
  const doc = docs.find((d) => d.path === current);
  useEffect(() => { refresh(active); }, [active]);
  useEffect(() => {
    if (!state.openFile) return;
    const { path, line } = state.openFile;
    state.openFile = null;
    open(path, line).catch(report);
  }, [state.openFile]);
  useEffect(() => {
    const t = setTimeout(() => (query ? svc<Entry[]>('fileSearch', active, query).then(setFound) : setFound([])), 200);
    return () => clearTimeout(t);
  }, [query, active]);
  const close = (d: Doc) => {
    const go = () => { docs.splice(docs.indexOf(d), 1); if (current === d.path) current = docs.at(-1)?.path ?? ''; emit(false); };
    if (d.text !== d.saved) confirm('Discard unsaved changes?', d.path, go); else go();
  };
  const markdownDoc = doc?.path.toLowerCase().endsWith('.md');
  return (
    <View title="Files" flush actions={<>
      <i className="project-dot" style={{ background: projectFor(active)?.color ?? 'var(--text-3)' }} />
      <Select label="Folder" value={active} change={setRoot} options={list.map((r): [string, string] => [r, rootName(r)])} />
      <button type="button" className="icon-btn" title="Add folder" aria-label="Add folder" onClick={() => bridge.invoke<string | undefined>('dialog:folder').then((p) => { if (!p) return; data.roots = [...new Set([...data.roots, p])]; save('roots'); setRoot(p); })}><Icon name="new-folder" size={15} /></button>
      {data.roots.includes(active) && <button type="button" className="icon-btn" title="Remove folder from this list" aria-label="Remove folder from this list" onClick={() => { data.roots = data.roots.filter((r) => r !== active); save('roots'); }}><Icon name="close" size={15} /></button>}
      <button type="button" className="icon-btn" title="Refresh" aria-label="Refresh" onClick={() => { listings.clear(); refresh(active); expanded.forEach(load); }}><Icon name="refresh" size={15} /></button>
    </>}>
      <div className="files">
        <div className="tree" onContextMenu={(e) => menu(e, entryMenu({ name: base(active), path: active, dir: true }))}>
          <label className="tree-search"><Icon name="search" size={13} /><input placeholder="Find file" aria-label="Find file" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
          {query
            ? found.map((f) => <div key={f.path} className="tree-row" onClick={() => !f.dir && open(f.path).catch(report)}><span className="tree-icon"><FileIcon name={f.name} /></span><span className="ellipsis">{f.name}</span><small className="ellipsis">{parent(f.path).slice(active.length + 1)}</small></div>)
            : <Tree dir={active} depth={0} />}
        </div>
        <div className="editor">
          <div className="editor-tabs">
            {docs.map((d) => (
              <div key={d.path} className={`tab ${d.path === current ? 'active' : ''}`} title={d.path} onClick={() => { current = d.path; emit(false); }}>
                <FileIcon name={base(d.path)} /><span className="ellipsis">{base(d.path)}{d.text !== d.saved ? ' •' : ''}</span>
                <button className="tab-close" onClick={(e) => { e.stopPropagation(); close(d); }}><Icon name="close" size={14} /></button>
              </div>
            ))}
            <span className="spacer" />
            {doc && markdownDoc && <Btn onClick={() => { doc.preview = !doc.preview; emit(false); }}>{doc.preview ? 'Source' : 'Preview'}</Btn>}
            {doc?.kind === 'text' && <Btn onClick={() => saveDoc(doc)} disabled={doc.text === doc.saved}>Save</Btn>}
            {doc && <Btn onClick={() => svc('openInEditor', doc.path).catch(report)}>Open externally</Btn>}
          </div>
          {doc && <div className="crumbs" title={doc.path}>{(doc.path.startsWith(active) ? [base(active), ...doc.path.slice(active.length).split(/[\\/]/).filter(Boolean)] : [doc.path]).map((part, i) => <span key={i}>{i > 0 && <Icon name="chevron-right" size={11} />}{part}</span>)}</div>}
          {!doc && <div className="empty">Select a file. Ctrl+click “file:line” in a terminal to open it here.</div>}
          {doc?.kind === 'text' && (doc.preview ? <Markdown text={doc.text} /> : <Editor key={doc.path} doc={doc} />)}
          {doc?.kind === 'image' && <div className="image"><img src={doc.text} alt={base(doc.path)} /></div>}
          {(doc?.kind === 'binary' || doc?.kind === 'large') && <div className="empty">{doc.kind === 'large' ? 'File is over 5 MB.' : 'Binary file.'} Use “Open externally”.</div>}
        </div>
      </div>
    </View>
  );
}
