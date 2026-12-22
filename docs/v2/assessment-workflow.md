# Replaying a detached assessment

The [lab workflow](../../src/core/assessment/lab/workflow.ts) replays candidate 08 on screened historical changes. It has no provider, review store, queue or renderer. It cannot approve an item, contact a writer or change Finish. The [RC advisory panel](advisory.md) uses this same validation code for explicitly requested checks.

Run the examples from the repository root with `node_modules/.bin/vitest run test/assessmentWorkflow.test.ts`. These tests use local fixtures. They demonstrate recovery and validation. They do not grade the quality of a model.

## Inputs and order

1. Supply a detached snapshot already screened by the study. Use only committed source, permitted file names, unique evidence IDs, explicit limitations and an empty request list. Keep all review prose out of this input. Shape checks and key detection cannot prove a free-text field is safe.
2. Call `prepareReading(snapshot)`. The first prompt contains no guide. Save the prompt and pin with the original inventory response. The pin identifies inputs. Authenticating the log remains the recorder's responsibility.
3. Call `replay(snapshot, guideText, receipts)` with the saved inventory. The guide is JSON with an items array. Each item has a title, summary and evidence IDs. The next prompt compares the recorded observations with the guide. After the comparison, an editor sees the observations and selects up to three warnings. The full list remains available.
4. Replay the original receipts in order. Use the actual prompt pin, exact reply text, observed round trips as turns and terminal stop reason. Never assign a new pin to an old reply to make it match. For a historical import, verify the original prompt byte for byte and check the archived transport log. Withhold unknown, repeated, cancelled or truncated delivery even if an SDK reports success. A missing receipt can expose a job under `next` for inspection. It gives no authority to send anything.

## Reading a result

- `run` describes execution. An unavailable inventory blocks subsequent stages. A partial run retains usable evidence and lists the issues. A complete run can still miss an edit.
- `limited` tracks source restrictions, unread blocks and unchecked evidence separately. Show these limits alongside the result.
- `first` preserves the independent observations. If the inventory is damaged, surviving observations are for inspection only and every changed block is marked unread.
- `ledger.gaps` includes unexplained mechanical changes. `ledger.links` contains the assessor's proposed explanations with the guide item IDs, quoted text, rationale and citations. The validator checks the quote and references. A reviewer still has to decide whether the change follows from that quote.
- A missing, duplicated or damaged effect stays in `ledger.unverified`. Its links cannot establish coverage. Individually valid gaps or unchecked parts keep their original positions. If the entire comparison is unusable, all first-pass effects stay unverified.
- `claims` retains the verdict for every guide item. `disputed` includes unselected disagreements. `shown` is a shortlist with the original observation addresses. A faulty warning cannot erase valid neighbours. The prompt targets 700 characters. This offline reader retains up to 1,200 and marks oversize drafts with `overTarget`. Historical scores always use the original display policy.

An empty shortlist cannot establish that the change is safe or fully explained. Review the complete list, disputed claims and evidence limits. For each proposed link, check whether the guide could remain true if the assertion, side effect or decision were removed. A chart import can directly implement the described chart. A particular error or retry guarantee may go beyond that description.
