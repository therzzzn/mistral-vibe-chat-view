# Reply to stablyai/orca#59547

Draft for the thread; not posted. Facts marked "observed" come from a live `vibe-acp` 3.2.1
session (16 checks, output in `docs/upstream/live-smoke.md`); source references are to
`stablyai/orca` at `b8b0fa0a`.

---

Same wall from the other end: a **local CLI harness** rather than a remote bridge. Mistral Vibe
ships `vibe-acp`, which speaks plain ACP, and it has no chat surface for the same reason — no
`ACP_LAUNCH_SPECS` entry, so `orca agent launch --agent mistral-vibe --surface chat` answers
`agent_launch_surface_unavailable`. I have the spec working as a patch (no `dialect`, no flags, four
modes mapped onto Vibe's own selectors) and checked every field against a live session:
https://github.com/therzzzn/mistral-vibe-chat-view/blob/master/docs/orca-chat-parity.md

Your three points, from that side of the fence:

1. **Minimal spec, agreed — but the minimum is bigger than the spec.** Two registries sit beside
   `ACP_LAUNCH_SPECS` and a new chat agent cannot skip either: `NATIVE_CHAT_AGENTS` in
   `agent-chat-permission-support.ts` (which modes the chat picker offers) and
   `NATIVE_CHAT_AGENT_PROFILES` in `native-chat-agent-profiles.ts`, whose `Record<NativeChatAgent, …>`
   makes a missing entry a **compile error**, by design ("every chat agent is listed so a new one
   cannot miss its skills"). So a declarative schema either derives those two tables from defaults
   or has to expose them; leaving them out gives a harness that starts but offers no modes and no
   commands.
2. **Capability posture, with a caveat.** Observed: Vibe never asked the client for `fs/*` or
   `terminal/*` — it ran `bash` itself and went through `session/request_permission` (allow_once /
   allow_always / command-scoped variants). So `{fs: false, terminal: false}` is right for it, but
   that is the *agent's* posture, not the transport's: some local CLIs do use client `fs/*`, and a
   per-transport default would wrongly sandbox them. Default by harness, with `remote-only` as the
   install-time preset.
3. **Plugin-relative `command`/`args`, agreed** — and `installDirectories` needs the same treatment
   (Orca searches `PATH` plus the dirs a spec names, so a bundled bridge has to name its own plugin
   folder). One more field fights the remote case today: `account: AcpAccountBinding` is **required**
   on `AcpLaunchSpec`; Vibe pins `$VIBE_HOME`, and a hosted agent has no home at all, so the schema
   needs an explicit "no account" value rather than a dummy path.

Two gaps your RFC doesn't hit yet, both of which stopped Vibe short of a full chat:

- **`modelDiscovery: 'session'` needs `session/delete`.** Vibe advertises `sessionCapabilities.delete`
  so Orca can delete the session it listed in; without it
  `acp-listing-session-models.ts` throws "*cannot delete a session, so it lists its models only in
  chats*", and the only other escape is `discardSession`. A bridge that cannot delete its upstream
  session must therefore declare `kind: 'unavailable'` — worth a sentence in the schema.
- **`instructions` is not really optional.** Absent it, any launch with standing instructions throws
  "*cannot take this chat's standing instructions, so it did not start*"
  (`acp-instructions.ts`), which is every bot. For Vibe the only channel is the folder's `AGENTS.md`,
  and Vibe reads that **only** in a folder listed in `$VIBE_HOME/trusted_folders.toml` — with the
  folder trusted by hand the instruction showed up in the reply, without it the file was ignored, and
  `_meta` hints on `session/new` changed nothing. A hosted harness needs its own answer here, so the
  schema should make the channel explicit instead of leaving it to each harness to invent.

Happy for `vibe-acp` to be the second consumer alongside `dist/acp-bridge.mjs` when the format
lands — one local signed-in CLI, one remote bridge, which should cover both shapes. The Vibe spec
is ready as a PR and I would rather send it after the harness format question is settled than
before.
