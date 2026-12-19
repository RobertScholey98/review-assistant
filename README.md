<img src="assets/owl.png" width="64" height="64" alt="">

# Review Assistant

This branch includes a [private runtime preview](docs/v2/preview.md). See the [v2 design](docs/v2/README.md) and [delivery checklist](docs/v2/delivery.md) for what works and what remains. The private app uses its own Codex and Claude sessions. Try the Apple Silicon build with the [example walkthrough](docs/v2/preview.md#try-the-example). Build from source with `REVIEW_RUNTIME=private npm start` after [installing the runtime](docs/v2/preview.md#build-and-check-from-source).

## Running a project in a review

Open **Home → Projects** to add a Git repository or select a project from an existing review. **Edit** saves an optional setup command, a start command and a preview address locally for that repository. Setup runs before each start. Leave the fields blank to detect scripts from the reviewed checkout.

**Suggest setup** asks a model to fill in the three fields. It reads the repository and runs nothing. Check the commands before you save them, since text in a repository can steer a model. Nothing runs until you choose **Run application** in a review. The [preview guide](docs/v2/preview.md#let-a-model-suggest-the-setup) has the details.

You or an agent can also share a named launch command in the repository’s root `t3.json`. For example, a Vite project with an npm dev script can use this entry in its scripts list.

```json
{
  "scripts": [
    {
      "name": "Web",
      "command": "npm run dev -- --host 127.0.0.1 --port 5173",
      "previewUrl": "http://localhost:5173/dashboard"
    }
  ]
}
```

Open **Verify → Application** in the review to inspect the command and choose **Run application**. Review Assistant prefers your local setup, then eligible preview scripts in `t3.json`, then start scripts in `package.json`. It skips lifecycle hooks. Commands run in the reviewed checkout with your user permissions. Check them before running and keep secrets out of project settings.

If the start command reads `PORT`, a preview path such as `/dashboard` lets Review Assistant choose the port. A full localhost URL names the port the project usually uses. If another program has that port, for example a second copy of the project, the review's copy is followed to the port it gets. The command has to be able to move: it can read `PORT`, which then holds a free port, or try the next port as Vite does. A command that insists on the busy port, such as one with `--strictPort`, fails and the reason says so. The [preview guide](docs/v2/preview.md#when-the-usual-port-is-busy) has the details. Once the server is ready, items with a `route` open that page on the running app. **Pages in this review** lists all those links.

In the desktop app, a review on the private runtime opens these links in the **Browser** pane, a fourth pane beside Review, Diff and Chat. That covers the service link in **Verify → Application**, the **Pages in this review** list and the page link on an item. The query string and fragment are kept. Toggle the pane from **Browser** in the footer's pane controls. Each review remembers its width, whether it was open and its tabs. **F6** and **Shift+F6** move between the panes of the window you are in, this one included.

You can rearrange the four panes. Drag one by its header or its grip to another place in the row, onto another window, or outside every window to give it a window of its own. The grip also opens a menu with the same moves. Every window shows the same place in the review. Close a pane window and its panes go back to the main window, which always keeps one. Each review remembers its arrangement. A Browser page loads again when its pane changes window, or is hidden and shown after having a window to itself: its history and form text come back, but not what it held only in memory. The [preview guide](docs/v2/preview.md#arrange-the-panes) has the details and the limits.

To use your own browser instead, click a link with Cmd or Shift held (Ctrl or Shift on Windows and Linux), middle-click it, or choose the small **Open in your browser** button beside it. The pane has the same button for the page it shows. A plain browser and a review on the external bridge have no pane, and the links open a new tab in your browser as before.

The pane has back, forward, reload and stop, an address bar, up to eight tabs, viewport sizes for two phones, a tablet and a laptop, a screenshot that attaches to the chat and **Inspect the page** for DevTools. **More** holds **Reload without the cache** and **Clear cookies and site data**, and takes in the viewport sizes, the screenshot, **Inspect the page** and **Open in your browser** when the pane is narrow. A bare local address such as `localhost:3000/path` or `127.0.0.1:3000` gets `http://` and any other bare host gets `https://`. The bar does not search.

A link brings forward the tab already showing that page, or opens a new one. With eight tabs open it loads in the front tab and replaces its page. A window a page asks for opens as a tab, or is refused with a notice when eight are open.

With focus inside the page, Cmd/Ctrl+B, F6 and Shift+F6 still go to the app. Cmd/Ctrl+L focuses the address bar, Cmd/Ctrl+R reloads the page (with Shift, without the cache), Cmd/Ctrl+T opens a tab and Cmd/Ctrl+W closes the one in front. Every other key stays with the page.

Every page in the pane is treated as hostile. It has no Node, no preload and no access to the app's IPC, and it can't reach Review Assistant's own server. Each project's pages share one set of cookies and storage, apart from the app's and from every other project's, which lasts between launches. Only `http` and `https` addresses load. A page may write to the clipboard and is denied every other permission. Downloads and printing are off, and certificate errors are never bypassed. A page that floods its console is stopped with a notice and loaded again once. The [preview guide](docs/v2/preview.md#test-pages-in-the-browser-pane) has the full list, with the one gap in printing.

## Original external workflow

A local Electron app that keeps a code review current. A review is a guide to everything on one branch (the tip) that is not yet on another (the base): chapters of items, each one behaviour or decision you can say yes or no to. An agent in a T3 Code thread writes the items through the `review` CLI, and that thread is the review's author. You approve an item, or comment on it, and the changes you ask for go back to the author, as you'd hand a pull request's review back to the one who wrote it. You can also select words on an item's page and dive deeper. A T3 thread of its own answers that one question, and the answer lands under the section you selected in.

- `docs/design.md` is the contract the code builds against.
- `docs/t3-cli.md` records the T3 CLI facts the app relies on.

## Where it came from

The first review was a published page, a review guide for one long-running branch: 115 items in 11 chapters, each with a "Note for Claude" box, an Approve button and a Needs change button. That page was a snapshot. Its diffs and screenshots were fixed when it was published, and a note sat unread until a Claude session opened it.

Review Assistant keeps the guide's chapters and items and replaces what was frozen:

- It reads diffs, line counts and the file map from git every time it shows them.
- An item reads top down as named blocks. What it does, why it is done this way and its evidence come first, numbered, then the questions for you when it asks any, then up to three sections the agent added, each tagged "Added by the agent". The rest sits in the rows of Also on file, which start shut, and a row you open stays open on every item.
- A review can have a reading order: groups of items, each with a few words on why they belong together. You turn on In order in the sidebar to read by it. A review with long items or no reading order offers Tighten, which asks the T3 thread that wrote the review to tighten it.
- The note box and Needs change are now comments: on words you select, at the foot of an item, or on the overview about the whole review. The changes you ask for go to the T3 thread that wrote the review, together, when you press Send changes.
- "Changed since you approved" and "these words are behind the code" are worked out from the files each item lists.
- A question about an item no longer needs a new conversation. You select the words you want to know more about and press Learn, and the answer is kept on the page where you asked.

## Your first review

You need T3 Code with its `t3` CLI, since the agent that writes a review runs in a T3 thread. The app runs the CLI from `.t3/bin` in your home folder, where T3 installs it.

Install the app from the latest release on this repository's Releases page: the Windows installer, or the macOS `.dmg`. Or run it from a checkout with `npm install` and `npm start` ([Develop](#develop)).

1. On Home, press New review. The dialog asks for the repository, as any folder inside it, the tip (the branch under review) and the base (what the tip is measured against). It also takes a title, which is named after the branches when you leave it blank, and what to attend to: anything the agent should look at closely, or leave out.
2. Press Start the review. The app makes an empty review and starts a T3 thread in the repository that writes it. That thread is the review's author.
3. While the author writes, the overview says a thread was started to write the review, with Open in T3 to watch it. Chapters and items show in the sidebar as the agent commits them, with no reload. The app can't tell whether the agent is still at work, so look in T3 before you ask for more.
4. Open an item from the sidebar. Select a few of its words, press Comment under the selection, type, and press Request change. The comment waits in the open round until you press Send changes at the right of the header.
5. When an item's words and code hold up, press Approve in the bar at the foot of the item, or press `A` to approve and advance. Its mark in the sidebar turns to approved.

## Reading a review

Use **Next** to follow the guide. At a chapter boundary you can check outstanding decisions and read the next introduction. **Status** brings you back to parked items, private notes, comments and files changed since approval.

Open a file reference to see the full file with changes inline. The guide folds away and returns when you close the viewer. Pin the guide to keep it open during inspection. The separate pin in the file viewer keeps that file in place when you move to another item. Both pins last for the current session.

You can approve a single changed block or the entire file. If the file changes, the previous decision becomes stale. Approving a file leaves the individual review items for you to consider. Read markers, parked items, private notes and file decisions are saved locally.

## Review with it

- **Comment.** Select words on an item's page, or in a file's diff in the viewer, and press Comment under the selection, or `C`. With nothing selected, `C` puts the caret in Comments at the foot of the item, for the whole item. The Comments box at the foot of the overview is for the whole review.
- **Answer the author's questions.** An item that asks has "Needs you · 2" in the bar over its page. Press it, or `Q`, to go to the first question you haven't answered, and type in the box under it. Back, in the same bar, returns you to where you were reading, the picture or file you were on, and each `Q` from somewhere new moves it there. Esc leaves the box and keeps your words. Words the server refuses stay in the box under the reason, and a notice says so when you've left the card. The × on the card folds it to one line for this session, and nothing is sent. The count stays the author's until the author rewrites the item.
- **Request change, Ask or Discuss in T3.** These sit at the foot of a comment's box. Request change (Ctrl+Enter) asks the author for a change, and it waits in the open round. Ask (Alt+Enter) puts a question to a T3 thread of its own, and the answer lands in the comment. Discuss in T3 opens a T3 thread of its own where you talk it through, and it changes no code.
- **Send changes.** Send changes, at the right of the header, sends the open round to the author as one message. A round that was sent is underway until the author has answered it. The button on its left opens a list of what you're about to send, and under it Underway, the rounds the author has yet to finish, with Retry on one that didn't go. The author replies in each comment, which reads Waiting until you look. Reply in it to say more, or Approve the comment once it's done.
- **Approve an item** with Approve in the bar at the foot of the item, when its words and its code hold up. Next unreviewed (`N`), in the header, skips the items you approved, have a thread on, or have a comment on that you haven't approved. An item whose comments you've all approved and that you haven't approved counts as unreviewed again.
- **Sync and Tighten.** Sync sits above Overview while some items' words are behind the code or some changed files have no item, with the count of both. A press asks the author to bring the review up to date. Tighten, on the overview, asks the author to rewrite the items that run long or break the writing rules, and to write a reading order or a PR description when there is none. Each goes to the author as a round.
- **The PR description.** The overview ends with a title and a short body for the pull request, which the author writes last, from the items. Copy title and Copy description put each on the clipboard as written, in Markdown, for you to paste into the pull request. A review with none says so, and Tighten asks the author for one.
- **The Comments page.** Comments, after the chapters in the sidebar, lists every comment on the review with its state and the latest reply, the whole review's first and then each item's. Its count says how many replies wait on you. Filter by state, press Open on a row to go to the comment where you made it, and come back with Back in the header, Alt+Left or your mouse's back button. The overview counts comments by state, and each count opens the page filtered. On a colleague's branch, Copy all puts the comments showing on the clipboard as plain text for you to paste into the pull request.

## How it works with T3

The New review dialog starts the T3 thread that writes a review, and that thread is the review's author. Your changes, a sync and a tighten each go to it as one message, a round, so a review's work stays in one thread. The window starts another thread only for a dive, an Ask or Discuss in T3, and none of those changes code.

The author's first message looks like this:

```
[review] review r_8f2k3a · thread 1 · generate
Cover the checkout flow first, then the settings pages.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

The app starts the thread and asks T3 for its link. If T3 gives none, the app asks again each time it starts. While a round is at work, the app asks T3 how the author's run is going, for Underway. It never reads a thread's messages: the author answers through `review reply`, and the app watches git for its commits. A thread the agent attaches to a review it writes gets its link the same way.

A thread an earlier version started on an item keeps its line at the foot of the item: the branch it owns, how far that branch is ahead of the tip, Open in T3 and Close. Approving the item closes it.

When the work is done, you settle the review. The window asks first, and warns when an open thread's branch isn't merged into the tip. Settling closes the review's threads, sends each of their T3 threads one message that asks its agent to settle that thread, and stops reading git for the review. It drops each dive still in progress and tells that dive's thread. An agent can no longer commit to it. A settled review can be brought back, or deleted for good. Once the base holds the tip and every item is approved, the review's card says "Merged into `<base>`" and offers Settle. The app never settles a review by itself.

When the agent changes the code, it rewrites the item through the CLI and the window updates at once. The app talks to T3 only through the `t3` CLI, in `src/core/bridge/t3.ts`.

## Learn

You select prose or code inside one section of an item's page. A button reading Learn shows under the selection, and `D` does the same. A selection inside an earlier dive's answer starts a dive nested in that one. A selection in a file's diff in the viewer works the same way while an item is on the page: the chat opens in the viewer, the agent is told the file and the lines, and the answer lands under the item's Files.

- Each dive starts a T3 thread of its own, with no worktree. T3 runs it in the project's folder, and `review context` tells the agent where the tip is checked out.
- A chat opens where you selected, and its text box works at once. The agent asks with `review ask`, and its options show as buttons. Your choice or your typed words go to the thread through `t3 thread send`.
- The app holds the question, so it never reads a T3 message. While a dive is in progress it asks T3 for the thread's status every 3 seconds, and for nothing else.
- After you answer, the chat shrinks to a row at the foot of the section. A dive that isn't finished waits there on any later visit, and the sidebar marks the item when a dive has a question for you.
- The agent lands its answer with `review dive`. It shows as a fold named "Deeper dive" with the dive's topic, shut at first, and holds the answer, more detail when there is some, and the code it points at.
- When the code a dive was written against changes, the dive says "Written before the code changed" and offers Ask again.
- Discard drops a dive in progress and tells its thread. The bin on a landed dive removes it and the dives nested in it, with Undo for a few seconds.
- A dive changes no code and no item, and an agent that rewrites an item doesn't see its dives.

A dive's agent reads code and runs `review` commands with nobody watching its thread. Run T3 in a mode that lets an agent do both without asking. An agent that waits on a permission shows on the dive's row as waiting for you in T3.

## After an update

- Words you typed in an item's thread composer in an earlier version and never sent come back as a comment on that item, open and in no round. Before the app changes its database it saves a copy beside it, named for the old version.
- A thread an earlier version started keeps working until it is closed. Its line stays at the foot of its item, or on the overview for one about the review, with Open in T3 and Close, and Retry on one whose start failed. The app starts no new thread of that kind.
- The installed skill is brought up to date at the next start while Keep the skill up to date is on in Settings ([The skill](#the-skill)).
- The app may say once that T3 gave a thread a worktree it didn't ask for. T3's `defaultThreadEnvMode` setting is `worktree` then. Set it to `local`, for the project or for every project in T3's preferences, and the app's threads start in the project folder. For a thread on the tip, look for its commits on the worktree's branch.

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
npm run verify:2     # the Electron app: a reading order, an item's sections and rows, a dive, comments and their rounds, Asks, Sync and Tighten, the Comments page, then settle and delete
npm run verify:reading  # the reading walk in Chromium: each screen of the demo review against the reading rules, the keys and the outline, and the time from J to the next item
npm run verify:browser  # the Browser pane in the Electron app (scripts/verify/browser.mjs) against the application in scripts/verify/browser-fixture.mjs: page links, the controls, tabs, shortcuts and the right-click menu, what a page is refused, loads that fail or give no page, a new port, a crash, clearing site data and the pane after a reload
npm run verify:panes  # the review's panes reordered in the main window of the Electron app, by dragging and from the grip's menu: where a pane lands, what it keeps, widths and dividers, F6, a narrow window and the order after a reload
npm run verify:pane-windows  # panes in windows of their own, moved from the menu: what they keep, the windows staying in step, shortcuts, menus and dialogs in each, what a page is refused there, and closing, hiding, reloading and quitting
npm run verify:pane-drags  # panes dragged between windows and out to new ones: where they land, the label outside the windows, a Browser page's history and form text, refusals, and every way a drag can end
npm run lint:skill   # the skill against the CLI, the validator, the issue codes and the voice rules
npm run lint:design  # renderer classes stay on the closed scales and colour tokens
npm run dist         # builds, then packages this platform's installer into release/
```

Before a commit, run the checks in this order: `npm run typecheck`, `npm test`, `npm run build`, `npm run lint:skill`, `npm run lint:design`, `npm run verify:1`, `npm run verify:2`, then `npm run verify:reading`, which fails on a reading rule that does not hold. Run `verify:2` on its own, since it drives a window and reads it on a clock.

The app keeps its data in `%APPDATA%\review-assistant` on Windows, `~/Library/Application Support/review-assistant` on macOS and `~/.config/review-assistant` on Linux. `REVIEW_HOME` names another folder, which is how the tests and `npm run seed` stay away from your reviews.

## Release

In the Actions tab, open **Release**, choose **Run workflow** on `master`, and pick a bump: patch, minor or major. The run takes the highest release tag (`0.0.1` and `v0.0.1` both count) and bumps it, so patch after `0.0.1` gives `0.0.2`.

The run typechecks and tests on Windows. Then it builds the Windows installer (x64) and the macOS `.dmg` and `.zip` (Apple silicon and Intel) at the new version. It publishes them as a GitHub release tagged with that version, with generated notes. Nothing is committed back: the version lives in the tag, and `version` in `package.json` only labels a checkout.

The release also carries `latest.yml` and `latest-mac.yml`, the feed an installed app updates from. It checks soon after it starts and every 30 minutes after, downloads a newer release in the background, and installs it when you press Restart to update at the foot of the sidebar or quit. Open Settings beside the notification bell and choose Updates to check manually or turn off background downloads. An app installed from a release older than this one has no updater, so install the next release by hand once.

## The `review` command

`npm link` puts `review` on PATH, and `review --help` lists its commands. Agents in T3 threads run it to read what a thread is for, pull a working copy, commit items back and reply to your comments. A dive's agent runs it to ask you a question and to land its answer. The first command that finds no app running starts it.

A thread the app starts also carries the command's own path in its first message, so an agent without `review` on PATH can still run it.

## The skill

`skills/use-review` teaches an agent the CLI, how to write a review and answer a round, an Ask and a dive. Its `references/voice.md` gives the length and the voice an item's words are held to, and `review validate` and `review commit` warn about an item that breaks them without refusing it. A reading order that breaks one of its own rules is refused. The app copies it to `~/.claude/skills/use-review` each time it starts, so the skill always matches the app. Settings can turn that off, and an app running on a `REVIEW_HOME` leaves your skills alone. A copy you changed is moved to `~/.claude/skill-backups` first.

From a checkout, `npm run install-skill` does the same copy. `npm run install-skill -- --dry-run` says what it would do and writes nothing.

An agent with an older skill runs commands this version has changed. So after the app updates, make sure the installed skill matches `skills/use-review`. With Keep the skill up to date on in Settings, the next start does it. With it off, press Reinstall in Settings, or run `npm run install-skill` in your checkout.

## Import a published guide

```
review import <guide.html> --project <repo folder> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
```

- Save the guide's page with its `shots/` folder beside it. The importer reads each screenshot from that folder, and stops if one is missing unless you pass `--allow-missing-images`.
- `--base` and `--tip` name the branches the review follows from now on. Without them it compares the two commits the guide named, which never move.
- `--verdicts` takes the guide's saved verdicts as one JSON object keyed by item id, each value `{ "state": "approved" | "changes" | "none", "note": "…" }`. An approved item comes over approved. Every note that holds words comes over as a comment about its whole item: a Needs change note as a request, waiting in the open round for Send changes, and any other note as a plain comment, open on its item. A note longer than 4,000 characters stops the import and names the item.
- An import always makes a new review.

The guide's baked diffs, its file map and each item's `rev` fingerprint are left behind, because the app reads all three from git. The importer prints a warning for anything else it could not carry over, and the length and voice warnings an imported item draws.

## What v0.3 leaves out

- **Code signing.** The Windows installer is unsigned, so SmartScreen warns before it runs. The macOS app is only ad-hoc signed, so the first open needs right-click → Open, or `xattr -dr com.apple.quarantine "/Applications/Review Assistant.app"`.
- **`review` on PATH from an installer.** An installed app puts nothing on PATH. A thread's first message names the CLI's path, which an agent runs with `node`. A checkout still uses `npm link`.
- **What a thread says.** The app never reads a thread's messages from T3. It reads the state of a thread it waits on: a dive's, an Ask's, and the author's while a round is at work. Open in T3 goes to the thread.
- **A dive without a pointer.** A dive starts from a selection, and the page has no caret to select with from the keyboard.
- **Merging.** The app never writes to git. A thread an earlier version started in its own worktree has a branch, which is merged by asking its agent, or by hand.
- **Posting to a pull request.** The app doesn't talk to GitHub. Copy all on the Comments page gives you the text to paste.
