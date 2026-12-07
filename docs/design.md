# Review Assistant v0.2 design

This is the contract the code builds against. `src/core/types.ts` holds the same contract as types. When code and this file disagree, fix the code or change this file in the same commit, and say why.

The sections below describe the code as it is. [Decided for v0.3, not yet built](#decided-for-v03-not-yet-built) lists the changes that are settled and still to land.

## What it is

A review is a guide to everything on one branch (the **tip**) that is not yet on another (the **base**): chapters of **items**, each one behaviour or decision Rob can say yes or no to. An agent writes the items once. After that the review is a living overview:

- Diffs, line counts and the file map are read from git every time, never stored.
- Rob approves an item, or starts a **thread** from it. A thread is a T3 Code thread whose first message names the item. It replaces the "Note for Claude" box and the Needs change button of the published guide this app grew from.
- The app starts the thread and learns nothing more about it from T3. Rob follows the thread in T3. The item shows one line for it: the branch it owns and what git knows of that branch.
- When the agent changes the code, it rewrites the item's words through the `review` CLI, and the window gets the change at once.
- Rob selects words on an item's page and **dives deeper**. A T3 thread of its own answers that one question, asks him what it needs to through the app, and its answer lands under the section he selected in. A dive changes no code and no item.
- When the work is done, Rob **settles** the review. Settling closes its threads, tells each T3 thread to settle itself, and freezes the review: the app no longer reads git for it, and an agent can no longer change it. Rob can bring a settled review back, or delete it for good.

Review Assistant is built on the shape of Brainstorm, a sibling app: Electron main, a local HTTP server with SQLite, a React window, a CLI for agents, a skill that teaches agents the CLI, and one bridge file over the `t3` CLI.

## Process topology

| Process | Owns | Talks over |
|---|---|---|
| Electron main (`src/electron`) | Starts the server in-process, opens one frameless window, and runs the updater (`updater.ts`, with `macUpdater.ts` on macOS). The only folder that imports `electron` or `electron-updater`. | Imports `startServer` from `src/server`, and hands it the updater |
| Server (`src/server`, plain Node) | HTTP API, SQLite, the blob store, the tracker that watches git, the poller that asks T3 about dives in progress, git reads, the T3 bridge, static serving of the renderer | HTTP on 127.0.0.1 |
| Renderer (`src/renderer`, React) | Everything Rob sees | `fetch` to `/v1/ui/*` with the UI token, plus SSE on `/v1/ui/events` |
| `review` CLI (`src/cli`, plain Node) | Args, defaults, reading and writing the working copy, uploading images, starting the app | `fetch` to `/v1/agent/*` with the agent token |

`node dist/server/headless.js` runs the server with no window, for tests and for Playwright in plain Chromium.

**Window security** is Brainstorm's: `contextIsolation`, no `nodeIntegration`, `sandbox`, no preload. Electron loads `http://127.0.0.1:<port>/#ui=<uiToken>`; the page takes the token from the hash and wipes it. Links to other origins (a T3 thread) open in the browser. The window never navigates off the server's origin.

**API security** is Brainstorm's: bound to 127.0.0.1 on a random port, `Host` and `Origin` checked, `/v1/agent/*` behind the agent token and `/v1/ui/*` behind the UI token, compared in constant time. The tokens are separate so an agent can't approve an item or start a thread as Rob.

**App data.** `REVIEW_HOME` overrides the default `%APPDATA%\review-assistant\`. It holds `review.db`, `blobs\<sha256>` (one file per image), `api.json` (`{ port, agentToken, pid, version, startedAt }`, written atomically) and `server.log`. The UI token is never written to disk.

**The server log.** The service appends each line it logs to `server.log`, however the app was started. It writes the line to stderr as well when stderr is a terminal, so a developer who started the app from one still sees it. A launch by the `review` CLI points the app's stderr at the same file, which is no terminal, so that launch writes a line once.

## Git, read live

A project is a git repo, identified by its main `.git` folder (`git rev-parse --path-format=absolute --git-common-dir`), so every worktree of a repo is one project. A bare repo with its worktrees beside it (`project/.bare`) is read from the bare folder and named for the folder that holds it. `src/core/git.ts` is the only file that runs `git`, always with an argument array and no shell.

For a review with refs `base` and `tip`:

- `GitState` resolves both and their merge base. The review's diff is `mergeBase..tip`, what a pull request would show.
- `files` is `git diff --numstat -M` over that range, joined to the items that list each path.
- A file's diff is `git diff` for that path over the same range, fetched when Rob opens it.
- An item's **code fingerprint** is a hash over its listed paths and the blob each has at a commit (`git ls-tree`). It is what makes two things computable:
  - **Approval goes stale.** A verdict stores the fingerprint at the tip when Rob approved. A different fingerprint now means the code changed since: "Changed since you approved".
  - **Freshness.** A revision of an item's words stores the fingerprint of the commit they were written against. `current` when that equals the tip's. `pending` when it equals the fingerprint on the branch of a worktree thread stored as started that either wrote the words or is the item's own, and that branch changed one of the item's files since its merge base with the tip: the words describe work the tip doesn't have yet. A merged branch has changed nothing since then, so a thread that reads merged never makes an item `pending`. The item's own thread counts because it can commit the item unchanged, which says the words hold for its branch and leaves the revision's writer as it was. `behind` otherwise, meaning the code moved and nobody rewrote the item. A branch that only still has the code the words were written for never makes an item `pending`, and neither does the branch of a thread that is neither the writer nor the item's own.
- A changed file that no item lists is **uncovered**. The overview counts them and offers a thread to cover them.

Git results are cached by the resolved commits, so a view that changes nothing runs no `git diff`. Only an answer is cached: a `git merge-base` that fails is asked again, and is told apart from two commits that share no history, which is its exit code 1. When git can't answer (the repo moved, a ref was deleted), `GitState` is `unavailable` with the reason, the file map is empty, and approvals and freshness read as they last were (`unknown` freshness, approvals never stale). A settled review reads the same way, with the reason `settled`, and git is never asked about it.

## Threads

Rob starts a thread from an item, or from the review as a whole. Each has a **mode**, chosen in the composer and remembered:

- **Own worktree** (default): `t3 thread start --worktree <tip> --branch review/<review>/<item>-<n>`. Threads on different items can run at once. The thread owns that branch, and its line says what git knows of the branch against the tip (`BranchWork`): `empty` with no commits yet, `ahead` with how many commits and the files they change, `merged` once the tip holds its commits, or `missing` when git no longer has the branch.
- **On the tip branch**: no `--worktree`. The thread runs in the project folder, and `review context` tells the agent which checkout has the tip branch out. Offered only when some checkout has it (`ReviewView.tipCheckout`).

The bridge (`AgentBridge`) has four methods. `start` starts a thread with a folder of the repo as the CLI's working directory and `.` as the project, so no path reaches a command line. Ref names are checked against `REF_PATTERN` first. `link` runs `t3 thread show <id> --json --messages 1` and reads `thread.link`, which counts only when it is an `http://` or `https://` address, since the window passes nothing else to the browser and any other string would be a dead button. The service asks for a thread's link after its start succeeds, or when an agent attaches it with `review new --thread`. It asks in the background, so `review new` answers before T3 does. It stores the link on the thread's row, for Open in T3, and that is all the app asks T3 about a review's thread. A show that fails or can't be read leaves the link empty, and the start still counts. `send` runs `t3 thread send <id> -` with the message on stdin. It answers `gone` with T3's words when T3 no longer has the thread (M7 in `docs/t3-cli.md`), and `failed` for any other refusal. A review's thread gets two kinds of message that way. Any thread is told its review is settled, and the author is sent each round. `status` runs the same `show` and reads what the thread's run is doing. The app uses `status` for a dive's thread and for the review's author, and `send` for what a dive's thread is told after its first message. [Dives](#dives) and [Rounds](#rounds) have both.

The app asks again each time it starts. When the service opens (`Reviews.open`), one pass in the background takes each thread that has a T3 id and no link, leaving out settled reviews and threads stored as `closed`, and asks T3 about them one at a time. A link T3 gives is stored and the window is told, and a show that still gives none changes nothing. So a show that failed or timed out, an app that quit before it stored the answer, and a thread that came from v0.1 without a link each get theirs at a later start. Nothing asks in between, and the open doesn't wait for the pass.

T3 knows a project by a folder, and nothing the app can read says which of a repo's folders that is; a bare repo has no folder of its own to be one. So a start is tried from each likely folder in turn: the one that worked last time, the repo's own folder, the checkouts that have the base and the tip out, then the checkouts beside a bare repo. T3 refuses a folder it doesn't know at once and starts nothing, and the next is tried. When none is known the start fails, and its line says to add one of the repo's folders as a project in T3 Code.

**Update all.** The review sidebar's Update all button starts one item thread on each item whose words are behind the code and that has no open thread (`rewritable` in `machines.ts`), all in one action (`update_all`). Each thread's message is the item page's rewrite message (`REWRITE_MESSAGE`) followed by `SETTLES_MESSAGE`, which asks for no code change, a commit of the item even when its words still hold, and a settle of the T3 thread once the commit lands. Rewriting words changes no code, so the threads run on the tip when a checkout has it out, and each in its own worktree otherwise. The row stores `settles`, and `review context` prints `settles itself` on the thread's line (`AgentThread.settles`). Rob doesn't read these threads, so the first commit from one that names its item stores `closed` on it, whether or not the words changed. The agent then settles its own T3 thread, as the skill says, since the app can't. A thread whose agent never commits stays open, and its item reads in a thread until Rob closes it. The action refuses with `invalid_action` when no item is due, and the window shows the button only when some item is.

**The first message** (`formatThreadMessage` in `machines.ts`):

```
[review] review r_8f2k3a · thread 4 · item search-back-position
Back still jumps to the top when a filter is on. Keep the place there too.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

The scope after the last `·` is `item <id>`, `generate`, `cover`, `tighten` or `review`. A third line names `REVIEW_HOME` when the app runs on a home other than the default.

A thread about the review as a whole has a **purpose** (`ThreadPurpose`). The purpose is the thread's scope in that first line, and it opens the thread's title (`threadTitle`).

| Purpose | Scope | Title | Started from | The agent |
|---|---|---|---|---|
| `generate` | `generate` | `Write the review: <title>` | the New review dialog, `review new --thread`, or the overview of a review with no items | writes the chapters and the items |
| `cover` | `cover` | `Cover new changes: <title>` | the overview's uncovered files | writes items for the files no item lists |
| `tighten` | `tighten` | `Tighten the review: <title>` | the overview's offer to tighten | rewrites each item that draws an `over_limit` or `style` warning, then writes the reading order when the review has none, and otherwise keeps it and places the items it leaves out |
| `general` | `review` | `Review: <title>` | the overview's composer | does what Rob's message asks |
| `rounds` | none, since its first message is a round's, which ends `· round <n>` | `Make the requested changes: <title>` | a send that finds the review with no author, or with one T3 no longer has | makes the changes the review's rounds ask for, as the review's author |

T3 is given the title with its colon out, because `safeTitle` in the bridge keeps only what a command line carries.

**The settled message** (`formatSettledMessage` in `machines.ts`) is the one message a thread gets after its first:

```
[review] review r_8f2k3a · thread 4 · settled
The user settled this review. Nothing more is needed in this thread.

Handle with the use-review skill: settle this T3 thread, then stop.
```

The skill has the agent settle its own T3 thread with T3's thread-organize tool, run no `review` command and reply in one line. The app can't settle a T3 thread itself, because the `t3` CLI has no command for it.

**Rounds.** Rob's requests in comment chains go to the review's **author** in rounds. The author is `review.author_n`, the thread a round goes to. A thread that writes the review (`generate`) becomes the author when T3 starts it, and so does one an agent attaches with `review new --thread`. An author Rob closed in the app is still the author. The open round has no row. It is every request whose `round_n` is null. `send_round` refuses a settled review, an open round with no request, git it can't read, and a tip no checkout has out, in the words the tip-branch mode is refused in: "No checkout has `<tip>` out, so a thread can't work on it directly. Check it out, then send the round again." Otherwise one transaction writes the next `round` row and stamps every request in the open round with its number, and the action answers. The send goes on in the background, behind any round of the review still on its way, so rounds reach T3 in order.

The round's message (`formatRoundMessage` in `machines.ts`) counts the chains it took requests from, since the author answers each chain with one reply. The requests themselves are in `review context`:

```
[review] review r_8f2k3a · round 2
The user asks for changes in 3 comment chains.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

A send that reaches the author stores `sent_at` and the author on the round. One T3 refuses stores its words in `send_error`. When the review has no author, or `send` answers gone, the send starts one thread with the round's message as its first message and no worktree. Once T3 gives its id, the thread is stored as a `rounds` thread, started, on the tip. Its stored message is empty, not null, since null marks a thread an agent attached, and `review context` tells the author which checkout has the tip out. It becomes the author and the round's thread, and the app asks for its link. A start that fails stores its error on the round. A send that throws reads as not sent, with a note to look in T3 before retrying, and so does a round still waiting when the app closed, on the next open.

A round's status is derived (`roundStatus` in `machines.ts`) from its delivery, how many of its requests no reply follows in their chain (`unanswered`), and the poller's last reading of the author's thread:

| Status | When |
|---|---|
| `sending` | the round waits for its send, or for an author's start |
| `unsent` | T3 refused it, or the app closed while sending it. It carries the error |
| `working` | it was sent and owes replies, and the author's run is at work, has no reading yet, can't be read, or waits on Rob in T3 |
| `stopped` | the author's run ended with requests unanswered: two idle readings in a row on one run, with a word other than `failed`. A settled review's round that owes replies reads stopped too, since nothing reads its author |
| `failed` | the same, with T3's word `failed` |
| `lost` | T3 no longer has the author's thread |
| `answered` | every request in it has a reply, or sits in a chain Rob approved |

Retry (`retry_round`) takes a round that is `unsent`, `stopped`, `failed` or `lost`, puts it back to waiting, and sends it again. It goes to the author, or to a new author when T3 lost it. A request Rob makes after a send joins the next round, which he can send while the first is underway. T3 queues it behind the run in progress. Take out (`withdraw_chain`) makes a chain's requests in the open round plain comments, and the chain stays.

A request owes a reply while no reply follows it in its chain and the chain isn't approved. While a sent round in a review that is not settled owes one, the poller asks T3 for its author's status on the dives' interval, once for each such author. A reading is of the author's thread, so every round sent to one author reads the same run. A round at rest (`stopped`, `failed` or `lost`) takes no more readings until it is sent again, and an answered round, or a settled review's, takes none. Rounds and dives share the poller's code (`T3Watch` in `watch.ts`), and each keeps its own memory.

A chain whose latest request is in a round being sent or at work reads `working`. One whose round is `unsent`, `stopped`, `failed` or `lost` is `open` again, and `ChainView.round` says which, so the window can show the reason with Retry.

**Stored and derived.** A thread's row stores one of four states: `starting`, `start_failed`, `started` or `closed`. A start, Rob, the removal of the thread's item and a commit from a thread Update all started change it. The app never writes a thread's state because of what git says.

A thread's **phase** is derived (`threadPhase(state, error, work)` in `machines.ts`, a pure function): the stored state, read against what git says of the thread's branch now. A row stored as `started` whose branch reads `merged` has the phase `merged`. Every other row reads as stored, and so does a `started` row when git can't say.

| Phase | Is | The thread's line reads | Rob can |
|---|---|---|---|
| `starting` | stored | is starting in T3 | Close |
| `start_failed` | stored | couldn't start: `<error>` | Retry, Close |
| `started` | stored, with a branch that isn't merged | the branch it owns and what git knows of it, or the tip it works on | Open in T3, Close |
| `merged` | stored as `started`, with a branch the tip now holds | the same, ending "merged", behind "N closed threads" | Open in T3 |
| `closed` | stored | the same, behind "N closed threads" | Open in T3, Reopen |

A thread is **open** in the phases `starting`, `start_failed` and `started` (`isOpen` in `machines.ts`), and nowhere is openness decided another way. Open in T3 shows whenever the row has a link. What the agent says and does after the start shows in T3 only.

The service derives every thread's branch reading and phase in one place (`#threads` in `reviews.ts`). Each reader takes them from there: the review, an item, the list's counts, an item's status, the tally and the next unreviewed item. So `review list` and Home agree with the open review, and none of them needs the review to have been opened first. The list uses the phases alone. For it git is asked about a thread's branch only when the thread is stored as started, the one state whose phase git can change.

`review context` reads no thread's phase. It gives each item's freshness, which takes the threads' stored rows and the fingerprints of the item's files on their branches. It never asks git whether a thread's branch is ahead or merged.

**The tracker** (`tick`, every 3 s) reads git, never T3, and writes nothing. For each review that has a thread stored as started, or that the window read in the last two minutes, it looks at most every 5 s for a base, a tip or a thread's branch that moved, and tells the window. So a commit shows without a refresh, and a thread reads merged, or open again, as its branch moves. Its first look at a review has nothing to compare with, so it tells the window once. `check` (on window focus, and every 15 s for the open review) reads git at once. It writes nothing, so it waits behind none of Rob's other actions, and none of them waits behind it.

**Rules.**
- An item with an open thread is "in a thread".
- A worktree thread whose branch merges into the tip reads `merged` and is no longer open. It is open again by itself as soon as its branch is ahead of the tip. Nothing is stored either way. A branch that moves without commits of its own, as when the agent brings it up to the tip, reads as merged too.
- A thread reads `merged` only while the tip's history holds its branch's commits. So a branch whose work reaches the tip by a squash merge or a cherry-pick never reads `merged`, and a thread that read `merged` reads `started` again, with a large count of commits ahead, once the tip is rebased. Rob closes such a thread, or approves its item, which closes it.
- Rob's Close stores `closed`. Rob's Reopen stores `started` when T3 gave the thread an id. With no id it stores `starting` while the thread's start is still in flight, and `start_failed` otherwise. It reads no git. Reopen shows only on a thread stored as `closed`. A reopened thread whose branch is merged reads `merged`.
- A commit from a thread Update all started (`settles`) that names the thread's item stores `closed` on it. No other commit closes a thread.
- Approving an item, and removing an item, store `closed` on every thread of the item that isn't already stored as closed, including one that reads `merged`. Such a thread never comes back by itself.
- An agent may still be at work in a thread that is stored as `closed`. `review context` tells it so (`AgentThread.closed`). An item it then commits from a worktree thread's branch reads `behind`, because only a thread stored as started makes an item `pending`. The skill tells it that this is expected, to finish what it was asked without committing again, and to say in its reply that the thread was closed.
- A thread whose item was removed stays closed. Its line shows nowhere once the item is gone, so only a page that is out of date can ask to reopen it, and the app refuses with `invalid_action`. Its agent can still read `review context`, which answers with the thread's record, no item and no `next`.
- Rob's actions on one review run one at a time, in the order they arrive (a queue per review in `act`). An approval waits on git before it writes, and a reopen sent just after it must not be written first and then closed by it. `check` is the one action outside the queue. It only reads git, so it runs at once, and a Close, a Reopen, a rename or a draft never waits behind a slow one.
- A worktree thread's branch is measured from the commit T3 cut it from (`thread.start_sha`). When a start succeeds the app stores the thread as started with the id T3 gave, and only then reads that commit, from the oldest entry of the branch's reflog, because by then the tip may have moved and the agent may have committed. Where git keeps no reflog for the branch, as a bare repo may not, it takes the commit the branch is at. Until git answers, the branch is measured from the tip's commit from when Rob asked for the thread. That commit stands if git doesn't have the branch yet, or if the app closes before git answers. It stands too when Rob settled or deleted the review while T3 was answering. The app looks at the review again before it reads the commit, and asks git nothing about a review that is settled or gone.
- A thread whose branch was merged and then deleted reads "branch gone" and stays open, since git can no longer say the branch was merged. Rob closes it.
- The app says two more things to a review's thread. The author is sent each round, and any thread is told when its review is settled. The rest Rob says in T3.
- A dive's thread is no thread of the review. It has no row in `thread`, no phase here and no line under Threads, and it never puts its item in a thread.
- Settling a review stores `closed` on every thread of it that isn't already stored as closed, including one that reads `merged`, and Bring back reopens none of them. [A settled review](#a-settled-review) has the rest.
- Closing a thread never touches T3 or git. Its branch and worktree stay.
- Any number of threads can be open on one item.
- A start still in flight when the app closes reads as failed on the next open, with a note to look in T3 before retrying, since T3 may have started it. A thread that Rob, an approval, a removal or a settle closed while its start was in flight is stored as `closed` with no T3 id and no error. No answer leaves a thread that way. A start that succeeds stores the id. One that fails, whether T3 said so or the call broke, stores its reason and leaves the thread closed. Reopened while its start is still in flight, such a thread is stored as `starting` again. Its line has no Retry, no second start is asked of T3, and it reads started or failed once T3 answers, as any start does. The service keeps the starts in flight in one set, which `#launch` in `reviews.ts` fills and empties. A thread in it is stored as `starting` or `closed`, and `retry_start` refuses both. The next open gives a thread with neither the same note and leaves it closed. Reopen then shows it as a failed start with the note on its line, beside Retry. A start that T3 answered with a thread is no longer in flight. The id T3 gave is stored before the app asks git or T3 anything more, so the thread is still stored as started on the next open and has no Retry.
- A thread that has a T3 id and no link has no Open in T3. The app asks T3 for the link again each time it starts, unless the thread is stored as `closed` or its review is settled.
- A `tighten` thread writes no code. It starts from the overview as a `cover` thread does, in the mode the composer has. Rob's approvals survive it, because an approval is tied to an item's files and not to its words. It reads no code either. So a commit from a `tighten` thread keeps the fingerprint an item's words were written against when it leaves the item's files as they are, and an item that was behind the code still reads behind. Such words still describe what the writer before the `tighten` thread read. So where freshness asks which thread wrote an item's words, a `tighten` thread that kept the fingerprint is passed over for the writer before it, and words that were `pending` on that writer's branch stay `pending`. A `tighten` thread that changed the item's files stamped the words afresh, and no earlier writer counts. A commit from any other thread stamps the words with the code as it is then.
- The New review dialog's thread writes no code, so it runs in the project folder when that has the tip out, and in a worktree of the tip otherwise. A thread an agent attaches with `review new --thread` is recorded as working on the tip, and the app asks T3 for its link as it does for a thread it started. Each becomes the review's author once it has a T3 id.

**An item's status** (`itemStatus` in `machines.ts`) comes from its open threads, Rob's verdict and its freshness. Its types take only the phases of open threads, so a merged or closed thread can't put an item in a thread. In order of precedence:

| Status | Label | When |
|---|---|---|
| `failed` | Thread couldn't start | an open thread of the item failed to start |
| `thread` | In a thread | the item has an open thread |
| `stale` | Changed since you approved | the code's fingerprint moved after Rob approved |
| `approved` | Approved | Rob approved it and the code hasn't moved |
| `behind` | Words behind the code | the code moved after the words were written, and nobody rewrote them |
| `none` | Not reviewed | none of the above |

A review's row in a list carries two counts of its threads by phase, `{ open, failed }`: how many are starting or started, and how many have a start that failed. A thread that reads merged is in neither. `generating` says a thread was started to write the review: it has no items, and such a thread is starting or started. Whether the agent is still at work the app can't tell, and its words don't claim it.

## Dives

A dive is a question Rob asks from a selection on an item page. A new T3 thread answers it, and the answer lands in the section he selected in. A dive is no thread of the review. It never puts its item in a thread, and it changes no item's status, words or approval.

**Starting one.**

- Rob selects prose or code inside one section of an item page. A button reading "Dive deeper" shows centred under the selection. `D` does the same. A selection across two sections belongs to the section it starts in. A dive needs a selection, so nothing else starts one.
- A selection inside a landed dive starts a dive nested in that one.
- A selection in the viewer's diff of a file starts a dive too, while an item is on the page. It must be the review's own diff, not a thread's branch, since the agent reads the tip. The dive lands under that item's Files, and records where it was selected (`DiveSpot`): the file, and the first and last selected lines as the tip numbers them, or as the merge base did when every selected line was removed. The start is refused when the review's diff no longer changes the file.
- Every dive, nested or not, starts its own T3 thread. The thread runs with no worktree. T3 runs it in the project's folder. `review context` tells the agent where the tip is checked out, or to read the tip's files through git when no checkout has it.
- The thread's title is `DEEP_DIVE_<chapter title> - <item id>`, with a number after it from the item's second dive on (`diveTitle` in `machines.ts`).
- The first message ends `· dive item <item>` and quotes the selection. `review context` gives the agent the item, the section, the selection with the file and lines of a diff it was made in, and every dive this one is nested in.
- The start (`POST /v1/ui/reviews/:id/dives`, a `DiveFrom`) writes the dive and answers with its number before T3 answers, so the window has a row to show at once. A selection is 1 to 2,000 characters (`DIVE_QUOTE_MAX`). The start is refused on a settled review, and when git can't read the tip. A start posted twice makes two dives.

**The first message** (`formatDiveMessage` in `machines.ts`):

```
[review] review r_8f2k3a · dive 3 · dive item order-save-banner
The user selected this under "Risk" and wants to dive deeper:

> A failure with no reason shows the fallback text.

Handle with the use-review skill: run `review context r_8f2k3a`.
```

For a nested dive the second line reads `The user selected this inside the dive "<topic>", under "<Section>", and wants to dive deeper:`. For a selection in a diff it reads ``The user selected this in the diff of `src/app.ts`, lines 2 to 4 as the tip has them, and wants to dive deeper:`` (`diveSpotText`). For Ask again it reads `The user asked this before as dive 3, "<topic>". The code has changed since. Answer it again for the code as it is now:`. The lines about `PATH` and `REVIEW_HOME` follow as they do in a review thread's first message.

**The conversation.**

- A chat window opens where the button was, with a text box that works at once.
- The agent asks with `review ask <review> <question> --option <text>...`. The window shows the options as buttons. The app holds the question, so it never reads a T3 message.
- Rob's choice or his typed words go to the thread through `t3 thread send`. Words he sends before the agent asks reach the agent as its next turn. Words he sends before T3 has answered the start wait for the thread, and reach it first.
- The agent asks again, or lands the dive with `review dive <review> --from <dive.json>`.
- After Rob's last answer the window shrinks to a row where the dive will land. An unfinished dive waits there, on any later visit, until Rob answers or discards it. The row reopens the chat.
- The sidebar marks an item that has a dive waiting on Rob.
- Any number of dives can be in progress at once.
- Discard sends the thread a message whose first line ends `· dropped`. The agent settles its thread and stops.
- While a dive is in progress the app asks T3 for its thread's status, and only its status, every 3 seconds. A dive that has read the same way for a minute while it waits on Rob is left alone until he acts on it or the agent calls. A run that failed, or that ended with no question and no dive, shows on the row with Open in T3, Retry and Discard.
- The questions and answers are not kept once the dive lands. The dive links to its thread.

**The messages after the first** (`formatDiveReply` and `formatDroppedMessage` in `machines.ts`). Each has a first line the skill reads.

| First line ends | Sent when | Then |
|---|---|---|
| `· dive <n> · answer <q>` | Rob answers question `<q>` of the dive, by a choice or in his own words | his words, and that the agent asks again or lands the dive |
| `· dive <n> · words` | Rob writes with no question in front of him | the same |
| `· dive <n> · retry` | Rob presses Retry on a run that failed, or that ended with no question and no dive | that the last turn left neither, and to ask or land |
| `· dive <n> · dropped` | Rob discards the dive, settles its review, or bins the dive it is nested in, or an agent removes its item | that nothing more is needed, and to settle this T3 thread and stop |

A dive's messages go one at a time, in the order Rob wrote them, and nothing is sent past one that failed. The app never sends a message twice by itself. A send that fails leaves the dive reading as not sent, and Retry sends it again. A `· dropped` send that fails is written to the server log and dropped, as a settled message is.

**Stored and derived.** A dive's rows store one of four shapes (`DiveFacts`). `unstarted` has no T3 thread yet, and holds the error of a start that failed. `talking` has a thread and the log of its turns. `landed` has what the agent wrote. `dropped` has nothing more. A turn is a question the agent asked, words Rob sent, or a retry. The last two store whether T3 took them. No row stores a run id, or anything else T3 said about a run.

A dive's **phase** is derived by `divePhase(facts, t3)` in `machines.ts`, a pure function. It is what the rows store, read against the poller's last reading of T3. That reading is kept in memory and never stored. Nothing has been read just after the app starts or the dive is written to, and the phase then says so.

| Phase | When | The row reads | Rob can |
|---|---|---|---|
| `starting` | the start is on its way to T3 | Starting a thread in T3 | Open chat, Discard |
| `start_failed` | T3 refused the start | The thread couldn't start: `<error>` | Retry, Discard |
| `working` | the agent owes the next move | one line for each step, below | Open chat, Open in T3, Discard |
| `asked` | the dive's last question has no answer yet | Waiting on you: `<question>` | Answer, Open in T3, Discard |
| `blocked` | T3 says the agent waits on a request of its own, such as a permission | The agent is waiting for you in T3 | Open chat, Open in T3, Discard |
| `unsent` | T3 refused one of Rob's messages | Your words didn't reach T3: `<error>` | Open chat, Retry, Open in T3, Discard |
| `run_failed` | the run ended, and T3 says it failed | The agent's run failed in T3 | Open chat, Retry, Open in T3, Discard |
| `stopped` | the run ended with no question and no dive | The agent's run ended with no question and no dive | Open chat, Retry, Open in T3, Discard |
| `lost` | T3 no longer has the thread | T3 no longer has this thread. Retry starts a new one. | Retry, Discard |
| `landed` | the agent landed it | the fold | Ask again when stale, Open in T3, the bin |
| `dropped` | Rob, a settle or a removal dropped it | nothing | nothing |

`working` has a step (`DiveStep`), and each step has its own line.

| Step | When | The row reads |
|---|---|---|
| `sending` | one of Rob's messages is on its way to T3 | Sending your words to T3 |
| `unread` | nothing has been read since the dive was last written to | Asking T3 where this is |
| `unreachable` | T3 gave no status | T3 isn't answering, so the app can't see where this is. It asks again every 3 seconds. |
| `preparing` | T3 says the run is preparing | T3 is preparing the run |
| `running` | T3 says a run is active | The agent is working |
| `between` | one idle reading, which a second must confirm | The agent finished a turn. Checking what it left. |

Every line says only what a stored fact or a reading of T3 supports. `diveActions(phase)` is the one place that decides what a phase offers Rob, and the row, the chat and the server all ask it. Open in T3 shows whenever the dive has a link.

Retry does what the phase needs (`retry_dive`). After a start that failed it starts the thread again. For a lost thread it starts a new one for the same selection, and Rob's words go to it again in the order he wrote them. For a message T3 refused it sends again from that message. After a run that failed or stopped it sends the `· retry` message.

**The poller** (`pollDives`, every 3 s) reads T3, never git, and is no part of the tracker, so a slow git read never delays it.

- It asks for the status of each dive that is in progress, has a thread, is in a review that isn't settled, and is not at rest. At most four calls run at once, and each gets 5 s.
- One more reading is taken at once after a start answers and after each send T3 took. It never counts toward the two below.
- A reading counts only when nothing was written to the dive while T3 answered, and the dive still has the thread that was asked about. Any other reading is thrown away.
- A run counts as ended after two readings in a row, 3 s apart, that are idle on the same newest run (`SETTLED_POLLS`). T3's own status word then tells `run_failed` from `stopped`.
- A dive is at rest once 20 readings in a row gave it the same phase that waits on Rob (`REST_POLLS`, `waitsOnUser`). It is polled again as soon as Rob's action, `review ask` or `review dive` writes to it. A dive at rest shows what was last read. A `blocked` dive never rests, because Rob answers T3's request in T3, which writes nothing to the dive. An `asked` dive still rests, so a question Rob leaves for a long time costs no status call every 3 s. If Rob answers it in T3, the row shows the question until the agent asks again or lands.
- A status call T3 answers with "no longer available" reads `lost`. Any other failure reads `working` at the step `unreachable`, which says nothing about a run.
- A status answer that carries the thread's link gives the dive its link. As the app starts, each dive that has a thread and no link is asked for once, unless it was dropped.
- The same tick drops each dive in progress that is nested in a dive binned more than 10 s ago (`UNDO_MS`), and tells its thread.

An app that closed mid-dive leaves facts the next start reads plainly. A start it never heard back from reads as failed, and a send it never heard back from reads as not sent, each with a note to look in T3 first, since T3 may have it. A dive dropped while its start was on its way is told once T3 answers the start, and that holds when its review was deleted meanwhile. If the app closes first, the server log says its thread may have started in T3 and was told nothing.

**A landed dive.**

```json
{
  "topic": "No-reason failures",
  "answer": "The banner falls back to \"Couldn't save the order\", because reasonOf returns null for an error with no body.",
  "detail": "Optional. Paragraphs, lists, inline code and code blocks.",
  "snippets": [{ "file": "src/orders/saveFailure.ts", "caption": "The fallback branch", "code": "if (reason === null) return FALLBACK;" }]
}
```

- It shows at the foot of its section as a fold, "Deeper dive: `<topic>`", shut by default. Open, it shows the selection as a quote, then the answer, the detail and the snippets.
- `over_limit` warns for a `topic` over 6 words, an `answer` over 2 sentences, a `detail` over 150 words, or more than 2 `snippets` (`DIVE_LIMITS` and `diveIssues` in `voice.ts`). The `style` checks apply, to everything but code. A warning never blocks a landing. The dive's own thread can land it again to clear one, which replaces the dive, and the same words landed twice are written once.
- A dive that can't be read is refused with `invalid_dive` errors, each with a JSON pointer into `dive.json` (`parseDive` in `workingCopy.ts`). So is one far past the limits, with a `topic` over 120 characters, an `answer` over 1,000, a `detail` or a snippet's `code` over 8,000, or more than 8 `snippets`.
- A snippet is code the tip had when the dive landed. `review dive` refuses one whose lines are not in its file at the tip. Its file opens the full diff when the review's diff changes that file.
- `snippetInFile` in `machines.ts` makes the check. The snippet's lines must be whole lines of the file, next to each other. Line endings, trailing whitespace and the indentation every line of the snippet shares are not compared. A file the tip doesn't have, or one that can't be read as text, is refused too.
- The agent writes each dive to a file of its own, `dive-<review id>-<n>.json` in the system's temp folder, so two dives in progress never share one. `review context` prints that name in `next`. Errors and warnings label the file `dive.json`.
- The agent settles its own T3 thread once `review dive` succeeds. A message Rob sent that T3 queued behind the landing arrives after it and un-settles the thread. The skill then has the agent land again only if the words change the answer, and settle the thread again.
- A dive lives apart from the item's words, keyed by item, section and the dive it is nested in. A rewrite of the item never touches it.
- A dive records the fingerprint of the item's files, the file of the diff it was selected in, and its snippets' files when it landed. When that differs from the tip's, the dive reads "Written before the code changed" and offers Ask again, which starts a new dive with the same selection, the same place in the diff, and the same topic.
- Ask again makes a dive beside the old one, and the old one stays with everything nested in it until Rob bins it. While that new dive is in progress, a second Ask again starts nothing.
- A bin button in the dive's header removes it and every dive nested in it, with Undo for a few seconds (`remove_dive` and `restore_dive`). A dive in progress nested in it is dropped once Undo has passed.
- A section left with nothing but dives still shows.
- A fold's preview counts its dives.
- Dives show on item pages only, a dive from a diff included. An agent that rewrites an item does not see them, and `review pull` writes none.
- Settling a review discards its dives in progress.
- Removing an item drops its dives in progress. Each landed dive of the item, binned or not, is stamped as gone with its item, and nothing clears the stamp. Such a dive never shows again, so a later item of the same id starts with none. Undo changes nothing on it, and its own thread can't land it again.
- A dive's thread writes no item. `review commit` and `review remove` from it answer `invalid_action`, and `review validate` still answers.

## A settled review

Rob settles a review when its work is done, and the window asks him first. One word names it everywhere: `settle` the action, `settled_at` the column, Settled the group.

**Settling** (`{ kind: "settle", settled: true }`) does four things, in this order:

1. It stamps `review.settled_at`.
2. It stores `closed` on every thread not already stored as closed, including one that reads `merged`.
3. It drops every dive still in progress. A landed dive stays as it landed.
4. It sends the settled message, once, to each thread step 2 closed that has a T3 id. It sends the dropped message, once, to the thread of each dive step 3 dropped, which says the dive was dropped and not that the review is settled.

A dive dropped while its start was in flight has no thread to tell yet, and is told once T3 answers the start.

The sends run after the action has answered, one at a time, oldest thread first. A send that fails is written to the server log and dropped. Nothing retries it, and it never fails the settle. A thread Rob had already closed gets no message. Neither does a thread that is still starting when Rob settles. It is closed, and T3 has given it no id yet. When T3 answers the start, the thread keeps the id, stays closed and is told nothing. The app still asks T3 for its link, and asks git nothing about its branch. Settling a review that is already settled changes nothing and sends nothing. Settling never touches git.

T3 can take up to 15 s over each send, so the app looks at the review and the thread again before each one. Once Rob has brought the review back the sends stop, and the threads not yet reached are told nothing. A thread no longer stored as `closed` is skipped. A review deleted since the settle has no rows left to look at, and its threads are still told. The app doesn't wait for the sends when it quits. It sends nothing after that, and writes one line to the server log for each thread it had not yet started telling, naming the thread and the review.

**Bring back** (`settled: false`) clears `settled_at`. It reopens no thread, brings back no dropped dive and sends nothing, and git is read for the review again at once. It stops the sends of a settle that is still telling threads. It writes one line to the server log for each thread that settle had not yet started telling, naming the thread and the review, and a quit after that logs none of them again. Those threads stay stored as `closed`, so settling the review again tells them nothing, and the line is the one record that they never heard.

**A settled review is frozen.**

- The app never asks git about it. The review, an item, the list and the tracker all read a `GitState` of `unavailable` with the reason `settled`. So no thread reads `merged`, or open again, because a branch moved, no approval goes stale, and freshness is `unknown`.
- A file's diff answers `invalid_action`.
- The pass that asks T3 for missing links leaves it out.
- These actions answer `invalid_action`, with a message that says to bring it back first: `approve`, `unapprove`, `start_thread`, `retry_start`, `close_thread`, `reopen_thread`, `set_draft` and `set_refs`, the five dive actions `answer_dive`, `retry_dive`, `drop_dive`, `remove_dive` and `restore_dive`, and the two chain actions `request_chain` and `approve_chain` (`ALLOWED_WHEN_SETTLED` in `machines.ts`). The start of a dive or a chain is refused the same way. Its chains can still be read. `settle`, `rename` and `check` stay, and `check` reads no git.
- Its landed dives still show, each with Open in T3 when it has a link. No dive reads stale, since git isn't read, and the page offers none of the dive actions: no button on a selection, nothing on `D`, no Ask again and no bin. The poller asks T3 nothing about it.
- An agent can't change it. `review validate`, `review commit` and `review remove` answer `invalid_action`, with a message that says the review is settled and that Rob brings it back before anything more is committed to it. They write nothing and read no git. A commit that was waiting on git when Rob settled is refused the same way.
- `review ask` and `review dive` answer `invalid_action` too, whatever state the dive is in. The message says the review's dives take nothing more, and to settle this T3 thread and stop. A landing that was waiting on git when Rob settled is refused the same way.
- `review context` reads no git for it. It answers with the same `GitState`, so every item's freshness is `unknown`, no file reads as uncovered, and `next` is empty. Its text says the review is settled, and that there is nothing to do but settle this T3 thread and stop. To a caller the review has no thread for, it says to tell Rob instead and not to settle that thread, since it is not the review's to settle. A thread whose item was removed is one the review has, so it gets the first answer. So does a dive's thread.
- `review pull` still answers, because it only reads what the app stores. `review list` marks the review `(settled)`.
- The skill has an agent that meets either answer stop committing, settle its own T3 thread as it does for the settled message, and reply in one line.

**The app suggests settling.** A review's listing carries `merged` (`mergedIntoBase` in `machines.ts`). It is true when the review isn't settled, git answers, the tip is an ancestor of the base (the merge base is the tip's commit), and the review has at least one item and every item is approved. Its card then reads "Merged into `<base>`" beside a Settle button. The app never settles a review by itself. A squash merge leaves the tip off the base's history, so the card can't see one.

**Delete** (`DELETE /v1/ui/reviews/:id`) is for a settled review only, and one that isn't settled answers `invalid_action`. In one transaction it removes the review's rows from `review`, `chapter`, `item`, `item_revision`, `verdict`, `draft`, `thread`, `dive`, `dive_turn`, `chain` and `chain_entry`. Then it removes each image the review's words named that no remaining `item_revision.content_json` names, as a `blob` row and as a file. Every revision counts, an older one included. A file that can't be removed is written to the server log, and the delete still answers. It never touches git or T3, and it leaves the `project` row. A delete waits its turn behind Rob's actions on the review, and the window hears of it through the `reviews` event. A second delete answers `not_found`, and so does a commit to the review that was waiting on git through the settle and the delete.

A commit to another review may name an image the delete removes, when it found the image stored and was then waiting on git as the delete ran. The commit looks for its images again after that wait. A missing one is the `missing_image` issue, and nothing is written, so the agent's next `review commit` uploads the image again. `review import` waits on git the same way between finding its images and writing the review, so it looks again too. It answers the same issue and makes no review.

**No settled review has an open thread.** Every thread of one is stored as `closed`. Settling closes each of them, and nothing opens a thread on a settled review. A review put away in v0.1 comes over settled, and the migration makes the same true of it. It stores `closed` on each of that review's threads that isn't already stored as closed, with `closed_at` set to the review's `settled_at` when the thread has none. A migration can't reach T3, so it sends nothing, and those T3 threads were never asked to settle themselves.

**No settled review has a dive in progress.** Settling drops each one, and nothing starts a dive on a settled review. A review settled before dives existed has none.

## The agent-facing contract

### Working copy

`review pull` writes it and `review commit --from` reads it.

```
<dir>/
  .gitignore                    "*", written by pull, ignored on commit
  GUIDE.md                      generated format reference, ignored on commit
  review.json                   { "format": 1, "review": "r_8f2k3a", "title": "…", "base": "main", "tip": "ui/refresh",
                                  "chapters": [ { "n": 1, "title": "Search", "blurb": "…" } ],
                                  "items": [ "colours-by-job", "button-one-shape" ],
                                  "path": [ { "why": "Colour before shape", "items": [ "colours-by-job", "button-one-shape" ] } ] }
  items/<item-id>/item.json     required; the folder name is the item's id
  items/<item-id>/<image>       screenshots and diagrams the item.json names: png, webp, jpg, gif, svg
```

`item.json`, with every field but `chapter`, `title`, `summary` and `files` optional:

```jsonc
{
  "chapter": 1,
  "title": "Going back from a product returns to the same place in the results",
  "visible": true,                 // a user of the reviewed app would see it; false is under the hood. Default false.
  "ruling": "ruled",               // "ruled" | "attributed" | "not-ruled" (default)
  "partly": true,                  // with "ruled": only part was ruled on. Default false.
  "summary": "On main, Back reloaded the results from the top …",
  "history": null,
  "quotes": [ { "question": "Should Back restore the scroll position or only the page number?", "answer": "The position. I lose my place every time.", "date": "2026-03-02", "source": "docs/decisions.md" } ],
  "notRuled": [ "How long a remembered place is kept …" ],
  "pros": [ "A shopper comparing products no longer starts again …" ],
  "cons": [ "The results stay in memory while a product is open …" ],
  "open": [ "Should changing a filter forget the place?" ],
  "excerpts": [ { "file": "src/search/results.ts", "caption": "The place is saved on leaving", "before": "navigate(product.url);", "after": "remember(scrollY); navigate(product.url);" } ],
  "tests": [ { "file": "test/results.test.ts", "name": "restores the place after going back", "kind": "unit", "proves": "Back lands on the row that was left.", "mutation": null } ],
  "arch": { "caption": "…", "before": { "kind": "svg", "light": "arch-before.light.svg", "dark": "arch-before.dark.svg" }, "after": { "kind": "text", "src": "a -> b" } },
  "shots": [ { "label": "The results after going back from the fourth product", "before": "results-before.webp", "after": "results-after.webp", "same": false, "note": null } ],
  "noShots": null,
  "files": [ "src/search/results.ts", "src/search/place.ts" ]
}
```

`review.json`'s `items` is the review's own order: every item, chapter by chapter. Its optional `path` is the **reading order**: the order to read the items in, as groups (`PathGroup`) that each say why their items belong together.

```json
"path": [
  { "why": "Data model comes first", "items": ["orders-schema", "orders-migration"] },
  { "why": "Same failed-save path", "items": ["order-save-banner", "order-save-retry"] }
]
```

Rules (each failure is an `Issue` keyed by file):
- Item ids are kebab-case (`^[a-z][a-z0-9-]{0,63}$`). An image name is a bare file name with one of the extensions above.
- Every image an item names exists in its folder (`missing_image`), and every image file is named by its item (`unused_image`, a warning). Any other file is `unexpected_file`.
- An item's `chapter` is one of `review.json`'s chapters (`unknown_chapter`). The check needs a `review.json` that was read. One that is missing, is not JSON or fails its shape draws its own issue, and no item draws `unknown_chapter` beside it.
- `review.json` names this review (`review_mismatch`). Its `title`, `base` and `tip` are informational: a commit never changes them.
- `files` paths are repo-relative with forward slashes. A path the diff doesn't change is a `file_not_in_diff` warning, and an item with none is a `no_files` warning.
- An item's words are held to a length and a voice, and a chapter's to the voice alone (`src/core/voice.ts`). Both codes are always warnings, so neither blocks a commit.
  - `over_limit`: a title over 90 characters, a summary over 3 sentences, more than 3 `open` questions, or more than 3 `excerpts`. The numbers are `LIMITS`. A title is counted as it shows, without the backticks around its code. A sentence ends at `.`, `!` or `?` when the text ends there, or when whitespace and then a capital letter, a digit, a quote or a backtick follow. So "e.g. the form" and `saveFailure.ts` end none.
  - `style`: an em dash, an en dash with whitespace on either side of it, a curly quote, a word of `BANNED_WORDS` with a plain ending (`s`, `es`, `d`, `ed`, `ing`, or `ies` for a final `y`), or a bold label that opens a line, such as `**Why:**`. A field draws at most one `style` warning for each of the five rules.
  - `style` reads the prose an agent wrote: `title`, `summary`, `history`, each quote's `question`, `notRuled`, `pros`, `cons`, `open`, each excerpt's `caption`, each test's `proves` and `mutation`, the diagram's `caption`, each screenshot's `label` and `note`, and `noShots`. It skips a quote's `answer`, which holds Rob's exact words, and it skips code: an excerpt's `before` and `after`, a diagram's source, file paths and test names.
  - `style` also reads each chapter's `title` and `blurb` in `review.json` (`chapterVoiceIssues`). No `over_limit` rule applies to a chapter.
  - Text between a pair of backticks is code or an exact string (`proseSpans`). No rule reads it, so a full stop inside it ends no sentence. Both backticks of a pair sit on one line. A backtick with no partner on its line is plain text, so a stray one in each of two paragraphs makes no code of the words between them.
  - Each issue names the item's `item.json` and the field as a JSON pointer, such as `/summary` or `/cons/1`. A chapter's issue names `review.json` and a pointer such as `/chapters/0/blurb`.
  - The skill's `references/voice.md` holds the rules an agent writes to. The banned words and the limits live in code, and `npm run lint:skill` fails when `voice.md` gives a different list or a different limit.
- A reading order is held to rules of its own. A group can hold items from any chapter, and chapters stay as they are.
  - `invalid_path` is always an error, with a JSON pointer into `review.json`, and the commit is refused. A `why` that is empty or over 5 words, split on whitespace, points at `/path/0/why`. The number is `WHY_WORDS`. A group with no items points at `/path/0/items`. An item named twice in one group or in two groups points at its second place, such as `/path/1/items/0`. So does an id the review will not have after the commit. The review will have its stored items and the ones the commit adds, the same set `items` takes.
  - An id in a group that could not name an item is `invalid_manifest`, as it is in `items`.
  - `unplaced_item` is always a warning, one for each item the review will have that no group names. It is given only when the review has a reading order after the commit, as `readingPath` reads it. So a commit that clears the order draws none, and neither does one on a review whose order names no item it still has.
  - A `why` is one plain line. `style` checks it as it checks an item's prose, and names `/path/0/why`.
  - A commit that leaves `path` out keeps the stored one. So does a commit whose `path` is what `review pull` writes now, whatever else it carries. `"path": []` clears it. `review.json` stays at format 1.
  - The store keeps the `path` whole, as the agent wrote it. `readingPath` in `machines.ts` derives what every reader gets (`ReadingPath`): the groups with the items the review still has, without a group that has emptied, and the unplaced items in the review's own order. So `review remove` changes no stored path, and an item written again is back in its group. An order none of whose groups still holds an item reads as none: `ReviewView.path` is null, the switch is disabled, `review context` says "none yet", and `review pull` writes no `path`.
  - The agent that writes a review writes the `path` last, when every chapter exists. A `cover` thread places each item it adds.
- A commit **upserts**: it writes the chapters, and each item in the working copy whose content differs from what the review has. Items not in the working copy are untouched. `review remove` deletes items.
- An item's content is hashed with its images' hashes, so a commit that changes nothing writes no revision.

### CLI

Every command takes `--json`. Text output is compiler-style. `--json` prints one `Result<T>`. Exit codes: 0 ok, 1 the server rejected it, 2 bad usage, 3 the app is unavailable.

```
review new      --title <t> --base <ref> --tip <ref> [--thread <id>] [--project <path>]
review list     [--project <path>]
review context  <review> [--item <id>] [--thread <id>]
review pull     <review> [--item <id>]... [--out <dir>]        # default .review/<review>
review validate <review> [--from <dir>] [--thread <id>]
review commit   <review> [--from <dir>] [--thread <id>] [--note <text>]
review remove   <review> <item>... [--thread <id>]
review ask      <review> <question> [--option <text>]... [--thread <id>]
review dive     <review> --from <dive.json> [--thread <id>]
review import   <guide.html> --project <path> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
```

- **Startup** is Brainstorm's: read `api.json`, check `/health`, else start the app detached behind `start.lock` and wait up to 20 s. `REVIEW_APP=headless` starts `node dist/server/headless.js` instead.
- **`--thread`** defaults to `$T3CODE_THREAD_ID`. A commit without a thread is accepted and credited to no thread.
- **`--project`** defaults to the current folder. The server resolves it to the repo's main checkout.
- **`new`** makes an empty review and, with a thread, records that thread as its `generate` thread. The New review dialog does the same from the window and starts the thread itself.
- **`context`** prints the review, its refs as they resolve now, the calling thread's record (scope, mode, branch, Rob's message, and whether it is stored as closed), the item in scope with its files as the diff has them, whether the review has a reading order with the items no group places, the uncovered files, and `next`, the exact commands to run. For a worktree thread it says to commit on the thread's branch and not to merge unless Rob asks; for a tip thread it names the checkout that has the tip. For a closed thread it says so, and that an item committed from a worktree thread's branch then reads behind the code. For a thread whose own item was removed it still answers, with no item. It says the item is no longer in the review, that there is nothing to rewrite and to say so in the reply, and it prints no `next`. An item named with `--item` that the review doesn't have is `not_found`. For a settled review it reads no git and prints none of that. It says the review is settled, and that there is nothing to do but settle this T3 thread and stop.
- **`pull`** with no `--item` writes every item; with some, only those. It refuses a non-empty directory that isn't a working copy of the same review, then replaces `items/` wholesale. It writes the review's reading order into `review.json` when the review has one, as the groups read now, so a copy pulled after an item was removed still commits. A commit of those groups unchanged leaves the stored order as it is.
- **`validate`** sends what `commit` would send and writes nothing. Both print each warning on a line of its own before the result, such as `items/added-flag/item.json#/summary: warning over_limit: the summary is 4 sentences, over the limit of 3; cut it, or split the item`. A warning leaves the exit code at 0, and `commit` writes the item all the same. A reading order that changes is said as `reading order updated`, or `reading order would change` from `validate`.
- **`commit`** hashes each image, asks the server which hashes it lacks, uploads those, then sends the text files and the hashes. The words are stamped with the fingerprint of the committing thread's branch (a worktree thread) or of the tip, so the agent commits its code with git before it commits the item. An item thread that commits its own item unchanged marks the words current again without writing a revision: the agent's way of saying they still hold.
- **`ask`** and **`dive`** are a dive's two commands, and each runs inside the dive's own T3 thread. The app knows the dive by the calling thread, so neither names one. Outside a thread each is a usage error, and from a thread that is no dive of the review each answers `not_found`. [Dives](#dives) has what they write.
  - `ask` puts one question to Rob, with up to 4 options he can pick from. A question is 1 to 300 characters and an option 1 to 80, and no two options are alike. An option may start with a dash. It prints `asked question 1 with 3 options`, then that Rob sees it in Review Assistant and to end the turn now, since his answer is the next message. The same question asked twice in a row is written once, and prints `question 1 is already waiting on Rob`.
  - `dive` lands the answer. `--from` names one file and has no default, and a missing one is a usage error. It prints each warning on a line of its own, such as `dive.json#/answer: warning over_limit: the answer is 3 sentences; a dive's answer is at most 2`, then `landed dive 1 "Why b is 42" under Summary of app-constants`, then to settle this T3 thread and stop. With a warning it says first how to clear it, which is to fix the dive's file and run the command again. That replaces the dive, and prints `replaced dive 1 "Why b is 42"`.
  - Both answer `invalid_action` once the dive was dropped, and `ask` does once it has landed. `dive` answers it too when the dive's item is no longer in the review. Each message says what to do next, which is to settle this T3 thread and stop, or to say so in the reply.
- **`context` from a dive's thread** prints the dive in place of a thread's record. That is the item, the section with its words as the item has them now, Rob's selection, every dive this one is nested in with what it landed, the earlier dive it asks again with that dive's answer, and a question that still waits on Rob. It says where to read the tip's code, which is the checkout that has the tip out, or git by the tip's commit when no checkout has it. When git can't say, it says that. Its `next` is the two commands above, with the dive's own file name. Above `next` it says what to do now, by the dive's state. While a question waits on Rob, that is to end the turn. Once Rob has sent words, it is to ask again only if they leave two readings, and otherwise to read the code and land. For a dive that asks an earlier one again, it is to ask nothing first. Otherwise it is to ask before reading code. For a dive that is over it prints one line and no `next`. For a dive whose item was removed it says so, and that there is nothing to write.
- **A dive's thread writes no item.** `commit` and `remove` from it exit 1 with `invalid_action`. `validate` still answers.
- **A settled review** takes nothing from an agent. `validate`, `commit`, `remove`, `ask` and `dive` exit 1 with `invalid_action` and write nothing. `context`, `pull` and `list` still answer. [A settled review](#a-settled-review) has the rest.
- **`import`** reads a guide published before the app existed (`src/core/importArtifact.ts`), uploads its images and makes a new review. It never touches an existing one. The images are read from beside the HTML file; one that is missing is a usage error unless `--allow-missing-images` drops it from its item. `--base` and `--tip` name the branches the guide's two commits were on (the commits themselves otherwise), and need not resolve. `--verdicts` is `{ "<item-id>": { "state": "approved" | "changes" | "none", "note": "…" } }`: an approval is kept, stamped with the item's fingerprint at the guide's tip commit, and a note becomes the item's draft in the composer. An item's files are its own list joined with the files the guide's file map gave it. An imported item draws the same `over_limit` and `style` warnings a committed one does, and `import` prints them after its own.

### HTTP

Agent routes, `Authorization: Bearer <agentToken>`:

| Route | Body or query | Answers |
|---|---|---|
| `POST /v1/agent/reviews` | `{ title, base, tip, thread, path }` | `NewReviewResult` |
| `GET /v1/agent/reviews` | `?path=` | `ReviewListing[]` in that folder's project |
| `GET /v1/agent/reviews/:id/context` | `?thread=&item=` | `AgentContext`, with no git read for a settled review |
| `GET /v1/agent/reviews/:id/pull` | `?item=a&item=b` | `PullResult` |
| `POST /v1/agent/reviews/:id/validate` | `CommitInput` | `CommitResult`, nothing written; `invalid_action` on a settled review |
| `POST /v1/agent/reviews/:id/commit` | `CommitInput` | `CommitResult`; `invalid_action` on a settled review |
| `POST /v1/agent/reviews/:id/remove` | `{ thread, items }` | `{ removed: ItemId[] }`; `invalid_action` on a settled review |
| `POST /v1/agent/reviews/:id/ask` | `{ thread, question, options }` | `AskResult`; `invalid_action` on a settled review, and for a dive that landed or was dropped |
| `POST /v1/agent/reviews/:id/dive` | `{ thread, text }`, the text of `dive.json` | `DiveResult`; `validation_failed` with `invalid_dive` issues; `invalid_action` on a settled review, and for a dive that was dropped or whose item is gone |
| `POST /v1/agent/blobs/missing` | `{ hashes }` | `{ missing: BlobHash[] }` |
| `POST /v1/agent/blobs/:hash` | raw bytes, `content-type` the image's | `{ hash }`; refused when the bytes don't hash to it |
| `GET /v1/agent/blobs/:hash` | | the bytes |
| `POST /v1/agent/import` | `ImportInput` | `ImportResult` |

Window routes, `Authorization: Bearer <uiToken>`:

| Route | Body or query | Answers |
|---|---|---|
| `GET /v1/ui/reviews` | | `ReviewListing[]`, settled included |
| `POST /v1/ui/reviews` | `NewReviewInput` | `{ review }` |
| `GET /v1/ui/reviews/:id` | | `ReviewView` |
| `DELETE /v1/ui/reviews/:id` | | `{ deleted }`, the review's id; `invalid_action` unless it is settled |
| `GET /v1/ui/reviews/:id/items/:item` | | `ItemView` |
| `POST /v1/ui/reviews/:id/items/:item/open-editor` | | `null` once VS Code starts on the checkout that has the tip out, with the item's files; `invalid_action` on a settled review or when no checkout has the tip out; `unavailable` when VS Code isn't found |
| `GET /v1/ui/reviews/:id/diff` | `?path=&thread=` | `FileDiff`; `invalid_action` on a settled review |
| `POST /v1/ui/reviews/:id/actions` | `UserAction` | `ReviewView` |
| `POST /v1/ui/reviews/:id/dives` | `DiveFrom` | `{ dive }`, the new dive's number; `invalid_action` on a settled review |
| `POST /v1/ui/reviews/:id/chains` | `ChainFrom` | `{ chain }`, the new chain's number; `invalid_action` on a settled review, and for a selection in a file the diff no longer changes |
| `GET /v1/ui/blobs/:hash` | | the bytes, cacheable forever |
| `GET /v1/ui/repo` | `?path=` | `RepoInfo` |
| `POST /v1/ui/pick-folder` | | `{ path }` |
| `GET`, `POST /v1/ui/prefs` | `UiPrefsPatch` | `UiPrefs` |
| `GET /v1/ui/about` | | `AppAbout` |
| `POST /v1/ui/skill/install` | | `SkillInstall` |
| `GET /v1/ui/update` | | `AppUpdateState`; the headless server's is `off` |
| `POST /v1/ui/update/check` | | `AppUpdateState`; `invalid_action` while a check, download or install runs, or with updates off |
| `POST /v1/ui/update/download` | | `AppUpdateState`; `invalid_action` when no update is on offer |
| `POST /v1/ui/update/install` | | `AppUpdateState`, `installing`, and the app quits into the installer; `invalid_action` with nothing downloaded |
| `GET /v1/ui/events` | | SSE: `event: review` with `{ review }`, `event: reviews` with `{}`, `event: update` with an `AppUpdateState` |

A `UserAction` is one of `approve`, `unapprove`, `start_thread`, `retry_start`, `close_thread`, `reopen_thread`, `check`, `set_draft`, `set_refs`, `rename` and `settle`, one of the five dive actions `answer_dive`, `retry_dive`, `drop_dive`, `remove_dive` and `restore_dive`, one of the three chain actions `request_chain`, `approve_chain` and `withdraw_chain`, or one of the two round actions `send_round` and `retry_round`. `settle` carries `settled`: true settles the review, and false brings it back. `start_thread` carries a scope: an item, or the review with one of the purposes `generate`, `cover`, `tighten` and `general`.

Each dive action names its dive by number. `answer_dive` carries Rob's words, the question they answer or null, and a key the window makes for the click. `retry_dive` carries a key too. A click posted twice with one key is written once. A `DiveFrom` says where a dive starts. It is `{ kind: "section", item, section, quote }` for a selection in a section, `{ kind: "dive", parent, quote }` for one inside a landed dive, and `{ kind: "again", dive }` for Ask again. The start is a route of its own because it answers with the dive's number, which an action's `ReviewView` has no place for.

Dives ride on the item's shapes. `ItemView` has `dives`, the item's `DiveView`s by number, without the dropped and the binned. It has `lastDive` too, the highest number a dive of the review has, so the window can tell a dive it started that ended or is hidden from one the page was read too early to show. A `DiveView` is `open` with its phase, its turns and when the wait Rob is in began, or `landed` with its topic, answer, detail, snippets and `stale`. `ItemListing` has `dive`, which the sidebar marks. It is `asking` when a dive of the item has a question for Rob, else `trouble` when one needs a look, else null. A review's row in a list carries none. `AgentContext` has `dive`, the calling thread's dive (`AgentDive`), or null.

Comment chains ride on the item's shapes too. A `ChainFrom` is `{ about, text }`: Rob's first words, and a `ChainAnchor` that says what the chain is about. That is `{ kind: "section", item, section, quote }` for a selection in a section, `{ kind: "diff", item, diff, quote }` for one in the review's diff, with the `DiveSpot` a dive from a diff has, `{ kind: "item", item }` for the whole item, or `{ kind: "review" }` for the whole review. The words are 1 to 4,000 characters and a selection 1 to 2,000, both trimmed, and a selection is checked no further, as a dive's is. A selection in the diff is refused when the diff no longer changes its file, as a dive's is, so its start reads git. The start writes the chain and Rob's words as a request in the open round, and starts nothing in T3. A start posted twice makes two chains. `request_chain` carries a chain's number and Rob's next words, which go in as another request in the open round and clear the chain's approval. `approve_chain` carries a chain's number and resolves the chain. A chain whose item was removed takes no more words and can still be approved. `withdraw_chain` carries a chain's number and takes the chain out of the open round, refused with `invalid_action` when it has no request there. `ItemView` has `chains`, the item's `ChainView`s by number, each with what it is about, its state (`ChainState`, from `chainState` in `machines.ts`), the round of its latest request with that round's `RoundStatus` (null while the request waits in the open round), and its entries oldest first. A chain about the whole review shows in the rounds alone.

Rounds ride on `ReviewView`. Its `rounds` has `open`, a row for each chain with a request in the open round, by chain number, and `underway`, each round that is not answered, oldest first, with its `RoundStatus` and its rows. A row (`RoundChain`) has the chain's number, its item's id and title (null for a chain about the whole review, and a null title once the item was removed), the start of the latest request in the round on one line, and the chain's state. `send_round` carries nothing, and `retry_round` a round's number. Both answer `invalid_action` on a settled review, and `retry_round` answers it for a round that is sending or working, and `not_found` for a round the review lacks.

The reading order rides on shapes that were there before it. `ReviewView` has `path`, the derived `ReadingPath` or null, and `needsTightening`, the count of items whose stored words draw a length or voice warning. That count is worked out on each read, and nothing stores it. `AgentContext` has `path` too. `CommitResult` has `path`, which is true when the commit changed the reading order. `UiPrefs` has `inOrder`. An `ImportInput` whose `review.json` carries a `path` stores it under the rules a commit holds it to.

`GET /health` needs no token and answers `{ pid, version }`. Images are fetched with the bearer header and shown as object URLs, since an `<img>` can't send one. An SVG is only ever shown through `<img>`, never inlined, so a diagram can't run script in the window.

## Storage (`node:sqlite`, `PRAGMA user_version` migrations)

```sql
project(id TEXT PRIMARY KEY, repo_git TEXT NOT NULL UNIQUE, repo_path TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL)
review(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project, title TEXT NOT NULL, base TEXT NOT NULL, tip TEXT NOT NULL,
       created_at TEXT NOT NULL, settled_at TEXT, path_json TEXT, author_n INTEGER)
chapter(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, title TEXT NOT NULL, blurb TEXT NOT NULL, PRIMARY KEY(review_id, n))
item(review_id TEXT NOT NULL REFERENCES review, id TEXT NOT NULL, position INTEGER NOT NULL, revision INTEGER NOT NULL,
     PRIMARY KEY(review_id, id))                                      -- revision is the latest item_revision.n
item_revision(review_id TEXT NOT NULL, item_id TEXT NOT NULL, n INTEGER NOT NULL, hash TEXT NOT NULL, content_json TEXT NOT NULL,
     described_rev TEXT, thread_n INTEGER, note TEXT, created_at TEXT NOT NULL, PRIMARY KEY(review_id, item_id, n))
verdict(review_id TEXT NOT NULL, item_id TEXT NOT NULL, rev TEXT, at TEXT NOT NULL, PRIMARY KEY(review_id, item_id))
draft(review_id TEXT NOT NULL, item_id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(review_id, item_id))
thread(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, item_id TEXT, purpose TEXT, thread_id TEXT, title TEXT NOT NULL,
     message TEXT, mode TEXT NOT NULL, branch TEXT, start_sha TEXT,
     state TEXT NOT NULL CHECK(state IN ('starting','started','start_failed','closed')), error TEXT,
     created_at TEXT NOT NULL, closed_at TEXT, active_at TEXT NOT NULL, link TEXT, settles INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(review_id, n))
blob(hash TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL)   -- the bytes live in blobs\<hash>
ui_pref(key TEXT PRIMARY KEY, value_json TEXT NOT NULL)
dive(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, item_id TEXT NOT NULL, section TEXT NOT NULL, parent_n INTEGER,
     quote TEXT NOT NULL, again_of INTEGER, thread_id TEXT, link TEXT, start_error TEXT,
     content_json TEXT, landed_files_json TEXT, landed_rev TEXT, landed_at TEXT, dropped_at TEXT, removed_at TEXT,
     item_gone_at TEXT, restarted_at TEXT, created_at TEXT NOT NULL, diff_json TEXT, PRIMARY KEY(review_id, n))           -- with CHECKs that keep the four stored shapes apart
dive_turn(review_id TEXT NOT NULL, dive_n INTEGER NOT NULL, seq INTEGER NOT NULL,
     kind TEXT NOT NULL CHECK(kind IN ('question','words','retry')), text TEXT NOT NULL, options_json TEXT, reply_to INTEGER,
     client_key TEXT, sent_at TEXT, send_error TEXT, created_at TEXT NOT NULL, PRIMARY KEY(review_id, dive_n, seq))
chain(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, item_id TEXT, section TEXT, quote TEXT, diff_json TEXT,
     approved_at TEXT, item_gone_at TEXT, created_at TEXT NOT NULL, PRIMARY KEY(review_id, n))                 -- with CHECKs that keep the four anchors apart
chain_entry(review_id TEXT NOT NULL, chain_n INTEGER NOT NULL, seq INTEGER NOT NULL, who TEXT NOT NULL CHECK(who IN ('user','agent')),
     kind TEXT NOT NULL CHECK(kind IN ('comment','ask','request','reply')), text TEXT NOT NULL, round_n INTEGER, thread_n INTEGER,
     created_at TEXT NOT NULL, PRIMARY KEY(review_id, chain_n, seq))                                           -- an agent writes replies and nothing else, and only a request has a round
round(review_id TEXT NOT NULL REFERENCES review, n INTEGER NOT NULL, author_n INTEGER, sent_at TEXT, send_error TEXT,
     created_at TEXT NOT NULL, PRIMARY KEY(review_id, n), CHECK(sent_at IS NULL OR send_error IS NULL))
```

`item_revision.content_json` is an `ItemContent<StoredImage>`. A removed item keeps its revisions and loses its `item` row. `thread.start_sha` is the commit a worktree thread's branch was cut from, which tells a branch with no commits yet (`empty`) from one whose commits the tip now holds (`merged`). `thread.state` is one of the four stored states, and holds nothing git said: whether a started thread's branch is merged is read from git each time. `thread.link` is the thread's page in T3, an `http://` or `https://` address as T3 gave it when the app asked, and null while T3 has given none. A null link on a thread that has a T3 id is asked for again at each start of the app, unless the thread is stored as `closed` or its review is settled. The migration to version 2 keeps a link the old snapshot held only when it is such an address. `review.settled_at` is when Rob settled the review, and null while it isn't settled. The migration to version 3 gives that column its name, so a review put away before it reads settled. It also stores `closed` on each thread of such a review that isn't already stored as closed, with `closed_at` set to the review's `settled_at` when the thread has none. It changes no other row. `review.path_json` is the review's reading order as the agent wrote it, a JSON list of `PathGroup`, and null while the review has none. The migration to version 4 adds that column and changes no row, so a review from before it reads as having no reading order. `thread.settles` is 1 for a thread Update all started, which its item's commit closes. The migration to version 7 adds it as 0 on every row, so no thread from before it closes itself.

`ui_pref` holds one row for each thing the window remembers, its value as JSON. The row `folds` is the list of item page folds Rob has open, as ids of `FOLD_SECTIONS` in page order. It needed no migration, since a database without the row reads as every fold shut. An id the build doesn't know is dropped when the row is read, and a patch that names one is refused. The row `inOrder` says whether Rob reads by the reading order. It needed no migration either, since a database without the row reads as off.

`dive` holds one row for each dive, numbered within its review, and a number is never used again. `item_id`, `section` and `parent_n` say where it lands, and a foreign key keeps a nested dive in its parent's item and section. `quote` is Rob's selection, `diff_json` the `DiveSpot` of a diff he selected it in (null otherwise), and `again_of` is the dive an Ask again asks again. `thread_id` is the dive's T3 thread, which is why no dive has a row in `thread`. `link` is that thread's page in T3, held to the rule `thread.link` is, and `start_error` is why a start failed. `content_json` is the `DiveContent` the agent landed. `landed_files_json` lists the item's files, the diff's file and the snippets' files as they were named then, and `landed_rev` is their fingerprint at the tip then, which is what a dive is read as stale against. `dropped_at` and `removed_at` say when Rob dropped it or binned it. `item_gone_at` says when a landed dive's item was removed from the review, and nothing clears it. `restarted_at` says when Rob's Retry last started the dive's thread again, so the row's clock runs from it. The row stays either way, so a number is never taken twice and a late call from the dive's agent can be told why it is refused. `DiveFacts` is built from these columns in one place in `store.ts`, and nothing else reads them.

`dive_turn` is a dive's log while it is in progress. A `question` is the agent's, with its options. `words` and `retry` are Rob's, with `sent_at` once T3 took the message or `send_error` when it refused. `client_key` is the window's key for a click, unique within a dive. `reply_to` is the question some words answer, and a question takes one reply. A dive's turns are deleted when it lands and when it is dropped. A lost thread's dive, started again, keeps Rob's words as not yet sent and loses the rest. The migration to version 5 adds both tables and changes no row, so an item from before it has no dives.

`chain` holds one row for each comment chain, numbered within its review, and a number is never used again. `item_id`, `section`, `quote` and `diff_json` say what it is about. All four are null for a chain about the whole review, and `section` and `quote` are null for one about the whole item. A selection in the diff has the `DiveSpot` in `diff_json` and `files` as its section. `approved_at` is when Rob approved the chain, and his next words clear it. It is the one state a chain stores. `item_gone_at` says when the chain's item was removed from the review, and nothing clears it, so a later item of the same id starts with no chain. The row stays, and the chain can still be approved. `ChainFacts` is built from the approval and the log in one place in `store.ts`, and nothing else reads them.

`chain_entry` is a chain's log, and nothing deletes an entry while its review lasts. `who` is `user` for a `comment`, an `ask` or a `request`, and `agent` for a `reply`. `round_n` is a request's round, and null while it waits in the open round. A send stamps it on every request in the open round, and Take out makes such a request a `comment`. `thread_n` is the review's thread that wrote a reply. The migration to version 8 adds both tables and changes no row, so an item from before it has no chains.

`round` holds one row for each round a send took, numbered within its review. The open round has none. `author_n` is the thread the round last went to, null until a send reached one. `sent_at` says when T3 took it and `send_error` why it didn't, and a round with neither is waiting to be sent. Retry clears both. `review.author_n` is the thread rounds go to, and null before one started. The migration to version 9 adds the table and the column, and gives each review the newest `generate` thread it has with a T3 id, so a review from before it has its author and no rounds.

The schema is at version 9. Version 6 added `dive.diff_json`, for dives started from a diff. Version 7 added `thread.settles`, for Update all's threads. Version 8 added `chain` and `chain_entry`, for comment chains. Version 9 added `round` and `review.author_n`, for rounds. Before a migration changes a database that already holds data, the app saves a copy of it as it was beside it, as `review.v<old version>.db` or the first `review.v<old version>-<n>.db` that no file has. If the copy can't be written the app doesn't migrate, and the open fails saying so. Each migration runs in one transaction, so one that fails part-way leaves the database at the version it had. It also refuses at startup to open a database whose version is newer than the build knows.

Each actor writes its own rows. An agent's commit writes `chapter`, `item`, `item_revision`, `blob` and `review.path_json`, and stores `closed` on its own thread when Update all started it. Its removal of an item stores `closed` on the item's threads. An agent writes nothing to a settled review. Rob writes `verdict`, `draft`, `thread` (start, Update all, close, reopen), `review` (refs, title, settle) and `ui_pref`. His approval stores `closed` on the item's threads, his settle stores it on the review's, and his delete removes the review's rows and the images only it named. A start writes what T3 answered to the thread's row, and the pass that asks for missing links as the app starts writes `thread.link` alone. Rob also writes a dive's row when he starts, drops, bins or restores it, and his words and retries as its turns. The dive's agent writes its questions as turns, and the dive's content when it lands. A dive's start writes what T3 answered to the dive's row, and a send writes whether T3 took the turn. The poller writes `dive.link` alone, and the phase it helps derive is never stored. An agent's removal of an item drops the item's dives in progress and removes its landed ones. Rob writes a chain's row when he starts or approves it, and his words as its entries, which clear its approval. His Take out makes a chain's open-round requests comments. His send writes a `round` row and stamps the open round's requests, and his Retry puts a round back to waiting. A round's send writes whether T3 took it, and an author it starts as a `thread` row and `review.author_n`. A thread that writes the review writes `review.author_n` when its start succeeds or when `review new --thread` attaches it. An agent's removal of an item stamps the item's chains. Git writes nothing: the tracker and every read only read it.

## Server modules

- `src/core/` is plain Node with no Electron and no HTTP.
  - `types.ts`: the contract.
  - `machines.ts`: the rules as pure functions (`threadPhase`, `isOpen`, `approvalOf`, `freshnessOf`, `itemStatus`, `tally`, `nextUnreviewed`, `readingPath`, `followedPath`, `walkOrder`, `tighteningNeeded`, `mergedIntoBase`, `threadsToSettle`, `formatThreadMessage`, `formatSettledMessage`, `threadBranch`, `threadTitle`), the dive's rules beside them (`runState`, `diveTail`, `openQuestion`, `divePhase`, `diveBucket`, `diveActions`, `waitsOnUser`, `diveTitle`, `formatDiveMessage`, `formatDiveReply`, `formatDroppedMessage`, `sectionText`, `snippetInFile`), a chain's (`chainRound`, `chainState`), a round's (`unanswered`, `authorRun`, `roundStatus`, `roundAtRest`, `roundRetries`, `roundWords`, `formatRoundMessage`, `noTipCheckout`) and one table, `ALLOWED_WHEN_SETTLED`. The window imports them too, so both derive the same words from the same facts.
  - `git.ts`: every `git` call, the fingerprint, and a file's text at a commit, which a dive's snippet is checked against.
  - `workingCopy.ts`: `item.json` and `review.json` in both directions, the content hash, `GUIDE.md`, and the `dive.json` an agent lands (`parseDive`). A byte order mark at the start of any of the three is taken off before the file is parsed, since Windows PowerShell 5.1 writes one.
  - `voice.ts`: the length and voice checks on an item's words, and the voice checks on a chapter's, as pure functions (`voiceIssues`, `chapterVoiceIssues`, `styleFindings`, `sentenceCount`, `wordCount`), the cut of prose at its backticks (`proseSpans`, `plainProse`), and `LIMITS`, `WHY_WORDS` and `BANNED_WORDS`. It holds a dive's checks too (`diveIssues`, `DIVE_LIMITS`). The window imports `proseSpans` and `plainProse` too.
  - `store.ts`: SQL only, private to the service.
  - `reviews.ts`: the `Reviews` service. One method per agent command, `list`, `view`, `item`, `diff`, `act`, `deleteReview`, `newReview`, `importReview`, `prefs`, `setPrefs`, `tick` and `subscribe`. For dives it has `startDive`, `ask`, `landDive` and `pollDives`, and each calls into `dives.ts`. For chains it has `startChain`, which calls into `chains.ts`. For rounds it has `pollRounds`, and `act` hands the round actions to `rounds.ts`.
  - `dives.ts`: the dive code, a `Dives` class the service owns. It holds the start, Rob's five actions, `ask`, `land`, the sending of a dive's messages one at a time, and the poller with its memory of what T3 last said.
  - `chains.ts`: the comment chains, a `Chains` class the service owns. It holds the start, Rob's three actions on a chain, each item's chains as its page draws them, and what an item's removal does to them.
  - `rounds.ts`: the rounds, a `Rounds` class the service owns. It holds Send and Retry, the sending of a review's rounds one at a time, the start of an author, each round's status and the rows the window lists, and the poller of the authors.
  - `watch.ts`: the poller's memory of T3 (`T3Watch`), which dives and rounds each keep one of. It holds the readings, their epochs, the count toward rest, the reading at once after a send, and the interval's reading of each thing not at rest, at most four at once.
  - `bridge/t3.ts`: the only file that knows the `t3` CLI. It starts a thread, reads its link and its status, and sends it a message. `docs/t3-cli.md` records what it relies on.
  - `importArtifact.ts`: reads a published guide's HTML into a working copy.
  - `prefs.ts`: the `ui_pref` rows and Settings.
  - `appUpdate.ts`: the app's update as a state and its moves, as Brainstorm has it (`nextUpdateState`, `canCheck`, `installable`), why a build can't update itself (`updateOffReason`), and the Mac `.zip` for this arch (`macZipFor`). An installed Windows or Mac app checks GitHub's releases 15 seconds after it starts and every 30 minutes after, downloads a newer release in the background unless Settings has that off, and installs it when Rob restarts from the sidebar or quits. A build run from source, an app on another `REVIEW_HOME` and one with `REVIEW_DISABLE_AUTO_UPDATE` set don't update. `REVIEW_UPDATE_FEED` points an installed app at a local feed in place of GitHub's.
- `src/server/http.ts`: auth, Host and Origin checks, body parsing into domain types, `Failure` to HTTP status, SSE, blobs, static files.
- `src/server/index.ts`: `startServer({ home, bridge, git, trackerMs, pickFolder, skill, onSettings, updates, openEditor, log })`. One interval runs the tracker's `tick`, the dives' `pollDives` and the rounds' `pollRounds` side by side, so a slow git read never delays a reading of T3.

## Renderer

Brainstorm's shell and kit: Vite, React 19, Tailwind v4, shadcn components in their Base UI flavour under `src/renderer/components/ui`, the tokens of `src/core/design.ts`, light and dark by `prefers-color-scheme`. A frameless window whose header is the drag region, a quiet sidebar on the app background, and the main panel as an inset rounded card.

- **Home.** With no review open: every review as a card grouped by project, with its progress, how many of its threads couldn't start ("1 couldn't start"), how many are open ("2 threads open"), and how long ago it moved. A review with no items yet says "A thread was started to write it" when one was. The app sidebar's row for a review shows its title and how long ago it moved, with a mark when a thread of it couldn't start. A New review button opens a dialog: a repo folder, a title, base and tip refs from the repo's branches, and what to attend to. It starts the T3 thread that writes the review. A card has Settle, which shows on hover or focus. A card whose listing says `merged` reads "Merged into `<base>`" on a row of its own, with Settle beside it and always in sight. Settled reviews sit under the others in a Settled group that starts shut, and in a Settled group in the app sidebar. A settled card says when it was settled, and has Bring back and Delete in Settle's place.
- **Settle and Delete** (`SettleReview.tsx`) each ask first, in a dialog.
  - Settle's opens from a card or from the open review. It reads the review as it opens, and says how many open threads it closes and how many T3 threads are asked to settle themselves. When an open worktree thread's branch has commits the tip lacks, it warns first: "2 threads have branches that aren't merged into `<tip>`". When git gave no reading of the branch of an open worktree thread that T3 has, the dialog can't count it either way, and says so: "Git can't be read just now, so 2 open threads have branches that couldn't be checked for work that isn't merged." `threadsToSettle` counts both. Its buttons are Cancel and Settle.
  - Delete's names the review and says what goes: its items, Rob's approvals, its thread records and each image no other review uses, for good, with git and T3 untouched. Its buttons are Cancel and Delete. When the open review is deleted the window goes Home.
  - Bring back asks nothing, since it undoes nothing but the settle.
  - In each dialog the paragraph that names the review is the dialog's accessible description. Settle's warnings and counts arrive after it opens, in polite live regions, so a screen reader reads them out.
- **Review sidebar.** "All reviews" to go back, Update all, Overview, then two tabs, with the In order switch beside them.
  - **Update all** shows above Overview while some item's words are behind the code with no open thread on it, and never on a settled review. It counts those items, and a press starts a thread on each ([Threads](#threads) has the rest). The button is disabled while the action runs, and goes once no item is due.
  - **Review items** is an accordion of the chapters (`SidebarMenu` rows over the kit's `Collapsible`). A chapter's row has its number, its title, how many of its items are approved, and the mark of a thread inside it (one that couldn't start, else one that is open), so a shut chapter still says there is a thread in it. One chapter is open at a time: the chapter of the item on the page, which opens as Rob arrives in it by a click, J and K or Next unreviewed. On the overview every chapter is shut, so the list is the whole review at a glance. The open chapter's items sit indented under a rule (`SidebarMenuSub`, its `tall` rows running to two lines), each with its status mark, the one on the page filled with the selection tint and kept in view. An item's row has one more mark when a dive of the item has a question for Rob, "A dive has a question", or else when one needs a look, "A dive needs a look" (`ItemListing.dive`). It sits beside the title and never in the status mark's place, since a dive changes no item's status. A chapter's row, and a group's, shows the most pressing such mark among its items. The open chapter's row sticks to the top of the list while its items scroll. The list has no filters.
  - **In order** is a switch with its label, beside the tabs and on the Review items tab only. It is off until Rob turns it on, and the app remembers his choice (`UiPrefs.inOrder`). With it on, the accordion's groups are the reading order's groups in turn. A group's row has its place, its `why`, how many of its items are approved and the thread mark, over the same item rows with the same status marks. One group is open at a time, the group of the item on the page. The items no group names sit in a last group, "Not placed yet", which is left out when there are none. With it off the sidebar lists the chapters. A review with no reading order shows the switch off and disabled whatever Rob last chose, and leaves his choice as it was. Its hint, "This review has no reading order yet", is a tooltip and the switch's accessible description. A settled review's sidebar behaves the same. `contentsGroups` in `contents.ts` is the one place that decides which groups the sidebar lists. It knows a group of the reading order by its first item, so the group Rob has open stays open when an agent moves the groups around it.
  - **Files** is the tree of changed files, each folder rolled up, turning green as the items covering a file are approved; uncovered files are marked. It sits under a row of filter chips that show their counts without opening anything: All files, Not yet approved and No item covers.
- **Header.** The project and review as a breadcrumb, the refs, a progress meter (approved, in a thread, changed, not reviewed), and Next unreviewed. With In order on, Next unreviewed follows the reading order.
- **Overview.** The review's numbers, the review's open threads with the review's own closed and merged threads folded under them, uncovered files with "Start a thread to cover them", a card per chapter, and a composer for a thread about the review as a whole. A review with no items shows "Start a thread to write it", and keeps showing it once a thread was started, above a threads block headed "A thread was started to write this review". The uncovered files likewise keep their action and add "A thread was started to cover them." The app says what it did, since it can't tell whether the agent is still at work. A review that has items and isn't settled offers a thread to tighten it when it has no reading order or `needsTightening` is above zero. The callout's heading says what is wrong (`tighteningNeeded` in `machines.ts`): "38 items need tightening, and there is no reading order", "38 items need tightening" or "This review has no reading order", with "1 item needs tightening" for one. Its button reads "Start a thread to tighten it", and once a thread was started the callout keeps the button and adds "A thread was started to tighten it." While a thread that writes the review is open, the callout also says that thread writes the reading order last, and to let it finish first. The app can't tell whether it has. Each open thread is the line the item page shows, under the name of its item or of what it is for. An item's title above the line opens the item and stands in for the thread's own, so the line starts at "owns changes on branch" or "works on". A thread about the whole review keeps its quoted title. Under the open lines, "N closed threads" folds away the threads about the whole review that are closed or merged, each the same line, with Reopen on the closed ones. An item's closed threads are on the item's page. A chapter's card counts its items, and counts its files only while git is read. On a settled review, and on one whose branches git can't read, the card gives no file count. Settle sits beside Edit. A settled review shows a callout where git's news would be: it says the review is settled and its diffs are not read, and has Bring back and Delete. Its composer is off and Edit changes its title only. The review's own threads that settling closed sit behind the fold, and Reopen returns to them once the review is back.
- **Item page.** An item reads top down: a skim layer Rob decides from, then folds that start shut, then Comments, then Threads. No field of `item.json` exists for the layout. It draws on what an item already holds, so a review written before it shows in it with no rewrite.
  - The skim layer, in order:
    1. The banners: a stale approval, words behind the code, and words that describe a thread's branch. The first two have one action each.
    2. The title, the chapter line, the tags, and a small line that says when the words were written. The chapter line counts the item's place in the order Rob walks the items in, which is the reading order while In order is on. Beside the title are two icon buttons. One opens the item's files in VS Code. It runs VS Code's own program with no shell, on the checkout that has the tip out, so the files are the tip's: a renamed file goes by its new path, and a file the tip deleted is left out. The other opens each of the item's files that the review's diff changes in a tab of the viewer, in place of the tabs it had. Each button is off with a hint saying why: the review is settled, no checkout has the tip out, or the item has no files, or none the diff changes.
    3. The summary.
    4. The first screenshot pair, which opens in the viewer. An item with no screenshot shows its `noShots` reason there, and a visible item that gives none reads "No screenshot was taken of this item." An item under the hood with no screenshot and no reason shows nothing there. An item with screenshots and a reason shows the reason under the first pair.
    5. **Needs you**: the `open` questions, each with Answer, which opens a comment's box with the question quoted. Left out when there are none.
    6. **Risk**: the first two `cons`. Left out when there are none. When the item has more, a line says how many, such as "1 more under For and against". The skill tells the agent to put the costliest con first.
  - The folds, in this order. A fold whose section holds nothing, and no dive, is left out.

    | id | Heading | Holds | In the list when | Preview while shut |
    |---|---|---|---|---|
    | `ruling` | What you ruled | the quotes and "Decided without a ruling" | there is a quote or a `notRuled` point | "2 quotes · 2 decided without a ruling", without a part that counts nothing |
    | `shots` | Before and after | the pairs after the first | there are 2 or more pairs | "2 more pairs" |
    | `arch` | How it fits together | the diagram | `arch` is not null | the caption, or "Before and after diagrams" |
    | `excerpts` | The code | the excerpts | there is an excerpt | "2 excerpts in 2 files" |
    | `weigh` | For and against | every pro and every con | there is a pro or a con | "2 for · 3 against" |
    | `tests` | Tests | the tests | there is a test | "2 tests · 1 checked by mutation", without the second part when no test was |
    | `files` | Files | the files, each with Full diff | the item lists a file | "4 files · +120 −30" from the live changes, or "4 files" when git gives none |
    | `history` | How it got here | the `history` text and the count of earlier versions | `history` is not null | the text, cut to one line |

  - Shut, a fold is one row: a chevron, the heading and the preview, cut to one line. Open, the row keeps the heading and the body shows under it. The row is a button with `aria-expanded`, and `aria-controls` while its body is on the page. The button's accessible name is the heading alone. While the fold is shut the preview is the button's description, through `aria-describedby`, so a preview a paragraph long is never read out as a label.
  - A fold's preview counts its dives after its own words, as in "1 test · 1 dive · 1 waiting on you", and a shut fold whose dive has a question shows the dive's mark at the row's end. A fold left with nothing but dives still shows. Its preview is the count alone, and open it reads "Nothing here now." above them. A skim section left with nothing but dives shows its heading over them.
  - `foldsOf` in `sections.ts` is the one place that decides which folds an item has, their order, their headings and their previews. The page draws each body from the fold's id. The ids are `FOLD_SECTIONS` in `types.ts`.
  - The page draws an agent's words through `Prose`, which shows what sits between a pair of backticks as code, without the backticks. Where a title or a preview is one plain line, the backticks come off and the words stay plain (`plainProse`): a fold's preview, the sidebar, the file tree, the top bar and the overview's thread rows.
  - A chapter's words follow the same rule wherever they show. Its blurb draws through `Prose` on the overview's card. Its title is one plain line on the card, in the sidebar's chapter row and in the item page's chapter line.
  - The app remembers which folds are open by id, not by item (`UiPrefs.folds`). A fold Rob opens on one item is open on every item, and after a restart.
  - Comments follow the folds, with the chains about the whole item and a box for a new one. Comment chains below has them.
  - Threads close the page, outside the folds, with one line for each of the item's open threads.
  - On a settled review the page has the same layout, with no line counts, no diffs, no Answer and no Comment. Its landed dives and its chains show, and nothing starts or changes either.
- **Dive deeper** (`Dives.tsx`, with its pure parts in `divePage.ts`) is one layer over the item page. It reads the selection, and draws the button, the chat, and each section's dives at the section's foot.
  - **The button.** A selection that starts inside a section, or inside a landed dive's body, gets two buttons in a tooltip's look, "Dive deeper `D`" and "Comment `C`", centred 6 px under the selection and kept inside the page's sides. It goes above the selection when the page has no room below, and it never covers the selected words. It shows once the pointer is up, takes no focus, so the selection stays painted, and goes on `Esc`. A selection that starts in Threads, in a button, or in a dive's row or header gets none. `diveTarget` decides where a selection's dive would land, and `quoteOf` makes its words, one line for each paragraph, list entry or line of code.
  - **In the viewer's diff.** While an item is on the page, a selection in the viewer's diff of the review gets the same button, in the viewer under the selection. The viewer marks such a diff with `data-dive-surface` and the file's path (`data-dive-file`). A thread's branch diff and a settled review get no button. Line numbers, signs, hunk headers and the column headings hold no words. Side by side, a press in one column makes the other unselectable until the next press, so the selection Rob sees and the words the dive quotes both keep to the column it starts in. Each line of the diff carries its numbers, and `diveSpot` in `divePage.ts` makes the dive's `DiveSpot` from the selected lines.
  - **The chat** opens in place at the click or at `D`, under the selection, with the caret in its text box. The selected words stay painted while it is open. On the item page it is in the page and not a portal. For a selection in the diff it is portalled into the viewer, under the selection, and scrolls with the diff. When the viewer stops showing a diff, or closes, the chat is tucked away as `Esc` tucks it. Its answer and its row are on the item page under Files, and once Rob has answered, the focus goes back to the viewer rather than to a row that may sit in a shut fold. The chat is a `role="dialog"` that is not modal, named "Dive deeper" and described by the selection. It shows the selection, the turns so far as a log, the open question with its options as buttons, or else the steps that are done over the line that says what is happening now. The box works before T3 has answered the start. Ctrl+Enter sends. A choice or typed words sent to an open question close the chat, and the focus goes to the dive's row. Words sent with no question open leave it open.
  - `Esc`, the tuck button and a press outside tuck the chat away. None discards anything, and what Rob typed is kept for that dive while the window is open, through a move to another item and back. Leaving the item with the chat open keeps its box the same way. The row's main button opens the chat again, from under the row. If the dive lands or is dropped while the chat is tucked away, or Rob bins the dive it is nested in, a notice quotes those words, since nothing else on the page can show them. That holds for a dive no page has shown yet, once the page is read after the dive started. While Rob is on another item, the item's page quotes them when he comes back, and a page of any item quotes those of an item the review no longer has. Settling the review quotes every one at once. Discard from the row throws them away with the dive.
  - **A chat never throws away words Rob typed.** It closes by itself only when its box is empty and no send of its own is on its way. When its dive lands, is dropped or is settled with its review while he types, it stays open and stops sending. The reason shows above the box, the words stay so he can copy them, and Close or `Esc` discards them. The reasons are "This dive landed before your words were sent.", "This dive was dropped.", "T3 no longer has this dive's thread." and "This review is settled." A send the server refuses puts the words back in the box, under the reason. If Rob tucked the chat away or left the item meanwhile, the notice of the refusal quotes the words, and they go back to the dive's draft while the dive still takes words and its chat is not open again. Words left in a chat whose start fails, or that Rob leaves before the start answers and then fails, are quoted in the notice that says the dive did not start, and so are words he sent from it before the start answered. Words a chat leaves join any its dive's draft holds already.
  - With no thread, after a start that failed or a thread T3 lost, the box is off and says "Retry first". After a message T3 refused the box works, and a line under it says "Retry sends your earlier words first."
  - **A row** is a dive in progress, at the foot of its section. It reads "Deeper dive", the name of the diff's file for a dive from a diff, the start of the selection and the line for its phase, with a clock while the dive is starting or its run is preparing or at work. Its buttons are the ones `diveActions` allows. They are Answer on a question and Open chat otherwise, Retry, Open in T3 and Discard, each named with its dive. `phaseLine` in `divePage.ts` gives the line and its tone. A message that waits says why in the chat's log. It reads "sending" only while the app is sending it, "not sent" behind one T3 refused or to a thread T3 lost, and "waiting for the thread" before the thread exists.
  - **A landed dive** is a fold in the same place, shut at first, named "Deeper dive: `<topic>`" with the start of its answer as the preview. Its button is named by its heading and described by its preview, as a section fold's is. A fold that holds a dive in progress starts open. Open, it shows, for a dive from a diff, where it was selected ("Selected in the diff of `src/app.ts`, lines 2 to 4 as the tip has them.") with Full diff while the review's diff changes that file, then the selection as a quote, the answer, the detail, each snippet with its file, its caption and its code headed "When the dive landed", and then the dives nested in it. A snippet's file has Full diff when the review's diff changes it. A fold that has just landed is outlined for a moment.
  - The detail is Markdown held to a small subset (`markdownSubset.ts`). That is paragraphs, headings, lists, fenced code, bold, italic and inline code. `Markdown.tsx` draws it as React elements. Nothing an agent wrote is parsed as HTML, and nothing is put in a frame. HTML an agent typed shows as the characters it typed, and a link shows its words with no address, since the window opens no address an agent chose. A dive's topic, and any of its words shown as one plain line, go through `plainProse`.
  - A stale dive has a line under its heading with the tag "Written before the code changed" and Ask again. The line sits under the topic because half a page's width can't hold all three in one row. Ask again opens no chat. A row appears beside the old fold.
  - The bin removes a dive and what is nested in it, and raises a notice, 'Removed "`<topic>`"' with the count of dives nested in it, that has Undo for 6 s. The focus goes to the next dive in the list, or to the section's heading. Undo puts the dive back and takes the focus to it.
  - A dive that asks while its row is out of view raises a notice, "A dive in `<Section>` has a question", with Show for 8 s. Show opens the fold the dive is in, scrolls to its row and opens its chat.
  - A polite live region says what changed without a click. It says "Dive deeper and Comment are available. Press D or C." once for each item page. It says the agent's question with its options while the chat is open, or "A dive in `<Section>` has a question." while it is shut. It says "Sending." at a send, and "Sent. The dive waits at the foot of `<Section>`." only once T3 has the message. With two sends on their way, that is once the dive shows both and T3 has every one of Rob's messages. It says the landing with the dive's topic, and it reads out once a line that says stopped, failed, not sent or lost. A dive that lands before Rob's words reached its agent also gets a notice that quotes them, since the landing takes the dive's log and its chat away. It says whether the words were not sent or still on their way to T3, and it quotes the words Rob left in the dive's chat when he tucked it away. It quotes a message the server took that no view had shown yet as well, and the answer to that message's send then raises no notice of its own. Such a message may have reached the agent before the landing or not, so when no message the view showed missed it, the notice says the words may not have reached it. Words left in the tucked chat are marked as not sent, line by line, when messages that may have been sent are quoted with them. The waiting lines and their clock sit outside it. Every focus move leaves the page's scroll where it is.
- **Comment chains** (`Chains.tsx`, with its pure parts in `chainPage.ts`) are a second layer over the item page, around the dive layer. Comment on a selection's buttons, or `C`, hands the selection to it. A chain with a selection sits in the margin as its card when the page's column has room for one, and is a marker on the content's edge when it hasn't. A comment starts nothing in T3.
  - **The box** opens at the selection, as a dive's chat does: under it on the item page, and portalled into the viewer for a selection in the diff. The selected words stay painted while it is open. It is a `role="dialog"` that is not modal, named "Comment" and described by the selection. It shows where a diff's selection was made, worded as a dive's is, then the selection as a quote, a text box with the caret in it, and Request change, which Ctrl+Enter presses too. There is no Ask yet. `Esc`, the tuck button and a press outside tuck it away. None discards anything. What Rob typed is kept by what the comment is about (`draftKey`) while the window is open, and the same selection opens with its words again. A start the server refuses keeps the box and the words, and shows the reason above the box. Request change is off while its start is on its way. If Rob tucked the box away meanwhile, a notice quotes the words with the reason. Settling the review quotes every word left in a box, with those left in dives' chats, under "The review was settled before your words were sent".
  - **The margin** is the gutter right of the page. The page keeps its place and width, centred in its column, and nothing a chain does moves it. The margin shows when that gutter holds a card (`--spacing-margin`, 320 px) and the 16 px gap before it (`chainLayout` in `chainPage.ts`). The layer decides from the column's measured width, since the viewer's width moves, and only a resize switches between the margin and the markers. With the sidebar open and the viewer shut, the margin shows in a window 1,944 px wide or wider: the column is the window less 352 px, and it needs 920 + 2 × 336 = 1,592 px. With the viewer open the column rarely has that room, so the marker is the usual case there.
    - In the margin each chain is its card: the state, Approve, the file and lines for a chain from the diff, the quote, the entries oldest first and a box for Rob's next words. Its top is level with its quote's line, or with its section's top where a marker would sit there. Cards never overlap. They stack down 8 px apart by their measured heights (`stack`), and stack again when a card's height changes, as when its box grows.
    - An approved chain folds to its marker in the margin, level with its place, so the margin is kept for chains that still need Rob. Approve moves the focus to that marker. The marker opens the card in its place. `Esc` and the close button fold it again with the focus back on the marker, and a press outside folds it with the focus where the press put it. A resize that switches between the margin and the markers closes an open card, and the focus in a chain's card or marker goes on to that chain as the new layout draws it.
    - The card that holds the focus paints its quote in the content, as the box paints a selection, and the paint goes with the focus. A card a marker opens over the content does the same.
  - **A marker** stands for a chain with a selection where the margin doesn't fit, in a 32 px strip down the content's right edge. It is an icon button for the chain's state, named with the state and the start of the quote. A chain sits level with the quote while the quote occurs in its section as drawn (`findQuote` over the section's `indexWords`, which count no whitespace, and drop a cut quote's "…"). A quote that occurs twice in its section puts its marker by the first. Otherwise it sits at the section's top, and a shut fold counts as the quote not occurring. Each section's words are read once for all its chains. A chain from the diff has the section `files`. Markers that want one place stack down, 4 px apart (`stack`). Their places are measured after each render and whenever the content, the column or a card in the margin changes size. Once a chain starts, the focus goes to its marker, or to its card in the margin, or back to the viewer's diff for one made there. A marker has no hint, since the focus lands on it and a hint would cover the words it marks.
  - **The card** opens from a marker, over the content and under the words it quotes, centred on them as the box is on a selection, so they stay in sight. A chain whose words the page doesn't draw opens its card under its marker. Its header has the state as a tag and Approve. Under it come the file and lines for a chain from the diff, the quote, each entry oldest first ("You asked for a change", "Thread 1 replied"), and a box for Rob's next words with Request change. That box starts one line tall and grows once it has the focus or holds words, in a card and under Comments alike. Approve resolves the chain, and his next words clear the approval. `Esc`, the close button and a press outside close the card, and the focus goes back to its marker.
  - The four states are drawn as Open, Working, Waiting and Approved (`CHAIN_STATE_LABEL` in `machines.ts`), each with its own icon and tone. A chain is open while Rob's words are in it and no agent has them, as a request in the open round is. It waits once a reply has landed. It is approved once Rob approves it, which resolves it, and nothing else resolves one. Working comes with rounds and Asks.
  - **Comments** at the foot of the item's content, after the folds and before Threads, lists each chain about the whole item as a card, then a box that starts a new one. It scrolls with the content and is no part of the verdict bar.
  - **Answer** on a Needs you question opens the box at the question's row, with the question quoted. The chain's section is Needs you. The composer is left as it was.
  - A polite live region says "Comment added. Its marker sits by `<Section>`.", or "Its card sits by" in the margin, "Comment added under Comments.", "Your words were added to the comment." and "Comment approved."
  - On a settled review the markers, the cards in the margin and over the content, and Comments still show, with no box and no Approve. A selection gets no buttons and `C` opens nothing. Comments is left out when the item has no chain about it.
- **A thread's line** (`ThreadLine` in `Threads.tsx`) is the one component that shows a thread, at the foot of an item page under Threads and on the overview.
  - A worktree thread reads `Thread "<title>" owns changes on branch <branch>`, then what git knows of the branch: "no commits yet", "N commits ahead of `<tip>`", "merged" or "branch gone". A thread on the tip branch reads `Thread "<title>" works on <tip>`.
  - An item's thread is titled with the item's title, with the backticks off and then cut to 80 characters (`threadTitle`), so the cut never splits a pair. The line, its buttons' names and T3 all show that one plain title.
  - Then Open in T3, only when the row has a link, and Close while the thread is open. Each button's accessible name says which thread it acts on, as in `Close thread "<title>"`.
  - A branch that is ahead has a small disclosure that lists its files, each with Full diff, which opens that file's diff against the tip in the viewer.
  - A start on its way reads `Thread "<title>" is starting in T3`. A start that failed shows its error, with Retry and Close.
  - Threads that are no longer open sit behind "N closed threads", at the foot of the item page and of the overview's Threads block. A closed thread is the same line with Reopen. A merged thread is the same line ending "merged", with Open in T3 and neither Close nor Reopen, since it is open again by itself once its branch is ahead of the tip.
  - On a settled review a line has Open in T3 and nothing else.
- **Verdict bar**, sticky at the foot of an item: the thread composer (a message box, the worktree or tip switch, Start thread), then Previous, Approve, and Approve and next. With In order on, Previous and Approve and next follow the reading order. On a settled review the composer and the verdict are off and say why, and Previous and Next still move.
- **Viewer.** A panel on the right, resizable, holding a tab for each screenshot pair (before, after, both; fit or actual size) or file diff (side by side or unified, wrap, changed parts of a line marked) open in it. The tab row shows once two are open. Opening a screenshot or a diff adds a tab beside the shown one, or brings forward the tab that has it already, and opening the shown one again closes its tab. A tab closes with its ×, a middle click, or Delete. `[` and `]` step the shown tab through the item's screenshots or files, onto the tab that has the next one when it is open. A diff once read shows at once when Rob comes back to its tab, until the commits under it move. Moving to another item swaps the last item's tabs for this one's: its first screenshot, and all its diffs when the last item had more than one open, or else its first. The overview closes an item's own tabs and keeps a thread's branch and a file from the file map (`viewerTabs.ts`).
- **Keys.** `A` approve and go on, `J` / `K` next and previous, `N` next unreviewed, `T` focus the composer, `B` flip before and after, `D` dive deeper from the selection, `C` comment on the selection, or with none put the caret in Comments' box, `Esc` close the viewer and every tab in it, Ctrl+Enter send. `A`, `T`, `D` and `C` do nothing on a settled review, and `D` does nothing with no selection. In a dive's chat `Esc` tucks the chat away and goes no further, so the viewer stays open, and `A`, `J` and `K` do nothing while the focus is in it. A comment's box and a chain's card work the same way: `Esc` tucks the box away or closes the card and goes no further, and `A`, `J` and `K` do nothing in them. With In order on, `J`, `K`, `N` and `A` walk the reading order: each group's items in turn, then the items not placed (`walkOrder` in `machines.ts`). With it off, or on a review with no reading order, they walk the review's own order.
- **Sidebar foot** (`Update.tsx`), as Brainstorm and T3 Code have it: Settings, with the update button beside it. The button checks for an update. It spins while a check, a download or a restart runs, and shows an accent dot once an update is there to download or install, when a press does that instead. Its hint says when the app last looked, or the news. A downloaded update also brings up a full-width Restart to update above, which says what it does in words. Settings has an Updates page with the version, the same move as a button, the switch for automatic downloads (`AppSettings.autoUpdate`, on until Rob turns it off) and a link to the release notes.
- **Live.** The window refetches the review list on each `reviews` event, and the open review and item on each `review` event that names it, and both when the stream reconnects. It takes each `update` event as the update's state, and reads it afresh when the stream reconnects.

## Verification

- **Fake T3.** `test/fake-t3/` is a stand-in for the `t3` CLI, driven by a JSON state file named in `REVIEW_FAKE_T3_STATE`. `control.mjs` reads what it started and what it was sent, makes its commands fail, and holds them back. It models a thread's runs as `docs/t3-cli.md` records them, for dives. A start leaves a run preparing, a send to a busy thread queues a run behind the active one, and a helper sets a run running or ends it. Nothing in it moves by itself. Each command takes a lock on the state file, so several at once lose nothing.
- **Unit tests** (`vitest`) cover `machines.ts` with a thread's title cut from an item's title that names code, `git.ts` against a temp repo, `workingCopy.ts` with a chapter's `style` warnings and their pointers, `voice.ts` with each limit at and over its number, each style rule beside text it must leave alone and a stray backtick on each of two lines, the item page's folds and skim layer (`sections.ts`), `importArtifact.ts`, the bridge against the fake T3, the migration of a version 1 database with the copy it keeps, every row it had no business with left as it was, and a review put away then whose started and starting threads come over closed, the migration of a version 2 database with a review put away then still settled and its threads closed, the migration of a version 3 database with its data kept, the copy taken first and a reading order stored after, a migration that fails part-way, the refusal of a newer one, the window's alerts (`notify.ts`), the viewer's tabs as Rob opens, steps, closes and moves to another item (`viewerTabs.ts`), where VS Code is found on each platform (`editor.ts`), the update's states and why a build can't update (`appUpdate.ts`), the update routes and their stream against a stand-in updater, with the automatic-download setting reaching the main process, and the service through its HTTP routes with a fake bridge. The routes open an item's files in a stand-in editor, by a renamed file's new path and without a deleted one, and refuse it on a settled review and with no checkout of the tip. The same tests cover the reading order derived from a stored path and the walk through it with In order on and off (`readingPath`, `walkOrder`), each rule a group can break with its pointer, and the groups the sidebar lists (`contents.ts`). Those routes cover a settle with the exact message each thread is sent, a send that fails, Bring back, the frozen review that git is never asked about by any call, each refused action, an agent's validate, commit and remove refused on a settled review, its context read without git, a commit that a settle overtook, `merged` with one case for each condition that fails it, a delete with the rows and the images it removes and keeps, a commit that draws `over_limit` and `style` and is written all the same, a commit whose chapter draws `style` and is written all the same, an import that returns both warnings for an item it still imports, and the open folds kept across a restart with an id the build doesn't know dropped. They also cover a start that T3 answers after the settle, a bring back and a delete that overtake a settle's sends, the log line a quit leaves for a thread not yet told, the context of a thread whose item was removed, the note on a thread closed while it was starting, an image only an older revision names, an image file that can't be removed, a delete sent straight after a settle, and a commit that a delete overtook, of its own review or of the one whose image it names. They cover each `invalid_path` error with its pointer, the `unplaced_item` warnings, a path kept by a commit that leaves it out and cleared by an empty one, the path a pull writes back, a removed item left out of what is read while the stored path stays, `needsTightening` counting exactly the items that draw a voice warning, a `tighten` thread's title and first line, an approval kept through a rewrite in new words with the same files, an item behind the code that a `tighten` thread's rewrite leaves behind where another thread's brings it up to date, words that stay pending on their writer's branch through two `tighten` rewrites, a `tighten` thread started in its own worktree, words a `tighten` thread stamped afresh that no earlier writer's branch keeps pending, a commit of what a pull wrote after a removal as no change to the order, an order whose every item is gone read as none, and `inOrder` kept across a restart. The same routes cover an import that a delete overtook, a line the default log keeps in `server.log`, the line a bring back leaves for a thread not yet told, which a quit doesn't log again and a second settle doesn't tell, a delete refused to the agent's token, and a thread closed and reopened while its start is in flight, with a start that T3 answers and one that breaks. They cover Update all: refused with no item due, a thread started on the tip on the one item behind the code and on no other, refused again once that item is in a thread, the context that says the thread settles itself, and the unchanged commit that brings the item up to date and closes the thread, where a commit from a thread Rob started closes nothing. The migration of a version 6 database adds `thread.settles` as 0 and keeps a copy.
  - For dives the unit tests cover a dive's phase for each stored shape against each reading of T3 (`divePhase`), the tail of a log and its open question, what each phase offers Rob, a dive's title, each message its thread gets, a section's words as lines, a snippet held as whole lines of a file, a dive's four limits with its `style` checks (`diveIssues`), `dive.json` with the errors of its shape and their pointers (`parseDive`), the bridge's `status` against the fake T3, a file's text at a commit, a file and a `dive.json` that start with a byte order mark, a snippet whose first line occurs many times in its file, the migration of a version 4 database with its data kept, the migration of a version 5 database with its dives kept and a copy taken first, and a diff's place as the first message words it (`diveSpotText`).
  - The routes cover a dive's start with the message its thread gets, nested and asked again, and each start that is refused. They cover a start from a selection in the diff, under Files, with its file and lines in the message and the context, a file the diff no longer changes and lines that run backwards, a landing written against the diff's file, and Ask again keeping the place. They cover a conversation with a question, an answer, words sent before any question, a send that fails and one a restart interrupted. They cover Retry in each phase that has it, and Discard. They cover the poller with a run that stopped, one that failed, an agent that is blocked, a thread T3 lost, a T3 that doesn't answer, a dive at rest, a reading that arrives after the dive was written to, and the drop that follows a bin once Undo has passed. They cover the agent's `ask` and `dive` with each refusal, a snippet the tip doesn't have, a landing replaced and one repeated, a stale dive and Ask again, the bin and Undo, a removed item's dives, and a settle that drops the dives in progress and refuses every agent call after it. They cover four status calls at once, a reading for a thread that Retry replaced, a send still out when a lost thread is retried, whether T3 then refuses it or takes it, the count of idle readings across two runs, an answer to a question that is no longer the last, a dive dropped while its start was on its way with its review deleted or the app closed, and Undo after a dive's item was removed and written again.
  - The window's pure parts have tests with literal expected values (`test/renderer/`). They cover a fold's preview with its dives and a fold left with only a dive (`foldsOf`), the tree of a section's dives, where a selection's dive would land (`diveTarget`), the lines of a selection in a diff (`diveSpot`), a selection's words (`quoteOf`), the line for each phase and each step (`phaseLine`), the steps a chat lists, the note after a message that waits, what changed between two readings of an item's dives (`diveNews`), and the Markdown subset, with HTML kept as the characters an agent typed. For chains they cover a chain's section, the anchor a selection makes (`anchorOf`), a section's words indexed once (`indexWords`) and where a quote occurs in them (`findQuote`), markers that stack (`stack`), whether a column has room for the margin (`chainLayout`), a chain's name, who wrote each entry, and the key a box's words are kept by (`draftKey`).
  - For comment chains the unit tests cover a chain's state from its approval and its last entry (`chainState`) and the migration of a version 7 database with its data kept, a copy taken first, and each chain and entry its `CHECK`s refuse. The routes cover a start from a selection in a section, a selection in the diff, the whole item and the whole review, each start that is refused, a later request, a reply that leaves a chain waiting, an approval and the words that clear it, a settled review that takes nothing and still shows its chains, a removed item's chains, and a delete.
- **`npm run verify:1`** drives the built CLI and the headless server against a temp repo and the fake T3: new, pull, commit, context, and a thread from its start, through a commit on its branch and the merge after which it reads merged, to a new commit that opens it again by itself. T3 stops answering once the thread has started, and the rest still holds. It commits an item whose summary runs long and holds a banned word, and reads the two warning lines from `review validate` and `review commit`, each with exit code 0. It commits a reading order, and reads the `invalid_path` error a `why` of six words draws and the one an unknown item draws, the `unplaced_item` warning, what `review context` says of the order, and the `path` that `review pull` writes back. It starts a thread to tighten the review, and reads what `review context` tells that thread to do. It removes an item under a thread that was started for it, and reads what `review context` then tells that thread. It then settles the review, reads the message the fake T3 was sent, what `review list` and `review context` say of a settled review, to its own thread and to a caller it doesn't know, and the refusal `review commit` gets. It brings the review back, and reads the settle among the reasons `review context` gives for a closed thread. Before the settle it runs a dive with the built CLI. It starts one through the window's route and reads its thread's title and first message. From inside that thread it runs `review context`, `review ask` and `review dive`. It answers the question as Rob and reads the run the fake T3 queued for the answer. It lands the dive with a warning, lands it again unchanged, and reads the refusal of a snippet the tip doesn't have. It discards a second dive and reads the dropped message, reads a run that failed after two polls, and reads a working dive as unreachable while T3 answers no status call. The settle then drops a dive in progress, and the script reads the dropped message and each refusal after it. Once the review is back it replaces the landed dive with a corrected file. Along the way it reads what `review context` ends with while a question waits and after Rob's answer, and asks with options that start with a dash. Before the settle it also starts a comment chain through the window's route, reads it open on its item with Rob's words as a request, approves it, and after the settle reads the refusal of a new one. It then takes that chain out of the open round, starts two more, and sends the round. T3 never started the review's own thread, so the script reads a new author started with the round's message and no worktree, and what `review context` tells that author of the checkout that has the tip out. It ends the author's run and reads the round stopped, retries it and reads the round sent again, makes the fake forget the author, and reads a new author started on the next send. The settle then tells the second author and the tighten thread, and the forgotten author's message fails. In a second review it reads the context of a dive nested in two others, of one that asks an earlier dive again, and of dives whose item was removed.
- **`npm run verify:2`** opens the Electron app on a temp home with a seeded review. It takes the review's reading order away as an agent would, and reads the In order switch off and disabled with its hint. It reads the overview's offer to tighten the review, starts that thread, and reads the first line the fake T3 was sent, which ends `· tighten`. It commits a reading order from that thread, turns In order on, and reads each group by its `why` with its items and the unplaced item under "Not placed yet". It follows the order with `J`, `K` and Next unreviewed, and finds the choice kept after a reload. It then reads an item's skim layer in order, with Needs you and Risk above every fold, and reads each fold shut with its preview. It opens one fold, finds it open on the next item and after a reload of the window, and reads an item with no screenshot and a cost whose backticks show as code. The seed puts code between backticks in a chapter's title and blurb, an item's title, and a screenshot's label and note. The script reads each with no backtick. It reads the chapter on its card, in the sidebar and in the item page's chapter line, and the count of files each chapter's card gives while git is read. It reads the item's title in the sidebar, in the top bar and on the item page, and the label and note in the viewer, with the picture's alt text. Where the place draws code, it reads the code too. It finds a shut fold's button by its role and its exact name in Chromium's accessibility tree, and reads its description there. It then starts a thread from an item, commits on its branch and merges it as an agent would, checks that the thread then sits behind the closed fold reading merged with neither Reopen nor Close, and that the item reads as behind the code, commits on the branch again and sees the thread back among the open lines without a click, deletes its branch, and approves. It opens the file map and reads the item's title under its file as one plain line. It then starts a thread to cover the uncovered files, closes it and reopens it from the overview's fold, and makes a review with no items, reading what the window says of each. Then it renames the tip for a moment, so git can't read the review, and reads the Settle dialog's count of the branches it couldn't check. It settles the seeded review from its card, reading the dialog's warning of two unmerged branches, its accessible description and the messages the fake T3 was sent, reads the settled overview, whose chapter cards give no file count, and a settled item, brings the review back, settles it again from its overview and deletes it. Last it approves the one item of another review, merges that review's tip into its base, and reads the card that suggests settling. It saves screenshots to `test-results/`.
  - Before the settle it runs the dive steps (`scripts/verify/dives.mjs`) on one item, with the agent's side played by the built CLI from the thread the fake T3 started. It drags over a sentence under Risk and reads the button's place under the selection, then reads which selections get the button. It holds the fake's start, sends words before T3 answers, and reads them reach the thread first. It reads the chat's line while T3 is held, while the run prepares and while the agent works. The agent asks, and the script answers by a choice, reloads the window, and answers the next question in typed words. It ends the runs and reads the row as stopped after two polls, with Retry. It lands the dive and reads the fold, its Markdown and its snippet's diff. It starts a nested dive with `D`, commits to one of the item's files to make the dive stale, and asks again. It bins a dive, brings it back with Undo, and finds a removal left alone still gone after a reload. It reads the notice and Show for a question in a shut fold. It has T3 refuse Rob's next words, lands the dive, and reads the notice that quotes them. It reads a fold left with only a dive. It leaves one dive in progress, reads the words left in its chat after a move to another item and back, has a send fail once Rob has left the item by the keyboard and reads the notice that quotes it and the words back in the chat, has a start fail once he has sent words from its chat and left and reads the notice that quotes them, holds back a start's answer and the item's reads until Rob has tucked its chat away and binned the dive it is nested in, so no page shows that dive, and reads the notice that quotes his words and the dropped message that dive's thread was sent, and after the settle reads the notice that quotes the words he left there, the dropped message that dive's thread was sent, and the settled item's landed dives with no dive action.
  - After the dive steps it runs the chain steps (`scripts/verify/chains.mjs`) on one item. It selects a sentence under Risk, reads the two buttons under it, comments with Ctrl+Enter, and reads the marker level with the quote with the focus on it. It opens the card and reads it 6 px under the quote, adds words, approves, and reads the approval cleared by Rob's next words. It reads Comments between the folds and Threads, puts the caret there with `C` and adds a comment about the whole item. It reads that card's box shorter than the box for a new comment, then opens the Risk chain's card and reads `Esc` return the focus to its marker with the card under Comments on the page. It comments on a line in the viewer's diff and reads the box's "Selected in the diff of" line and a marker at the top of Files. It answers a Needs you question and reads the composer left empty, tucks the box and finds its words again, and reads the reason and the words kept after the server refuses 4,001 characters. Two markers that want one place stack. It reads a marker in a fold level with its quote, at the fold's row once the fold is shut, and level again once it is open. It then widens the window to 2,000 px through Electron and, on an item with no chain yet, comments on a line of the summary. It reads the card in the margin level with its quote's line, 16 px off the page's edge, with the focus and its quote painted, and the paint gone once the focus leaves. It comments on the next line and reads the second card 8 px under the first. It approves the first and reads it folded to a marker level with its quote, with the focus on it, opens it from the marker and folds it again with `Esc`. It opens that card again, opens the viewer with the focus still in it, and reads no card over the content, the focus on the chain's marker and both chains as markers. It shuts the viewer and reads the margin again. The content's left edge and width read the same before a chain, after one, and with a card open. It puts the window back to its first size. After the settle it reads the settled item's chains with no box, no Approve, no buttons and no `C`, and in a wide window reads them as cards in the margin with no box and no Approve. It saves the screenshots `chain-box`, `chain-marker`, `chain-card`, `chain-approved`, `chain-comments-foot`, `chain-from-diff`, `chain-margin`, `chain-margin-stacked`, `chain-margin-narrow` and `chain-settled` to `test-results/verify-2/`.
- **`npm run lint:skill`** checks the skill against the code: its links, the commands and flags it names against `review --help`, and a row in its loop reference for every issue code. It checks that `voice.md` lists the banned words of `voice.ts` exactly and keeps to its own rules. Its table of limits must have one row for each key of `LIMITS`, with that key's field, number and unit, as in `3 sentences`. A key the lint has no field and unit for fails it. It also checks that the skill's worked example is a working copy the validator takes with no warning. It checks that the example's reading order places every one of its items, and that the skill gives a `why` the word limit `voice.ts` has. For dives it checks that `voice.md` and the skill give a dive's limits as `DIVE_LIMITS` has them, that the skill's table of sections is the code's, and that the skill's worked dive lands with no warning. It checks the limits of `review ask` and the hard caps of `dive.json` that the loop reference states against the code. It builds each message the app sends a dive's thread, and checks that its first line's ending is in the skill's list of branches and in the loop reference's table.
- **`npm run seed`** opens the app on a temp home with a demo review that has a reading order and one landed dive, for looking at the window.
- **A screenshot fixture** is kept on Rob's machine and out of git, because its content is made from a real published guide: `src/renderer/fixture.ts` (an in-memory server the window loads for `#fixture`), its content `src/renderer/fixture-data.ts`, and the scripts `scripts/verify/shots.mjs` and `scripts/verify/make-fixture.mjs`. It reaches states the seed doesn't, such as git unavailable. A copy without those files says so when asked for `#fixture`.

## Decided for v0.3, not yet built

Rob settled these changes on 2026-12-07. Each numbered part lands as one commit. That commit moves its part into the sections above and deletes it here. The commit that lands the last part removes this section and changes the title to v0.3.

Why they exist: every finding became a T3 thread of its own. A thread took its item's title, so two threads on one item read the same in T3's sidebar, and closing one in the app told T3 nothing. In one T3 project on 2026-12-07, 16 of the 33 unsettled threads came from this app, and neither window said which were at work, finished or waiting on Rob. Threads that ran side by side on the tip deleted each other's working copies and edited the same files. Rob's words: "It's like a single person asks me to review their PR and then I hand off each fix to different people rather than giving feedback to the original author."

The change uses four words:

- A **comment** is Rob's words about a selection. Each comment starts a **chain**, which holds the comment and every reply to it.
- A **request** is a comment Rob confirmed with Request change.
- A **round** is the requests one press of Send changes sends.
- The **author** is the T3 thread that wrote the review. Feedback goes back to it.

A chain is stored as a dive is. A `chain` row holds what the chain is about, and a `chain_entry` log holds Rob's words and the agents' replies. A request's entry carries its round, and an entry with none is in the open round. Only a chain's approval is stored. A chain's four states, under Comment chains above, are worked out from the entries, the rounds and what T3 says of an Ask's thread, by `chainState` in `machines.ts`. The review stores which thread is its author.

### 2. Send changes sends one round to the author

- The header has Send changes beside the window's minimise, maximise and close buttons, and a dropdown next to it. The button counts the requests in the open round, and it is off when there are none.
- The dropdown lists the open round's requests, each under its item's title. A row opens its chain. Rob can take a row out of the round, which leaves it a plain comment.
- Send changes sends the round to the author as one message through `t3 thread send`. The message names the round and tells the agent to run `review context`.
- After a send the round moves to an Underway section of the same dropdown, and the list above it is empty again. A request Rob makes while a round is underway joins the next round.
- A sent chain folds to its marker until the author replies, so the margin is free for new comments.
- Rob can send the next round while one is underway. T3 queues it behind the run in progress.
- While a round is underway the app asks T3 for the status of the author's thread, as it does for a dive. Underway says at work, stopped with requests still unanswered, or failed, with Retry.
- When T3 no longer has the author's thread, or the review has none, Send changes starts one thread for the round. That thread is the author from then on. The bridge's `send` says when T3 no longer has a thread, from T3's own words for it.
- The review stores its author. A review written before v0.3 takes the newest thread that wrote it. An author Rob closed in the app is still the author.
- A request made from a chain carries the chain's earlier words to the author.
- A request in a round that is underway is working. A chain whose round failed or stopped with no reply is open again, and says what happened, with Retry.
- A round's commits land on the tip. `review context` names the checkout that has the tip out, as it does for a thread on the tip branch. Send changes is off, with a hint, while no checkout has it.

### 3. The author answers every request

- `review context` gives the author the round: each request with its item, its selection and its chain.
- The author groups the requests by the files they would change. Requests that touch the same files go to one subagent, and at most three subagents run at once.
- The author checks each subagent's work itself, runs the project's checks, and commits. Each commit names the chain it answers in a trailer, `Review-Comment: <review id>/<chain number>`. The review's id is in it because one repo can hold several reviews.
- The author then rewrites every item that reads behind the code, whether this round's commits left it there or earlier ones did.
- The author replies on every request with `review reply`. A reply says what changed and why, as in "I've changed X so that Y", or says "Not changed" and gives the reason.
- A round is finished when every request in it has a reply and no item reads behind the code. Until then `review context` names each request with no reply and each item still behind.
- A reply shows in its chain and opens the chain from its marker.
- A reply draws the `style` warnings an item's words draw, and is never refused for them.

### 4. Secondary changes are read from git

- The app reads each commit's `Review-Comment` trailer from git, with the files the commit changed.
- Every other item that lists one of those files gets a line under its banners, "Changed for a comment on `<item>`", which opens that chain.
- The chain lists those items under the author's reply.
- None of this depends on what the agent wrote in its reply.

### 5. Ask is answered in the chain

- A comment's box, a chain's box for Rob's next words and the box in Comments have two confirm buttons, Ask and Request change.
- Ask starts a T3 thread titled `COMM - ` and the start of the comment. The thread reads the code, answers with `review reply`, and settles itself, as a dive's thread does.
- The answer shows in the chain. Rob doesn't open the thread to read it.
- A chain has one such thread at most. A later Ask in the same chain is sent to it, T3 runs it as that thread's next turn, and the thread settles itself again once it has answered.
- An Ask thread changes no code and no item.
- An Ask being answered is working. A chain whose Ask failed or stopped with no reply is open again, and says what happened, with Retry.
- T3 has no command that opens a side chat from the author's thread, so an Ask has a thread of its own.

### 6. A chain can start a disposable thread

- Discuss in T3 on a chain starts a T3 thread titled `DISP - ` and the start of the comment. Its first message carries the item, the selection and the chain so far.
- The chain shows Open in T3 for it.
- The thread is for talk. It writes no item, and what Rob decides there reaches the code through a request he writes in the app.
- Rob settles a disposable thread himself in T3 when he is ready. The app never settles one. It is stored on its chain, apart from the review's threads, so settling the review sends it nothing.

### 7. The app checks a thread that asked for no worktree

- An Ask thread, a disposable thread and a dive's thread start with no `--worktree`. The CLI has no flag that refuses one, so T3's own default decides.
- The `thread show` the app already runs returns `worktreePath`. When it is set for such a thread, the window says once in each run of the app that T3 gave the thread a worktree, and names the T3 setting that stops it, `defaultThreadEnvMode`.
- Rob sets his T3 project's default to `local`, which stops it there. The check stays for the next project and the next T3 update.

### 8. A finding no longer starts a thread

- The verdict bar loses its composer and its worktree or tip switch. It keeps its navigation and approve buttons and nothing else. The Comments box at the foot of the item takes the composer's place.
- `review import --verdicts` brings a Needs change note in as a request about the whole item, in the open round. It was a draft in the composer.
- Threads at the foot of the item page lists only the threads the item already has. Each keeps its line until it is closed.
- Dives stay as they are, each with a T3 thread that settles itself.

### 9. The author does the review's other work

- The thread that writes a review starts as it does today, and it is the author.
- Update all becomes Sync, a sync Rob runs by hand. It stays in the review sidebar above Overview. It shows while an item reads behind the code or a changed file has no item, with the count of both. It counts an item behind the code whether or not an old thread is open on it.
- One press of Sync sends the author one message through `t3 thread send`. The message asks it to bring each such item up to date and to cover each such file. Sync starts no thread, and it replaces the overview's thread to cover new files.
- Sync is for code that moved outside a round. Rob may commit to the tip himself, and a colleague may push to a branch under review. A round needs no Sync after it, since part 3 has every round bring each item behind the code up to date before it finishes.
- The banner on an item that reads behind the code keeps its words and loses its action.
- Tightening the review is one message to the author, and starts no thread.
- The overview's composer becomes a comment about the whole review, with the same two buttons. A request made there joins the open round.

### 10. A review lists its comments

- The review sidebar has Comments after the chapters, at the end of the review. It opens a page that lists every chain of the review under its item, in the review's order.
- A row shows the chain's state, Rob's words and the latest reply. A chain made in a diff also shows its file and lines. A row opens the chain on its item.
- A removed item's chains are listed too, and say their item was removed.
- The overview shows how many chains are in each state: open, working, waiting and approved. A count opens the Comments page with only that state's chains showing.
- Every review has the page and the counts. Most of what Rob reviews is an agent's work, and the counts say what is at work, what waits on him and what is done.
- On a review of a colleague's branch, this page is how the comments leave the app. Rob reads them here and writes them on the pull request himself, and Send changes goes unused.
