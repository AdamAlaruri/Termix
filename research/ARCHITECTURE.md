# Architecture

## Stack choice
| Option | Verdict |
|---|---|
| Tauri 2 + Rust + WebView2 | Smallest binary. Needs Rust and MSVC Build Tools, neither installed on this machine; embedded browser panes are awkward (one native child webview per pane, drawn above the HTML). |
| **Electron + node-pty + xterm.js** | **Chosen.** node-pty ships prebuilt ConPTY binaries, xterm.js is what VS Code uses, `<webview>` gives real browser panes inside the split tree. Cost: ~100 MB installer and more memory than CMUX's native app. |
| WinUI 3 + Windows Terminal control | Terminal control is not a supported public component. |

UI: React + TypeScript, bundled with esbuild.

## Processes and layers
```
main process                              renderer (React)
  pty.ts      ConPTY sessions  <--IPC-->    terminals.ts  xterm.js instances
  shells.ts   shell discovery               layout.ts     split tree (pure functions)
  meta.ts     git / PR / ports              store.ts      app state
  pipe.ts     CLI named pipe                ui/*          sidebar, panes, overlays
  store.ts    session + settings
cli/termix.ts  talks to pipe.ts
```
Process management (`src/main`) knows nothing about rendering. The renderer sees only session ids and byte streams through the preload bridge (`contextIsolation`, no Node in the renderer).

## Layout model
Workspace = tree of `split {dir, ratio, a, b}` and `pane {surfaces[], active}`. The renderer computes rectangles from the tree and positions panes absolutely. Terminal DOM nodes live outside React and are re-parented, never recreated, so splitting and switching keep scrollback and running programs.

## Data flow
PTY output is batched (~8ms) in main and sent over IPC. Resize goes renderer → `pty.resize`. Closing a surface kills its process tree.

## Shell integration (cwd)
Windows shells do not report their directory, so Termix adds a prompt hook: PowerShell (`-EncodedCommand` wrapping `prompt`), cmd (`PROMPT`), Git Bash and WSL (`PROMPT_COMMAND`). They emit `OSC 9;9;<path>` or `OSC 7`.

## Notifications
OSC 9 / 99 / 777, BEL, process exit, and `termix notify`.

## Persistence
`%APPDATA%\Termix\session.json` (layout, cwd, titles, browser URLs, agent resume id) written atomically; scrollback per surface in `scrollback\<id>.txt`. Running processes are not preserved.

## Security
The pipe requires a random per-run token that only Termix terminals receive (`TERMIX_TOKEN`), also stored in the user's `%APPDATA%\Termix` for outside use. Browser panes are sandboxed with no preload. Project `termix.json` commands need a one-time confirmation.
