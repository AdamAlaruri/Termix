// What the map shows beside itself: one part's details and notes, the review of Claude's proposal, and the history.
import { useState } from 'react';
import { Icon } from '../ui/icons';
import { Btn, clock } from './common';
import { Tabs } from './controls';

export interface Note { id: string; kind: string; text: string; author: string; time: number }
export interface MapNode {
  id: string; label: string; kind: string; detail: string; parent?: string | null; status: string; color?: string | null;
  note: string; x: number; y: number; origin: string; edited: string[]; locked: boolean; hidden: boolean;
  confidence: string; notes: Note[];
}
export interface MapEdge { id: string; from: string; to: string; label: string; origin: string; removed: boolean; confidence: string }
export interface Proposal { time: number; changes: string[] }
export interface Change { time: number; by: string; summary: string }

export const sourceOf = (n: MapNode) => (n.locked ? 'Locked' : n.origin === 'user' ? 'Added by you' : n.edited.length ? 'Edited by you' : 'Generated');
export const confidenceOf = (n: { confidence?: string; origin: string }) => (n.origin === 'user' ? 'yours' : n.confidence || 'verified');
const meaning: Record<string, string> = {
  verified: 'Read from the files in this folder.',
  inferred: 'Claude’s reading of names and structure; not confirmed.',
  unknown: 'Not inspected yet.',
  yours: 'Added by you.',
};
const noteKinds = ['observation', 'decision', 'dependency', 'limitation', 'attention', 'detail', 'investigation'] as const;
type NoteKind = typeof noteKinds[number];

export function NodePanel({ node, nodes, edges, pick, close, edit, open, openLabel, rename }: {
  node: MapNode; nodes: MapNode[]; edges: MapEdge[]; pick: (id: string) => void; close: () => void;
  edit: (change: Record<string, unknown>) => void; open?: () => void; openLabel: string; rename: () => void;
}) {
  const [text, setText] = useState('');
  const [kind, setKind] = useState<NoteKind>('observation');
  const name = (id: string) => nodes.find((n) => n.id === id);
  const links = edges.filter((e) => !e.removed && (e.from === node.id || e.to === node.id));
  const inside = nodes.filter((n) => n.parent === node.id);
  const level = confidenceOf(node);
  const add = () => { if (text.trim()) { edit({ op: 'note', id: node.id, kind, text }); setText(''); } };
  return (
    <aside className="map-side" aria-label="Details">
      <header>
        <div><h2>{node.label}</h2><span className="muted">{node.kind} · {sourceOf(node)}</span></div>
        <button type="button" className="icon-btn" aria-label="Close details" onClick={close}><Icon name="close" size={14} /></button>
      </header>
      <p className={`confidence c-${level}`} title={meaning[level]}><i />{level}<span>{meaning[level]}</span></p>
      {node.detail && <p className="map-detail">{node.detail}</p>}
      <div className="map-do">
        {open && <Btn primary onClick={open}>{openLabel}</Btn>}
        <Btn onClick={rename}>Rename</Btn>
        <Btn onClick={() => edit({ op: 'lock', id: node.id, locked: !node.locked })}>{node.locked ? 'Unlock' : 'Lock'}</Btn>
        <Btn onClick={() => { edit({ op: 'hide', id: node.id, hidden: true }); close(); }}>Hide</Btn>
      </div>

      <h3>Notes</h3>
      {node.note && <div className="map-note"><p>{node.note}</p></div>}
      {node.notes.map((n) => (
        <div className={`map-note n-${n.kind}`} key={n.id}>
          <span><b>{n.kind}</b> · {n.author === 'claude' ? 'Claude' : 'You'} · {clock(n.time)}</span>
          <button type="button" className="icon-btn" aria-label="Remove note" onClick={() => edit({ op: 'unnote', id: node.id, note: n.id })}><Icon name="close" size={12} /></button>
          <p>{n.text}</p>
        </div>
      ))}
      <div className="map-note-new">
        <textarea rows={2} aria-label="New note" placeholder="Add a note…" value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); } }} />
        {text && <><Tabs label="Kind of note" value={kind} change={setKind} options={noteKinds.map((k) => [k, k])} /><Btn primary onClick={add}>Add note</Btn></>}
      </div>

      {links.length > 0 && <>
        <h3>Connections</h3>
        {links.map((e) => {
          const out = e.from === node.id, other = name(out ? e.to : e.from);
          if (!other) return null;
          return (
            <button type="button" className="map-rel" key={e.id} onClick={() => pick(other.id)} title={e.confidence === 'inferred' ? 'Inferred' : 'Verified'}>
              <Icon name={out ? 'forward' : 'back'} size={12} /><span className="ellipsis">{other.label}</span><small>{e.label}{e.confidence === 'inferred' ? ' · inferred' : ''}</small>
            </button>
          );
        })}
      </>}
      {inside.length > 0 && <>
        <h3>Contains</h3>
        {inside.slice(0, 30).map((n) => <button type="button" className="map-rel" key={n.id} onClick={() => pick(n.id)}><span className="ellipsis">{n.label}</span><small>{n.kind}</small></button>)}
      </>}
    </aside>
  );
}

export function HistoryPanel({ history, close }: { history: Change[]; close: () => void }) {
  return (
    <aside className="map-side" aria-label="Map history">
      <header><div><h2>History</h2><span className="muted">How this map has changed</span></div><button type="button" className="icon-btn" aria-label="Close history" onClick={close}><Icon name="close" size={14} /></button></header>
      {[...history].reverse().map((c, i) => <div className="map-change" key={`${c.time}-${i}`}><span>{c.by === 'claude' ? 'Claude' : c.by === 'you' ? 'You' : 'Scan'} · {clock(c.time)}</span><p>{c.summary}</p></div>)}
      {!history.length && <p className="map-detail">Changes to the structure, accepted updates and notes are listed here.</p>}
    </aside>
  );
}

export function Review({ proposal, edit }: { proposal: Proposal; edit: (change: Record<string, unknown>) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="map-review" role="region" aria-label="Proposed changes">
      <div>
        <Icon name="claude" size={14} />
        <span>Claude proposes {proposal.changes.length} change{proposal.changes.length === 1 ? '' : 's'}</span>
        <button type="button" className="link-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Review'}</button>
        <span className="spacer" />
        <Btn primary onClick={() => edit({ op: 'accept' })}>Accept</Btn>
        <Btn onClick={() => edit({ op: 'reject' })}>Discard</Btn>
      </div>
      {open && <ul>{proposal.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>}
    </div>
  );
}
