# Local API

Named pipe `\\.\pipe\termix-<hash>`; name and token are in `%APPDATA%\Termix\cli.json`. Terminals inside Termix also
get `TERMIX_PIPE` and `TERMIX_TOKEN`. One JSON object per line:

```json
{"token":"…","method":"list-workspaces","params":{"words":[]}}
```

Reply: `{"result": …}` or `{"error": "…"}`. `params`: `words` (positional arguments), `surface`, `workspace`, plus
any `--flag` of the CLI.

| Area | Methods |
|---|---|
| Workspaces | `list-workspaces`, `current-workspace`, `new-workspace`, `select-workspace`, `close-workspace`, `rename-workspace` |
| Terminals | `list-surfaces`, `new-surface`, `new-split`, `focus-surface`, `close-surface`, `send`, `send-key`, `read-screen` |
| Agents | `agent` (`list`, `status`, `send`, `launch`), `claude-hook` |
| Notifications | `notify`, `list-notifications`, `clear-notifications` |
| Sidebar | `set-status`, `clear-status`, `set-progress`, `clear-progress`, `log` |
| Browser and files | `open-browser`, `browser eval`, `file open` |
| Workflows | `workflow` (`list`, `runs`, `cancel`) |

Anyone holding the token can type into your terminals, so treat `cli.json` as a credential.
