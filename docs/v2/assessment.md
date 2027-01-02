# Independent assessment · observation only

This page describes the disposable evaluation harness. The 2.1 RC also offers a separate [Advisory tab](advisory.md) for a single reviewer-initiated check. The ordinary app and bundled review CLI have no activation path. Use the [developer lab](assessment-lab.md) in this checkout for an offline exercise. The separate [subscription pilot](assessment-pilot.md) accepts only generated examples and twelve screened historical changes. Both stages require explicit commands. Opening a review starts no assessor. The author still maintains the guide and the fixer promotion in `Rounds.#handTo` remains in place. The reviewer owns approval and Finish.

## Reproduce the checks

Use the checkout's installed dependencies and Node 22.18 or newer. On this Mac the development commands use the Command Line Tools.

```sh
export DEVELOPER_DIR=/Library/Developer/CommandLineTools
npm run evaluate:assessment
npm test -- test/assessment.test.ts
```

The first command after the export runs the labelled replay and prints its counts as JSON. The second tests failure, recovery, privacy, decision and parity cases. Both use local Git repositories, temporary app homes, SQLite, the server's actual request and publication routes, and scripted runtimes. They take no review path or provider credentials. The ordinary suite includes both files.

## What crosses each boundary

1. The offline caller supplies a review, a scripted runtime, model and effort, a permitted list of committed source paths, and a correction allowance of zero to two per pass. No provider discovery or fallback occurs. Peer and settled reviews are ineligible. The request pause also pauses assessment.
2. The first job pins base, merge base and tip. It sends the raw merge-base-to-tip patches, block spans and evidence IDs, metadata, permitted tip text including changed dependencies, and exact delivered request quotes with their shared wording. Eligibility requires a writer-audience request, an enrolled Send and an acknowledged attempt for that part. Unsent, superseded, passed-over and withdrawn parts cannot authorise effects. Partial withdrawal withholds the shared message and records the uncertainty.
3. The worker starts read-only in an empty folder, with no checkout, attachments, session history, mutation credentials or CLI instructions. The first input contains no writer claims, review titles or proposed explanations. The host can hash their versions for invalidation. It uses Git objects and the existing source filters instead of mounting the larger private learning cache. Hidden paths, instructions, suspect names, private keys, special objects and unsupported content are withheld. A source file can itself contain revealing prose. Use only curated disposable sources.
4. Each effect cites a changed block or metadata ID. Several choices can share one block. Every changed unit needs a citation or an explicit unchecked reason. Every request needs a disposition. A present request must share a citation with a linked effect. Source context alone cannot establish a change.
5. A separate poll reads the committed inventory before building the comparison. Only this pass sees current item titles, summaries, excerpts, approval scopes, structured part reports and eligible prior observations. Report reasons and delivered messages are free prose and can mention other files. The source allowlist does not redact prose. Only use a review whose shared wording is safe to include. It checks each effect, item and report once. A report of success cannot overwrite a missing effect. An explanation cannot grant authority. A missing request link alone says nothing about whether the work belongs in the PR. See attribution below. A shared token flags possible impact without claiming a rendered result. With no accounts or prior observation, the host records gaps directly.
6. Findings live in their own private namespace. No result can change the review, publish, settle a request, revoke an approval, acquire a checkout, notify the reviewer, dispatch a writer or affect a Finish token. A completed observation describes its pinned snapshot only. Requeue explicitly after a change. There is no watcher or view-time diff scan.

## Attribution

After storing the inventory, the host traces unlinked behavioural effects back to the earliest recorded attempt on this review, including attempts without an acknowledgement. Earlier local edits can extend the trace back to their parent. It compares stable blocks on the same merge base across at most 16 linear commits, 16 local edit records and 12 relevant files. Only the origin labels go to the second reader. The first reader always sees the permitted whole comparison.

Pre-existing means present at the traced boundary. Separate insertions retain their old-side positions. An editor save or revert with a matching parent and path is manual. An edit outside recorded assignments is external when no attempt is active. A newly introduced disjoint block recorded by the first terminal inspection of an acknowledged assignment with a credited chain and delivered wording can raise an unrequested finding, even if someone explained it. This is a request for inspection. A trailer cannot prove authorship or permission. A newly added file needs both verified absence in the parent tree and an addition in the introducing commit. Later edits inside an already added whole-file block can remain ambiguous. Missing history, overlapping edits, uncredited writes, ambiguous origins and unsupported histories remain unknown. All origins still receive the ordinary explanation, impact and omission checks.

## Limits and recovery

The source bundle allows 100 files and 48,000 serialised characters. Missing dependencies, binary data, stale descriptions, withheld paths and truncation remain explicit limitations. The enclosing job reserves 4,096 characters for correction instructions within the 112,000-character reader input limit. Oversized inputs stop without a send. Each answer is limited to 64,000 characters. Each attempt times out after five minutes of pending results. At most two normal passes and four corrective starts are possible. Only malformed structure, size, IDs or citations earn a correction. A fresh read-only start uses the same provider, model, effort, schema and pinned data, plus bounded errors and prior output. Uncertainty and disagreement are valid answers.

The existing version 19 reader journal stores the input, policy, digest and attempt identities. Observation states use an `observe/` prefix so even Release B's pending query ignores them. The `observationInput` namespace stores a receipt for each assembled prompt before dispatch, including any correction suffix. The `observation` namespace records the two job IDs, links to the previous assessment and the findings. All three stores follow existing review deletion cascades. No additional table, schema upgrade or downgrade is required.

