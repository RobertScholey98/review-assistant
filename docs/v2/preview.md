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
5. Choose **Verify** in the header, then **Application**. Read the command before you start the sample application. Check the Telematics page and follow its link from the item. Stop the service when done. Run the tests and check **Finish** for the remaining decisions.
6. To exercise a real fix, select **Comment → Change** and enter “Set the fleet refresh interval to 20 seconds and update its test.” Check the pending requests, then choose **Send changes**. Follow the assignment through **Status → Activity** and review the reply where you asked. Open file history for the cumulative change since approval. Run the tests again at the new commit.

Press **?** outside a text field for shortcuts. **⌘B** toggles the guide. **F6** moves between panes and **Shift+F6** goes back. **Next** advances through the chapter without approving anything. The end of each chapter is a checkpoint.

**Real sessions consume provider allowance.** A change request can create local commits in the example repository. Questions, Learn, suggestions and generated drafts can also use a provider. A private note stays local until you explicitly share it. A later change request can share the preceding conversation in that thread with the writer.

## Start another review

Choose **New review** and a trusted local repository or linked worktree. Select a base and tip, or provide a GitHub or Azure DevOps pull request URL. PR inspection uses your configured `gh` or `az` client. Both commits must be available locally. If a commit is missing, review the suggested fetch command before using it. A PR with no matching local branch stays on its selected commit. You can verify a matching detached checkout. Editing and automated fixes require a checked-out branch you own.

Expand **PR checks and linked work** to check the source provider’s verdicts, including decisions on earlier revisions. Azure checks cover build and status policies. Either provider can return partial information. The preview names missing sources. Comments refer to the file and line at the time of the discussion. In a review item, the writer can identify a reason as coming from a commit, the PR, linked work, a handoff, a direct answer or an inference. An older item may have no attribution.

Check the comparison before asking for generation. The review is based on commits. Uncommitted work is excluded from the comparison but can be visible to agents in the checkout. **Plan with me** lets you amend chapters and answer optional questions. Skipping uses the original plan. Verify ownership before starting. A review of somebody else's PR supports local investigation and a copyable reply.

In **New review**, choose a recent checkout or browse for a repository. Select the model beneath the review instructions to search Codex and Claude, browse each provider or star favourites. Use the arrow keys and Enter to choose a result. Effort and permissions sit beside the model.

The picker checks installed clients the first time you open it without a saved list. **Refresh available models** checks again. Neither action sends the review or starts a model turn. If a model is missing, select its provider and use a custom ID. The runtime checks it when the session starts. Defaults are Codex Terra 6.1 or Claude Sonnet 5.5 at Low, with **Ask first** for new reviews. The command-line defaults are `REVIEW_PROVIDER=codex` or `REVIEW_PROVIDER=claudeAgent`, with optional `REVIEW_MODEL` and `REVIEW_EFFORT`. Restart the app to change its environment. There is no spending cap. To change an existing review’s writer, open **Activity → Change agent**. If a model is unavailable, repair the choice before retrying. Check the comparison first. Changing the model does not restart a completed assignment.

Changing the provider, model or effort starts a new read-only session the next time you ask a follow-up. The selected provider receives earlier messages in that conversation. Saving settings alone starts no turn. Click a provider name on an answer to inspect the original session in **Activity**. Older answers may lack a session link.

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

## Questions, feedback and code

**Comment** starts a conversation anchored to the selected words or code. A question can become a change request in the same conversation. Choose read-only access for an investigation, or make an explicit request and review the pending batch before sending. If **Needs your reply** appears, answer the clarification or choose **Dismiss… → Dismiss and resolve** to drop it. Approving an item can resolve answered questions. It cannot dismiss a pending clarification.

Private questions and **Learn** read a copy of the selected Git revisions. It includes the committed tip, earlier versions of changed files and the patch where available. It omits links, binaries, likely secret files and oversized content. The limits are 20,000 files, 64 MiB in total and 1 MB per file. A token embedded in ordinary source may still be visible. Look for the revision and any incomplete-source notice on the reply. A follow-up after the branch changes uses the new revision and preserves earlier answers.

**Learn** opens an explanation. Pick a suggested question, type your own or leave it blank for a general explanation. Quote a passage to refine it. You can compare the new wording with the previous version, undo an expansion and retrieve the document from the library in **Messages**.

Each private note keeps its own selection. In **Preview feedback**, check both the excerpt and the text before sharing it. Existing notes with unknown origins open with a blank sharing field. A parked reminder can follow one question or request through later replies.

The **Before** and **After** labels mark changed lines in an example. Open the source to see the entire file in context. From a JavaScript or TypeScript file, press **⇧⌘O** for **Follow an import**. Search by symbol or file, then use the code pane’s Back button to return. A missing or ambiguous definition has no automatic jump.

