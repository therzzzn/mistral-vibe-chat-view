# Testing the launch spec before it goes upstream

Nothing here needs an Orca build. `scripts/vibe-acp-smoke.mjs` drives the `vibe-acp` on `PATH` and
checks every fact the patch depends on; `scripts/` is a development aid, not part of the plugin that
Orca installs.

```sh
node scripts/vibe-acp-smoke.mjs           # protocol facts only, no model turns
node scripts/vibe-acp-smoke.mjs --model   # adds one approval probe and one AGENTS.md probe
```

## What it prints on this machine (vibe-acp 3.2.1, WSL Debian, 2026-12-07)

```
ok   initialize answers — loadSession=true
ok   session/delete is advertised, so a listing session can be removed
ok   session/new opens a session with no launch flags
ok   the four modes the spec maps onto are advertised — ask, accept-edits, smart-approve, auto-approve
ok   model, mode and thinking arrive as session config options — mode, model, thinking
ok   session accepts mode 'ask' — ask
ok   session accepts mode 'accept-edits' — accept-edits
ok   session accepts mode 'smart-approve' — smart-approve
ok   session accepts mode 'auto-approve' — auto-approve
ok   under ask a risky command arrives as session/request_permission — allow_once, allow_always, allow_always, reject_once
ok   the answered turn ends — end_turn
ok   session/load replays the conversation before it answers — 6 chunks, 3 carrying update.messageId
ok   /compact is advertised with an instructions hint
ok   session/delete removes the session
ok   session/list no longer shows it
ok   AGENTS.md follows the trust list — folder is not trusted, so AGENTS.md was ignored
```

## What this settled, and what it changed in the patch

- **`modelDiscovery` moved from `unavailable` to `session`.** A live `initialize` reports
  `sessionCapabilities: { list, delete, fork, close }`, and `session/delete` answers `{}`, so the
  session a listing opens can be deleted afterwards. That is exactly what `kind: 'session'` needs,
  and it means the new-chat picker can offer Vibe's models instead of none.
- **`keepsEverySession` was removed.** It existed because ACP was assumed to have no
  `session/delete`. Vibe has one, so a naming task's session can be cleaned up like any other, and
  the flag had no reason to be there.
- **`historyCatchUp: 'user-message-id'` stayed.** The replay puts `messageId` on `update.messageId`
  (not `_meta`), which is the field `acp-history-replay.ts` reads for that identity.
- **`permissionModeConfig` stayed, with one nuance worth knowing.** Under `ask`, `echo` ran without
  asking, while `rm -rf` arrived as a standard `session/request_permission` with `allow_once`,
  `allow_always` and command-scoped variants. Vibe's modes classify by risk; Orca selects a mode
  and answers only what Vibe asks about.
- **`instructions` still has no delivery, and the reason is now specific.** Vibe reads a folder's
  `AGENTS.md`, but only for a folder listed in `$VIBE_HOME/trusted_folders.toml`. With the folder
  added by hand the token in `AGENTS.md` showed up in the reply; without it, it was ignored, and
  `_meta` trust hints on `session/new` changed nothing. So a bot's instructions would be written
  into `AGENTS.md` and then silently unused unless Orca also trusts the folder in Vibe's own list.

## Standing instructions over ACP (probed by hand, not by the script)

A second probe, kept out of the script because it writes to Vibe's trust store:

```
session/new _meta  → workspace_trust.status = untrusted, availableDecisions = [trust_cwd, decline]
_trust/status      → { "trust_status": "untrusted", "details": { detectedFiles: ["AGENTS.md"], ... } }
_trust/decision    → { "trust_status": "trusted" }        # decision: "trust_cwd"
reply              → "Hello — good to see you.\n\nVIBE-TRUST-OK"
```

`AGENTS.md` was honoured after the decision and ignored before it, and `trusted_folders.toml` gained
the folder. Both methods need a `sessionId`: Vibe rejects a session-less decision because it is a
persistent write to the trust store.

## What is still untested

`orca agent launch --agent mistral-vibe --surface chat` in a real app, on Windows and on macOS, and
mobile chat — none of that exercises the plugin or this smoke script. It needs a patched app (or an
upstream build) on a machine with the desktop plugin service, which this WSL runtime does not have.
