# Upstream request B — let a plugin describe a coding-agent harness

An issue against `stablyai/orca`, about the reserved `contributes.agentHarnesses` point. This is the
request that would make a chat surface for a new agent deliverable as a plugin instead of a core
change.

- **Title:** `contributes.agentHarnesses`: a plugin cannot give an agent a chat surface today
- **Label:** plugins (if one exists), otherwise none

## Body

> Plugin manifests reserve `agentHarnesses` — `docs/reference/plugin-manifest.md` calls it
> "Reserved for coding-agent harness definitions; must be empty until their format is defined", and
> the planned contribution points list it as "new coding-agent harnesses described as data: how to
> launch them and read their status". `orca plugin validate` enforces the reservation:
>
> ```
> contributes.agentHarnesses: is reserved for coding-agent harness definitions and must be empty for now
> ```
>
> Meanwhile every chat surface a user can pick — chat tabs, `orca agent launch --surface chat`, bot
> creation, worktree handover, mobile chat — reads one core list, `ACP_LAUNCH_SPECS` in
> `src/main/acp/launch/acp-launch-registry.ts`. So an agent outside those 22 cannot be chatted with
> from a plugin, no matter how well the plugin knows the agent: the plugin can only contribute a
> sidebar panel, which is desktop-only and which no bot or phone client can reach.
>
> Concretely: `vibe-acp` (Mistral Vibe) speaks plain ACP — standard `session/request_permission`,
> `session/load` replay with `messageId`, `model`/`mode`/`thinking` as session config options — and
> an `AcpLaunchSpec` of about 48 lines is all it takes to give it the same chat as pi, droid,
> opencode and kilocode. I have that spec (`MISTRAL_VIBE_LAUNCH_SPEC`, with a scripted launch and a
> `vibe --setup` login command) ready to send as a PR. The question this issue asks is whether it
> should land as core code at all, or whether the data-shaped version should come first.
>
> What would help plugin authors, in rough order of what unblocks the most:
>
> 1. **The fields the core spec needs.** From one working spec: `agent`, `command`, `args`, `env`,
>    `dialect`, `historyCatchUp`, `loginCommand` (plus an install command), an account binding
>    (`$VIBE_HOME`), `installDirectories`, `modelDiscovery`, `compaction` /
>    `compactionInstructions`, `transcriptImport`, and the `sessionHistory` mapping. Most are plain
>    data; `installDirectories` and the account binding need a host call.
> 2. **Which capability gates it.** Registering a harness means the host will spawn a process and
>    drive approvals. The nearest existing capability is `agent:launch`, whose `agent.launch` host
>    call "starts an agent's CLI in a new terminal of a workspace" — it assumes the agent is one
>    Orca already knows. Widening it, or adding a capability of its own, is the decision; either
>    way the manifest should ask for it explicitly so the approval dialog can name what a plugin
>    adds.
> 3. **Trust.** A catalog plugin can then decide which binary runs and how its approvals are
>    answered. Worth deciding up front whether that needs the same review as `trusted-worker`, or a
>    narrower one, since the harness only describes a launch rather than running arbitrary code.
>
> I am not asking for a date — I would rather build the sidebar panel that works today and add the
> chat tab when the point opens. It would help to know whether the intended first version is
> declarative-only (no `dialect`, no plugin code, core handles the ACP plumbing) or as wide as
> `AcpLaunchSpec`. That answer decides how much of the spec above I keep.