Use **Edit** in the source pane for a local change. Review the proposed patch and commit subject before making a local commit. If another writer has changed the file, open **Compare with latest commit**. The original draft stays available until you discard or replace it. Content changes reopen the matching decisions. A file mode change requires a separate file decision.

## Permissions and recovery

- **Activity** shows the provider, model, access, recent messages, runs and requests. Grant one command, deny it, answer a clarification or interrupt the selected run. Closing Activity leaves the work running. Reopen a session to see which actions were confirmed. A saved outcome can remain visible while its provider is offline. Check the live state before repeating an action.
- **Ask first** can prompt for tool access. Check the command, working directory and reason. **Approve once** records your decision for that command. Codex may still need permission to write. Verify the result in Activity and the resulting commit in file history.
- **Full access** permits writes without those prompts. Provider configuration, user hooks and repository scripts can run local code. The private runtime has separate session data. Installed clients may still use your credentials, settings and history. Use a trusted checkout. See the [runtime limits](../../runtime/UPSTREAM.md).
- **Send changes** includes the displayed requests. New feedback waits for another send. Fixes, editor saves and test runs share checkout guards. Other applications can still edit the repository. Check the journal for existing commits before retrying. If the writer committed but its reply was lost, **Recover reply** can reconstruct a labelled reply from the recorded commit without starting another model turn. Inspect the patch before approving it.
- If a writer disconnects, verify that it has stopped before releasing the checkout in Status. Queued work may start immediately. Confirmations apply to the specific attempt shown.
- **File history** shows the change since approval and each individual commit. Reverting creates a new commit. A later unrelated edit can stay in place. Overlap or uncertain dependencies can prevent the revert. Review the affected files in the preview.
- **Related approvals** groups possible impacts through local imports, aliases and re-exports. Check the scan limits. Indirect data flow, runtime wiring and unsupported languages can hide dependencies. You choose which consumers to reopen.

## Run and finish

Choose **Verify** for supported scripts from the root `package.json`. Inspect each command and its hooks before running it. A listening server can still return a missing page. Use **Check page** to request the exact path on the running app. A redirect stops the check. A single-page app may serve its shell even on an unknown route, so open the link and check the behaviour too.

The project’s primary test stays required. Select any additional suites you need and run each separately. A pass applies to the recorded checkout and commit. A failed test needs a clean pass. Stopping a test on this version or deselecting it cannot certify that version. If a script disappears, decide whether the check is still needed.

If a writer still has the checkout, **Tests** points to its work, even in another review. A reply can arrive before the writer finishes and the app links its commit. Wait for the checkout to become free before running tests or finishing. No test starts automatically when the writer stops.

**Finish** links to the decisions that remain. Once those are settled and tests pass, edit and copy the local PR description or peer reply. Generating alternate wording is optional and uses a model. **Finish review** records a local decision. Archiving is separate. The app never submits a vote or publishes the draft.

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
| `npm run verify:migration`, `npm run verify:overlap` | Scripted 304-file migration, fixture PR starts, overlapping items, multiple windows and file metadata |
| `npm run verify:inspection` | Editing, conflict recovery, approval changes, impact through aliases and safe reverts |
| `npm run verify:learning`, `npm run verify:orchestration` | Questions, evolving explanations, private notes, assignments, conflicts, interruptions and recovery |
| `npm run verify:verification` | Demo application, test failures, revision changes, completion blockers and copyable drafts |
| `npm run verify:private`, `npm run verify:handoff`, `npm run verify:writer-recovery` | Private service lifecycle, linked checkout handoff and recovery from a missing model |
| `npm run verify:model-settings` | Settings picker fit and keyboard focus, provider reasoning levels, restart and changed availability, using scripted catalogues |
| `npm run verify:providers`, `npm run verify:provider-window` | Installed clients with local model fixtures, grants, denials, interruption after commit, a queued writer and local reply recovery |
| `npm run verify:package:mac` | Handoff from the packaged CLI, both local provider fixtures and the writer reply in Activity. Set the same `REVIEW_PREVIEW_ID` used for packaging |
| `npm run verify:1`, `npm run verify:2` | External bridge compatibility using a fake T3 service |

Run `npm run build` after source edits and rebuild the runtime after runtime edits. The scripts above use disposable data and simulated providers. Separately authorised live runs are needed to assess model behaviour.

## Return to the regular app

Quit the preview and launch the regular app with the preview variables unset. Leave the private and external data folders separate. The runtime marker prevents opening a home bound to the other backend. Keep the original database and skills intact. This preview does not migrate existing external sessions. Keep older builds on their own profiles because they may reject a newer database.
