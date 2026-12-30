// Agentic Workflows: pick one of the project's terminal tabs, give it a hierarchy of agents, brief its
// Orchestrator. Terminals appear here on their own; nothing is connected by hand.
import { useEffect, useState } from 'react';
import { data } from '../data';
import * as store from '../store';
import { emit, state, useStore } from '../store';
import { svc } from '../svc';
import * as team from '../team';
import type { Team, TeamMessage } from '../team';
import { Icon } from '../ui/icons';
import { Btn, confirm, report, timeOfDay, View } from './common';
import { Select } from './controls';

let picked = '';

export function openTeam(surface: string) {
  picked = surface;
  state.view = 'builder';
  emit();
}

const profiles = () => data.profiles.filter((p) => p.cli === 'claude' && p.id !== team.ORCHESTRATOR);
const open = (surface: string) => { state.view = 'workspace'; store.selectSurface(surface); emit(); };

function AddAgent({ t, parent, label }: { t: Team; parent: string; label: string }) {
  return <Select label={label} placeholder={label} value="" change={(id) => { const p = data.profiles.find((x) => x.id === id); if (p) { team.addAgent(t, p, parent); emit(); } }} options={profiles().map((p): [string, string] => [p.id, p.name])} />;
}

function Branch({ t, parent }: { t: Team; parent: string }) {
  const children = t.agents.filter((a) => a.parent === parent);
  if (!children.length) return null;
  return (
    <ul className="team-tree">
      {children.map((a) => (
        <li key={a.id}>
          <div className="team-node">
            <div className="team-node-head">
              <b>{a.name}</b>
              <code>{a.id}</code>
              {t.started > 0 && <span className="team-state">{team.stateText[a.state]}</span>}
              <span className="spacer" />
              {team.isOpen(a.surface) && <Btn onClick={() => open(a.surface!)}>Open terminal</Btn>}
              <AddAgent t={t} parent={a.id} label="Add report" />
              <button type="button" className="icon-btn" title={`Remove ${a.name}`} aria-label={`Remove ${a.name}`} onClick={() => { team.removeAgent(t, a.id); emit(); }}><Icon name="close" size={13} /></button>
            </div>
            <input key={`${a.id}-${a.duty}`} defaultValue={a.duty} aria-label={`Responsibility of ${a.name}`} placeholder="Responsibility" onBlur={(e) => { if (e.target.value !== a.duty) { a.duty = e.target.value; data.teams = [...data.teams]; void svc('kvSet', 'teams', data.teams); } }} />
            {a.task && <details className="team-more"><summary>Task{a.result ? ' and result' : ''}</summary><p>{a.task}</p>{a.result && <p>{a.result}</p>}</details>}
          </div>
          <Branch t={t} parent={a.id} />
        </li>
      ))}
    </ul>
  );
}

function Messages({ t }: { t: Team }) {
  const [messages, setMessages] = useState<TeamMessage[]>([]);
  useEffect(() => {
    let live = true;
    const load = () => svc<TeamMessage[]>('messages', t.projectId).then((m) => live && setMessages(m), () => {});
    load();
    const timer = setInterval(load, 2000);
    return () => { live = false; clearInterval(timer); };
  }, [t.id]);
  const members = new Map([[t.surface, 'Orchestrator'], ...t.agents.filter((a) => a.surface).map((a): [string, string] => [a.surface!, a.name])]);
  const mine = messages.filter((m) => m.time >= t.started && (members.has(m.sender) || members.has(m.target))).slice(0, 30);
  return (
    <details className="team-section">
      <summary>Messages <small>{mine.length}</small></summary>
      {mine.map((m) => (
        <p className="team-message" key={m.id}><time>{timeOfDay(m.time)}</time> <b>{members.get(m.sender) ?? 'You'} to {members.get(m.target) ?? m.target}</b> ({m.type}) {m.text}</p>
      ))}
      {!mine.length && <p className="hint">No messages yet.</p>}
    </details>
  );
}

