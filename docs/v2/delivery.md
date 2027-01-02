# Delivery checklist

One branch and one draft PR. Keep the v1 application recoverable until the replacement has passed the same checks. A check mark records something delivered on the branch. Unchecked work is a target, even when described in the present tense in the design documents.

## Scope and investigation

- [x] Record product, interaction, visual, generation and architectural decisions.
- [x] Verify the starting build, both TypeScript projects and the existing suite (940 tests).
- [x] Map the existing CLI, writer, bridge, SQLite store and git reader to the T3 runtime dependencies.
- [x] Verify the one-time source extraction, dependency lock, provenance and private runtime startup.
- [x] Verify an independent writer handoff from a linked checkout without adopting the caller's session.
- [x] Verify the revdoc app icon and appearance foundations.
- [x] Compare realistic layout directions with the reviewer before selecting the production layout.

## Working preview

[Setup, commands, limitations and recovery](preview.md)

- [x] Private runtime with isolated storage, registration, restart after a crash, shutdown on parent loss and read-only session activity.
- [x] Verify the installed Codex and Claude clients against local model fixtures through the app and a linked repository.
- [x] Accept a minimal writer example with purpose, evidence and files. Remove guidance encouraging speculative trade-offs.
- [x] Persist paired light and dark palettes and the saved theme library. Check native appearance, import failure, restart and reset on macOS.
- [x] Build and exercise an ad hoc signed Apple Silicon package with a bundled runtime and CLI.
- [ ] Verify an end-to-end review with real provider permissions, generation, feedback and subsequent commits.
- [ ] Verify Windows and Intel Mac packages.

## Delivery after the foundations

- [ ] Provider-neutral thread controls and events, questions, permissions, cancellation, reconnect and recovery. Test with local fakes and then authorised real providers.
- [x] Local and fixture GitHub and Azure entry points, optional planning, independent generation and shared explainers. A simple item can omit the rationale and findings.
- [x] Document view, chapter checkpoints, automatic guide collapse and separate guide and file pins. Inspect full source with inline additions and deletions.
- [x] Local reading progress, parked items and private notes. Revisit them through Status and see changed file approvals.
- [x] File and block decisions tied to the Git comparison. Reject approval if the file changed while it was open.
- [x] Restore across reviews, edit source in place and link code annotations to verified review evidence.
- [x] Versioned coverage and editor coordination. Exercise asymmetric approval and stale revision scenarios in the architecture contract.
- [x] Coordinator, assignment journal, feedback batching, write exclusion, recovery from partial completion and cumulative re-review with simulated writers.
- [x] Unified comment conversations and evolving Learn documents. The writer sees the linked conversation for a change request. Private notes and Learn text stay separate.
- [x] Messages, expanded Status and Activity, global notifications and absence catch-up. Restore across two reviews, including drafts.
- [x] Local services and verification links, revision-specific tests, completion and copyable PR content. Submission and voting stay outside the app.
- [x] Review server in a background host process that outlives the window. The desktop attaches, one host serves a home, a newer build replaces an older host, and an idle host exits. Check with `npm run verify:host`.
- [ ] Verify the host process on Windows.
- [x] Sync contract for a second client: resumable events, reading positions, writes applied once, the stale refusal, commit pins and decision records. Check with `npm run verify:sync` and the tests listed in [sync.md](sync.md#checks).
- [ ] Verify the sync contract on Windows.
- [x] Listener and pairing for phones: a QR code, keys on both sides, short sessions, signed requests, capabilities and revoking. Check with the tests listed in [devices.md](devices.md#checks).
- [ ] Turn phone access on against the real Tailscale Serve, and pair a phone.
- [ ] Look at the Phones page of Settings in the app, in light and dark, and scan its code.
- [ ] Verify phone access on Windows.
- [ ] Measure the mobile spike on the phone, following `mobile/SPIKE.md`.
- [ ] Isolated migration rehearsal, installer and update testing on Windows and macOS, source notices, recovery instructions and release readiness.

## Release checks

Exercise a real migration-sized comparison (at least 300 files), overlapping assignments, external edits, interrupted writes, dropped provider sessions, an unavailable model, shared dependencies and multiple rounds. Audit checkout isolation and opt-in to external effects. Verify light and dark themes, narrow and wide panes, keyboard access and comfortable reading at increased text size. Never treat a passing compatibility suite as proof of v2 completion.
