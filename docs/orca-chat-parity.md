# Giving Mistral Vibe Orca's chat surface

What the user wants: Mistral Vibe in the same chat tab as pi, droid, opencode and kilocode —
desktop chat, mobile chat, and selectable when creating a bot or handing over a worktree. Not a
sidebar panel. This note records why a plugin cannot do it today, and what does.

## Why the chat is refused

```
$ orca agent launch --agent mistral-vibe --surface chat --json
{ "ok": false,
  "error": { "code": "agent_launch_surface_unavailable",
             "message": "mistral-vibe can't open as a chat here because this agent has no
                         structured session. Start it in a terminal instead." } }
```

An agent gets a structured chat when `acpLaunchSpecFor(agent)` finds it in `ACP_LAUNCH_SPECS`
(`src/main/acp/launch/acp-launch-registry.ts`). That list holds 22 agents — grok, opencode,
opencode2, omp, antigravity, copilot, kimi, cursor, hermes, kiro, goose, auggie, kilo, mimo,
gemini, droid, qwen-code, cline, devin, codebuddy, dsh, qoder-cn — and no `mistral-vibe`, `crush`
or `jcode`. Everything else (chat tabs, `--surface chat`, bot creation, worktree handover, mobile
chat) reads that one registry, which is why Vibe is missing from all of them at once.

## Why a plugin cannot add it

The plugin manifest has no contribution point for agents. The nearest one is reserved:

```
$ orca plugin validate .    # with contributes.agentHarnesses: [{ "id": "mistral-vibe", … }]
contributes.agentHarnesses: is reserved for coding-agent harness definitions and must be empty for now
```

`docs/reference/plugin-manifest.md` says the same: `agentHarnesses` is "Reserved for
coding-agent harness definitions; must be empty until their format is defined", and the planned
shape is "new coding-agent harnesses described as data: how to launch them and read their status".
So the plugin-shaped delivery the goal asks for is designed at Orca's end but not implemented. Until
Orca ships that format, no community plugin can put Vibe into the chat tab.

## What does work: `docs/orca-chat-parity.patch`

Five files against `stablyai/orca`, two of them new:

- `src/main/mistral-vibe/mistral-vibe-acp-launch-spec.ts` — `vibe-acp`, no launch flags, plain ACP
  dialect, `VIBE_HOME` account binding, `~/.local/bin` install directory, Vibe's four modes mapped
  onto its session selectors, `/compact` support, `keepsEverySession` (ACP has no `session/delete`).
- `src/main/mistral-vibe/mistral-vibe-acp-launch-spec.test.ts` — the registration, the mode
  mapping, the account binding and the setup commands, asserted through the same entry points a
  chat start uses.
- `acp-launch-registry.ts` — import it and append to `ACP_LAUNCH_SPECS`.
- `agent-session-setup-commands.ts` — `mistral-vibe` signs in with `vibe --setup` and installs with
  `uv tool install mistral-vibe`.
- `agent-chat-permission-support.ts` and `native-chat-agent-profiles.ts` — the two registries a chat
  agent cannot be missed in: its permission modes, and the profile that decides slash commands and
  skill folders (`null`: Orca knows no Vibe skill folders yet).

Facts the spec rests on, all checked against `vibe-acp` 3.2.1 on this machine:

| Question | Answer |
| --- | --- |
| Launch flags for model / mode / thinking | None exist. `vibe-acp` accepts only `-h`, `-v`, `--setup`; the model, `mode` (ask, accept-edits, smart-approve, auto-approve) and `thinking` arrive as session config options on `session/new`, which the chat's pickers already read. |
| Approvals | Standard `session/request_permission`, with `allow_once` / `allow_always` / `reject_once` / `reject_always` plus Vibe's path-scoped variants. |
| Reopening a conversation | `session/load` replays it as `session/update` notifications before answering; every chunk carries `messageId`, hence `historyCatchUp: 'user-message-id'`. |
| Where Vibe keeps its state | `$VIBE_HOME` (default `~/.vibe`): config, sign-in, sessions. |
| Install location | `uv tool install mistral-vibe` → `~/.local/bin/vibe-acp`. |

## What has been checked, and what has not

On a fresh clone of `stablyai/orca` at `b8b0fa0a` with the patch applied (`git am`):

- `vitest run src/main/mistral-vibe/mistral-vibe-acp-launch-spec.test.ts` — 7 tests pass.
- The neighbours a new chat agent touches — `src/main/qoder-cn`, `src/main/acp/launch`,
  `src/main/hermes`, `src/shared/native-chat`, `src/shared/agent-launch` — 76 files, 429 tests
  pass. `src/main/runtime/agent-session`, `src/main/agent-launch`, `src/shared/agent-session` and
  `src/shared/agent-status`: 458 pass, with 3 failures in
  `agent-session-store-transactions.test.ts` that reproduce on the parent commit without the patch.
- `tsrs --project config/tsconfig.node.json` (the repo's native type checker) reports four
  `TS5088` cyclic-type errors in `src/main/runtime/orchestration/crew/*` and
  `structured-claude-piped-test-support.ts`, and none in the files this patch touches. Plain `tsc`
  cannot finish on this 9 GB machine; it runs out of memory on the whole node project.

Still to do before it could merge:

1. A full `pnpm test`, and a real launch — macOS and Windows — of
   `orca agent launch --agent mistral-vibe --surface chat`. Nothing here has started a Vibe chat
   through Orca.
2. `instructions`: absent, so a chat with standing instructions — every bot — cannot start until
   Vibe's instructions channel is mapped. Vibe reads the folder's `AGENTS.md` as project context,
   so writing Orca's block there (`writeFolderContextFile`) is the likely delivery; it needs a live
   check first.
3. Decide `modelDiscovery`: Vibe lists models in-session, so the new-chat picker needs either
   `kind: 'session'` discovery (which would also have to discard the listing session, since Vibe
   keeps every one under `$VIBE_HOME/logs/session/unified/<id>`) or `kind: 'unavailable'` (what the
   patch ships).
4. Decide `transcriptImport`: `null` until Vibe's journal format is mapped, so Session History
   shows no Vibe rows.

## Apply and try it

Ready-to-post text for both requests is in `docs/upstream/`: `pr-mistral-vibe-launch-spec.md` for
this patch and `issue-open-agent-harnesses.md` for opening the reserved contribution point.

```sh
git clone https://github.com/stablyai/orca && cd orca
git checkout -b mistral-vibe-chat
git am docs/orca-chat-parity.patch
pnpm install && pnpm run build:cli
# then, from a build of the app:
orca agent launch --agent mistral-vibe --surface chat
```

For a machine that already has Orca installed, the same spec can be injected into the packaged
`app.asar` instead, which works until the next update and is not something to ship to anyone.

## Meanwhile: the sidebar plugin in this repo

`src/` here is still a working chat view for Vibe — streamed answers, tool calls, approvals, model
and mode pickers, past conversations — as a sidebar panel. It is desktop-only and no bot or mobile
client can use it, but it is installable today through Orca's plugin catalog.
