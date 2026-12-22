# Advisory checks in the 2.1 RC

Open a review you own, open **Work** or **Progress**, then choose **Advisory**. Choose Sonnet 5.6 Medium (the default) or Opus 5.6 High. **Preview assessment** reads the committed comparison and guide locally. Expand the files and guide summaries and check the text for secrets before using **Start assessment**. Launching the RC, opening this tab and previewing never start an assessor. The ordinary app has no assessor service.

Each confirmation covers a single comparison, guide revision and model. You can close the panel and continue reading. **Stop assessment** abandons the run. Sent requests may still count. A stopped, interrupted or stale run never resumes automatically. Changing the comparison or guide hides outdated results. Starting again replaces the last assessment and any disagreement marks for this review.

## What to look for

The [candidate 08 workflow](assessment-workflow.md) reads the diff first, then compares that reading with the published item titles and summaries. A final step can select up to three warnings. Open the lists underneath to inspect unexplained edits (including mechanical ones), proposed explanations, questioned claims and unchecked evidence. Click a file citation to inspect its diff. **Disagree** and **Undo** affect only the saved warning in the RC profile.

The assessor can miss changes or question something explained elsewhere. A completed assessment can have source limitations. An empty shortlist gives no assurance of coverage. Nothing here changes approvals, requests, Work, notifications, writer access or Finish.

## Data and usage

- The input includes Git revision IDs, permitted changed file names, patches, metadata, source context and coverage limits. Long files may supply only windows around edits. The later steps can include earlier answers, guide titles, summaries and references derived from the files attached to each item. Review prose can itself mention sensitive information. Check the preview.
- No separate chat, attachment, approval, request history, writer report, full guide body or working-tree contents are included. The assessor gets no tools or checkout access. The RC stores the latest run status, derived findings and feedback privately in the review database. Preview text and raw replies are handled in memory.
- The RC requires 1–40 published items with permitted paths and 1–100 eligible change references per item. Each title is limited to 100 characters and each summary to 600. Some reviews therefore cannot run. A large response can also leave a later step over its input budget. Inspect any limitations or partial results.
- Each step starts a separate restricted Claude Code session using `~/.local/bin/claude`. The RC checks for a personal subscription, paid spend and extra usage disabled, the selected model and effort, and current usage before releasing the prompt. It refuses a step at 65% used in any reported allowance window. It does not change account settings.
- One assessment at a time per running server, up to three recorded starts, with no automatic retries or fallback model. Provider-side continuations can consume more allowance. This is a guard on starts, not a guarantee of a particular quota charge. A truncated, repeated or unconfirmed reply cannot silently pass.

## Verification

Run `node_modules/.bin/vitest run test/advisory.test.ts test/assessmentWorkflow.test.ts` for the workflow and HTTP checks. On macOS, build the local candidate from a clean commit with `npm run package:rc`. After the regular build, `npm run verify:rc` exercises the packaged UI and SDK with a temporary home, a fake Claude executable and disposable reviews. These checks exercise wiring, consent and isolation. They do not measure live assessment quality.
