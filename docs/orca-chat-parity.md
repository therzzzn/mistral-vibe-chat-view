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

Six files against `stablyai/orca`, two of them new:

- `src/main/mistral-vibe/mistral-vibe-acp-launch-spec.ts` — `vibe-acp`, no launch flags, plain ACP
  dialect, `VIBE_HOME` account binding, `~/.local/bin` install directory, Vibe's four modes mapped
  onto its session selectors, session-kind model discovery (Vibe deletes the listing session
  afterwards), `/compact` support.
- `src/main/mistral-vibe/mistral-vibe-acp-launch-spec.test.ts` — the registration, the mode
  mapping, the account binding and the setup commands, asserted through the same entry points a
  chat start uses.
- `acp-launch-registry.ts` — import it and append to `ACP_LAUNCH_SPECS`.
- `agent-session-setup-commands.ts` — `mistral-vibe` signs in with `vibe --setup` and installs with
  `uv tool install mistral-vibe`.
- `agent-chat-permission-support.ts` and `native-chat-agent-profiles.ts` — the two registries a chat
  agent cannot be missed in: its permission modes, and the profile that decides slash commands and
  skill folders (`null`: Orca knows no Vibe skill folders yet).

Facts the spec rests on, all checked against a live `vibe-acp` 3.2.1 with
`scripts/vibe-acp-smoke.mjs` (`docs/upstream/live-smoke.md` has the output):

| Question | Answer |
| --- | --- |
| Launch flags for model / mode / thinking | None exist. `vibe-acp` accepts only `-h`, `-v`, `--setup`; the model, `mode` and `thinking` arrive as session config options on `session/new`, which the chat's pickers already read. |
| Modes | The session advertises `ask`, `accept-edits`, `smart-approve` and `auto-approve`, and `session/set_config_option` accepts each one for `mode`. |
| Approvals | Standard `session/request_permission`, with `allow_once` / `allow_always` / `reject_once` and Vibe's command-scoped variants. Under `ask` Vibe still runs commands it judges safe, so Orca selects the mode rather than answering every request. |
| Reopening a conversation | `session/load` replays it as `session/update` notifications before answering; each user, thought and answer chunk carries `update.messageId`, hence `historyCatchUp: 'user-message-id'`. |
| Listing models | Only a session lists them, and `initialize` advertises `sessionCapabilities.delete`, so `session/delete` removes the listing session: `modelDiscovery: { kind: 'session' }`. |
| Where Vibe keeps its state | `$VIBE_HOME` (default `~/.vibe`): config, sign-in, sessions, `trusted_folders.toml`. |
| Install location | `uv tool install mistral-vibe` → `~/.local/bin/vibe-acp`. |
| Standing instructions | `AGENTS.md` in the workspace, but read only when the folder is in `$VIBE_HOME/trusted_folders.toml`; `_meta` hints on `session/new` change nothing. |

## Why this shape, and not a wrapper

Mistral changed its allowance rules for plans on 2026-12-01: usage made through non-Mistral
products counts against the monthly API allowance instead of the Vibe allowance, and the
announcement adds that "the use of Mistral harnesses via ACP with third-party tools is accepted".
Projects that reuse a plan's Vibe key from their own client (magpie's plan path, for instance) fall
on the wrong side of that; going through Mistral's own harness does not.

This spec launches Mistral's own `vibe-acp` and speaks ACP to it. No key is copied, no request is
re-pointed at `api.mistral.ai`, and Vibe keeps its own sign-in, telemetry and update behaviour, so a
Vibe allowance is spent as Vibe usage.

## Baseline on the real app

Run against the installed Windows Orca from this WSL folder, before any patch:

```
$ orca agent launch --agent mistral-vibe --surface chat --json
{ "ok": false,
  "error": { "code": "agent_launch_surface_unavailable",
             "message": "mistral-vibe can't open as a chat here because this agent has no
                         structured session. Start it in a terminal instead." },
  "_meta": { "runtimeId": "d604d60e-…" } }
```

The runtime id is set, so the desktop app answered: this is the before-state a test of the patch has
to flip, and the same command after a patched app is the one proof that matters.

## Standing instructions: the channel exists, Orca has no hook for it

Earlier this note said a bot chat could not start because Vibe's `AGENTS.md` is only read in a
folder listed in `$VIBE_HOME/trusted_folders.toml` and `_meta` trust hints change nothing. That is
still true, and it is also not the end of the story: Vibe exposes a trust channel over ACP itself.

Vibe is a Python package (`uv tool install mistral-vibe`), so this comes from its source, not from
guessing (`vibe/acp/agent.py`):

- `session/new` answers `_meta.workspace_trust` with `status` (`trusted`, `session`, `untrusted`),
  `detectedFiles`, `settingsPath` and `availableDecisions`.
- `_trust/status { sessionId, cwd }` answers the same.
- `_trust/decision { sessionId, cwd, decision }` takes `trust_repo`, `trust_cwd` or `decline`, and
  needs the `sessionId`: "a trust decision is a persistent write to the trust store, so an untrusted
  ACP peer's claim must be anchored to a session Vibe itself created".

Probed live in a folder Vibe did not trust, with an `AGENTS.md` whose token the model has to echo:

```
session/new _meta  → workspace_trust.status = untrusted, availableDecisions = [trust_cwd, decline]
_trust/decision    → { "trust_status": "trusted" }
reply              → "Hello — good to see you.\n\nVIBE-TRUST-OK"
```

So once the decision is made, `AGENTS.md` is read and the instruction is honoured. Two consequences
for the patch:

1. `instructions: deliverVibeInstructions` becomes possible: write Orca's block into the workspace's
   `AGENTS.md` (`writeFolderContextFile`, as Hermes' `.hermes.md` does) and make the trust decision
   for that folder.
2. The decision needs the session id, and `AcpLaunchSpec` has no seam for it: `instructions.launch`
   runs around the open and returns `args`, `env`, `sessionMeta`, `aroundSessionOpen` and `release`,
   none of which can issue a request. The patch therefore needs one small addition — an
   `afterOpen(session)` on what a delivery returns, or a `sessionStarted` hook on the spec — before
   Vibe can carry a bot's instructions. That is the concrete ask from my comment on the issue.

## What has been checked, and what has not

Against the real binary:

- `node scripts/vibe-acp-smoke.mjs --model` — 16 checks: capabilities, the four modes and their
  session selectors, a live approval under `ask`, the replay's `update.messageId`, `/compact`, and
  `session/delete` plus `session/list`. `docs/upstream/live-smoke.md` has the output.

Against a fresh clone of `stablyai/orca` at `b8b0fa0a` with the patch applied (`git am`):

- `vitest run src/main/mistral-vibe` — 7 tests pass.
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

1. A full `pnpm test`, and a real launch — `orca agent launch --agent mistral-vibe --surface chat`
   on macOS and Windows, and mobile chat. Nothing here has opened a Vibe chat through Orca; this
   WSL runtime has no desktop plugin service, so it needs a patched app or an upstream build.
2. `instructions`: the channel is known now (`AGENTS.md` plus `_trust/decision`, see above), and what
   the patch still needs is one Orca hook to issue that call after `session/new`. Until then a chat
   with standing instructions — every bot — cannot start.
3. `transcriptImport`: `null` until Vibe's journal format is mapped, so Session History shows no
   Vibe rows.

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
