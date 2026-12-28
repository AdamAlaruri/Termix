// Workflow engine: runs tasks as real child processes in dependency order and records what happened.
import { ChildProcess, execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ActivityEvent, AgentProfile, TaskRun, Workflow, WorkflowRun, WorkflowTask } from '../shared/types';
import type { Db } from './db';

const safeArg = /^[\w .,:/\\@=()*-]*$/;

/** The non-interactive command for one task. Prompts go through stdin or a file, never the command line. */
export function headless(task: WorkflowTask, profile: AgentProfile | undefined, prompt: string): { file: string; args: string[]; stdin?: string; cleanup?: string } {
  if (task.kind === 'shell') return { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', prompt] };
  const cli = profile?.cli ?? 'claude';
  const model = profile?.model;
  for (const v of [model, profile?.tools, profile?.permissions]) if (v && !safeArg.test(v)) throw new Error(`unsupported characters in "${v}"`);
  const text = [profile?.instructions, prompt].filter(Boolean).join('\n\n');
  const cmd = (args: string[], stdin?: string) => ({ file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/c', ...args], stdin });
  const flag = (name: string, value?: string) => (value ? [name, value] : []);
  switch (cli) {
    case 'claude': return cmd(['claude', '-p', ...flag('--model', model), ...flag('--allowedTools', profile?.tools), ...flag('--permission-mode', profile?.permissions)], text);
    case 'codex': return cmd(['codex', 'exec', ...flag('--model', model), '-'], text);
    case 'gemini': return cmd(['gemini', ...flag('--model', model)], text);
    case 'aider': {
      const file = path.join(os.tmpdir(), `termix-task-${randomUUID()}.txt`);
      fs.writeFileSync(file, text);
      return { ...cmd(['aider', ...flag('--model', model), '--message-file', file]), cleanup: file };
    }
    case 'opencode': return cmd(['opencode', 'run', ...flag('--model', model)], text);
    default: {
      if (!profile?.command) throw new Error('the custom profile has no command');
      return cmd([profile.command], text);
    }
  }
}

export class WorkflowEngine {
  private runs = new Map<string, WorkflowRun>();
  private children = new Map<string, ChildProcess>();

  constructor(
    private db: Db,
    private env: (profile?: AgentProfile) => NodeJS.ProcessEnv,
    private changed: (run: WorkflowRun) => void,
    private event: (e: ActivityEvent) => void,
    private concurrency: () => number,
  ) {
    for (const run of db.get<WorkflowRun[]>('runs') ?? []) {
      // Processes started by an earlier app run are gone, so do not claim they still run.
      if (run.status === 'running' || run.status === 'paused') {
        run.status = 'interrupted';
        for (const t of Object.values(run.tasks)) if (t.status === 'running' || t.status === 'queued' || t.status === 'pending') t.status = 'cancelled';
      }
      this.runs.set(run.id, run);
    }
  }

  list() { return [...this.runs.values()].sort((a, b) => b.started - a.started); }

  start(workflow: Workflow, cwd: string): WorkflowRun {
    const ids = new Set(workflow.tasks.map((t) => t.id));
    const done = new Set<string>();
    while (done.size < workflow.tasks.length) {
      const next = workflow.tasks.filter((t) => !done.has(t.id) && t.deps.every((d) => done.has(d) || !ids.has(d)));
      if (!next.length) throw new Error('The workflow has a dependency cycle');
      next.forEach((t) => done.add(t.id));
    }
    const run: WorkflowRun = {
      id: randomUUID(), workflowId: workflow.id, name: workflow.name, started: Date.now(), status: 'running', workflow, cwd,
      tasks: Object.fromEntries(workflow.tasks.map((t) => [t.id, { id: t.id, status: 'pending', attempts: 0, output: '' } as TaskRun])),
    };
    this.runs.set(run.id, run);
    this.log(run, 'workflow.started', `Workflow started: ${run.name}`);
    this.schedule(run);
    return run;
  }

  pause(id: string) { const r = this.runs.get(id); if (r?.status === 'running') { r.status = 'paused'; this.save(r); } }
  resume(id: string) { const r = this.runs.get(id); if (r?.status === 'paused') { r.status = 'running'; this.schedule(r); } }

  cancel(id: string, taskId?: string) {
    const run = this.runs.get(id);
    if (!run) return;
    for (const t of Object.values(run.tasks)) {
      if (taskId && t.id !== taskId) continue;
      if (t.status === 'pending' || t.status === 'running') {
        t.status = 'cancelled';
        const child = this.children.get(`${id}:${t.id}`);
        if (child?.pid) execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {});
      }
    }
    if (!taskId) { run.status = 'cancelled'; run.ended = Date.now(); this.log(run, 'workflow.cancelled', `Workflow cancelled: ${run.name}`); this.save(run); }
    else this.schedule(run);
  }

  retry(id: string, taskId: string) {
    const run = this.runs.get(id);
    const task = run?.tasks[taskId];
    if (!run || !task || !['failed', 'cancelled', 'skipped'].includes(task.status)) return;
    Object.assign(task, { status: 'pending', attempts: 0, output: '' });
    for (const t of Object.values(run.tasks)) if (t.status === 'skipped') t.status = 'pending';
    run.status = 'running';
    run.ended = undefined;
    this.schedule(run);
  }

  stopAll() { for (const r of this.runs.values()) if (r.status === 'running' || r.status === 'paused') this.cancel(r.id); }

  private schedule(run: WorkflowRun) {
    if (run.status !== 'running') return this.save(run);
    let skipped = true;
    while (skipped) {
      skipped = false;
      for (const t of run.workflow.tasks) {
        if (run.tasks[t.id].status === 'pending' && t.deps.some((d) => ['failed', 'cancelled', 'skipped'].includes(run.tasks[d]?.status))) {
          run.tasks[t.id].status = 'skipped';
          skipped = true;
        }
      }
    }
    let active = Object.values(run.tasks).filter((t) => t.status === 'running').length;
    for (const t of run.workflow.tasks) {
      if (active >= this.concurrency()) break;
      if (run.tasks[t.id].status !== 'pending' || !t.deps.every((d) => !run.tasks[d] || run.tasks[d].status === 'succeeded')) continue;
      this.launch(run, t);
      active++;
    }
    const all = Object.values(run.tasks);
    if (!all.some((t) => t.status === 'running' || t.status === 'pending')) {
      run.status = all.every((t) => t.status === 'succeeded') ? 'succeeded' : 'failed';
      run.ended = Date.now();
      this.log(run, run.status === 'succeeded' ? 'workflow.completed' : 'workflow.failed', `Workflow ${run.status}: ${run.name}`);
    }
    this.save(run);
  }

  private launch(run: WorkflowRun, task: WorkflowTask) {
    const state = run.tasks[task.id];
    const profile = this.db.get<AgentProfile[]>('profiles')?.find((p) => p.id === task.profileId);
    state.status = 'running';
    state.attempts++;
    state.started = Date.now();
    state.output = '';
    // {{output:ID}} and {{prev}} hand earlier results to later tasks.
    const prompt = task.input
      .replace(/\{\{prev\}\}/g, () => task.deps.map((d) => run.tasks[d]?.output ?? '').join('\n').slice(-12_000))
      .replace(/\{\{output:([\w-]+)\}\}/g, (_m, id) => (run.tasks[id]?.output ?? '').slice(-12_000));
    for (const d of task.deps) {
      const from = run.workflow.tasks.find((t) => t.id === d);
      if (from) this.log(run, 'task.handoff', `${from.title} → ${task.title}`, JSON.stringify({ from: from.title, to: task.title, data: /\{\{(prev|output:)/.test(task.input) }));
    }
    this.log(run, 'task.started', `Task started: ${task.title}`);

    let timeout: NodeJS.Timeout | undefined;
    const finish = (code: number, note = '') => {
      const key = `${run.id}:${task.id}`;
      if (!this.children.delete(key)) return;
      clearTimeout(timeout);
      if (note) state.output += `\n${note}`;
      state.exitCode = code;
      state.ended = Date.now();
      if (state.status === 'running') {
        const ok = code === 0 && (!task.expect || state.output.includes(task.expect));
        if (ok) state.status = 'succeeded';
        else if (state.attempts <= task.retries) state.status = 'pending';
        else state.status = 'failed';
        this.log(run, ok ? 'task.completed' : 'task.failed', `Task ${ok ? 'completed' : `failed (exit ${code})`}: ${task.title}`, state.output.slice(-2000));
      }
      this.schedule(run);
    };

    try {
      const spec = headless(task, profile, prompt);
      const child = spawn(spec.file, spec.args, { cwd: task.cwd || profile?.cwd || run.cwd, env: this.env(profile), windowsHide: true });
      this.children.set(`${run.id}:${task.id}`, child);
      const append = (d: Buffer) => { state.output = (state.output + d.toString()).slice(-100_000); this.changed(run); };
      child.stdout?.on('data', append);
      child.stderr?.on('data', append);
      child.stdin?.on('error', () => {});
      child.stdin?.end(spec.stdin ?? '');
      child.on('error', (e) => finish(-1, e.message));
      child.on('close', (code) => {
        if (spec.cleanup) fs.rm(spec.cleanup, { force: true }, () => {});
        finish(code ?? -1);
      });
      if (task.timeoutMin) {
        timeout = setTimeout(() => {
          if (child.pid) execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {});
          state.output += '\nTimed out.';
        }, task.timeoutMin * 60_000);
      }
    } catch (e) {
      state.status = 'failed';
      state.output = (e as Error).message;
      state.ended = Date.now();
      this.log(run, 'task.failed', `Task could not start: ${task.title}`, state.output);
    }
  }

  private log(run: WorkflowRun, type: string, title: string, detail?: string) {
    this.event({ time: Date.now(), type, title, detail, project: run.cwd });
  }

  private save(run: WorkflowRun) {
    this.db.set('runs', this.list().slice(0, 30).map((r) => ({ ...r, tasks: Object.fromEntries(Object.entries(r.tasks).map(([k, t]) => [k, { ...t, output: t.output.slice(-8000) }])) })));
    this.changed(run);
  }
}
