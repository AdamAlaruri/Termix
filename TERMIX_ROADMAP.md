# Termix roadmap

## Priority 1: verify what exists
- Run and extend the tests. None were run for 0.2.
- Launch the packaged app and check the session host survives restart and update.
- Exercise Claude Code hooks end to end, including inbox approvals.
- Try the Codex, Gemini, Aider and OpenCode adapters with those CLIs installed.

## Priority 2: missing pieces
- Performance benchmarks (startup, idle CPU and memory, workspace switch, canvas, restore).
- Accessibility pass (keyboard reach in views, roles, contrast) and security review.
- Automatic pane creation for subagents; apply a profile's hierarchy template on start.
- Remote file explorer and remote process monitoring over SSH.
- Plugin-provided workflow node types.
- Spending display, once a CLI reports cost reliably.

## Technical challenges
- Subagent relationships are only observable where the CLI reports them (today Claude Code hooks).
- Windows cannot suspend a task safely, so pause only stops new tasks.
- The session host runs from the install folder, which can block updates while sessions are alive.
