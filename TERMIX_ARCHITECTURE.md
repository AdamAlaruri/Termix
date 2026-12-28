# Termix architecture (0.2)

The 0.1 design is in [research/ARCHITECTURE.md](research/ARCHITECTURE.md). This file describes the current state.

## Processes

| Process | Code | Owns |
|---|---|---|
| Session host | `src/main/ptyhost.ts` | ConPTY processes, so they outlive the window |
| Electron main | `src/main/` | Database, files, Git, workflow engine, pipe API, credentials |
| Renderer | `src/renderer/` | Layout, terminals, views, agent state |
| Plugin workers | `src/renderer/plugins.ts` | One Web Worker per enabled plugin |

The main process starts the host if none is listening, then lists the sessions that survived. Tabs with a surviving
session reattach and replay the last 400 KB of output. Sessions that no tab refers to appear in a "Recovered
sessions" workspace. Processes do not survive sign-out or a reboot.

## Backend modules

- `db.ts`: SQLite (`node:sqlite`, FTS5): key-value documents, events, inbox, terminal history, snapshots.
- `history.ts`: strips control sequences from output and indexes lines in batches.
- `files.ts`: explorer and Git operations (`git` is run with `execFile`, never through a shell).
- `workflow.ts`: dependency-ordered task execution with retries, timeouts, cancel, pause and persisted runs.
- `services.ts`: everything the renderer can request, behind one `svc` IPC channel.
- `meta.ts`: process tree, CPU, memory, ports, Git branch, pull request.

## Data model

`src/shared/types.ts`. Collections (profiles, diagrams, templates, workflows, hosts, dashboard, roots) are JSON
documents in the `kv` table. Layout stays in `session.json`, settings in `settings.json`.

## Events

Terminal output and control sequences (OSC 9, 9;9, 99, 777, 133, 633), Claude Code hooks, process samples and
workflow transitions feed the inbox and the activity log. Nothing is derived by reading agent screens.

## Agent status

Each status carries its source: `reported` (hook), `measured` (process exists), `inferred`. A running CLI without
hooks is `Unknown`.

## Security

- The pipe API needs a token stored in the user's profile. It is not reachable from the network.
- Secrets are encrypted with Electron `safeStorage` (Windows DPAPI) and never returned to the renderer.
- Workflows and project commands show what will run and need a click. The CLI cannot start a workflow.
- Browser panes are sandboxed without a preload. Plugins run in workers with declared permissions.
- The session host accepts only clients that present the token.
