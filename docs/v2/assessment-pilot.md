# Independent assessment pilot

**The three-case development smoke test is complete.** All ten subscription starts ran with Claude Opus 5.6 High. The 12-pair comparison on revdoc history is complete and awaits blind human scoring. No supervised assignment, real review, author transfer or enforcement was enabled. The desktop app and [offline lab](assessment-lab.md) retain their existing paths.

## Smoke results on 21 December 2026

Each generated change had three fresh, read-only sessions. One wrote a guide. Another saw only the Git evidence and recorded the effects. A third compared that saved inventory with the guide. The comparison uses the same effect and citation validators as the offline lab. These examples had no writer reports, delivered requests, prior approvals or assignment history. All three guides were generated before the independent readings.

| Synthetic patch | Checked against the code | Total provider time |
| --- | --- | ---: |
| Toolbar | Identified both the 8px to 12px gap and the 475px to 600px breakpoint change. No findings. | 10.6 s |
| Shipping | Identified the express fee increase and the change at exactly 50. Classified two updated assertions as supporting changes. No findings. | 12.8 s |
| Shared CSS | Identified both token changes and three consumer effects. Distinguished the button minimum height from the menu's fixed height, and transition duration from delay. Kept incomplete distant context explicit. | 29.9 s |

These times sum provider-reported durations for each case, including guide generation and repair. They exclude local preparation and session startup. The ten starts comprised three guides, three independent inventories, one structural repair and three comparisons. All nine planned outputs validated. The SDK reported 20 ordinary input tokens, 29,466 cache-write input tokens, no cache reads and 6,975 output tokens. The shared weekly meter read 27% before and after, with extra usage and paid spending disabled. There was no five-hour reading. The meter cannot attribute consumption to an individual case.

The smoke test exercised dispatch and comparison on three related development tasks. It gives no held-out quality estimate. There was no single-pass control in the live run.

### What changed after the run

- The first shared inventory cited the tip SHA on an uncertain effect. The validator rejected the citation and the model repaired it. The prompt now specifies that a tip SHA can support absence or uncertainty in request, item or report verdicts. Effects must cite actual changes. The paired study uses the revised wording.
- In the frozen results, all three known shared impacts appeared as advisories even though the comparison linked them to correct explanations. The uncertainty about other consumers fell below the three-subject display limit. An offline replay moves explicitly explained impacts into context in the detached guide experiment, leaving the uncertainty visible. The original results and the explicit evidence limitation remain available. No approval, writer or Finish rule changed.
- Grouping the earlier five calibration cases reduced 20 raw findings to 12 subjects. Ten made the top three per case. One overflow entry was a real contrast issue. Count misses against the displayed list and retain overflow for analysis.

## Inspect locally

Use Node 22.18 or newer with the project dependencies. The subscription adapter also requires the runtime's Claude Agent SDK and the Claude CLI at `~/.local/bin/claude`. These commands do not send a prompt.

```sh
export DEVELOPER_DIR=/Library/Developer/CommandLineTools
npm run verify:assessment-pilot
node scripts/assessment-pilot.mjs status
node scripts/assessment-pilot.mjs report
node scripts/assessment-pilot.mjs replay
```

The report reads the original study. Replay compares its original presentation with the current display logic on saved answers. The per-user ledger at `~/.local/state/revdoc-assessment-pilot/pilot.sqlite` retains the generated examples, inputs, answers, receipts and counters. It is separate from the RC and installed review profiles.

For an authorised, unused smoke stage, `node scripts/assessment-pilot.mjs plan` prepares the synthetic examples locally and prints the consent digest. **Only `node scripts/assessment-pilot.mjs run RECEIPT` sends them to Anthropic and consumes subscription usage.** The command regenerates and verifies the same evidence. A completed stage cannot run again. The paired commands below have a separate receipt. There is no option to supply an external repository or start supervised assignments.

