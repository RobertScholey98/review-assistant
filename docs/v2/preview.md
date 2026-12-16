# Running the private preview

This branch has two startup paths. The source checkout still uses the existing external bridge by default. The unpacked preview starts its own agent server on demand. Both use the new reading workspace. Open an item, then a file to see the full source with inline changes. The guide collapses automatically. Pin it open to keep the chapter list beside the document and source. Run `npm run build` and `npm run verify:workspace` to exercise the workspace with a temporary review and fake agents.

## Setup

Use Node 24.10 or newer, pnpm 10.33 and npm. The desktop preview requires a local installation and sign-in for the provider you intend to use. The server and both drivers are in the repository. You can leave T3 Code closed.

```sh
npm ci
(cd runtime && NPM_CONFIG_USERCONFIG=/dev/null pnpm install --frozen-lockfile && pnpm build)
REVIEW_RUNTIME=private npm start
```

The empty npm configuration avoids a conflict between pnpm and private npm registry settings. All runtime packages are public. Run the build again after changing the runtime. The shell examples here are for macOS.

**Real starts use your provider allowance.** Private mode defaults to Astra 6.3 on Codex with high reasoning. To use Opus 5.5 with high effort, launch with `REVIEW_PROVIDER=claudeAgent REVIEW_RUNTIME=private npm start`. Set `REVIEW_MODEL` to select a different supported model for that provider. Set these variables on the app that owns the session. An already running app keeps its original settings. There is no account spending cap in this build.

The server binds to loopback, discards inherited T3 connection settings and uses its own project registry, conversations and logs under the preview home. Provider CLIs still use their own account, configuration and history. Treat them as local development agents with access to your checkout. Use a trusted repository. The handoff quotes the author's claims but does not sandbox the model.

## Start a review

Choose **New review** or run the bundled command from the source checkout. Point the project at the actual checkout, including a linked worktree if needed.

```sh
REVIEW_RUNTIME=private node bin/review.mjs handoff \
  --project /path/to/checkout --base main --tip feature \
  --title "Keep the search term when clearing filters" \
  --context-file - <<'CONTEXT'
Clearing filters should preserve the text query. The existing search tests passed locally.
CONTEXT
```

Omit the context flag for a fresh reading with no author explanation. A successful handoff means the review was created. The writer starts asynchronously. Check the review overview before repeating a request, since each new handoff creates another writer. The external [start-review skill](../../skills/start-review/SKILL.md) is available for manual use. Private startup leaves existing installed skills alone.

Use named branches. Review Assistant compares commits. Save and commit the intended changes before requesting a review. A checked-out tip is reused and an absent tip can need a new worktree. The writer sees the checked-out files, including local edits, even though the comparison excludes them.

Open **Activity** on a thread in the overview for its provider, model, status, last 20 messages and latest error. Use **Refresh** to update the snapshot. Closing this dialog or closing a review thread leaves the underlying session running. This view does not yet support responding to permission prompts or interrupting a turn. A session waiting for input can stall. Quitting the desktop app shuts down its private server.

## Local package and verification

After setup, run `npm run package:private` to build an unpacked preview for the current host. On Apple Silicon, open `release/preview/mac-arm64/Review Assistant.app`. The package is ad hoc signed, has its own app ID and disables automatic updates. It has no installer or notarization. Keep it separate from any installed release. Its bundled `Contents/Resources/app/bin/review.mjs` selects private mode automatically. The packaged backend includes the native dependencies staged from the local pnpm store.

| Command | What it exercises |
| --- | --- |
| `npm run verify:workspace` | Pinning, reading, chapter checkpoints, inline code and private decisions with a temporary review. |
| `npm run verify:private` | Real server, v2 discovery, project registration, shutdown. No provider turns. |
| `npm run verify:handoff` | Two installed CLIs with local mock model endpoints. Checks independent writer identity, linked checkout, replies, context and recovery after a parent crash. |
| `npm run verify:package:mac` | Packaged macOS Electron app, owl, bundled CLI and both mock provider replies in Activity. |
| `npm run verify:1` and `npm run verify:2` | Existing CLI and Electron workflows against the fake external bridge. |

The mock checks use fresh homes and isolated provider configuration. They verify delivery and response handling. They do not measure review quality, exercise live account permissions or prove the writer can finish a migration-sized review.

## Return to the regular app

Quit the preview and launch the normal app with the preview environment variables unset. The default directories are `review-assistant-v2` and `review-assistant` under the OS application data directory. Never point them at the same `REVIEW_HOME`. A runtime marker prevents this version from opening a home bound to the other backend. Leave existing databases and skills intact. No v1 review migration runs in this preview.
