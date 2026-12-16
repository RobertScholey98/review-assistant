# Trying Review Assistant v2 on a Mac

The private preview runs its own review service, Codex and Claude sessions. You can leave T3 Code closed. Launching from source without `REVIEW_RUNTIME=private` still uses the external bridge.

## Open the separate Apple Silicon build

Open the supplied `release/hc-<revision>/mac-arm64/Review Assistant.app`. Each build has its own application ID and data folder under `~/Library/Application Support/review-assistant-v2-hc-<revision>`. The bundled CLI finds that same folder. Leave `REVIEW_HOME` unset. An explicit value overrides the default.

This is an ad hoc signed developer preview with automatic updates off. It has no installer or notarization. Keep it separate from the installed app. Neither opening the example nor inspecting its code needs a provider turn.

### Try the example

1. Open **Vehicle telemetry** and start with **Refresh vehicle data every 30 seconds**. Follow the shared explanation to `server.mjs`. The file is unchanged, so you can read it without making a decision.
2. Open `src/settings.mjs`. Pick **Side by side** and approve one block. Switch to **Diff** to find that same approval. Undo it in **Full file**. The item still needs your judgment.
3. Approve the two items covering fleet defaults. Together their evidence covers four changes. The last change has no linked item. Inspect it and decide separately. Approving a whole file first still leaves the behaviours open.
4. Park a decision, leave a private note and open **Status**. Try the guide pin and file pin separately. The guide can stay open while the file follows the review.
5. Open **Run** and inspect the commands first. Start the sample application and use the item's Telematics link. Stop the service when done. Run the tests and check **Finish** for the remaining decisions.
6. To exercise a real fix, ask the assistant to change the refresh interval and its test together. Check the pending requests, then choose **Send changes**. Follow the assignment through **Status → Activity** and review the reply where you asked. Open file history for the cumulative change since approval. Run the tests again at the new commit.

**Real sessions consume provider allowance.** A change request can create local commits in the example repository. Questions, Learn, suggestions and generated drafts can also use a provider. A private note stays local until you explicitly share it. A later change request can share the preceding conversation in that thread with the writer.

## Start another review

Choose **New review** and a trusted local repository or linked worktree. Select a base and tip, or provide a GitHub or Azure DevOps pull request URL. PR inspection uses the configured `gh` or `az` client. Both commits must be available locally. Missing checks or discussions mean that source could not supply them. The adapter does not fetch for you.

Check the comparison before asking for generation. The review is based on commits. Uncommitted work is excluded from the comparison but can be visible to agents in the checkout. **Plan with me** lets you amend chapters and answer optional questions. Skipping uses the original plan. Verify ownership before starting. A review of somebody else's PR supports local investigation and a copyable reply.

Choose the provider, model and effort in the writer settings. Defaults are Codex Terra 6.1 or Claude Sonnet 5.5 at Low, with **Ask first** for new reviews. The command-line defaults are `REVIEW_PROVIDER=codex` or `REVIEW_PROVIDER=claudeAgent`, with optional `REVIEW_MODEL` and `REVIEW_EFFORT`. Restart the app to change its environment. There is no spending cap.

An external agent can hand off a comparison and optional context from a source checkout with a built CLI.

```sh
REVIEW_RUNTIME=private node bin/review.mjs handoff \
  --project /path/to/checkout --base main --tip feature \
  --title "Keep the search term when clearing filters" \
  --context-file - <<'CONTEXT'
Clearing filters should preserve the text query. The existing search tests passed locally.
CONTEXT
```

The command uses the default private profile. For a revision-specific app, use that app's `Contents/Resources/app/bin/review.mjs` instead. Omit the context flag for a fresh reading. The writer starts asynchronously. Check the overview before repeating a handoff, as each successful call creates another review. The external [start-review skill](../../skills/start-review/SKILL.md) can be used manually. The preview leaves installed skills alone.

## Permissions, recovery and verification

- **Activity** shows the provider, model, access, requests, recent messages, runs and events. You can grant one command, deny it, answer a clarification or interrupt the selected run. Closing the panel leaves work running. Refresh after a disconnect and confirm the latest state before retrying.
- **Read-only** questions and Learn use restricted sessions. **Ask first** can prompt for tool access. **Full access** permits writes without those prompts. Provider configuration, user hooks and repository scripts can run local code. The private runtime has separate session data, while installed provider clients may still use your credentials, settings and history. Use a trusted checkout. See the [runtime limits](../../runtime/UPSTREAM.md).
- **Send changes** includes the displayed pending batch. Later requests wait for another send. Coordinated changes, editor saves and test runs share checkout guards. Other applications can still edit the repository. If contact with a writer is lost, check that it has actually stopped before releasing the checkout in Status. Queued work may start immediately. Check the journal for existing commits before retrying.
- **File history** shows the last approved version and individual commits. A revert creates a new commit and can be refused if a later change depends on the fix. Direct changes can withdraw approvals. Indirect consumers detected through supported imports are suggestions for reassessment, with the final decision left to you.
- **Run** discovers supported scripts from the root `package.json`. Check the exact command and hooks. A test pass applies to the recorded checkout and commit. **Finish review** records a local decision when all blockers are cleared. The draft is editable and copyable. Archiving is separate. The app never submits a vote or publishes that draft.

## Build and check from source

Use Node 24.10 or newer, pnpm 10.33 and npm. Install and sign in to the provider CLI you want to use. The runtime dependencies are public. The empty npm configuration keeps pnpm from trying to use incompatible private registry settings.

```sh
npm ci
(cd runtime && NPM_CONFIG_USERCONFIG=/dev/null pnpm install --frozen-lockfile && pnpm build)
REVIEW_RUNTIME=private npm start
```

For an isolated, unpacked build use `REVIEW_PREVIEW_ID=hc-$(git rev-parse --short=12 HEAD) npm run package:private` on a clean checkout. The package includes the runtime and its native dependencies. Running without the ID produces the original developer preview in `release/preview` using the general `review-assistant-v2` profile.

| Check | What it exercises |
| --- | --- |
| `npm run verify:workspace`, `npm run verify:restore` | Guide, pins, navigation, keyboard decisions, review switching, drafts, restart and grouped events |
| `npm run verify:migration`, `npm run verify:inspection` | Scripted 304-file migration, fixture PRs, local editing, approval changes, indirect impact and safe reverts |
| `npm run verify:learning`, `npm run verify:orchestration` | Questions, evolving explanations, private notes, assignments, conflicts, interruptions and recovery |
| `npm run verify:verification` | Demo application, test failures, revision changes, completion blockers and copyable drafts |
| `npm run verify:private`, `npm run verify:handoff` | Private service lifecycle, project registration and independent authors in a linked checkout |
| `npm run verify:providers`, `npm run verify:provider-window` | Installed CLIs with local model fixtures, grants, denials, interruption and recovery |
| `npm run verify:package:mac` | Handoff from the packaged CLI, both local provider fixtures and the writer reply in Activity. Set the same `REVIEW_PREVIEW_ID` used for packaging |
| `npm run verify:1`, `npm run verify:2` | External bridge compatibility using a fake T3 service |

Run `npm run build` after source edits and rebuild the runtime after runtime edits. The scripts above use disposable data and simulated providers. Separately authorised live runs are needed to assess model behaviour.

## Return to the regular app

Quit the preview and launch the regular app with the preview variables unset. Leave the private and external data folders separate. The runtime marker prevents opening a home bound to the other backend. Keep the original database and skills intact. This preview does not migrate existing external sessions. Keep older builds on their own profiles because they may reject a newer database.