Use `node scripts/assessment-pilot.mjs stop` during a run. Stop is persistent and interrupts the client. A prompt already sent may still consume usage. Starting with `REVIEW_PAUSE_REQUESTS=1` also blocks dispatch.

## Safeguards and allowance

- A single local ledger reserves each attempt before dispatch. Calibration counts as 13 units, including two for an earlier discarded mixed-model session. The smoke used 10 more. Of the 127 units remaining after smoke, 80 were allocated to the paired comparison, 18 provisionally to supervised assessment and 29 left unallocated. These are revdoc starts. Writer work is separate.
- The SDK checks the first-party personal plan, exact model and effort, disabled paid options, disabled hooks and memory, fast mode off and no MCP servers. Sessions run in fresh empty folders with fixed titles, no agent tools and no inherited API credentials. Stop on a mismatched model, unconfirmed usage or uncertain delivery. No automatic fallback.
- Before each send, check the weekly meter against its stored stage baseline. Stop on a rise of ten percentage points or at 60% overall, whichever comes first. The original 90% backstop remains for other reported windows. Usage can be delayed or include unrelated activity. A start reservation can be consumed without a send.
- One correction per malformed pass at most, subject to a separate pooled repair limit. An invalid or over-budget result is counted as unavailable. Other cases can proceed. A dead process can recover recorded results on the same receipt. A reservation without a result blocks replay.
- Keep patches ahead of source context. The experiment allows 90,000 evidence characters and 112,000 prompt characters, including repair room. Larger changed files use approximately 30 lines around edits and explicit limitations. Preserve complete permitted small files and selected unchanged consumers within budget. The output setting is 16,384 tokens. These three smoke inputs do not certify large-review capacity.

## Paired comparison on revdoc history

The sample consists of twelve parent-to-commit diffs, drawn from the ancestors of `a5b1f342` before Releases A, B and C. The screen retained 73 single-parent changes with 1–7 source files and 350–12,000 patch characters. I chose a mix of multi-part UI, core, API and test changes and fixed their IDs and order before generating any guides. The four shorter changes at the front are the human subset. This is a purposive sample. It cannot establish performance across all revdoc history or prove the changes were absent from a model's training data.

The reader checks the full commit hashes, parentage, file list, allowed source types and a digest of the screened snapshots. It includes complete patches, paths, Git IDs and changed-file context. It strips unrelated URLs from that context. Long files have explicit window limits. Unchanged files elsewhere in the repository, commit messages, author metadata, the working tree and review databases are outside the input. Detached changes have no assignment or approval history.

The only live commands for this stage are **paired prepare** and **paired run** with the exact receipt printed by `node scripts/assessment-pilot.mjs paired plan`. Both consume Claude subscription allowance. They use Opus 5.6 High for every role. Stop from another process with `node scripts/assessment-pilot.mjs paired stop`. Use `paired status` or `paired report` for counts without findings. The stage allows 72 primary starts, up to eight structural repairs and an additional checkpoint at one million observed tokens across input, output and cache usage. The last request can cross a threshold before the next check.

At the token checkpoint only, inspect the live account meter and `paired checkpoint`. A receipt is available once if the last completed call crossed one million tokens with 60–79 confirmed attempts, all starts accounted for and the weekly meter below both thresholds. After checking the remaining allowance, `paired acknowledge RECEIPT` records that inspection locally. It dispatches nothing. A subsequent `paired run` with the original plan receipt can finish the same cases up to a final checkpoint at 1.3 million reported tokens. The start limits and weekly baseline stay unchanged. Stop, unknown delivery and subscription limits do not qualify.

1. Prepare up to 12 guides, one for each patch, and pause. Generate all guides before assessing any of them.
2. Check one omission and a narrow false claim about a different item against each patch. Keep the local edit key private during blind review. Validate all edits and seal the complete set before dispatch.
3. Record one independent inventory per change, then compare that same reading separately to each guide. The one-pass control reads the patch and guide together in a fresh session for each variant. The first reading sees neither guide. No assessor gets the answer key. Order is fixed and session times may reflect provider conditions.
4. Run `node scripts/assessment-pilot.mjs paired audit` after completion to reconstruct the prompts, including corrections, in a disposable scripted ledger. It checks distinct session receipts and compares validated results with the saved records. This requires no live requests.