function Editor({ surface, projectId }: { surface: string; projectId: string }) {
  const t = data.teams.find((x) => x.surface === surface);
  const member = !t ? team.teamAt(surface) : undefined;
  if (member) return <div className="empty">This terminal is an agent of another workflow. <Btn onClick={() => openTeam(member.surface)}>Show that workflow</Btn></div>;
  if (!t) {
    return (
      <div className="team-start">
        <h2>No workflow on this terminal</h2>
        <p>Its agent becomes the Orchestrator. You choose which agents it may use.</p>
        <Btn primary onClick={() => { team.newTeam(projectId, surface); emit(); }}>Create workflow</Btn>
      </div>
    );
  }
  const persist = () => void svc('kvSet', 'teams', data.teams);
  const ready = t.agents.length > 0 && t.prompt.trim().length > 0;
  return (
    <div className="team-editor">
      <section>
        <h2>Hierarchy</h2>
        <div className="team-node root">
          <div className="team-node-head">
            <b>Orchestrator</b><span className="hint">required: plans, delegates and reviews</span>
            <span className="spacer" />
            <Btn onClick={() => open(t.surface)}>Open terminal</Btn>
            <AddAgent t={t} parent={team.ORCHESTRATOR} label="Add agent" />
          </div>
        </div>
        <Branch t={t} parent={team.ORCHESTRATOR} />
      </section>
      <section>
        <h2>Initial prompt</h2>
        <textarea rows={5} key={t.id} aria-label="Initial prompt" defaultValue={t.prompt} placeholder="What should this team achieve?" onChange={(e) => { t.prompt = e.target.value; persist(); emit(false); }} />
        <div className="team-actions">
          <Btn primary disabled={!ready} onClick={() => (t.started ? confirm('Brief the Orchestrator again?', 'It receives the hierarchy and prompt again and makes a new plan.', () => team.start(t)) : team.start(t))}>{t.started ? 'Brief again' : 'Start Orchestrator'}</Btn>
          <Btn onClick={() => confirm('Delete this workflow?', 'Terminals stay open.', () => { team.removeTeam(t); emit(); })}>Delete workflow</Btn>
          {!ready && <span className="hint">{t.agents.length ? 'Write the initial prompt.' : 'Add at least one agent.'}</span>}
        </div>
      </section>
      {t.started > 0 && <>
        <details className="team-section" open>
          <summary>Execution plan</summary>
          {t.plan ? <pre className="team-plan">{t.plan}</pre> : <p className="hint">The Orchestrator has not recorded it yet.</p>}
          <p className="hint">Send the implementation prompt in the Orchestrator’s terminal; it opens the agent terminals.</p>
        </details>
        <Messages t={t} />
      </>}
    </div>
  );
}

/** Without the hooks agents still work, but are not woken when a message arrives. */
function Hooks() {
  const [hooks, setHooks] = useState(true);
  useEffect(() => { svc<{ hooks: boolean }>('memoryStatus').then((s) => setHooks(s.hooks), () => {}); }, []);
  if (hooks) return null;
  return (
    <p className="team-notice">Connect Claude Code so agents are woken by new messages and reminded to document changes.
      <Btn onClick={() => confirm('Connect Claude Code?', 'Termix adds its hooks to ~/.claude/settings.json.', () => svc<boolean>('connectHooks').then(setHooks, report))}>Connect</Btn>
    </p>
  );
}

export function Orchestration() {
  useStore();
  const project = store.activeProject();
  const sessions = store.sessionsOf(project.id).map((w) => ({ w, terminals: Object.values(w.surfaces).filter((s) => s.kind === 'terminal') })).filter((x) => x.terminals.length);
  const all = sessions.flatMap((x) => x.terminals);
  const current = all.find((s) => s.id === picked) ?? all.find((s) => data.teams.some((t) => t.surface === s.id)) ?? all[0];
  return (
    <View title="Agentic Workflows" flush>
      <div className="team-layout">
        <nav className="team-terminals" aria-label="Project terminals">
          <h3>{project.name}</h3>
          {sessions.map(({ w, terminals }) => (
            <div key={w.id}>
              <span className="nav-label">{store.workspaceTitle(w)}</span>
              {terminals.map((s) => {
                const job = team.assignment(s.id);
                return (
                  <button type="button" key={s.id} className={s.id === current?.id ? 'on' : ''} aria-pressed={s.id === current?.id} onClick={() => { picked = s.id; emit(false); }}>
                    <span className="ellipsis">{store.surfaceTitle(s)}</span>
                    {job && <small className="ellipsis">{job.agent}</small>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="team-body">
          <Hooks />
          {current ? <Editor key={current.id} surface={current.id} projectId={project.id} /> : <div className="empty">Open a terminal in this project first.</div>}
        </div>
      </div>
    </View>
  );
}
