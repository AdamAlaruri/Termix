# Termix

A Windows workspace for terminals and AI coding agents, modelled on [CMUX](https://github.com/manaflow-ai/cmux). Independent implementation: no CMUX code or assets.

## Run

Needs Windows 10 1809 or later and Node.js 22+.

```powershell
npm install
node node_modules/electron/install.js
npm start
```

## Build the installer

```powershell
npm run dist
```

Output is in `release\`: an installer (`Termix Setup …exe`) and a portable exe. They are not code-signed, so SmartScreen will warn on first run.

## Test

```powershell
npm test
```

This drives the real app with real shells. A window opens; do not click or type in it while the tests run.

## Use

| Action | Keys |
|---|---|
| New workspace | Ctrl+Shift+N |
| New terminal tab / close tab | Ctrl+Shift+T / Ctrl+Shift+W |
| Split right / down | Ctrl+Shift+D / Ctrl+Alt+D |
| Focus pane / resize pane | Ctrl+Alt+arrows / Alt+Shift+arrows |
| Zoom pane | Ctrl+Shift+Enter |
| Command palette / go to tab | Ctrl+Shift+P / Ctrl+Shift+O |
| Notifications / latest unread | Ctrl+Shift+I / Ctrl+Shift+U |
| Find | Ctrl+Shift+F |
| Browser split | Ctrl+Shift+L |
| Toggle sidebar | Ctrl+Shift+B |
| Workspace 1–9 / tab 1–9 | Ctrl+1–9 / Alt+1–9 |

Ctrl+C copies when text is selected, otherwise interrupts. Ctrl+V pastes. Shift+Enter inserts a new line in Claude Code and Codex. Ctrl+click opens a link in a browser split (with Shift: in your default browser).

Settings: the `?` button or Ctrl+, . Rebind keys in `%APPDATA%\Termix\settings.json`:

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

`termix help` lists the commands: create workspaces and splits, send text and keys, read the screen, notify, set sidebar status and progress, open a browser.

## Project commands

A `termix.json` in a folder adds commands to the palette:

```json
{ "commands": [{ "name": "Start dev server", "command": "npm run dev" }] }
```

## Limits

- Running programs do not survive a restart. Layout, folders, scrollback and browser addresses do; Claude Code sessions resume if hooks are set up.
- Not built from CMUX: multiple windows, workspace groups, SSH workspaces, Claude Code Teams panes, full browser automation, find in directory, auto-update, cloud and iOS features.

Design notes are in `research\`.

## 0.2: command center

The rail on the left opens Canvas, Command Center, Agent Inbox, Activity, History, Projects and Settings
(also in the command palette, Ctrl+Shift+P). See [TERMIX_PROGRESS.md](TERMIX_PROGRESS.md) for what is complete,
partial or untested, [docs/API.md](docs/API.md) and [docs/PLUGINS.md](docs/PLUGINS.md).

Terminal processes now keep running after the window closes. Settings → "Quit and end all sessions" ends them.
Terminal output is saved to a local searchable history; turn it off in Settings.

## Rust build (Tauri)

The same interface with the backend and `termix` CLI written in Rust, in `src-tauri/`. Needs Rust and the Visual Studio C++ build tools.

```
npm install
npm run rust
src-tauri\target\release\termix-app.exe
```

It keeps its data in `%APPDATA%\Termix-rs`, so it does not share workspaces or secrets with the Electron build. Differences: the title bar is the native Windows one, keyboard shortcuts do not work while a web page in a browser pane has focus, and clicking inside a page does not move pane focus. No installer has been built or tested yet.

## Icons

Icons: [Lucide](https://lucide.dev), ISC license.
