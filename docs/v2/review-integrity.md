# Review integrity · Releases A and B

## What a reviewer can decide

Resolve and Withdraw carry the sequence, state version and request numbers from the displayed conversation. Refresh after a stale action and check the new messages. Send or withdraw unsent requests before resolving. Withdraw records the selected entries in the review's private records and preserves the original messages. All pending selectors exclude those entries.

An Ask that is still running blocks Resolve. A question can still receive its answer after the item is removed. If the question failed, stopped or lost its session, inspect the conversation and resolve it without commissioning a retry. The same explicit choice is available for old requests that lack a delivery record once there is no active send or protected assignment. Settled reviews keep their recorded history.

The original conversation-level Accept Fix shortcut requires one request with one attributable answer and verified commits from a single attempt. After a retry the journal can combine an earlier reply with a later commit, so inspect the change and use Resolve instead. The same guard applies when the item was never approved. Approval restoration also needs the original comparison, ancestry and intervening changes to check out. A later request, another open thread on the item, a question, ambiguous attribution or a reconstructed reply can prevent acceptance. Inspect the commits and resolve explicitly once the writer has stopped and any outstanding work has been dealt with. With competing work elsewhere in the review, use direct inspection and Resolve. A legacy reply to several requests stays visible and can be acknowledged in Work after inspection. A structured report ties each result to its own request. Uncertain sends retain their checkout protection. Recovery never starts a replacement writer automatically.

Finish reads the requests and answers across the review, including removed items, and rechecks them when recording the receipt. A request followed by withdrawal invalidates an earlier receipt even if the comparison and approvals are unchanged. Private reading activity stays outside that decision. An older receipt can remain in history while the reviewer checks the current decision again.

## Publishing and recovering a draft

Use the bundled CLI. Each pull records the selected items and a version of the whole document and comparison in `.revdoc-basis.json`. This file belongs to the folder. Keep it out of the guide and do not transplant it between drafts. A partial pull can still change shared structure, so a change elsewhere in the document can invalidate it. Commits update the version in place. After removal, pull again before committing.

If a draft is stale, has local changes, or predates these checks, keep it. Pull into an empty folder, compare the versions and reapply the intended edits and attachments there. For example, set `review_id` and `item_id` to the identifiers in the review and run the first command. Run the other two after reconciling the draft.

```sh
review pull "$review_id" --item "$item_id" --out ./fresh
review validate "$review_id" --from ./fresh
review commit "$review_id" --from ./fresh
```

Omit `--item` for the whole review. Quote unique, complete lines from the correct side of the comparison, including indentation. Context can help explain a decision. A `context_only` warning means that the excerpt covers no complete change block. A wording-only Tighten can preserve unchanged excerpts and their original code version. Before Sync can mark an item current, correct any outdated or partial-line quotes, even where the prose still holds. If Git cannot verify the comparison, keep the draft until the comparison is available again.

A commit or a removal is stored only against the comparison it was checked on. The server looks at Git again in its turn to write, and a writer's session is asked about before and after that look. The two refs are then read once more, because a commit can land while the session is asked about. If either ref has moved, the write is refused as stale and nothing is stored. Pull again and reapply the edits.

## Upgrade and writer access

On upgrade, existing Finish receipts remain in history. Recheck Finish on open reviews. An older approval that could have hidden unanswered work may require explicit resolution after inspection. Settled history stays as recorded. Release B also checks the meaning and evidence of previously approved items. An older approval can require a fresh decision when the explanation changed. An older write setting whose origin cannot be established follows the current project access policy. A reviewer can explicitly choose access in the review’s writer settings.

