# Publishing this plugin

Everything a listing needs is in the repository except the things that can only come from the
person who owns the account it is published under. This file is the checklist for those.

## What is already done

Published at `https://github.com/therzzzn/mistral-vibe-chat-view`, so the publisher is `therzzzn`
and the plugin installs as `therzzzn.mistral-vibe-chat-view`.

Checked against Orca's own standards — the manifest reference, the catalog reference, the listing
policy and the host API reference, plus every gate the plugin directory runs:

| Rule | Where it comes from | This plugin |
| --- | --- | --- |
| Manifest format 2, valid, no deprecated fields | `plugin-manifest.md` | `orca-plugin.json` validates; no `publisher`, no deprecated key |
| `engines.orca` reaches every feature used | host API version table, `ui.catalog` table | `>=1.4.248`: `Box` is catalog 4 (1.4.248) and `Collapsible`, `Markdown`, `CodeView`, `Callout`, `Textarea` and `IconButton.tooltip` are 1.4.247; the newest host method used is `workspace.list`, host API 1.3 (1.4.247) |
| Capabilities match what the code asks for | `plugin-host-api.md` | `storage:own`, `settings:own`, `workspace:read`; no worker method outside them is called |
| Execution profile is the least that works | `plugin-manifest.md` | `trusted-worker`, because `main` is a worker; the panel alone would be `sandboxed-ui` |
| Free, no paywall | listing policy | free, MIT |
| No tracking or data collection | listing policy | no network call at all: `grep` finds no `fetch`, no telemetry, no analytics |
| No impersonation | listing policy | `author` is `therzzzn`, the README and the description say it is unofficial and not endorsed by Mistral or Stably |
| No obfuscated code | listing policy | plain TypeScript sources, no build step for the panel (`ui: "components"`) |
| Images | manifest reference | `images/icon.png`, 256×256 static PNG, 2.8 KB (needs ≥128×128 square, ≤256 KB) |
| Install size | `plugin-content-hash.ts` | 27 files, 181 KB; `.git`, `.orca` and `node_modules` are skipped by Orca |
| Gates | `plugin-authoring.md` | `orca plugin validate`, `orca plugin check` (both scenarios, no issues), `orca plugin test` (47), `orca plugin release-entry`, and the directory's own `config/scripts/plugin-authoring/content-validation/validate-plugin-files.mjs` |

`orca plugin check` also proves the listing side: the panel renders in both of its scenarios with no
issues or warnings, which is the same render the directory runs against the latest release.

## What is left

1. **Push the release tag**, once `version` in `orca-plugin.json` matches the commit it names:

   ```sh
   git tag -a v0.1.0 -m v0.1.0
   git push origin master v0.1.0
   ```

   The tag is a convenience for readers; a catalog pins a full commit SHA and the plugin's
   `contentHash`, not a tag, and each listed version is permanent. The tag exists locally and has
   not been pushed.
2. **Add the `orca-plugin` topic** to the repository, which is what the plugin directory indexes:

   ```sh
   gh repo edit therzzzn/mistral-vibe-chat-view --add-topic orca-plugin
   ```

3. **Check the listing** at `https://orca.dev/plugins/therzzzn/mistral-vibe-chat-view`. The install
   link to put in a README is
   `https://orca.dev/plugins/therzzzn.mistral-vibe-chat-view?catalog=community`.
4. **Ask for a community catalog entry.** A catalog entry pins the exact commit and file hash and
   records GitHub's numeric owner and repository ids the first time a plugin is listed, so the
   entry is written by whoever maintains the catalog, not by the plugin. Hand them the output of
   `orca plugin release-entry . --json`, which already has the right `commit`, `contentHash`,
   `execution`, `minimumOrca`, `types`, `capabilities` and `fileTypes`. The plugin is the
   repository root, so there is no `source.path` and `source` is:

   ```json
   { "kind": "git", "url": "https://github.com/therzzzn/mistral-vibe-chat-view.git", "ref": "master" }
   ```

   `commit` must be a full 40-character SHA; a tag or branch name is refused.

## Still missing: the images

The manifest carries no `cover` and no `screenshots` because both must be real captures of the
panel, and this machine has no Orca desktop plugin service to make them (`Plugin service is not
available on this runtime`). On the desktop, with a conversation on screen:

```sh
orca plugin dev watch . --check --shot .orca/shots --json
```

Then add to `orca-plugin.json`, under the `"icon"` line:

```json
"screenshots": [{ "path": "images/chat.png", "alt": "A streamed answer with a tool call and an approval card" }]
```

Screenshots must be at least 1280×800 and 1536 KB each, at most six and 8 MB together; a cover is
at least 800×500 and 1024 KB. Keep the images static and do not imitate Orca's trust badges.

## What a chat tab instead of a sidebar panel still needs

This plugin contributes a right-sidebar panel, which is the only chat surface a plugin can
contribute today: a chat *tab* like pi, droid, opencode and kilocode get is gated on
`ACP_LAUNCH_SPECS` in Orca itself, and `contributes.agentHarnesses` is still a reserved, empty-only
key. `docs/orca-chat-parity.md` has the evidence and `docs/orca-chat-parity.patch` the upstream
change.
