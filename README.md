<img src="assets/icon.svg" width="64" height="64" alt="">

# Review Assistant

A local Electron app that keeps a code review current. A review is a guide to everything on one branch (the tip) that is not yet on another (the base): chapters of items, each one behaviour or decision you can say yes or no to. An agent in a T3 Code thread writes the items through the `review` CLI. You approve an item, or start a T3 thread from it. You follow the thread in T3, and the item shows the thread's branch and what git knows of it. You can also select words on an item's page and dive deeper. A T3 thread of its own answers that one question, and the answer lands under the section you selected in.

- `docs/design.md` is the contract the code builds against.
- `docs/t3-cli.md` records the T3 CLI facts the app relies on.

## Where it came from

The first review was a published page, a review guide for one long-running branch: 115 items in 11 chapters, each with a "Note for Claude" box, an Approve button and a Needs change button. That page was a snapshot. Its diffs and screenshots were fixed when it was published, and a note sat unread until a Claude session opened it.

Review Assistant keeps the guide's chapters and items and replaces what was frozen:

- It reads diffs, line counts and the file map from git every time it shows them.
- An item reads top down. The summary, the first screenshot pair, the questions for you and the two costliest risks come first. The rest sits in folds that start shut, and a fold you open stays open on every item.
- A review can have a reading order: groups of items, each with a few words on why they belong together. You turn on In order in the sidebar to read by it. A review with long items or no reading order offers Tighten, which asks the T3 thread that wrote the review to tighten it.
- The note box and Needs change are now the Comments box at the foot of an item, and the overview has one for the whole review. A change you request there goes to the T3 thread that wrote the review, with your other requests, when you press Send changes.
- "Changed since you approved" and "these words are behind the code" are worked out from the files each item lists.
- A question about an item no longer needs a new conversation. You select the words you want to know more about and press Dive deeper, and the answer is kept on the page where you asked.

## How it works with T3

The New review dialog starts the T3 thread that writes a review, and that thread is the review's author. Your requested changes, a sync and a tighten each go to it as one message, so a review's work stays in one thread. A thread works in one of two places:

- **Own worktree.** T3 makes a git worktree for the thread on a branch of its own, cut from the tip, and the thread's line shows how far the branch is ahead of the tip.
- **On the tip branch.** The thread works in the checkout that has the tip branch out, and a commit shows in the review as soon as it lands.

The thread's first message looks like this:

```
[review] review r_8f2k3a · thread 1 · generate
Cover the checkout flow first, then the settings pages.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

The app starts the thread and asks T3 for its link. If T3 gives none, the app asks again each time it starts. It learns nothing else from T3 about a review's thread. You follow the thread in T3, and the app watches git. A thread the agent attaches to a review it writes gets its link the same way.

- The foot of the item has one line for each open thread: the branch it owns, how many commits that branch is ahead of the tip, Open in T3 and Close.
- A branch that is ahead lists its files, and each file opens its diff against the tip.
- A worktree thread whose branch is merged into the tip reads merged and is no longer open. It is open again by itself once its branch has a new commit.
- Approving an item closes every thread of it that isn't closed, a merged one too. You can reopen a thread you or an approval closed.
- **Sync** sits above Overview in the sidebar while some items' words are behind the code or some changed files have no item, with the count of both. A press sends the author one message asking it to bring the review up to date, and starts no thread. Underway in the header shows the sync at work.

When the work is done, you settle the review. The window asks first, and warns when an open thread's branch isn't merged into the tip. Settling closes the review's threads, sends each of their T3 threads one message that asks its agent to settle that thread, and stops reading git for the review. It drops each dive still in progress and tells that dive's thread. An agent can no longer commit to it. A settled review can be brought back, or deleted for good. Once the base holds the tip and every item is approved, the review's card says "Merged into `<base>`" and offers Settle. The app never settles a review by itself.

When the agent changes the code, it rewrites the item through the CLI and the window updates at once. The app talks to T3 only through the `t3` CLI, in `src/core/bridge/t3.ts`.

## Dive deeper

You select prose or code inside one section of an item's page. A button reading Dive deeper shows under the selection, and `D` does the same. A selection inside an earlier dive's answer starts a dive nested in that one. A selection in a file's diff in the viewer works the same way while an item is on the page: the chat opens in the viewer, the agent is told the file and the lines, and the answer lands under the item's Files.

- Each dive starts a T3 thread of its own, with no worktree. T3 runs it in the project's folder, and `review context` tells the agent where the tip is checked out.
- A chat opens where you selected, and its text box works at once. The agent asks with `review ask`, and its options show as buttons. Your choice or your typed words go to the thread through `t3 thread send`.
- The app holds the question, so it never reads a T3 message. While a dive is in progress it asks T3 for the thread's status every 3 seconds, and for nothing else.
- After you answer, the chat shrinks to a row at the foot of the section. A dive that isn't finished waits there on any later visit, and the sidebar marks the item when a dive has a question for you.
- The agent lands its answer with `review dive`. It shows as a fold named "Deeper dive" with the dive's topic, shut at first, and holds the answer, more detail when there is some, and the code it points at.
- When the code a dive was written against changes, the dive says "Written before the code changed" and offers Ask again.
- Discard drops a dive in progress and tells its thread. The bin on a landed dive removes it and the dives nested in it, with Undo for a few seconds.
- A dive changes no code and no item, and an agent that rewrites an item doesn't see its dives.

A dive's agent reads code and runs `review` commands with nobody watching its thread. Run T3 in a mode that lets an agent do both without asking. An agent that waits on a permission shows on the dive's row as waiting for you in T3.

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
npm run verify:2     # the Electron app: a reading order, an item's skim layer and folds, a thread from start to merge, an approval, a dive from a selection to its landed fold, then settle and delete
npm run lint:skill   # the skill against the CLI, the validator, the issue codes and the voice rules
npm run lint:design  # renderer classes stay on the closed scales and colour tokens
npm run dist         # builds, then packages this platform's installer into release/
```

