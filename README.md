<img src="assets/icon.svg" width="64" height="64" alt="">

# Review Assistant

A local Electron app that keeps a code review current. A review is a guide to everything on one branch (the tip) that is not yet on another (the base): chapters of items, each one behaviour or decision Rob can say yes or no to. An agent in a T3 Code thread writes the items through the `review` CLI. Rob approves an item, or starts a T3 thread from it. He follows the thread in T3, and the item shows the thread's branch and what git knows of it.

- `docs/design.md` is the contract the code builds against.
- `docs/t3-cli.md` records the T3 CLI facts the app relies on.

## Where it came from

The first review was a published page, a review guide for one long-running branch: 115 items in 11 chapters, each with a "Note for Claude" box, an Approve button and a Needs change button. That page was a snapshot. Its diffs and screenshots were fixed when it was published, and a note sat unread until a Claude session opened it.

Review Assistant keeps the guide's chapters and items and replaces what was frozen:

- It reads diffs, line counts and the file map from git every time it shows them.
- An item reads top down. The summary, the first screenshot pair, the questions for Rob and the two costliest risks come first. The rest sits in folds that start shut, and a fold Rob opens stays open on every item.
- A review can have a reading order: groups of items, each with a few words on why they belong together. Rob turns on In order in the sidebar to read by it. A review with long items or no reading order offers a thread that tightens it.
- The note box and Needs change are now a thread composer. Sending starts a T3 thread whose first message names the item.
- "Changed since you approved" and "these words are behind the code" are worked out from the files each item lists.

## How it works with T3

Rob starts a thread from an item, or from the review as a whole, and picks where it works:

- **Own worktree.** T3 makes a git worktree for the thread on a branch of its own, cut from the tip. Threads on different items can run at once, and the item shows how far the branch is ahead of the tip.
- **On the tip branch.** The thread works in the checkout that has the tip branch out, and a commit shows in the review as soon as it lands.

The thread's first message looks like this:

```
[review] review r_8f2k3a · thread 4 · item search-back-position
Back still jumps to the top when a filter is on. Keep the place there too.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

The app starts the thread and asks T3 for its link. If T3 gives none, the app asks again each time it starts. It learns nothing else from T3. Rob follows the thread in T3, and the app watches git. A thread the agent attaches to a review it writes gets its link the same way.

- The foot of the item has one line for each open thread: the branch it owns, how many commits that branch is ahead of the tip, Open in T3 and Close.
- A branch that is ahead lists its files, and each file opens its diff against the tip.
- A worktree thread whose branch is merged into the tip reads merged and is no longer open. It is open again by itself once its branch has a new commit.
- Approving an item closes every thread of it that isn't closed, a merged one too. Rob can reopen a thread he or an approval closed.

When the work is done, Rob settles the review. The window asks first, and warns when an open thread's branch isn't merged into the tip. Settling closes the review's threads, sends each of their T3 threads one message that asks its agent to settle that thread, and stops reading git for the review. An agent can no longer commit to it. A settled review can be brought back, or deleted for good. Once the base holds the tip and every item is approved, the review's card says "Merged into `<base>`" and offers Settle. The app never settles a review by itself.

When the agent changes the code, it rewrites the item through the CLI and the window updates at once. The app talks to T3 only through the `t3` CLI, in `src/core/bridge/t3.ts`.

## Develop

Node 22.18 or later, and git on PATH.

```
npm install          # installs, then builds dist/
npm run build        # esbuild and Vite build dist/
npm test             # vitest
npm run typecheck
npm start            # builds, then opens the app
npm run seed         # opens the app on a temp home with a demo review
npm run verify:1     # the built CLI and the headless server against a temp repo and a fake T3
npm run verify:2     # the Electron app: a reading order, an item's skim layer and folds, a thread from start to merge, an approval, then settle and delete
npm run lint:skill   # the skill against the CLI, the validator, the issue codes and the voice rules
npm run lint:design  # renderer classes stay on the closed scales and colour tokens
```

The app keeps its data in `%APPDATA%\review-assistant` on Windows, `~/Library/Application Support/review-assistant` on macOS and `~/.config/review-assistant` on Linux. `REVIEW_HOME` names another folder, which is how the tests and `npm run seed` stay away from your reviews.

## The `review` command

`npm link` puts `review` on PATH, and `review --help` lists its commands. Agents in T3 threads run it to read what a thread is for, pull a working copy, and commit items back. The first command that finds no app running starts it.

A thread the app starts also carries the command's own path in its first message, so an agent without `review` on PATH can still run it.

## The skill

`skills/use-review` teaches an agent the CLI, the two kinds of thread, and how to write an item. Its `references/voice.md` gives the length and the voice an item's words are held to, and `review validate` and `review commit` warn about an item that breaks them without refusing it. A reading order that breaks one of its own rules is refused. The app copies it to `~/.claude/skills/use-review` each time it starts, so the skill always matches the app. Settings can turn that off, and an app running on a `REVIEW_HOME` leaves your skills alone. A copy you changed is moved to `~/.claude/skill-backups` first.

From a checkout, `npm run install-skill` does the same copy. `npm run install-skill -- --dry-run` says what it would do and writes nothing.

## Import a published guide

```
review import <guide.html> --project <repo folder> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
```

- Save the guide's page with its `shots/` folder beside it. The importer reads each screenshot from that folder, and stops if one is missing unless you pass `--allow-missing-images`.
- `--base` and `--tip` name the branches the review follows from now on. Without them it compares the two commits the guide named, which never move.
- `--verdicts` takes the guide's saved verdicts as one JSON object keyed by item id, each value `{ "state": "approved" | "changes", "note": "…" }`. An approved item comes over approved, and a Needs change note becomes a draft in that item's thread composer, ready to send.
- An import always makes a new review.

The guide's baked diffs, its file map and each item's `rev` fingerprint are left behind, because the app reads all three from git. The importer prints a warning for anything else it could not carry over, and the length and voice warnings an imported item draws.

## What v0.1 leaves out

- **Installers and auto-update.** The app runs from a checkout. There is no packaged build, so `review` reaches PATH through `npm link`.
- **What a thread says.** The app doesn't read a thread's messages or its state from T3. Open in T3 goes to the thread.
- **Merging.** The app never writes to git. A worktree thread's branch is merged by asking its agent, or by hand.
