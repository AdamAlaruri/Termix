# Termix

A Windows workspace for terminals and AI coding agents, modelled on [CMUX](https://github.com/manaflow-ai/cmux). Independent implementation: no CMUX code or assets.

## Run

Needs Windows 10 1809 or later, Node.js 22+, Rust and the Visual Studio C++ build tools.

```powershell
npm install
npm start
```

`npm run rust` builds without starting; the app is `src-tauri\target\release\termix-app.exe`. `npm run dist` builds an installer with the Tauri CLI (not tested, not code-signed).

## Test

```powershell
npm test
```

Type check, frontend build, unit tests and Rust tests. The app test drives the real window with real shells, in a temporary data folder:

```powershell
cargo build --manifest-path src-tauri/Cargo.toml
```

```powershell
npm run test:app
```

Set `TERMIX_TEST_AI=1` to include one real Claude Code map update.

## Projects, sessions and maps

A **project** is a folder. It holds any number of **sessions**, and each session has its own terminals, splits, folders and layout. Open a folder with **Open project** at the bottom of the sidebar; everything else (rename, star, duplicate, reorder, archive, delete, settings) is on right-click.

The **workflow map** (Ctrl+Alt+M) exists per project and per session. Rust builds it from the folder, its imports, its git changes and the session's terminals and agents. **Update with Claude** asks Claude Code, read-only, to describe and extend it; **Auto** does that after meaningful changes, at most every 10 minutes while the map is open, and is off by default. Move, rename, recolor, annotate, connect, add, hide or lock anything: regeneration keeps your changes, and a locked node is never touched.

## Use

| Action | Keys |
|---|---|
| New session / open project | Ctrl+Shift+N / Ctrl+Alt+N |
| Workflow map / reopen closed tab | Ctrl+Alt+M / Ctrl+Alt+T |
| New terminal tab / close tab | Ctrl+Shift+T / Ctrl+Shift+W |
| Split right / down | Ctrl+Shift+D / Ctrl+Alt+D |
| Focus pane / resize pane | Ctrl+Alt+arrows / Alt+Shift+arrows |
| Zoom pane | Ctrl+Shift+Enter |
| Command palette / go to tab | Ctrl+Shift+P / Ctrl+Shift+O |
| Notifications / latest unread | Ctrl+Shift+I / Ctrl+Shift+U |
| Find | Ctrl+Shift+F |
| Browser split | Ctrl+Shift+L |
| Toggle sidebar | Ctrl+Shift+B |
| Session 1–9 / tab 1–9 | Ctrl+1–9 / Alt+1–9 |

Ctrl+C copies when text is selected, otherwise interrupts. Ctrl+V pastes. Shift+Enter inserts a new line in Claude Code and Codex. Ctrl+click opens a link in a browser split (with Shift: in your default browser).

Settings: the `?` button or Ctrl+, . Rebind keys in `%APPDATA%\Termix-rs\settings.json`:

```json
{ "keybindings": { "split.right": "Ctrl+Shift+E" } }
```

## AI agents

Run `claude`, `codex` or any other CLI agent in a pane. A pane rings blue when the program rings the bell or sends OSC 9 / 99 / 777.

For Claude Code status, notifications and session resume, run once inside a Termix terminal (needs Git for Windows):

```powershell
termix hooks setup
```

This adds hooks to `%USERPROFILE%\.claude\settings.json` and keeps a backup beside it.

For Codex, point its `notify` setting at a script that calls `termix notify --title Codex --body "Turn finished"`.

## CLI

`termix help` lists the commands: create sessions and splits, send text and keys, read the screen, notify, set sidebar status and progress, open a browser.

## Project commands

A `termix.json` in a folder adds commands to the palette:

```json
{ "commands": [{ "name": "Start dev server", "command": "npm run dev" }] }
```

## Limits

- Running programs do not survive a restart. Layout, folders, scrollback and browser addresses do; Claude Code sessions resume if hooks are set up.
- Not built from CMUX: multiple windows, SSH workspaces, Claude Code Teams panes, full browser automation, find in directory, auto-update, cloud and iOS features.

Design notes are in `research\`.

## 0.2: command center

The rail on the left opens Canvas, Command Center, Agent Inbox, Activity, History, Projects and Settings
(also in the command palette, Ctrl+Shift+P). See [TERMIX_PROGRESS.md](TERMIX_PROGRESS.md) for what is complete,
partial or untested, [docs/API.md](docs/API.md) and [docs/PLUGINS.md](docs/PLUGINS.md).

Terminal processes now keep running after the window closes. Settings → "Quit and end all sessions" ends them.
Terminal output is saved to a local searchable history; turn it off in Settings.

## Architecture

- `src-tauri/` (Rust): the app. Projects, sessions, persistence and migrations (`store.rs`), workflow maps (`map.rs`), terminals and the detached session host (`pty.rs`), logging (`log.rs`), and the `termix` CLI.
- `src/renderer/` (React and xterm.js): the window. It holds the live split layout and reports it to Rust, which owns what is saved.

Data is in `%APPDATA%\Termix-rs`: `workspace.json` (versioned, written atomically, with three backups), `maps\`, `scrollback\`, `settings.json` and `termix.log`.

A restart restores layout, folders and scrollback. Running programs survive only while the session host does: closing the window keeps it alive; a reboot or **Quit and end all sessions** does not.

Limits of the Tauri window: keyboard shortcuts do not work while a web page in a browser pane has focus, and clicking inside a page does not move pane focus.

### Old Electron build

`src/main/`, `src/cli/`, `src/preload.ts` and `test/e2e.mjs` are the earlier Electron backend. They are no longer built, type-checked or compatible with the current window, and can be deleted. It kept its data in `%APPDATA%\Termix`, which the Rust app does not read.

## Icons

Icons: [Lucide](https://lucide.dev), ISC license.