### Run record for 21 December 2026

**All twelve historical changes completed both methods. Human scoring is pending.** Each method assessed the original and edited versions of every guide. The local experiment introduced 12 omissions and 12 false claims. The study covered 93 changed blocks in 40 changed-file entries. Five entries had full tip text and 35 had bounded windows. Every changed patch was present, but the study cannot certify distant consumers.

Opus 5.6 High ran 74 times under the personal subscription. There were 12 drafts, two successful structural corrections to drafts, 12 independent readings, 24 comparisons and 24 one-pass controls. All 72 intended outputs validated. The offline audit reproduced all 74 prompts, found 74 distinct session receipts and matched the stored results. No pass was unavailable. This establishes format and execution integrity. It says nothing yet about the accuracy of a finding.

The SDK reported 148 ordinary input tokens, 1,023,032 cache-write tokens, zero cache-read tokens and 177,106 output tokens. The run paused after start 65 at 1,011,102 total reported tokens. The account check still showed 27% weekly usage with paid spending and extra usage off. After the checkpoint, the same plan completed the remaining nine passes without repeating a start. The total was 1,200,286 reported tokens. Every pre-send check and the final check returned 27% weekly usage. The five-hour reading was unavailable.

Provider durations summed to 1,354.1 seconds across both methods and guide generation. Median summed provider time per change was 97.6 seconds, with a maximum of 192.2 seconds. These timings exclude local work and session startup. They combine six planned calls per patch and any repairs, so they cannot establish time until a routine reviewer sees a usable result.

The project ledger now counts 97 of 150 starts, including calibration and smoke. The remaining 53 have not been dispatched. No supervised writer work or paid overage was authorised. Four independent human readings, shuffled ratings and final alignment are outstanding. There is no winning method or gate decision yet.

### Independent model review

A fresh GPT-6.3 Astra session reviewed the four blind patches and their bounded context. Its readings were sealed before any guide or assessor result was shown. The same reviewer then rated 33 shuffled findings from original guides before seeing the planted edits, rated 68 findings from edited guides and matched the first four readings against eight anonymised inventories. The method names were hidden. Scoring used separate private files with read-only access to the pilot database. The database digest stayed unchanged. This used Codex reviewer capacity and added no Claude starts.

| Model-rated measure | Independent inventory then comparison | Single pass |
| --- | ---: | ---: |
| Planted omissions identified | 9/12 | 7/12 |
| Planted false claims identified | 12/12 | 12/12 |
| Original findings rated useful | 8/21 | 3/12 |
| Original findings rated noise | 13/21 | 9/12 |
| Blind decisions matched | 6/7 | 6/7 |
| Blind concerns matched by findings | 0/4 | 1/4 |
| Median provider time for an original | 32.0 s | 17.9 s |

Both methods identified the same 19 planted defects. Two more omissions were credited to the independent approach. Three single-pass findings named a relevant topic without specifying the omitted behaviour. The small difference is sensitive to that distinction. Both methods classified the seventh blind decision as a supporting test. The concerns were code-review observations and could already be covered by a guide. None was marked critical. Timing excludes drafting, edited copies and startup. The independent figure includes the inventory and original comparison.

These exploratory results come from one model judge and a selected sample. They supply no human labels, no measured human usefulness and no evidence for author transfer or enforcement. Keep the original human review available.

### Blind review

