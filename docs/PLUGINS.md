# Plugins (API version 1)

A folder in `%APPDATA%\Termix\plugins\<name>\` with `plugin.json` and a script. Enable it in Settings → Plugins.
Example: [examples/plugins/session-summary](../examples/plugins/session-summary).

Manifest: `name`, `version`, `apiVersion: 1`, `description`, `permissions`, `main`.

| Permission | Allows |
|---|---|
| `commands` | `termix.commands.register(id, title, fn)` (appears in the command palette) |
| `panels` | `termix.panels.set(title, text)` (plain text panel) |
| `notifications` | `termix.notify(title, body)` |
| `terminals.read` | `termix.terminals.list()`, `termix.terminals.read(id)` |
| `terminals.write` | `termix.terminals.write(id, text)` |

The script runs in a Web Worker: no page access, no Node, no network. Workers stop when the plugin is disabled or
reloaded.