The runner steps only explicitly selected jobs, outside the normal session registry. An acknowledged run must still be the exact run when the answer is read. A restart resumes at the saved stage. Requeue after prose-only changes can reuse an applied inventory when the full independent input, authority, policy and comparison still match. Its receipt links to the original job. A failed comparison which consumed its whole correction allowance can be retried explicitly with its failed job ID. A repeated click cannot retry a newer job. Ordinary queueing on the same basis leaves cancelled, failed and lost jobs alone. A missing result is recorded for direct inspection. An interrupted start, missing identity, timeout or lost acknowledgement is held without replay. A later request, claim, policy, decision, publication or Git change can make an answer stale. Cancellation discards late answers. Newer inputs supersede waiting work and wait for an earlier active run to drain. The start result has no separate proof that a failed start was never delivered. A failed or uncertain send without an identity can prevent further observation on that disposable review. It has no effect on normal work.

## Evidence from development fixtures

The labels in [assessmentEvaluation.test.ts](../../test/assessmentEvaluation.test.ts) are hand-authored development expectations. [assessmentFixtures.ts](../../test/assessmentFixtures.ts) builds the actual review and provides scripted answers from the emitted prompts. A small script recognises the fixture's CSS values and a second script maps them to the fixture's explanations. These checks measure contract behaviour. They cannot estimate how often a model notices a missing effect.

| Replay group | Expected observation |
| --- | --- |
| One Send, two Sends, direct save, external commit | Same three choices. Only the first two routes commissioned both later effects by Send. |
| Original PR behaviour, new side effect, uncertain origin | Same extra choice retained in all three inventories. Only the new edit linked to an assignment raises an unrequested finding. |
| Adjacent, separated and same-line declarations | Independent border, radius and background decisions, even with a shared evidence ID. |
| Broad excerpt and merged description | A fully covered patch can omit radius. A merged explanation can conflate two choices. |
| Successful report with a missing background | Missing request and unsupported claim, with the first reading preserved. |
| Shared token consumed by approved Buttons | Possible impact survives a new paragraph asserting permission. |
| Supporting test | Supporting evidence without an extra behavioural decision. |

[Additional tests](../../test/assessment.test.ts) cover the actual reviewer resolving only corners, cosmetic versus substantive scope changes, reverting a credited result, base-only movement, executable mode, rename, deletion, shifted consumers, missing or unreadable sources and whole-file inspection. They exercise late callbacks, recovery between passes, exact run binding, repair exhaustion, private controls and the live writer lease. The Finish test uses a real passing fixture test, checks the same ready token across restart and uses it after cancellation.

### Local results on 21 December 2026

The offline suite on Release B `14dcbffe` uses 18 disposable reviews per replay. Latency measures time added by the observation harness from queueing through the usable comparison, excluding review creation and the writer workflow. With 18 cases nearest-rank p95 is the slowest case. See the JSON output for timings on the current machine.

| Measure | Per replay |
| --- | --- |
| Labelled effects | 62 matched out of 62, zero missing, zero extra |
| Expected findings | 10 matched out of 10, zero false alarms |
| Clean controls with an alarm | 0 of 10 |
| Malformed pass outputs | 1 deliberately injected in 36 passes, 1 of 1 corrected, 0 of 36 invalid after repair |
| Scripted starts | 18 inventories, 18 comparisons, 1 correction. Input character counts are in the replay log. |
| Extra app starts, sends and new attention entries | 0 of each across 18 reviews |
| Live provider calls and spend | 0 calls, zero spend. No provider cost or latency sample. |

The other assessment checks include deliberately failed and exhausted runs. Those are safety tests outside the replay denominators. Typechecking, both lint commands and the build passed. The built integrity, verification, orchestration, writer recovery and migration checks exercise the existing requests and Finish workflows. The build reported a renderer chunk-size warning. The built workflows exercise the shipping path with assessment disabled.

## Pilot gate

The five calibration and three smoke cases cover known development fixtures. The twelve historical comparisons are detached guide experiments. They have no real writer traffic or approval state. No held-out set has been human-scored and there are zero supervised assignments. Extra spend remains disabled. Before any broader experiment, agree the data scope, estimated calls, provider, hard spend ceiling and stop switch. Keep paid work disabled until authorised. Record actual reviewer decisions, dismissal reasons, interventions, permission prompts, cost, invalid answers and time until usable results against the existing workflow.

The proposed gate requires at least 40 held-out change sets covering 100 labelled decisions, plus 20 authorised pilot assignments. Include large reviews, clean controls, shared dependencies, same-line edits, support and reverts. Require zero silent critical misses, at least 95% effect recall, no more than 5% unnecessary reopenings of unchanged decisions, zero approval losses on cosmetic cases and at most 2% invalid outputs after repair. The proposed routine-update limits are one extra reviewer prompt at the median and two minutes at p95. Assess generation separately. Keep author transfer and enforcement gated per workflow.

## Sequence checks

Run `npm run test:integrity-sequences` for five deterministic seeds in each of three scenarios. Replay the case where the reviewer resolves the border again before reverting the follow-up with `REVDOC_SEQUENCE_SEED=0 npm run test:integrity-sequences`. The tests print the seed and action trace on failure. IDs and Git hashes are disposable.

The first scenario sends the two guide messages in the same conversation while the first writer is still working. It checks the waiting assignment, separate targets, shared follow-up commit, partial resolution, stale windows, approval state, Finish blockers and absence of extra dispatches across observations, restarts and a Git revert. The second loses a writer acknowledgement, checks the lease and receipt on replay, confirms the stopped attempt and tries stale recovery controls. The third replays a revoked publication with late status updates and fresh or old pull data. These bounded sequences sample orderings under fake providers. They do not measure live reliability.
