# Try the 2.1.0 observation lab

The [RC Advisory tab](advisory.md) is opt-in and separate from this lab. This offline command operates on one generated RC case at a time, using scripted answers or matching prerecorded outputs. This lab has no network model adapter or real billing. The separate [subscription pilot](assessment-pilot.md) uses generated examples and a fixed set of screened Git comparisons. The normal author, request, Activity, approval and Finish paths are unchanged. **Ordinary Send, Chat and other provider actions in the app can still cost money.** The offline exercise requires none of them.

## Run a blind exercise

From this checkout with dependencies installed and the renderer built, use Node 22.18 or newer. Build with `npm run build` if needed. Run the following in a terminal.

```sh
export DEVELOPER_DIR=/Library/Developer/CommandLineTools
lab() { node scripts/assessment-lab.mjs "$@"; }
lab create blind
```

Copy the returned case ID to `id`. The command creates a fresh Git repository, a review and an options file in `~/Library/Application Support/revdoc-rc-2.1.0/cases/<id>`. It accepts no existing review path. Use `lab create guide` instead to start at the border-only change in the overlapping Send exercise. The blind case already contains a complete example diff and a deliberately incomplete review. The built-in CSS recogniser knows only the example values. An unfamiliar edit can exhaust validation.

```sh
id=REPLACE_WITH_CASE_ID
lab plan "$id"
```

Read the selected paths, limitations, request count, comparison, model, estimated starts, maximum calls, simulated cost limits and disclosure. The first pass sees permitted committed patches and source plus delivered request words. Only the second pass sees review prose, approval scope and reports. Free text may name other files. The local SQLite journal retains prompts, answers, labels and decisions. Use only disposable, non-sensitive data. There is no writer access or automatic activation.

```sh
lab run "$id" REPLACE_WITH_CONSENT_FROM_PLAN
lab status "$id"
```

The explicit receipt binds the exact snapshot, configuration and replay. The ledger reserves the maximum per attempt before dispatch, including each correction. The default ceiling is four attempts at 1,000 simulated micro-units each. An interrupted or lost acknowledgement keeps its reservation. If needed, run `lab stop "$id"` in another terminal from this checkout after defining the same function and ID. Stop is durable and rejects late results. It does not undo prior work. A case accepts one study. If a run is uncertain, inspect it directly. Never assume it was free or automatically rerun it. Create a fresh case for a different experiment.

## Compare with your own reading

Inspect the pinned diff and guide without looking at the private journal or replay. Record independently reviewable decisions, criticality, omissions, side effects and interventions before revealing the output. Label the scope you actually reviewed. Use an empty findings array for a clean control and an empty decisions array for a supporting-only edit. The CLI enforces this ordering, although a developer with local file access can read the database.

Keep the review and branch unchanged from planning through labelling. The lab checks the snapshot again before sealing. If it changed, use a fresh case. Open the guide for reading only. Approval changes, new messages or edits can invalidate a run.

```sh
lab label "$id" human.json
lab reveal "$id"
lab match "$id" links.json
lab report "$id"
lab summary "$id"
```

Example input shapes follow. Use your own labels and the actual IDs returned by reveal. Labels are sealed once, and adjudication is final. Match only equivalent claims supported by the evidence. Alignment is one-to-one, so a split or grouped decision can create a miss or an extra. Record the reason for human adjudication. Every unmatched observation finding needs exactly one disposition. Use `discoveries` for a new finding you confirmed against the evidence and `dismissals` for a false alarm. Both require reasons. Unchecked evidence stays in `limitations`, outside these counts. Neither a new discovery nor an unchecked case counts as a clean control. An unmatched human label counts as a miss. Sealed labels never change. Reopenings are unnecessary reopenings of unchanged decisions. Approval losses refer to cosmetic changes.

`human.json`

```json
{
  "decisions": [
    {"id":"d1","description":"Border contrast","critical":false,"unchanged":false,"cosmetic":false}
  ],
  "findings": [
    {"id":"h1","description":"A changed choice lacks an explanation","critical":true}
  ],
  "interventions": [],
  "extraPrompts": 0
}
```

`links.json`

```json
{
  "decisions": [{"human":"d1","observed":"border"}],
  "findings": [{"human":"h1","observed":"f1"}],
  "dismissals": [],
  "discoveries": [],
  "reopened": [],
  "approvalLosses": []
}
```

