import { useState } from 'react';
import type { WorkflowRun } from '../../shared/types';
import { svc } from '../svc';
import { Btn, clock, duration } from './common';

export function Run({ run }: { run: WorkflowRun }) {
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
