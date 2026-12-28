# CMUX feature study

Sources: [manaflow-ai/cmux README](https://github.com/manaflow-ai/cmux), the docs at cmux.com/docs (text copies in `cmux/references/`), and the screenshots in `cmux/screenshots/`. Only features found there are listed. CMUX is GPL-3.0; no CMUX code or assets are used in Termix.

Columns per feature: **Does** / **Behaves** / **Looks** / **Windows** / **Difficulty** / **Essential**. "Termix" says what was built.

## Hierarchy (docs: Concepts)
Window → Workspace (sidebar row) → Pane (split region) → Surface (tab in a pane) → Panel (terminal or browser).

## Features

### 1. Workspaces (vertical tabs)
- Does: groups one project's panes; listed in the left sidebar.
- Behaves: new, switch (⌘1–9), rename, close, reorder, pin, color, mark read/unread. Title follows the focused terminal title until renamed.
- Looks: rows with bold title, grey notification text, monospace `branch* • ~/path`, ports; selected row solid blue with ~6px radius.
- Windows: same; Ctrl+1–9. Paths shown as `~\…`.
- Difficulty: medium. Essential: yes. Termix: built.

### 2. Sidebar metadata
- Does: shows git branch, dirty `*`, cwd, linked PR, listening ports, latest notification.
- Behaves: updates live; CLI adds status pills, a progress bar and log lines.
- Looks: compact stacked lines under the title.
- Windows: cwd from shell integration (OSC 9;9 / OSC 7); branch from `git`; PR from `gh` if installed; ports from `netstat` mapped to each pane's process tree.
- Difficulty: medium-high. Essential: yes. Termix: built.

### 3. Split panes
- Does: divides a workspace horizontally or vertically.
- Behaves: split right (⌘D) / down (⌘⇧D), directional focus, keyboard resize, drag dividers, zoom pane (⌘⇧↩). New split inherits cwd.
- Looks: 1px dark divider, no gaps, no rounded corners.
- Windows: same, Ctrl-based keys.
- Difficulty: medium. Essential: yes. Termix: built.

### 4. Surface tabs
- Does: several terminals/browsers inside one pane.
- Behaves: new (⌘T), close (⌘W), cycle, jump (⌃1–9), rename, move, context menu (close others/left/right, zoom, mark unread).
- Looks: ~30px bar, active tab same colour as terminal with 2px blue top line; icon buttons at right: new terminal, new browser, split right, split down.
- Difficulty: medium. Essential: yes. Termix: built, including drag between panes.

### 5. Notification rings and badges
- Does: shows which agent needs attention.
- Behaves: triggered by OSC 9 / 99 / 777 or `cmux notify`; unread until viewed; workspace can move to the top.
- Looks: 2px blue ring round the pane, blue dot on the tab, blue count badge on the sidebar row and the bell.
- Windows: same, plus Windows toast and taskbar flash when the window is unfocused.
- Difficulty: medium. Essential: yes. Termix: built (also BEL, and process exit).

### 6. Notification panel
- Does: lists all notifications. ⌘I opens, ⌘⇧U jumps to latest unread; click jumps to source.
- Windows: popover from the bell. Difficulty: low. Essential: yes. Termix: built.

### 7. Command palette
- Does: searches actions (⌘⇧P) and workspaces (⌘P).
- Looks: centred top overlay, `>` prefix, shortcut chips right-aligned (`changelog-command-palette.png`).
- Difficulty: low. Essential: yes. Termix: built.

### 8. Terminal find
- Does: find in scrollback (⌘F, ⌘G next). Looks: small bar at the pane's top right.
- Difficulty: low (xterm search addon). Essential: yes. Termix: built. "Find in directory" not built.

### 9. In-app browser
- Does: browser pane beside terminals for dev servers.
- Behaves: address bar, back/forward/reload, devtools (⌘⇧L opens). Scriptable CLI ported from agent-browser.
- Windows: Electron `<webview>`.
- Difficulty: medium (pane) / very high (full automation API). Essential: pane yes. Termix: pane built; CLI only `open-browser` and `browser eval`. Browser data import not built.

### 10. CLI and socket API
- Does: scripts create workspaces/splits, send text/keys, notify, set status/progress/log.
- Behaves: line-delimited JSON over a Unix socket; env vars `CMUX_WORKSPACE_ID`, `CMUX_SURFACE_ID`.
- Windows: named pipe, per-user token; `TERMIX_WORKSPACE_ID`, `TERMIX_SURFACE_ID`.
- Difficulty: medium. Essential: yes. Termix: built.

### 11. Session restore
- Does: restores layout, cwd, scrollback, browser URL. Live processes are not kept. Agent sessions resume via hooks.
- Windows: JSON snapshot in `%APPDATA%\Termix`. Difficulty: medium. Essential: yes. Termix: built, with Claude Code resume.

### 12. Agent hooks
- Does: `cmux hooks setup` wires agents to notifications and resume.
- Windows: `termix hooks setup` adds Claude Code hooks (only when run by the user). Codex: uses its `notify` setting.
- Difficulty: medium. Essential: yes for Claude Code. Termix: built for Claude Code; Codex documented.

### 13. Custom commands (`cmux.json`)
- Does: project actions in the command palette.
- Windows: `termix.json` in the workspace folder. Difficulty: low. Essential: nice. Termix: built, asks before first run of a project file.

### 14. Appearance and settings
- Does: reads Ghostty config for theme/font; accent colour; light and dark; rebindable shortcuts.
- Windows: `settings.json` plus a settings dialog; Ghostty config is not read.
- Difficulty: low-medium. Essential: yes. Termix: built.

## Found in CMUX but not built
Multiple windows, workspace groups, SSH workspaces and remote tmux, Claude Code Teams (tmux shim), oh-my-* integrations, right sidebar (files/feed), TextBox, Dock, Task Manager, iOS app, Cloud VMs, browser import, full browser automation, find in directory, auto-update.
