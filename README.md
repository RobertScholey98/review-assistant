<img src="assets/icon.svg" width="64" height="64" alt="">

# Review Assistant

A local Electron app that keeps a code review current. A review is a guide to everything on one branch (the tip) that is not yet on another (the base): chapters of items, each one behaviour or decision Rob can say yes or no to. An agent in a T3 Code thread writes the items through the `review` CLI. Rob approves an item, or starts a T3 thread from it, and the item shows that thread live while the agent works.

- `docs/design.md` is the contract the code builds against.
- `docs/t3-cli.md` records the T3 CLI facts the app relies on.

## Where it came from

The first review was a published page, a review guide for one long-running branch: 115 items in 11 chapters, each with a "Note for Claude" box, an Approve button and a Needs change button. That page was a snapshot. Its diffs and screenshots were fixed when it was published, and a note sat unread until a Claude session opened it.

Review Assistant keeps the guide's layout and replaces what was frozen:

- It reads diffs, line counts and the file map from git every time it shows them.
- The note box and Needs change are now a thread composer. Sending starts a T3 thread whose first message names the item.
- "Changed since you approved" and "these words are behind the code" are worked out from the files each item lists.

## How it works with T3

Rob starts a thread from an item, or from the review as a whole, and picks where it works:

- **Own worktree.** T3 makes a git worktree for the thread on a branch of its own, cut from the tip. Threads on different items can run at once, and the item shows the branch as pending work.
- **On the tip branch.** The thread works in the checkout that has the tip branch out, and a commit shows in the review as soon as it lands.

The thread's first message looks like this:

```
[review] review r_8f2k3a · thread 4 · item search-back-position
Back still jumps to the top when a filter is on. Keep the place there too.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

The app polls T3 for each open thread and shows its phase, its latest messages and the progress lines the agent posts with `review note`. When the agent changes the code, it rewrites the item through the CLI and the window updates at once. The app talks to T3 only through the `t3` CLI, in `src/core/bridge/t3.ts`.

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
npm run verify:2     # the Electron app: a thread from start to reply, then an approval
npm run lint:skill   # the skill against the CLI, the validator and the issue codes
npm run lint:design  # renderer classes stay on the closed scales and colour tokens
```

The app keeps its data in `%APPDATA%\review-assistant` on Windows, `~/Library/Application Support/review-assistant` on macOS and `~/.config/review-assistant` on Linux. `REVIEW_HOME` names another folder, which is how the tests and `npm run seed` stay away from your reviews.

## The `review` command

`npm link` puts `review` on PATH, and `review --help` lists its commands. Agents in T3 threads run it to read what a thread is for, pull a working copy, and commit items back. The first command that finds no app running starts it.

A thread the app starts also carries the command's own path in its first message, so an agent without `review` on PATH can still run it.

## The skill

`skills/use-review` teaches an agent the CLI, the two kinds of thread, and how to write an item. The app copies it to `~/.claude/skills/use-review` each time it starts, so the skill always matches the app. Settings can turn that off, and an app running on a `REVIEW_HOME` leaves your skills alone. A copy you changed is moved to `~/.claude/skill-backups` first.

From a checkout, `npm run install-skill` does the same copy. `npm run install-skill -- --dry-run` says what it would do and writes nothing.

## Import a published guide

```
review import <guide.html> --project <repo folder> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
```

- Save the guide's page with its `shots/` folder beside it. The importer reads each screenshot from that folder, and stops if one is missing unless you pass `--allow-missing-images`.
- `--base` and `--tip` name the branches the review follows from now on. Without them it compares the two commits the guide named, which never move.
- `--verdicts` takes the guide's saved verdicts as one JSON object keyed by item id, each value `{ "state": "approved" | "changes", "note": "…" }`. An approved item comes over approved, and a Needs change note becomes a draft in that item's thread composer, ready to send.
- An import always makes a new review.

The guide's baked diffs, its file map and each item's `rev` fingerprint are left behind, because the app reads all three from git. The importer prints a warning for anything else it could not carry over.

## What v0.1 leaves out

- **Installers and auto-update.** The app runs from a checkout. There is no packaged build, so `review` reaches PATH through `npm link`.
- **Live T3 events.** The T3 CLI has no push, so the app polls: every 3 s for a busy thread and every 20 s for an idle one.
- **Tool activity.** T3's CLI gives a thread's messages only. What the agent is doing between messages shows only when it posts a `review note`.
- **Merging.** The app never writes to git. A worktree thread's branch is merged by asking its agent, or by hand.
