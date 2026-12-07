# Upstream request A — a launch spec for Mistral Vibe

A pull request against `stablyai/orca`. Everything below is checked against `vibe-acp` 3.2.1 on
this machine; the code is `docs/orca-chat-parity.patch` in this repository (`git am`-ready).

- **Title:** Add Mistral Vibe as a chat agent
- **Label:** none needed; it touches only the ACP launch registry
- **Files:** `src/main/mistral-vibe/mistral-vibe-acp-launch-spec.ts` (new),
  `src/main/acp/launch/acp-launch-registry.ts`, `src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts`

## Body

> Vibe (`vibe-acp`, `uv tool install mistral-vibe`) speaks plain ACP, so it needs a launch spec and
> no dialect. Today it is the only one of the CLI agents I use that has no chat surface:
> `orca agent launch --agent mistral-vibe --surface chat` answers
> `agent_launch_surface_unavailable … this agent has no structured session`, which also takes it out
> of bot creation, worktree handover and mobile chat, since those read the same registry.
>
> The spec is 48 lines and touches nothing else:
>
> - `command: 'vibe-acp'`, `args: () => []`. The binary accepts only `-h`, `-v` and `--setup`, so
>   nothing is passed at launch. The model, the approval mode
>   (`ask`, `accept-edits`, `smart-approve`, `auto-approve`) and the thinking level are session
>   config options with the ids `model`, `mode` and `thinking`, advertised on `session/new`, which
>   the chat's pickers already read.
> - `dialect: {}` — approvals are a standard `session/request_permission` with `allow_once`,
>   `allow_always`, `reject_once`, `reject_always` and Vibe's path-scoped variants.
> - `historyCatchUp: 'user-message-id'`: `session/load` replays the conversation as
>   `session/update` notifications before it answers, and every chunk carries `messageId`.
> - `account: directoryAccountBinding('VIBE_HOME', …)`: config, sign-in and sessions live under
>   `$VIBE_HOME`, default `~/.vibe`.
> - `installDirectories: ['~/.local/bin']`, where Vibe's documented `uv tool install` puts `vibe`
>   and `vibe-acp`.
> - `compaction: true, compactionInstructions: true` — `/compact` is advertised by every Vibe
>   session and takes instructions.
> - `loginCommand: ['vibe', '--setup']`, from a new `AGENT_SESSION_SETUP_COMMANDS` entry.
>
> Deliberately left open, and happy to change either way:
>
> - `modelDiscovery`: `unavailable` for now, with the reason. Vibe lists its models inside the
>   session rather than from a listing command; if you would rather the new-chat picker show them,
>   say which discovery kind you want for that shape.
> - `transcriptImport`: `null`, so Session History shows no Vibe rows until Vibe's journal format
>   is mapped.
>
> Before merging, the parts I could not run here: a scripted-CLI fixture under
> `src/main/acp/__fixtures__/` with a spec test, the way Kilo and OpenCode have one
> (`pnpm install && pnpm test` on this area), and a real launch on macOS and on Windows. I ran it
> against a Windows Orca desktop whose Vibe lives in WSL, which is not a configuration CI covers.

## Where it stands locally

- Patch applies to `main` at `stablyai/orca` (`git am docs/orca-chat-parity.patch`).
- Not yet done: the fixture test, `pnpm install && pnpm test`, and a launch on macOS and Windows.
  Those are what the body offers to do before review.
