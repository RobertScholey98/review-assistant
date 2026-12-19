# Review generation

## Write for a reviewer with the code open

Start by identifying the comparison, intended outcome and available requirements. Trace shared decisions, then concrete behaviours. A reviewer who already ran a critique wants a clear explanation and verifiable claims. They may find zero new problems.

For each item, make the purpose, supporting evidence and relevant files easy to find. The prose can be a single sentence or a detailed explanation. A section earns its space when it changes what the reviewer understands or needs to decide. Skip routine benefits, downsides, severity scores, compliments and speculative improvements. Never manufacture a concern to fill a template.

Show what the code does. Attribute stated intent to its source. Label inferred rationale locally, especially when several explanations fit. Distinguish a test that exists from one that ran and passed. Link each material claim to the smallest useful code range, test, requirement or observation and pin evidence to the comparison revision.

## A worked example

> Telematics uses the shared form hook inside the nested configuration layout. Changing the tracking interval updates estimated data use before saving. The field subscription calls the same estimator as the subscription screen.

Link the common concepts to codebase-specific explainers. Link the claim about immediate recalculation to the field subscription and estimator. When useful, offer a live link and one manual check, such as changing the interval from 30 to 5 seconds before saving. If inference is necessary, say so explicitly.

If a previous screen retained edits across tab switches and the new screen discards them, show both paths and ask whether the change was intended. A reviewer should see this in the main item even if they never open the layout explainer.

## Structure and coverage

1. Propose an order that builds understanding. Explain routing and shared UI before configuration screens when it helps. Group by behaviour and meaningful decisions. File order and risk alone are poor substitutes.
2. Explain a shared pattern once and link to it by name wherever it matters. Cover existing, introduced and modified abstractions. Show what changed for consumers. Diagrams are optional and should explain relationships that are hard to follow in prose.
3. Cover each individual implementation. Repetition of a pattern gives no permission to skip a screen. Preserve the local behaviour, migration differences, evidence and file links. A reviewer may start anywhere.
4. Map changed ranges in both directions. Report code left outside any item. Include deletions, moved paths, binaries and other changes with no line ranges. Keep a complete diff available even when showing one excerpt.
5. Check the result against the current branch. When it moves, reconcile affected claims and approvals and offer a cumulative diff against the last approved version. Keep previously reviewed evidence accessible.
