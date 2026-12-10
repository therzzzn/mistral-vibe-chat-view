# Reply to stablyai/orca#59547

Posted version. Facts come from a live `vibe-acp` 3.2.1 session (`docs/upstream/live-smoke.md`) or
from `stablyai/orca` at `b8b0fa0a`.

---

Tested with `vibe-acp` 3.2.1 (local CLI, plain ACP) — a second consumer beside `dist/acp-bridge.mjs`
(remote bridge). Points below are checked against `stablyai/orca` at `b8b0fa0a`.

1. No `dialect` and no launch flags are needed: model, mode and thinking level come from `session/new`
   config options. A minimal `protocol: "acp-stdio"` entry plus a `--version` probe covers this case.
2. A harness format that stops at the launch spec produces an agent with no modes and no commands.
   `NATIVE_CHAT_AGENTS` (`agent-chat-permission-support.ts`) decides which modes the chat offers;
   `NATIVE_CHAT_AGENT_PROFILES` (`native-chat-agent-profiles.ts`) is typed
   `Record<NativeChatAgent, …>`, so a missing entry fails the build. The format has to derive or
   expose both.
3. `defaultCapabilities` describes the harness, not the transport. In the `vibe-acp` session the client
   was never asked for `fs/*` or `terminal/*`: tools ran agent-side and approvals arrived as
   `session/request_permission` with `allow_once`, `allow_always` and `reject_once`, where
   `_meta.required_permissions` narrows `allow_always` to command patterns. A per-transport default
   would wrongly sandbox a local CLI that does use client `fs/*`; `remote-only` belongs in the
   install-time approval.
4. The format also needs `installDirectories`: Orca searches `PATH` plus the directories a spec names,
   so a bundled bridge cannot name its own plugin folder today.
5. `account: AcpAccountBinding` is required on `AcpLaunchSpec`. `vibe-acp` pins `$VIBE_HOME`; a hosted
   harness has no account home, so the field needs an explicit "none".
6. `modelDiscovery: 'session'` requires `sessionCapabilities.delete`. Without it,
   `acp-listing-session-models.ts` throws "cannot delete a session, so it lists its models only in
   chats". Fallbacks when `delete` is absent: `discardSession`, or `kind: 'unavailable'`.
7. `instructions` is required. With it unset, any launch that has standing instructions throws "cannot
   take this chat's standing instructions, so it did not start" (`acp-instructions.ts`), and a bot's
   chat always has them. `vibe-acp` reads the folder's `AGENTS.md` only when the folder is listed in
   `$VIBE_HOME/trusted_folders.toml`; `_meta` on `session/new` had no effect. The format has to define
   the standing-instructions fallback instead of leaving it per harness.

Reference implementation of these constraints for a local CLI harness:
https://github.com/therzzzn/mistral-vibe-chat-view/blob/master/docs/orca-chat-parity.md