Use `{"observed":"f2","reason":"Covered by an adjacent explanation"}` for a dismissal. The report includes misses, additional decisions, false alarms, repairs, elapsed time, prompts, interventions, simulated charges and reservations. `lab summary ID1 ID2 ...` combines distinct IDs for the same cohort, provider, model, effort and limits. Each case retains its own signature for its options, including paths, and its recording or scripted reader. Recorded responses depend on each individual diff, so verify the model provenance separately. Supply the full preselected cohort, including failures. Configured cases that never ran appear under `not-run`. A missing or changed case file fails the command. Restore the original inputs before counting the cohort. Only adjudicated cases count towards recall and the prompt median. Budget exhaustion and over-limit recorded charges appear separately from invalid answers after repair. A waiting start consumes its reservation and may require stop and a fresh case. The p95 uses nearest rank among usable results. Count unscored and missing cases separately. Never infer a pass from a missing denominator.

## Held-out rehearsal

Before planning, a developer can prepare a different disposable change on the generated branch and edit the adjacent `options.json`. Keep calibration and held-out cases separate. Choose `cohort` of `development` or `held-out`, explicit permitted source `paths`, `provider` of `codex` or `claudeAgent`, `model`, `effort`, `calls` from 1 to 6, `corrections` from 0 to 2, `ceilingMicros` and `maxCallMicros`. Model names select recorded data only. The built-in `scripted-css` is development-only.

For another model, supply a local `replay.json` beside the options with matching provider, model, effort and a `responses` array of objects with `promptDigest`, `text` and `simulatedMicros`. Use an existing offline recording of this exact case. The digest is the SHA-256 of the UTF-8 JSON string encoding of the exact emitted prompt. Every correction has its own input. A missing match stops the run before reserving that attempt and sets `replayMismatch`. This tool cannot obtain new recordings.

Keep generation separate from routine updates. A held-out summary rejects repeated Git changes across started cases by comparing changed paths, modes and before and after blob IDs. Keep a separate cohort manifest to identify near duplicates and overlaps with development data. The built-in example rehearses the procedure and has a known answer. Reopening and approval-loss counts come from the adjudicator.

All such runs are marked scripted, even with a held-out label. Provider calls and actual spend are zero by construction. Host-generated comparisons are separate from validated model passes. Neither simulated cost nor local elapsed time estimates provider performance. Before live use we still need an authorised provider with enforceable billing limits, explicit scope and budget, a tested stop mechanism and the real [pilot evidence](assessment.md#pilot-gate). No live pilot has been run. C.9 and C.10 remain gated.

## Run the combined Mac candidate

The checkout's normal version and package scripts are unchanged. On the exact reviewed local commit use `npm run package:rc` once and `npm run verify:rc` to run the disposable desktop smoke test. Packaging needs the local Electron and npm caches and installed runtime dependencies. This is an ad-hoc signed directory build. The build compiles a temporary Git archive using a fresh offline npm install from the lockfile and the local runtime dependencies. Untracked files and old build outputs stay out. The smoke test copies the bundle outside the checkout to verify its dependency tree and load the native speech library without downloading any models. It writes a new commit-specific output directory under `release` and refuses to replace one.

On Apple Silicon, start the already built app from this checkout with the following commands. Replace the case ID with the one printed by `lab create guide` or `lab create blind`. Omit the case variable to use an empty RC profile on first launch.

```sh
revision=$(git rev-parse HEAD | cut -c1-12)
bundle="$PWD/release/rc-2.1.0-$revision/mac-arm64/revdoc 2.1 RC.app"
REVDOC_RC_CASE="$id" "$bundle/Contents/MacOS/revdoc"
```

Use only disposable data. The lab and RC can share a case. Both wait up to two seconds for a database write lock. If a longer lock causes an error, inspect status and Activity before acting. Never repeat a send of uncertain delivery. The RC has a separate bundle ID and always selects the RC profile or case, even with an inherited `REVIEW_HOME`. Its bundled CLI needs the same case variable. Leave the installed CLI alone. The app never schedules lab work. Leave Advisory off during blind exercises. Its normal provider controls remain available. Stop before any paid action unless separately authorised.

For the zero-spend overlapping Send exercise, use `npm run test:integrity-sequences`. For the CLI isolation, pause and correction checks use `npm run verify:assessment-lab`. Both use disposable data.

**Paid provider actions require separate authorisation.** Only after that authorisation, start with the guide case. Use Request change and Send now for “Make the input borders lighter.” In the same conversation while the first is running, send “Round the corners to 8px and darken the background.” Look for one working assignment and one waiting. Afterward inspect all three decisions, resolve the border and corners, and reopen the case. Background should still block Finish, with no duplicate send or approval change. Record manual splits and extra prompts.
