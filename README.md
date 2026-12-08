# Mistral Vibe Chat for Orca

An unofficial community plugin: not made by, affiliated with or endorsed by Mistral or Stably.

A chat view for [Mistral Vibe](https://github.com/mistralai/mistral-vibe) inside
[Orca](https://github.com/stablyai/orca): a sidebar panel, not a terminal. Ask questions, watch the
answer stream in, see every tool call, approve or refuse what Vibe wants to run, switch model, mode
and thinking level, and reopen an earlier conversation — all in Orca's own controls, in light and
dark themes.

```
Vibe Chat  ·  /home/me/repo                              Ready  +
┌───────────────────────────────────────────────────────────────┐
│ Why is the build red?                                          │
│                                                                │
│ Two tests fail:                                                │
│  • args.test.ts expects 3, gets 4                              │
│  • the fixture file is missing                                 │
│                                                                │
│ ▸ bash: npm test                        Failed                 │
│ ▸ Thinking                                                     │
└───────────────────────────────────────────────────────────────┘
[ Message Vibe…                                  ] [Send] [Stop]
                                     [ Model: Mistral Large 4 ▾ ]
```

## How it works

The panel talks to a worker (Orca's `trusted-worker`), which talks to Mistral Vibe over the
[Agent Client Protocol](https://agentclientprotocol.com): it starts `vibe-acp` as a child process
and speaks JSON-RPC over its stdio. Nothing is scraped from a terminal and no Vibe install is
patched.

- `session/new`, `session/prompt`, `session/load`, `session/list`, `session/cancel`,
  `session/set_config_option` are the requests; `session/update` notifications become chat items.
- `session/request_permission` becomes the approval card: the agent's turn waits, and the answer
  goes back as the option the person picked (or `cancelled`).
- The panel only ever draws data: the worker streams *patches* (a new item, or the characters a
  message just grew by), so a long answer never re-sends the whole conversation.
- The conversation is saved in the plugin's own storage, and reopening the panel replays it from
  Vibe itself (`session/load`), so the agent's own history stays the source of truth.

## Settings

Orca's Settings → Plugins → Mistral Vibe Chat:

| Setting | Meaning |
| --- | --- |
| **Vibe command** | How to start the ACP server. Default `vibe-acp`; an absolute path, a wrapper script or extra arguments (`vibe-acp --model mistral-large-4-0`) all work. If the first start cannot find the command — a GUI-launched Orca and `wsl.exe` both come with a bare `PATH` — it retries once through your login shell (`bash -lc 'exec "$@"' _ <command> …`), which is where a Vibe install puts it. |
| **Run Vibe in WSL** | Windows only. Run the command inside this WSL distribution. Left empty, a workspace Orca records as a `\\wsl.localhost\…` path uses its own distribution, and the folder is translated to its Linux path (`wsl.exe -d <distro> --cd <path> -- vibe-acp`). |
| **Reopen the last conversation** | When the panel opens, reconnect and let Vibe replay the conversation it last drew. |

The plugin asks for three capabilities, and nothing else:

- `storage:own` — keep the conversation it drew, so the panel opens with content.
- `settings:own` — read the settings above.
- `workspace:read` — find the folder of the workspace you are in, which is where the conversation
  runs. It never writes to a workspace, terminal or file.

## Requirements

- Orca 1.4.248 or newer, the first release with the `Box` container the panel draws with.
- Mistral Vibe installed and signed in, with `vibe-acp` on `PATH` (`vibe --setup` once). Any Vibe
  that ships ACP mode works; `vibe-acp --version` tells you what you have.

## Installing it in Orca

From a shell on the machine that runs the Orca *desktop app*:

```sh
orca plugin install therzzzn/mistral-vibe-chat-view   # from GitHub, no catalog needed
orca plugin dev load <folder>                       # or a development folder: edits reload it
orca plugin open local.mistral-vibe-chat-view --panel chat
```

A plugin worker runs on the desktop machine, so when the folder lives in WSL, pass its Windows
path — for this checkout, `\\wsl.localhost\Debian\home\sora\p\productivity\orca\plugins\mistral-vibe-chat-view`.
The first load asks for approval and lists the three capabilities above.

To publish instead, tag the release, add the `orca-plugin` topic to the repository and generate the
catalog release entry with `orca plugin release-entry .` — `docs/publishing.md` has the whole
checklist and what it still needs.

## Development

```sh
orca plugin types .                # write .orca/types for the editor
orca plugin test .                 # 47 tests in Node, no Orca window
orca plugin check . --json         # render the panel twice against a stand-in host
VIBE_CHAT_E2E=1 orca plugin test . # drive the real vibe-acp end to end (costs a model call)
node scripts/vibe-acp-smoke.mjs   # check the ACP facts the upstream patch rests on
orca plugin dev watch . --check --shot .orca/shots --json
orca plugin validate . --json && orca plugin inspect . --json
npx -p typescript@5.9.3 tsc -p .
```

| File | What it holds |
| --- | --- |
| `src/panel.tsx` | The chat view: messages, composer, approval card, model and mode pickers. |
| `src/worker.ts` | The worker Orca starts: request handlers, the workspace folder, the settings. |
| `src/engine.ts` | The conversation: process lifecycle, sessions, patches, storage, WSL launch. |
| `src/acp.ts` | A JSON-RPC client over the agent's stdio, framed one JSON object per line. |
| `src/transcript.ts` | `session/update` → chat items (messages, thoughts, tool calls, plans). |
| `src/protocol.ts` | The panel ↔ worker contract, typed once for both sides. |

`src/engine.test.ts` drives the engine with a scripted stand-in process; `src/live.test.ts` is the
opt-in real one.

## Licence

MIT.
