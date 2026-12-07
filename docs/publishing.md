# Publishing this plugin

Everything a listing needs is in the repository except the things that can only come from the
person who owns the account it is published under. This file is the checklist for those.

## What is already done

- `orca-plugin.json` validates for manifest format 2 (`orca plugin validate .`) and the listing
  check passes with no warnings (`orca plugin check . --json`).
- `images/icon.png` is a 256×256 static PNG, 2.8 KB, well inside the 128×128 minimum, square shape
  and 256 KB ceiling. The manifest points at it with `"icon": "images/icon.png"`.
- `LICENSE` is MIT and the manifest says `"license": "MIT"`, as the
  [listing policy](https://github.com/stablyai/orca/blob/main/docs/reference/plugin-listing-policy.md)
  requires a free-to-install plugin to declare.
- No `publisher` field: Orca derives it from the repository owner, the way a Go module path does.
  The manifest's `id` is `mistral-vibe-chat-view`, so a repository under `github.com/acme` installs
  as `acme.mistral-vibe-chat-view`.
- The release entry can be regenerated at any time with:

  ```sh
  orca plugin release-entry . --json
  ```

## Steps only the account owner can take

1. **Create the repository** whose owner becomes the publisher, for example
   `github.com/<owner>/mistral-vibe-chat-view`, and push `master` to it. The directory listing is
   keyed on that owner, so the name under `author` in the manifest does not decide it.
2. **Tag the release commit** after `version` in `orca-plugin.json` matches it:

   ```sh
   git tag -a v0.1.0 -m v0.1.0
   git push origin master v0.1.0
   ```

   The tag is a convenience for readers; a catalog pins a full commit SHA and the plugin's
   `contentHash`, not a tag, and each listed version is permanent.
3. **Add the `orca-plugin` topic** to the repository, which is what the plugin directory indexes:

   ```sh
   gh repo edit <owner>/mistral-vibe-chat-view --add-topic orca-plugin
   ```
4. **Check the listing** at `https://orca.dev/plugins/<owner>/mistral-vibe-chat-view`. The install
   link to put in a README is
   `https://orca.dev/plugins/<owner>.mistral-vibe-chat-view?catalog=community`.
5. **Ask for a community catalog entry.** A catalog entry pins the exact commit and file hash and
   records GitHub's numeric owner and repository ids the first time a plugin is listed, so the
   entry is written by whoever maintains the catalog, not by the plugin. Hand them the output of
   `orca plugin release-entry . --json`, which already has the right `commit`, `contentHash`,
   `execution`, `minimumOrca`, `types`, `capabilities` and `fileTypes`. For a plugin that is the
   repository root there is no `source.path`; `source` is:

   ```json
   { "kind": "git", "url": "https://github.com/<owner>/mistral-vibe-chat-view.git", "ref": "master" }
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
