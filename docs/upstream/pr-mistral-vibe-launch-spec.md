# Upstream request A — a launch spec for Mistral Vibe

A pull request against `stablyai/orca`. The code is `docs/orca-chat-parity.patch` in this repository
(`git am`-ready); every ACP claim below was checked against a live `vibe-acp` 3.2.1 with
`scripts/vibe-acp-smoke.mjs` (`docs/upstream/live-smoke.md`).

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
> The spec, with what a live session confirmed:
>
> - `command: 'vibe-acp'`, `args: () => []`. The binary accepts only `-h`, `-v` and `--setup`; the
>   model, the mode and the thinking level are session config options (`model`, `mode`, `thinking`)
>   advertised on `session/new`, which the chat's pickers already read.
> - `dialect: {}` — approvals are a standard `session/request_permission`. Under `ask`, a `rm -rf`
>   arrives with `allow_once`, `allow_always`, `reject_once` and Vibe's command-scoped variants,
>   while an `echo` runs without asking: Vibe classifies by risk in every mode.
> - `permissionModeConfig`: the session advertises `ask`, `accept-edits`, `smart-approve`,
>   `auto-approve`, and `session/set_config_option` accepted each one, so the mapping is
>   `auto: 'smart-approve'` and `full-access: 'auto-approve'`. Because Vibe enforces these itself,
>   Orca selects a mode instead of answering requests. The agent joins `NATIVE_CHAT_AGENTS` with
>   Ask / Accept Edits / Auto / Full access and `NATIVE_CHAT_AGENT_PROFILES` as `null`: Orca knows no
>   Vibe skill folders, so no folder scan runs and live sessions report their own commands.
> - `historyCatchUp: 'user-message-id'`: `session/load` replays the conversation before it answers,
>   and every user, thought and answer chunk carries `update.messageId` — the field
>   `acp-history-replay.ts` reads for that identity.
> - `modelDiscovery: { kind: 'session', … }`: only a session lists the models a plan allows, and
>   `initialize` advertises `sessionCapabilities.delete`, so Orca deletes the listing session
>   afterwards. That is why this spec needs no `keepsEverySession`.
> - `account: directoryAccountBinding('VIBE_HOME', …)`: config, sign-in and sessions live under
>   `$VIBE_HOME`, default `~/.vibe`.
> - `installDirectories: ['~/.local/bin']`, where Vibe's documented `uv tool install` puts `vibe`
>   and `vibe-acp`.
> - `compaction: true, compactionInstructions: true` — `available_commands_update` lists `/compact`
>   with an optional instructions hint.
> - `loginCommand: ['vibe', '--setup']`, `installCommand: 'uv tool install mistral-vibe'` in
>   `AGENT_SESSION_SETUP_COMMANDS`. Vibe ships no PowerShell installer, so a Windows host gets no
>   install line rather than a wrong one.
>
> On Mistral's side this is the accepted shape rather than a workaround. Its 2026-12-01 allowance
> change counts usage made through non-Mistral products against the API allowance instead of the Vibe
> allowance, and it adds that "the use of Mistral harnesses via ACP with third-party tools is
> accepted". This spec launches Mistral's own `vibe-acp` and speaks ACP to it: no key is copied, no
> request is re-pointed at `api.mistral.ai`, so a Vibe allowance stays Vibe usage.
>
> One thing is deliberately missing and it is the one that blocks bots: **`instructions`.** Absent,
> a chat with standing instructions cannot start. Vibe reads the folder's `AGENTS.md`, but only when
> that folder is listed in `$VIBE_HOME/trusted_folders.toml` — with the folder trusted by hand, the
> token in `AGENTS.md` showed up in the reply, without it the file was ignored, and `_meta` trust
> hints on `session/new` changed nothing. So a delivery would write `AGENTS.md` and still need Orca
> to trust the folder in Vibe's own list, which touches a file Vibe owns. I would rather take your
> direction than guess: trust the folder from Orca, add a session flag on Vibe's side, or leave
> Vibe's chats instruction-less for now.
>
> `transcriptImport` is `null`, so Session History shows no Vibe rows until Vibe's journal format is
> mapped.
>
> What I ran, on a clone at `b8b0fa0a` with this patch applied:
>
> - `vitest run src/main/mistral-vibe` — 7 pass.
> - The suites a new chat agent touches: `src/main/qoder-cn`, `src/main/acp/launch`,
>   `src/main/hermes`, `src/shared/native-chat`, `src/shared/agent-launch` — 76 files, 429 pass.
>   `src/main/runtime/agent-session`, `src/main/agent-launch`, `src/shared/agent-session`,
>   `src/shared/agent-status` — 458 pass, and the 3 failures in
>   `agent-session-store-transactions.test.ts` fail the same way on the parent commit.
> - `tsrs --project config/tsconfig.node.json` — clean for every file here; it reports four
>   `TS5088` cyclic-type errors in `src/main/runtime/orchestration/crew/*` and
>   `structured-claude-piped-test-support.ts`, which are there without this patch.
>
> What I could not do: a full `pnpm test`, and a real
> `orca agent launch --agent mistral-vibe --surface chat` on macOS and on Windows, or on mobile. My
> own machine is a Windows Orca desktop whose Vibe lives in WSL, and this runtime has no desktop
> plugin service, so opening a Vibe chat tab needs a build from this branch — which is what I would
> like to try before this merges rather than after.

## Where it stands locally

- Patch applies to `main` at `stablyai/orca` (`git am docs/orca-chat-parity.patch`), six files, two
  of them new, and its test passes.
- The ACP facts the spec stores are re-checkable at any time with `node scripts/vibe-acp-smoke.mjs
  --model` (16 checks; the output is in `docs/upstream/live-smoke.md`).
- Not yet done: a full `pnpm test`, and a launch of the chat surface itself on macOS, Windows and
  mobile.
