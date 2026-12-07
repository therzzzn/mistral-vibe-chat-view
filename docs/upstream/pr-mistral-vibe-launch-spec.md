# Upstream request A — a launch spec for Mistral Vibe

A pull request against `stablyai/orca`. Everything below is checked against `vibe-acp` 3.2.1 on
this machine; the code is `docs/orca-chat-parity.patch` in this repository (`git am`-ready).

- **Title:** Add Mistral Vibe as a chat agent
- **Files:** `src/main/mistral-vibe/mistral-vibe-acp-launch-spec.ts` and its test (new),
  `src/main/acp/launch/acp-launch-registry.ts`,
  `src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts`,
  `src/shared/agent-launch/permissions/agent-chat-permission-support.ts`,
  `src/shared/native-chat/input/commands/native-chat-agent-profiles.ts`

## Body

> Vibe (`vibe-acp`, `uv tool install mistral-vibe`) speaks plain ACP, so it needs a launch spec and
> no dialect. Today it is the one CLI agent I use with no chat surface:
> `orca agent launch --agent mistral-vibe --surface chat` answers
> `agent_launch_surface_unavailable … this agent has no structured session`, which also takes it out
> of bot creation, worktree handover and mobile chat, since those read the same registry.
>
> The spec:
>
> - `command: 'vibe-acp'`, `args: () => []`. The binary accepts only `-h`, `-v` and `--setup`, so
>   nothing is passed at launch. The model, the mode and the thinking level are session config
>   options with the ids `model`, `mode` and `thinking`, advertised on `session/new`, which the
>   chat's pickers already read.
> - `dialect: {}` — approvals are a standard `session/request_permission` with `allow_once`,
>   `allow_always`, `reject_once`, `reject_always` and Vibe's path-scoped variants.
> - `permissionModeConfig`: Vibe enforces its own four modes — `ask`, `accept-edits`,
>   `smart-approve`, `auto-approve` — and its session `modes` list is exactly the `mode` config
>   option, so the mapping is `auto: 'smart-approve'` and `full-access: 'auto-approve'`, and Orca
>   does not answer the requests Vibe already handles. The agent joins `NATIVE_CHAT_AGENTS` with
>   Ask / Accept Edits / Auto / Full access, and `NATIVE_CHAT_AGENT_PROFILES` as `null`: Orca knows
>   no Vibe skill folders, so no folder scan runs and live sessions report their own commands.
> - `historyCatchUp: 'user-message-id'`: `session/load` replays the conversation as
>   `session/update` notifications before it answers, and every chunk carries `messageId`.
> - `account: directoryAccountBinding('VIBE_HOME', …)`: config, sign-in and sessions live under
>   `$VIBE_HOME`, default `~/.vibe`.
> - `installDirectories: ['~/.local/bin']`, where Vibe's documented `uv tool install` puts `vibe`
>   and `vibe-acp`.
> - `compaction: true, compactionInstructions: true` — `/compact` is advertised by every Vibe
>   session and takes instructions.
> - `keepsEverySession: true` — ACP has no `session/delete`, so a naming task's session would land
>   in the user's own history.
> - `loginCommand: ['vibe', '--setup']`, `installCommand: 'uv tool install mistral-vibe'` in
>   `AGENT_SESSION_SETUP_COMMANDS`. Vibe ships no PowerShell installer, so a Windows host gets no
>   install line rather than a wrong one.
>
> Deliberately left open, each one keeping Vibe out of something today, and happy to take a
> direction on any of them:
>
> - **`instructions`.** Absent, a chat with standing instructions cannot start — and every bot has
>   them. Vibe reads the folder's `AGENTS.md` as project context, so the likely delivery is
>   `writeFolderContextFile(cwd, 'AGENTS.md', …)` like Hermes' `.hermes.md`, but that writes into a
>   file users hand-write, so I would rather confirm on a live session before shipping it.
> - **`modelDiscovery`.** `unavailable` for now: Vibe lists its models inside a session, so the
>   new-chat picker needs `kind: 'session'`, and since Vibe keeps every session under
>   `$VIBE_HOME/logs/session/unified/<id>`, a listing would need a `discardSession` that removes
>   that folder — touching the user's real store. Tell me which you prefer.
> - **`transcriptImport`.** `null`, so Session History shows no Vibe rows until Vibe's journal
>   format is mapped.
>
> What I ran, on a clone at `b8b0fa0a` with this patch applied:
>
> - `vitest run src/main/mistral-vibe/mistral-vibe-acp-launch-spec.test.ts` — 7 pass.
> - The suites a new chat agent touches: `src/main/qoder-cn`, `src/main/acp/launch`,
>   `src/main/hermes`, `src/shared/native-chat`, `src/shared/agent-launch` — 76 files, 429 pass.
>   `src/main/runtime/agent-session`, `src/main/agent-launch`, `src/shared/agent-session`,
>   `src/shared/agent-status` — 458 pass, and the 3 failures in
>   `agent-session-store-transactions.test.ts` fail the same way on the parent commit.
> - `tsrs --project config/tsconfig.node.json` — clean for every file here; it reports four
>   `TS5088` cyclic-type errors in `src/main/runtime/orchestration/crew/*` and
>   `structured-claude-piped-test-support.ts`, which are there without this patch.
>
> What I could not do, and would rather have help with than guess at: a full `pnpm test`, and a real
> `orca agent launch --agent mistral-vibe --surface chat` on macOS and on Windows. I checked every
> ACP fact above against `vibe-acp` 3.2.1 directly, but never started a chat through Orca, and my
> own machine — a Windows Orca desktop whose Vibe lives in WSL — is not a configuration CI covers.

## Where it stands locally

- Patch applies to `main` at `stablyai/orca` (`git am docs/orca-chat-parity.patch`), six files,
  two of them new, and its test passes.
- Not yet done: a full `pnpm test`, and a launch on macOS and Windows.