The app keeps its data in `%APPDATA%\review-assistant` on Windows, `~/Library/Application Support/review-assistant` on macOS and `~/.config/review-assistant` on Linux. `REVIEW_HOME` names another folder, which is how the tests and `npm run seed` stay away from your reviews.

## Release

In the Actions tab, open **Release**, choose **Run workflow** on `master`, and pick a bump: patch, minor or major. The run takes the highest release tag (`0.0.1` and `v0.0.1` both count) and bumps it, so patch after `0.0.1` gives `0.0.2`.

The run typechecks and tests on Windows. Then it builds the Windows installer (x64) and the macOS `.dmg` and `.zip` (Apple silicon and Intel) at the new version. It publishes them as a GitHub release tagged with that version, with generated notes. Nothing is committed back: the version lives in the tag, and `version` in `package.json` only labels a checkout.

The release also carries `latest.yml` and `latest-mac.yml`, the feed an installed app updates from. It checks soon after it starts and every 30 minutes after, downloads a newer release in the background, and installs it when you press Restart to update at the foot of the sidebar or quit. The button beside Settings checks by hand, and Settings → Updates can turn the background download off. An app installed from a release older than this one has no updater, so install the next release by hand once.

## The `review` command

`npm link` puts `review` on PATH, and `review --help` lists its commands. Agents in T3 threads run it to read what a thread is for, pull a working copy, and commit items back. A dive's agent runs it to ask you a question and to land its answer. The first command that finds no app running starts it.

A thread the app starts also carries the command's own path in its first message, so an agent without `review` on PATH can still run it.

## The skill

`skills/use-review` teaches an agent the CLI, the two kinds of thread, how to write an item, and how to answer a dive. Its `references/voice.md` gives the length and the voice an item's words are held to, and `review validate` and `review commit` warn about an item that breaks them without refusing it. A reading order that breaks one of its own rules is refused. The app copies it to `~/.claude/skills/use-review` each time it starts, so the skill always matches the app. Settings can turn that off, and an app running on a `REVIEW_HOME` leaves your skills alone. A copy you changed is moved to `~/.claude/skill-backups` first.

From a checkout, `npm run install-skill` does the same copy. `npm run install-skill -- --dry-run` says what it would do and writes nothing.

## Import a published guide

```
review import <guide.html> --project <repo folder> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
```

- Save the guide's page with its `shots/` folder beside it. The importer reads each screenshot from that folder, and stops if one is missing unless you pass `--allow-missing-images`.
- `--base` and `--tip` name the branches the review follows from now on. Without them it compares the two commits the guide named, which never move.
- `--verdicts` takes the guide's saved verdicts as one JSON object keyed by item id, each value `{ "state": "approved" | "changes" | "none", "note": "…" }`. An approved item comes over approved. Every note that holds words comes over as a comment about its whole item: a Needs change note as a request, waiting in the open round for Send changes, and any other note as a plain comment, open on its item. A note longer than 4,000 characters stops the import and names the item.
- An import always makes a new review.

The guide's baked diffs, its file map and each item's `rev` fingerprint are left behind, because the app reads all three from git. The importer prints a warning for anything else it could not carry over, and the length and voice warnings an imported item draws.

## What v0.2 leaves out

- **Code signing.** The Windows installer is unsigned, so SmartScreen warns before it runs. The macOS app is only ad-hoc signed, so the first open needs right-click → Open, or `xattr -dr com.apple.quarantine "/Applications/Review Assistant.app"`.
- **`review` on PATH from an installer.** An installed app puts nothing on PATH. A thread's first message names the CLI's path, which an agent runs with `node`. A checkout still uses `npm link`.
- **What a thread says.** The app never reads a thread's messages from T3. It reads the state of a dive's thread while the dive is in progress, and of no other thread. Open in T3 goes to the thread.
- **A dive without a pointer.** A dive starts from a selection, and the page has no caret to select with from the keyboard.
- **Merging.** The app never writes to git. A worktree thread's branch is merged by asking its agent, or by hand.
