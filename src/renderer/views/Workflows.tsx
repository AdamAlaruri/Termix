import { useState } from 'react';
import type { Workflow, WorkflowRun, WorkflowTask } from '../../shared/types';
import { data, save } from '../data';
import { uid } from '../layout';
import * as store from '../store';
import { state, useStore } from '../store';
import { svc } from '../svc';
import { ask, Btn, clock, confirm, duration, report, View } from './common';

const task = (title: string): WorkflowTask => ({ id: uid(), title, kind: 'agent', input: '', deps: [], retries: 0 });
let selected = '';

function start(w: Workflow, cwd: string) {
  const empty = w.tasks.find((t) => !t.input.trim());
  if (empty) return report(`"${empty.title}" has no prompt or command.`);
  confirm(`Run "${w.name}"?`, `${w.tasks.map((t) => `• ${t.title} (${t.kind}): ${t.input.slice(0, 90)}`).join('\n')}\n\nFolder: ${cwd}`, () => svc('workflowStart', w, cwd).catch(report));
}

function Editor({ w }: { w: Workflow }) {
  const [cwd, setCwd] = useState(store.focusedSurface()?.cwd ?? state.home);
  const update = () => save('workflows');
  const mode = (name: string) => {
    const t = w.tasks;
    if (name === 'sequential' || name === 'pipeline') t.forEach((x, i) => {
      x.deps = i ? [t[i - 1].id] : [];
      if (name === 'pipeline' && i && !x.input.includes('{{prev}}')) x.input = `${x.input}\n\nInput from the previous step:\n{{prev}}`;
    });
    if (name === 'parallel') t.forEach((x) => { x.deps = []; });
    if (name === 'hierarchical' && t.length > 1) {
      // Workers run in parallel; the first task is the manager and receives their results.
      const [manager, ...workers] = t;
      workers.forEach((x) => { x.deps = []; });
      manager.deps = workers.map((x) => x.id);
      if (!manager.input.includes('{{prev}}')) manager.input = `${manager.input}\n\nResults from your team:\n{{prev}}`;
    }
    update();
  };
  return (
    <div className="editor-col">
      <div className="toolbar">
        <input key={w.id} defaultValue={w.name} onBlur={(e) => { w.name = e.target.value || w.name; update(); }} />
        <Btn onClick={() => { w.tasks.push(task(`Task ${w.tasks.length + 1}`)); update(); }}>Add task</Btn>
        <select value="" onChange={(e) => mode(e.target.value)}>
          <option value="">Arrange as…</option><option value="sequential">Sequential</option><option value="parallel">Parallel</option>
          <option value="pipeline">Pipeline</option><option value="hierarchical">Hierarchical (first task manages)</option>
        </select>
      </div>
      {w.tasks.map((t) => (
        <div className="card" key={t.id}>
          <div className="toolbar">
            <input defaultValue={t.title} onBlur={(e) => { t.title = e.target.value || t.title; update(); }} />
            <select value={t.kind} onChange={(e) => { t.kind = e.target.value as 'agent'; update(); }}><option value="agent">Agent</option><option value="shell">PowerShell</option></select>
            {t.kind === 'agent' && <select value={t.profileId ?? ''} onChange={(e) => { t.profileId = e.target.value || undefined; update(); }}>
              <option value="">Claude Code</option>{data.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>}
            <Btn onClick={() => { w.tasks = w.tasks.filter((x) => x !== t); w.tasks.forEach((x) => { x.deps = x.deps.filter((d) => d !== t.id); }); update(); }}>Remove</Btn>
          </div>
          <textarea rows={3} defaultValue={t.input} key={t.input} placeholder={t.kind === 'agent' ? 'Prompt. {{prev}} inserts the results of the tasks it depends on.' : 'Command'} onBlur={(e) => { t.input = e.target.value; update(); }} />
          <div className="toolbar small">
            <span>After:</span>
            {w.tasks.filter((x) => x !== t).map((x) => (
              <label className="inline" key={x.id}><input type="checkbox" checked={t.deps.includes(x.id)} onChange={(e) => { t.deps = e.target.checked ? [...t.deps, x.id] : t.deps.filter((d) => d !== x.id); update(); }} />{x.title}</label>
            ))}
          </div>
          <div className="toolbar small">
            <label className="inline">Retries<input type="number" min={0} max={5} defaultValue={t.retries} onBlur={(e) => { t.retries = Math.max(0, Math.min(5, Number(e.target.value) || 0)); update(); }} /></label>
            <label className="inline">Success needs text<input defaultValue={t.expect ?? ''} onBlur={(e) => { t.expect = e.target.value || undefined; update(); }} /></label>
            <label className="inline">Timeout (min)<input type="number" min={0} defaultValue={t.timeoutMin ?? ''} onBlur={(e) => { t.timeoutMin = Number(e.target.value) || undefined; update(); }} /></label>
          </div>
        </div>
      ))}
      <div className="toolbar">
        <input value={cwd} onChange={(e) => setCwd(e.target.value)} style={{ flex: 1 }} />
        <Btn primary disabled={!w.tasks.length} onClick={() => start(w, cwd)}>Run</Btn>
      </div>
      <p className="hint">Agent tasks run headless (claude -p, codex exec, gemini, aider --message, opencode run). They cannot answer interactive prompts. Pause stops new tasks from starting; a running process cannot be suspended.</p>
    </div>
  );
}

function Run({ run }: { run: WorkflowRun }) {
  const [open, setOpen] = useState('');
  return (
    <div className="card">
      <div className="toolbar">
        <b>{run.name}</b><span className={`tag ${run.status}`}>{run.status}</span><span className="muted">{clock(run.started)} · {duration((run.ended ?? Date.now()) - run.started)}</span>
        <span className="spacer" />
        {run.status === 'running' && <Btn onClick={() => svc('workflowPause', run.id)}>Pause</Btn>}
        {run.status === 'paused' && <Btn onClick={() => svc('workflowResume', run.id)}>Resume</Btn>}
        {(run.status === 'running' || run.status === 'paused') && <Btn danger onClick={() => svc('workflowCancel', run.id)}>Cancel</Btn>}
      </div>
      {run.workflow.tasks.map((t) => {
        const r = run.tasks[t.id];
        return (
          <div key={t.id}>
            <div className="list-row" onClick={() => setOpen(open === t.id ? '' : t.id)}>
              <span className={`tag ${r.status}`}>{r.status}</span><span className="ellipsis">{t.title}</span>
              <span className="muted">{r.attempts > 1 ? `attempt ${r.attempts} · ` : ''}{r.exitCode !== undefined ? `exit ${r.exitCode}` : ''}</span>
              <span className="spacer" />
              {r.status === 'running' && <Btn onClick={(e) => { e.stopPropagation(); svc('workflowCancel', run.id, t.id); }}>Cancel task</Btn>}
              {['failed', 'cancelled', 'skipped'].includes(r.status) && run.status !== 'interrupted' && <Btn onClick={(e) => { e.stopPropagation(); svc('workflowRetry', run.id, t.id); }}>Retry</Btn>}
            </div>
            {open === t.id && <pre className="output">{r.output || 'No output.'}</pre>}
          </div>
        );
      })}
    </div>
  );
}

export function Workflows() {
  useStore();
  const w = data.workflows.find((x) => x.id === selected) ?? data.workflows[0];
  return (
    <View title="Workflows" actions={<>
      <select value={w?.id ?? ''} onChange={(e) => { selected = e.target.value; save('workflows'); }}>{data.workflows.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
      <Btn onClick={() => ask('New workflow', 'Workflow', (name) => { selected = uid(); data.workflows.push({ id: selected, name, tasks: [task('Task 1')] }); save('workflows'); })}>New</Btn>
      {w && <Btn onClick={() => { selected = uid(); data.workflows.push({ ...JSON.parse(JSON.stringify(w)), id: selected, name: `${w.name} copy` }); save('workflows'); }}>Duplicate</Btn>}
      {w && <Btn onClick={() => svc('exportJson', `${w.name}.json`, w)}>Export</Btn>}
      <Btn onClick={() => svc<Workflow>('importJson').then((x) => { if (!x?.tasks) return; selected = uid(); data.workflows.push({ ...x, id: selected }); save('workflows'); }).catch(report)}>Import</Btn>
      {w && <Btn danger onClick={() => confirm('Delete workflow?', w.name, () => { data.workflows = data.workflows.filter((x) => x !== w); save('workflows'); })}>Delete</Btn>}
    </>}>
      <div className="split-view">
        <div>{w ? <Editor key={w.id} w={w} /> : <div className="empty">Create a workflow, or build one on the canvas and press Run.</div>}</div>
        <div>
          <h2>Execution history</h2>
          {data.runs.map((r) => <Run key={r.id} run={r} />)}
          {!data.runs.length && <div className="empty">Nothing has run yet.</div>}
        </div>
      </div>
    </View>
  );
}
