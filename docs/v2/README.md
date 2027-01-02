# revdoc v2

This is the target product contract for the v2 branch. The [delivery checklist](delivery.md) distinguishes working features from design decisions. The v1 documents describe the compatibility path.

A reviewer should be able to open a change spanning hundreds of files, learn the intent, check the code, make a decision and resume after interruptions. The assistant earns its place by reducing the effort of reconstructing intent. An item with no concerns is a successful outcome.

## Where a review starts

| Entry | What comes with it |
| --- | --- |
| External author | A small handoff from T3, Claude Code or another tool. The project or worktree, comparison refs, optional requirements, decisions and known gaps. No dependence on a live author session. |
| Local | Choose a repository, base, tip, optional instructions and generation model. Explain what is included if there are uncommitted edits. |
| Pull request | Resolve a GitHub or Azure DevOps PR into the same comparison. Use its description, linked work, checks and conversations where available. |

A reviewer can start generation and leave. **Plan with me** optionally starts with an investigation. Only ask questions that the evidence leaves open. For a migration these could concern intentional departures, compatibility or the grouping of shared infrastructure. Offer the proposed chapters, order and scope for revision. Allow skipping any question and continuing to generation immediately.

Keep linked work and implementation notes as attributed claims. Give the reviewing agent a fresh context. The originating author can exit after the app acknowledges the handoff.

## Who owns the changes?

For my own work, I can authorise the assistant to commit fixes locally to the review branch, check them against the rest of the change and present the resulting diff. Every request remains traceable through implementation and re-review. A local commit never implies approval or permission to push.

For a colleague's PR, investigation and discussion stay private. Explicitly promote selected comments to feedback. Draft replies against the relevant revision and let me inspect the exact text and targets before publication. Keep local approval separate from voting, merging or posting externally. Direct submission and reply synchronisation are optional integrations. Copying the draft remains useful without them.

## What finished means

The status page should answer this for the current comparison, even if the head changed while a test was running.

- Every changed file has coverage and approval at its current version, including changes with no mapped item.
- I approved each behaviour. Reading a file cannot decide whether a behaviour is right.
- No open conversations, unsent feedback, unresolved requests or parked items remain. Private notes alone do not block completion.
- No implementation work is outstanding. All required tests passed on the revision being approved. Missing or superseded results are shown explicitly.

A ready review of my work offers an editable, copyable PR title and description describing the final implementation. On someone else's PR the configured lightweight model can offer a short, optionally humorous LGTM message. It can be regenerated and copied. Neither route posts automatically.

## Design contracts

- [Reading, navigation and feedback](experience.md)
- [Visual system](visual.md)
- [Review writing and evidence](generation.md)
- [Runtime, coordination and integrity](architecture.md)
- [Sync: what a second client needs](sync.md)
- [Devices: how a phone reaches the host](devices.md)
- [Delivery and verification](delivery.md)
