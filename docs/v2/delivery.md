# Delivery checklist

One branch and one draft PR. Keep the v1 application recoverable until the replacement has passed the same checks. A check mark records something delivered on the branch. Unchecked work is a target, even when described in the present tense in the design documents.

## Scope and investigation

- [x] Record product, interaction, visual, generation and architectural decisions.
- [x] Verify the starting build, both TypeScript projects and the existing suite (940 tests).
- [x] Map the existing CLI, writer, bridge, SQLite store and git reader to the T3 runtime dependencies.
- [x] Verify the one-time source extraction, dependency lock, provenance and private runtime startup.
- [x] Verify an independent writer handoff from a linked checkout without adopting the caller's session.
- [x] Verify the owl identity asset and appearance foundations.
- [ ] Compare realistic layout directions with the reviewer before selecting the production layout.

## Working preview

[Setup, commands, limitations and recovery](preview.md)

- [x] Private runtime with isolated storage, registration, restart after a crash, shutdown on parent loss and read-only session activity.
- [x] Verify the installed Codex and Claude clients against local model fixtures through the app and a linked repository.
- [x] Accept a minimal writer example with purpose, evidence and files. Remove guidance encouraging speculative trade-offs.
- [x] Persist the built-in palettes and one validated custom colour theme. Check native appearance, import failure, restart and reset on macOS.
- [x] Build and exercise an ad hoc signed Apple Silicon package with a bundled runtime and CLI.
- [ ] Verify an end-to-end review with real provider permissions, generation, feedback and subsequent commits.
- [ ] Verify Windows and Intel Mac packages.

## Delivery after the foundations

- [ ] Provider-neutral thread controls and events, questions, permissions, cancellation, reconnect and recovery. Test with local fakes and then authorised real providers.
- [ ] Project and PR entry points, optional planning, independent generation and shared explainers. Confirm a simple item can omit every unnecessary section.
- [ ] Per-review navigation and restoration, chapter checkpoints, document and editable source split, citations, code annotations and reviewable deletions.
- [ ] Versioned coverage and editor coordination. Run the asymmetric approval and stale revision scenarios in the architecture contract.
- [ ] Coordinator, assignment journal, feedback batching, write exclusion, recovery from partial completion and cumulative re-review.
- [ ] Comment, Learn, Note and Park. Verify a question can become a change without exposing private text.
- [ ] Messages, Status, Activity, global notifications and absence catch-up. Verify restoration across two reviews, including drafts.
- [ ] Dev services and verification links, revision-specific tests, completion and copyable PR content. External submissions always require a separate preview and explicit action.
- [ ] Isolated migration rehearsal, installer and update testing on Windows and macOS, source notices, recovery instructions and release readiness.

## Release checks

Exercise a real migration-sized comparison (at least 300 files), overlapping assignments, external edits, interrupted writes, dropped provider sessions, an unavailable model, shared dependencies and multiple rounds. Audit checkout isolation and opt-in to external effects. Verify light and dark themes, narrow and wide panes, keyboard access and comfortable reading at increased text size. Never treat a passing compatibility suite as proof of v2 completion.