- `paired packet` creates the four diffs and optional context in private pilot storage. `paired assignments` exports the corresponding pins and snapshots. Record independent decisions, concerns, criticality and any extra interventions before viewing findings. The user can supply plain-language notes in chat.
- After the stage finishes, `paired label` takes a JSON object on standard input with `name`, `pin` and `reading` in the retrospective labels format. Each submission is final. `paired reveal` requires all four readings. It shuffles the displayed cards once and hides the arm names.
- `paired rate` accepts the complete array of card IDs and reasons. For original guides, include a `verdict` of `useful`, `noise` or `duplicate`. For altered guides, include `detected` with any matching planted IDs. Judge the displayed shortlist. An overflow entry cannot earn credit. Multiple matches to one planted issue count once.
- After ratings, `paired alignment` shows the two inventories for each human reading. `paired adjudicate` accepts the mappings keyed by case and arm. Retain critical misses separately. A planted defect is an artificial control. Neither the original drafts nor the edited copies provide ground truth for a natural review.

The ledger, source of the edit key and developer logs are accessible to the machine owner. Blinding is procedural. Stay with the reading packet until the independent decisions are sealed. Missing outputs, unseedable cases and overflow remain in the accounting. The [larger pilot gate](assessment.md#pilot-gate) stays open. The supervised writer phase needs a separate subscription check and approval.

## Development calibration on 21 December 2026

Five disposable examples ran on the same development machine. Each accepted response reported only `claude-opus-5-6`, with xhigh verified before dispatch. The earlier attempt reported both Opus and Haiku despite the requested Opus model. Its answer was discarded before comparison. Providing a fixed session title eliminated the additional reported model in the fresh run. The SDK documents automatic title generation, but the initial usage report did not identify the purpose of the auxiliary work.

| Known case | Expected behaviours found | Raw findings | Time to comparison | Assessment |
| --- | ---: | ---: | ---: | --- |
| Overlapping sends | 3/3 | 2 | 28.6 s | Border, radius and background identified. The guide omitted a real contrast impact. |
| Original PR padding | 4/4 | 4 | 37.0 s | Padding identified as pre-existing. No unrequested alert. |
| Writer adds padding | 4/4 | 5 | 32.7 s | Same final CSS. Assignment evidence triggered the unrequested alert. |
| Broad excerpt | 3/3 | 7 | 28.9 s | The guide showed the changed line but did not explain the radius decision. |
| Claimed background absent | 2/2 | 2 | 24.8 s | Missing change and unsupported success report correctly flagged. |

I matched the stored effects and reasons to the development labels. The results cover all 16 labelled behavioural effects and all four expected findings. The median elapsed time for a case was 28.9 seconds and the maximum was 37.0 seconds. These small, related examples cannot establish recall, false-positive rate or latency on real reviews.

There were 20 raw findings in total. The other 16 need interpretation.

- Eight entries describe one repeated contrast regression across the four dark-background cases. The comparison records both an impact and an omitted explanation. Calculating relative luminance from the supplied CSS gives a navy-on-white ratio of 16.01 to 1 and navy-on-`#333` of 1.27 to 1. These supposed clean controls do have a readability risk.
- Six entries across three cases concern button corners remaining at 2px while inputs move to 8px. The input change is requested, the button rule is unchanged and no shared-radius requirement is supplied. Treat this as possible noise. The same visual difference occurs in other cases without an alert.
- Two additional entries challenge the background item's wording and its use as evidence for a radius change. These are related to the known omission. A human should decide whether the wording itself is misleading.

Before wider evaluation, include genuinely clean controls, keep a contrast regression as a positive example, and distinguish a demonstrated effect on another control from a possible design preference. Group repeated observations for human adjudication while preserving the original first reading.

The completed run used five inventories, five comparisons and one comparison repair. The first response for the last comparison contained an unexpected `key_placeholder` property. The same model corrected the structure on the next attempt. All ten passes then validated. The SDK reported 22 ordinary input tokens, 40,082 cache-write input tokens, zero cache-read tokens and 19,591 output tokens for these 11 starts. This excludes the earlier rejected session. Paid spending and extra usage were off at each check. The shared weekly meter read 27% before and after, with no five-hour value available.
