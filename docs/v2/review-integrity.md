# Review integrity · Release A

## What a reviewer can decide

Resolve and Withdraw carry the sequence, state version and request numbers from the displayed conversation. Refresh after a stale action and check the new messages. Send or withdraw unsent requests before resolving. Withdraw records the selected entries in the review's private records and preserves the original messages. All pending selectors exclude those entries.

An Ask that is still running blocks Resolve. A question can still receive its answer after the item is removed. If the question failed, stopped or lost its session, inspect the conversation and resolve it without commissioning a retry. The same explicit choice is available for old requests that lack a delivery record once there is no active send or protected assignment. Settled reviews keep their recorded history.

Accept Fix currently requires one request with one attributable answer and verified commits from a single attempt. After a retry the journal can combine an earlier reply with a later commit, so inspect the change and use Resolve instead. The same guard applies when the item was never approved. Approval restoration also needs the original comparison, ancestry and intervening changes to check out. A later request, another open thread on the item, a question, ambiguous attribution or a reconstructed reply can prevent acceptance. Inspect the commits and resolve explicitly once the writer has stopped and any outstanding work has been dealt with. With competing work elsewhere in the review, use direct inspection and Resolve. One report for several requests stays visible, earns no automatic credit and can be acknowledged in Activity after inspection. Uncertain sends retain their checkout protection. Recovery never starts a replacement writer automatically.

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

## Upgrade and writer access

On upgrade, existing Finish receipts remain in history. Recheck Finish on open reviews. An older approval that could have hidden unanswered work may require explicit resolution after inspection. Settled history stays as recorded.

Import keeps the guide and notes even if the original revision has disappeared or a quote cannot be verified. Affected items retain any historical approval in the revision note. Their code version is unknown and they need fresh approval.

The first upgrade to SQLite user version 18 backs up the existing database beside it. For example, a version 17 database named `review.db` gets a `review.v17.db` backup, with a numeric suffix if needed. The new records use the existing private table. Older binaries refuse version 18 because they would treat withdrawn requests as pending and could send them again. Keep the version intact. For recovery, open a copy of the verified backup in a separate home and preserve newer activity.

Older HTTP clients can read. Writes require a current grant and document publications require a matching basis. The bundled CLI signs standalone operations, including import and handoff, using a private key in the app home. A standalone publication from another T3 session keeps its local authority. Managed writers use a per-run credential. The server checks the review, role, session, attempt, allowed operation and lease. Queuing another turn preserves the running turn's grant until the runtime switches. Queuing Sync does not allow an active Tighten to mark code as reviewed. If Claude is still running a background command, wait for it to finish or stop it before sending another turn. Closing, cancelling or settling work ends its authority, including a start still awaiting a runtime ID. Reopening requires fresh authority and a new pull.

Let existing writers finish before upgrading where possible. If a running process lacks a current grant, keep its output, inspect its commits and reconcile the result in Activity. Do not rerun an implementation to recover a report. The local account remains trusted. These controls do not isolate processes that can read the same account's private files.

## Regression coverage and deferred scenarios

| Scenarios | Release A coverage |
| --- | --- |
| S1, S2, S15, S16 | Stale actions, delayed answers following newer requests, receipt invalidation, conservative acceptance with and without prior approval. See `httpIntegrity`, `httpCompletion`, `httpFeedback` and `coordination`. |
| S7, S8, W11, W12 | Separate working copies, Git movement, shared edits, evidence, roles, revocation, reopening and fresh publication. See `httpIntegrity`, `httpLifecycle`, `httpPublication`, `handoff` and `cliLines`. |
| D1 and D2 fixture | `integrityRoutes` compares the same labelled CSS and unrelated test through one Send, two Sends, an editor save and an external commit. It checks current review choices and gaps. Independent semantic decisions within one change block remain future work. |

The following acceptance work remains separate from this milestone.

- **H1–H12 and individual targeting in S16** cover independent request parts, history, follow-ups, successors, shared effects and partial resolution.
- **S3–S6 and S9–S14** cover durable dispatch identities, ordering, dependencies, replay, scoped outcomes, recovery provenance and permission changes. Ambiguous credit and questions already have conservative refusal tests.
- **D1–D8** cover the full decision and evidence model, dependency effects, unsupported changes, resumable generation and verification across changing inputs.
- **W1–W10 and W13–W15** cover read-only assessment and repair, migration and fallback, privacy, inbox navigation and performance, and independent inventories.