Import keeps the guide and notes even if the original revision has disappeared, a quote cannot be verified or the comparison cannot be read. Affected items retain any historical approval in the revision note. Their code version is unknown and they need fresh approval. An approval that does come over is held to both sides of each file the item lists, as an approval given in the app is. [What a decision records](sync.md#what-a-decision-records) says what is stored for it.

The first upgrade backs up the existing database beside it. Release A uses SQLite user version 18 and Release B uses version 19. For example, a version 17 database named `review.db` gets a `review.v17.db` backup, with a numeric suffix if needed. Release B adds request parts, events, target links, operation receipts and worker records alongside the coordination journal. It creates a single part for each historic request without guessing splits or reclassifying old comments. The Release A binary refuses version 19. Older binaries refuse versions 18 and 19 because they could resend a withdrawn request. Keep the version intact. For recovery, open a copy of the verified backup in a separate home and preserve newer activity.

Older HTTP clients can read. Writes require a current grant and document publications require a matching basis. The bundled CLI signs standalone operations, including import and handoff, using a private key in the app home. A standalone publication from another T3 session keeps its local authority. Managed writers use a per-run credential. The server checks the review, role, session, attempt, allowed operation and lease. Queuing another turn preserves the running turn's grant until the runtime switches. Queuing Sync does not allow an active Tighten to mark code as reviewed. If Claude is still running a background command, wait for it to finish or stop it before sending another turn. Closing, cancelling or settling work ends its authority, including a start still awaiting a runtime ID. Reopening requires fresh authority and a new pull.

Let existing writers finish before upgrading where possible. If a running process lacks a current grant, keep its output, inspect its commits and reconcile the result in Work. Do not rerun an implementation to recover a report. The local account remains trusted. These controls do not isolate processes that can read the same account's private files.

## Regression coverage and deferred scenarios

| Scenarios | Release A coverage |
| --- | --- |
| S1, S2, S15, S16 | Stale actions, delayed answers following newer requests, receipt invalidation, conservative acceptance with and without prior approval. See `httpIntegrity`, `httpCompletion`, `httpFeedback` and `coordination`. |
| S7, S8, W11, W12 | Separate working copies, Git movement, shared edits, evidence, roles, revocation, reopening and fresh publication. See `httpIntegrity`, `httpLifecycle`, `httpPublication`, `handoff` and `cliLines`. |
| D1 and D2 fixture | `integrityRoutes` compares the same labelled CSS and unrelated test through one Send, two Sends, an editor save and an external commit. It checks current review choices and gaps. Independent semantic decisions within one change block remain future work. |

## Release B · Managing requests

Use **Work** to find conversations, **Questions** for prompts from the writer and **Details** for permissions, conflicts, leases and checks. Search includes the original words even after a rename. **All comments & copy** keeps the earlier filters and shows what will be copied, including private words. An unanswered writer prompt has no conversation until you respond. Item Comments keeps local discussions and links to requests from elsewhere. A removed target retains its old revision. Link unplaced requests to current items explicitly.

**Ask privately** starts read-only work. **Request change** is the explicit choice to ask for implementation. **Add to pending** saves the words. **Send now** accepts only that entry. The batch action accepts the displayed pending set. A later request stays separate even if its wording is identical. Review the disclosure before sending a change after a private question. If another private message arrives, check the updated disclosure before sending again. The selected conversation's earlier questions and read-only answers are available to that writer. Unsent requests, private Chat and unrelated conversations stay outside its context. A suggestion from Chat needs a reviewed preview and the current answer and item revision.

A request starts as one part. The planner can propose exact phrases in the existing planning call. If the split cannot be verified the words stay together. Split or merge in Work when needed. Shared conditions still apply. Check the active wording after a partial withdrawal. Reopening a decision starts no work. A follow-up creates a linked pending request. Resolving one part leaves the others alone. The part-level decision never restores an item approval.

### Delivery and recovery

Planning runs in acceptance order. A held prerequisite blocks its dependants. For a structured report, **satisfied** means the requirement already holds. **Unchanged** records a declined change and keeps dependent work on hold. Acknowledging a missing report closes that attempt without certifying a prerequisite. Choosing a conflicting alternative cannot satisfy it. Cancel and revise dependent instructions when the prerequisite is abandoned. The app rechecks the checkout, role, current settings, model, dirty paths and target scope at dispatch. An excerpt refresh alone can proceed when the instruction and file set are unchanged. Check the linked revisions in Work before choosing **Continue with updated scope**. If the instruction no longer applies, cancel outdated work and send the revised instruction. Check Work before retrying an uncertain delivery. Retry, restart, cancellation and acknowledgement apply to the displayed attempt. If the branch or checkout moved, check the new destination in Work before retrying there. The checkout stays protected until the writer is known to have stopped.

For a new assignment `review context` lists active keys and an attempt number. Use the supplied `review reply` command with `--assignment` and `--report`. Provide a reason for each result. The result can be `changed`, `satisfied`, `unchanged`, `partial`, `question` or `unable`. A change needs a full reachable commit ID from the attempt. The optional `items` list identifies current targets. A single visible reply can support several outcomes. A commit trailer without a report is only a lead for inspection. Inspect the patch and any intervening work. A reachable commit alone cannot establish authorship.

A running writer receives validation errors immediately. Valid rows survive a malformed submission. When the writer has stopped, the app can correct the structure of an actual submission using its original model and effort in a new read-only session. The reader can remove surrounding text from a complete report. It cannot supply a missing claim or change a field. Invalid fields remain disputed for inspection. Contradictory results and incorrect attempt numbers require inspection. Retry offers only outstanding work. Each part keeps the commits from all its attempts, separately from the latest reply. A writer may mark a part as unplaced with an empty target list. Omitting that list preserves the current targets. With no report, inspect and reconcile in Work. Keep any usable work. Never repeat the implementation to fix the report.

The read-only runner records its input, policy and attempts before dispatch. Planner and optional heading jobs allow at most two corrections. Report repair allows at most two read-only attempts. Lost acknowledgements are held for inspection. Topic names use local words by default. Only an explicitly configured Short writing tasks model is used to suggest headings from eligible sent requests. A manual name takes precedence.

### Evidence and decisions

Review the current comparison before Finish. An inspection mark records the code you read. Item approval covers the explanation and its evidence. A whole-file mark leaves gaps visible. Check uncovered blocks, path or mode changes, binary files and unlinked request effects. An excerpt for another change in the same file cannot cover a writer’s unrelated edit. Restore the Git comparison before resolving a request. After a revert, inspect the code and make a new decision instead of undoing a reopen. Add a verified explanation or record a direct decision with a reason for that scope. Rewrites, reverts and changed claims can reopen affected decisions. A separate change in the same file keeps a resolution when Git can map its credited lines unchanged. Uncertain mappings require inspection. Removing a target preserves the earlier decision and its history. A display title or order change alone can retain approval.

The dependency search checks JS and TS imports and both snapshots of CSS custom properties. Inspect possible shared effects and any scan limitations. Text matches cannot establish the cascade or the rendered result. A broad excerpt can cover every line and still miss a separate change in meaning. Independent assessment, semantic enforcement and resumable chapter generation remain Release C work.

### Recovery switches

Set these environment variables before starting a compatible server. They do not change the database version.

| Variable | Effect |
| --- | --- |
| `REVIEW_PAUSE_REQUESTS=1` | Pause request dispatch and automated reader scheduling. Existing writer tracking and checkout protection continue. |
| `REVIEW_DISABLE_HEADINGS=1` | Use local headings and preserve saved names. |
| `REVIEW_CLASSIC_ACTIVITY=1` | Open the simpler activity view on the same request records. |

Remove the variables and restart to resume normal operation. Preserve the upgraded database and its attachments. Always test recovery from a pre-upgrade backup in a separate home.

### Checks

The HTTP and SQLite tests in `requestParts`, `durableSend`, `writerReport`, `inbox` and `integrityRoutes` exercise the new boundaries. `npm run verify:integrity` drives the built renderer against a disposable Git repository and scripted worker responses. Run it after `npm run build` alongside the existing upgrade, recovery, verification, workspace and pane checks.

The [offline assessment harness](assessment.md) exercises the first Release C slice against disposable Release B reviews. It leaves the shipping author and approval paths in place.
