# Termix progress

State: 0.2 code written; it type-checks and builds. **The 0.2 features have not been run or tested**, at the
owner's request.

## Implemented
Persistent session host and reattach; terminal and SSH profiles; canvas with node types, groups, templates, undo,
auto layout, minimap; workflow engine; agent profiles with encrypted secrets; agent status and subagents from
Claude Code hooks; inbox with approvals; communication network; dashboard; terminal table; resource monitor;
history search; snapshots; activity timeline; command palette with fuzzy search and editable shortcuts; focus mode;
file explorer and editor; browser loading/history/external open; Git view; plugins; CLI and pipe API; settings
sync to a folder.

## Partial
- Agent integrations other than Claude Code: process detection, launch commands and headless workflow runs only.
- Token counts: Claude Code only, read from its transcript. No cost figures.
- "Blocked" and "Paused" agent statuses are defined but no integration reports them.
- Build/test status panel only reads workflow tasks named "build" or "test".
- A profile's hierarchy template is stored but not applied.
- Remote (SSH): terminals only.

## Not done
Benchmarks, new automated tests, accessibility pass, security review, automatic pane creation for subagents,
plugin workflow nodes.

## Known risks
- The 0.1 end-to-end test predates persistent sessions and may fail or leave a session host running.
- Claude Code hooks from 0.1 need `termix hooks setup` run again to add the new events.
- WSL and PowerShell 7 have never been tested (not installed on the development machine).

## Test results
0.1: unit 3/3 passed; end-to-end passed except an intermittent restart-restore check.
0.2: `tsc --noEmit` passed, build succeeded. Nothing else run.

## Performance measurements
None taken.
