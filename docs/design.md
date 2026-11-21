# Review Assistant v0.1 design

This is the contract the code builds against. `src/core/types.ts` holds the same contract as types. When code and this file disagree, fix the code or change this file in the same commit, and say why.

The sections below describe the code as it is. [Decided for v0.2, not yet built](#decided-for-v02-not-yet-built) lists the changes that are settled and still to land.

## What it is

A review is a guide to everything on one branch (the **tip**) that is not yet on another (the **base**): chapters of **items**, each one behaviour or decision Rob can say yes or no to. An agent writes the items once. After that the review is a living overview:

- Diffs, line counts and the file map are read from git every time, never stored.
- Rob approves an item, or starts a **thread** from it. A thread is a T3 Code thread whose first message names the item. It replaces the "Note for Claude" box and the Needs change button of the published guide this app grew from.
- The app starts the thread and learns nothing more about it from T3. Rob follows the thread in T3. The item shows one line for it: the branch it owns and what git knows of that branch.
- When the agent changes the code, it rewrites the item's words through the `review` CLI, and the window gets the change at once.

Review Assistant is built on the shape of Brainstorm, a sibling app: Electron main, a local HTTP server with SQLite, a React window, a CLI for agents, a skill that teaches agents the CLI, and one bridge file over the `t3` CLI.

## Process topology

| Process | Owns | Talks over |
|---|---|---|
| Electron main (`src/electron/main.ts`) | Starts the server in-process and opens one frameless window. The only file that imports `electron`. | Imports `startServer` from `src/server` |
| Server (`src/server`, plain Node) | HTTP API, SQLite, the blob store, the tracker that watches git, git reads, the T3 bridge, static serving of the renderer | HTTP on 127.0.0.1 |
| Renderer (`src/renderer`, React) | Everything Rob sees | `fetch` to `/v1/ui/*` with the UI token, plus SSE on `/v1/ui/events` |
| `review` CLI (`src/cli`, plain Node) | Args, defaults, reading and writing the working copy, uploading images, starting the app | `fetch` to `/v1/agent/*` with the agent token |

`node dist/server/headless.js` runs the server with no window, for tests and for Playwright in plain Chromium.

**Window security** is Brainstorm's: `contextIsolation`, no `nodeIntegration`, `sandbox`, no preload. Electron loads `http://127.0.0.1:<port>/#ui=<uiToken>`; the page takes the token from the hash and wipes it. Links to other origins (a T3 thread) open in the browser. The window never navigates off the server's origin.

**API security** is Brainstorm's: bound to 127.0.0.1 on a random port, `Host` and `Origin` checked, `/v1/agent/*` behind the agent token and `/v1/ui/*` behind the UI token, compared in constant time. The tokens are separate so an agent can't approve an item or start a thread as Rob.

**App data.** `REVIEW_HOME` overrides the default `%APPDATA%\review-assistant\`. It holds `review.db`, `blobs\<sha256>` (one file per image), `api.json` (`{ port, agentToken, pid, version, startedAt }`, written atomically) and `server.log`. The UI token is never written to disk.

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

Git results are cached by the resolved commits, so a view that changes nothing runs no `git diff`. Only an answer is cached: a `git merge-base` that fails is asked again, and is told apart from two commits that share no history, which is its exit code 1. When git can't answer (the repo moved, a ref was deleted), `GitState` is `unavailable` with the reason, the file map is empty, and approvals and freshness read as they last were (`unknown` freshness, approvals never stale).

## Threads

Rob starts a thread from an item, or from the review as a whole. Each has a **mode**, chosen in the composer and remembered:

- **Own worktree** (default): `t3 thread start --worktree <tip> --branch review/<review>/<item>-<n>`. Threads on different items can run at once. The thread owns that branch, and its line says what git knows of the branch against the tip (`BranchWork`): `empty` with no commits yet, `ahead` with how many commits and the files they change, `merged` once the tip holds its commits, or `missing` when git no longer has the branch.
- **On the tip branch**: no `--worktree`. The thread runs in the project folder, and `review context` tells the agent which checkout has the tip branch out. Offered only when some checkout has it (`ReviewView.tipCheckout`).

The bridge (`AgentBridge`) has two methods. `start` starts a thread with a folder of the repo as the CLI's working directory and `.` as the project, so no path reaches a command line. Ref names are checked against `REF_PATTERN` first. `link` runs `t3 thread show <id> --json --messages 1` and reads `thread.link`, which counts only when it is an `http://` or `https://` address, since the window passes nothing else to the browser and any other string would be a dead button. The service asks for a thread's link after its start succeeds, or when an agent attaches it with `review new --thread`. It asks in the background, so `review new` answers before T3 does. It stores the link on the thread's row, for Open in T3, and that is all the app asks T3 about a thread. A show that fails or can't be read leaves the link empty, and the start still counts.

The app asks again each time it starts. When the service opens (`Reviews.open`), one pass in the background takes each thread that has a T3 id and no link, leaving out archived reviews and threads stored as `closed`, and asks T3 about them one at a time. A link T3 gives is stored and the window is told, and a show that still gives none changes nothing. So a show that failed or timed out, an app that quit before it stored the answer, and a thread that came from v0.1 without a link each get theirs at a later start. Nothing asks in between, and the open doesn't wait for the pass.

T3 knows a project by a folder, and nothing the app can read says which of a repo's folders that is; a bare repo has no folder of its own to be one. So a start is tried from each likely folder in turn: the one that worked last time, the repo's own folder, the checkouts that have the base and the tip out, then the checkouts beside a bare repo. T3 refuses a folder it doesn't know at once and starts nothing, and the next is tried. When none is known the start fails, and its line says to add one of the repo's folders as a project in T3 Code.

**The first message** (`formatThreadMessage` in `machines.ts`):

```
[review] review r_8f2k3a · thread 4 · item search-back-position
Back still jumps to the top when a filter is on. Keep the place there too.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

The scope after the last `·` is `item <id>`, `generate`, `cover` or `review`. A third line names `REVIEW_HOME` when the app runs on a home other than the default.

**Stored and derived.** A thread's row stores one of four states: `starting`, `start_failed`, `started` or `closed`. A start, Rob and the removal of the thread's item change it. The app never writes a thread's state because of what git says.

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
- Rob's Close stores `closed`. Rob's Reopen stores `started`, or `start_failed` when T3 never gave the thread an id, and reads no git. Reopen shows only on a thread stored as `closed`. A reopened thread whose branch is merged reads `merged`.
- Approving an item, and removing an item, store `closed` on every thread of the item that isn't already stored as closed, including one that reads `merged`. Such a thread never comes back by itself.
- An agent may still be at work in a thread that is stored as `closed`. `review context` tells it so (`AgentThread.closed`). An item it then commits from a worktree thread's branch reads `behind`, because only a thread stored as started makes an item `pending`. The skill tells it that this is expected, to finish what it was asked without committing again, and to say in its reply that the thread was closed.
- A thread whose item was removed stays closed. Its line shows nowhere once the item is gone, so only a page that is out of date can ask to reopen it, and the app refuses with `invalid_action`.
- Rob's actions on one review run one at a time, in the order they arrive (a queue per review in `act`). An approval waits on git before it writes, and a reopen sent just after it must not be written first and then closed by it. `check` is the one action outside the queue. It only reads git, so it runs at once, and a Close, a Reopen, a rename or a draft never waits behind a slow one.
- A worktree thread's branch is measured from the commit T3 cut it from (`thread.start_sha`). When a start succeeds the app stores the thread as started with the id T3 gave, and only then reads that commit, from the oldest entry of the branch's reflog, because by then the tip may have moved and the agent may have committed. Where git keeps no reflog for the branch, as a bare repo may not, it takes the commit the branch is at. Until git answers, the branch is measured from the tip's commit from when Rob asked for the thread. That commit stands if git doesn't have the branch yet, or if the app closes before git answers.
- A thread whose branch was merged and then deleted reads "branch gone" and stays open, since git can no longer say the branch was merged. Rob closes it.
- The app can't say more to a thread. Rob does that in T3.
- Closing a thread never touches T3 or git. Its branch and worktree stay.
- Any number of threads can be open on one item.
- A start still in flight when the app closes reads as failed on the next open, with a note to look in T3 before retrying, since T3 may have started it. A start that T3 answered with a thread is no longer in flight. The id T3 gave is stored before the app asks git or T3 anything more, so the thread is still stored as started on the next open and has no Retry.
- A thread that has a T3 id and no link has no Open in T3. The app asks T3 for the link again each time it starts, unless the thread is stored as `closed` or its review is archived.
- The New review dialog's thread writes no code, so it runs in the project folder when that has the tip out, and in a worktree of the tip otherwise. A thread an agent attaches with `review new --thread` is recorded as working on the tip, and the app asks T3 for its link as it does for a thread it started.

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

## The agent-facing contract

### Working copy

`review pull` writes it and `review commit --from` reads it.

```
<dir>/
  .gitignore                    "*", written by pull, ignored on commit
  GUIDE.md                      generated format reference, ignored on commit
  review.json                   { "format": 1, "review": "r_8f2k3a", "title": "…", "base": "main", "tip": "ui/refresh",
                                  "chapters": [ { "n": 1, "title": "Search", "blurb": "…" } ],
                                  "items": [ "colours-by-job", "button-one-shape" ] }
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

Rules (each failure is an `Issue` keyed by file):
- Item ids are kebab-case (`^[a-z][a-z0-9-]{0,63}$`). An image name is a bare file name with one of the extensions above.
- Every image an item names exists in its folder (`missing_image`), and every image file is named by its item (`unused_image`, a warning). Any other file is `unexpected_file`.
- An item's `chapter` is one of `review.json`'s chapters (`unknown_chapter`).
- `review.json` names this review (`review_mismatch`). Its `title`, `base` and `tip` are informational: a commit never changes them.
- `files` paths are repo-relative with forward slashes. A path the diff doesn't change is a `file_not_in_diff` warning, and an item with none is a `no_files` warning.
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
review import   <guide.html> --project <path> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
```

- **Startup** is Brainstorm's: read `api.json`, check `/health`, else start the app detached behind `start.lock` and wait up to 20 s. `REVIEW_APP=headless` starts `node dist/server/headless.js` instead.
- **`--thread`** defaults to `$T3CODE_THREAD_ID`. A commit without a thread is accepted and credited to no thread.
- **`--project`** defaults to the current folder. The server resolves it to the repo's main checkout.
- **`new`** makes an empty review and, with a thread, records that thread as its `generate` thread. The New review dialog does the same from the window and starts the thread itself.
- **`context`** prints the review, its refs as they resolve now, the calling thread's record (scope, mode, branch, Rob's message, and whether it is stored as closed), the item in scope with its files as the diff has them, the uncovered files, and `next`, the exact commands to run. For a worktree thread it says to commit on the thread's branch and not to merge unless Rob asks; for a tip thread it names the checkout that has the tip. For a closed thread it says so, and that an item committed from a worktree thread's branch then reads behind the code.
- **`pull`** with no `--item` writes every item; with some, only those. It refuses a non-empty directory that isn't a working copy of the same review, then replaces `items/` wholesale.
- **`commit`** hashes each image, asks the server which hashes it lacks, uploads those, then sends the text files and the hashes. The words are stamped with the fingerprint of the committing thread's branch (a worktree thread) or of the tip, so the agent commits its code with git before it commits the item. An item thread that commits its own item unchanged marks the words current again without writing a revision: the agent's way of saying they still hold.
- **`import`** reads a guide published before the app existed (`src/core/importArtifact.ts`), uploads its images and makes a new review. It never touches an existing one. The images are read from beside the HTML file; one that is missing is a usage error unless `--allow-missing-images` drops it from its item. `--base` and `--tip` name the branches the guide's two commits were on (the commits themselves otherwise), and need not resolve. `--verdicts` is `{ "<item-id>": { "state": "approved" | "changes" | "none", "note": "…" } }`: an approval is kept, stamped with the item's fingerprint at the guide's tip commit, and a note becomes the item's draft in the composer. An item's files are its own list joined with the files the guide's file map gave it.

### HTTP

Agent routes, `Authorization: Bearer <agentToken>`:

| Route | Body or query | Answers |
|---|---|---|
| `POST /v1/agent/reviews` | `{ title, base, tip, thread, path }` | `NewReviewResult` |
| `GET /v1/agent/reviews` | `?path=` | `ReviewListing[]` in that folder's project |
| `GET /v1/agent/reviews/:id/context` | `?thread=&item=` | `AgentContext` |
| `GET /v1/agent/reviews/:id/pull` | `?item=a&item=b` | `PullResult` |
| `POST /v1/agent/reviews/:id/validate` | `CommitInput` | `CommitResult`, nothing written |
| `POST /v1/agent/reviews/:id/commit` | `CommitInput` | `CommitResult` |
| `POST /v1/agent/reviews/:id/remove` | `{ thread, items }` | `{ removed: ItemId[] }` |
| `POST /v1/agent/blobs/missing` | `{ hashes }` | `{ missing: BlobHash[] }` |
| `POST /v1/agent/blobs/:hash` | raw bytes, `content-type` the image's | `{ hash }`; refused when the bytes don't hash to it |
| `GET /v1/agent/blobs/:hash` | | the bytes |
| `POST /v1/agent/import` | `ImportInput` | `ImportResult` |

Window routes, `Authorization: Bearer <uiToken>`:

| Route | Body or query | Answers |
|---|---|---|
| `GET /v1/ui/reviews` | | `ReviewListing[]`, archived included |
| `POST /v1/ui/reviews` | `NewReviewInput` | `{ review }` |
| `GET /v1/ui/reviews/:id` | | `ReviewView` |
| `GET /v1/ui/reviews/:id/items/:item` | | `ItemView` |
| `GET /v1/ui/reviews/:id/diff` | `?path=&thread=` | `FileDiff` |
| `POST /v1/ui/reviews/:id/actions` | `RobAction` | `ReviewView` |
| `GET /v1/ui/blobs/:hash` | | the bytes, cacheable forever |
| `GET /v1/ui/repo` | `?path=` | `RepoInfo` |
| `POST /v1/ui/pick-folder` | | `{ path }` |
| `GET`, `POST /v1/ui/prefs` | `UiPrefsPatch` | `UiPrefs` |
| `GET /v1/ui/about` | | `AppAbout` |
| `POST /v1/ui/skill/install` | | `SkillInstall` |
| `GET /v1/ui/events` | | SSE: `event: review` with `{ review }`, `event: reviews` with `{}` |

`GET /health` needs no token and answers `{ pid, version }`. Images are fetched with the bearer header and shown as object URLs, since an `<img>` can't send one. An SVG is only ever shown through `<img>`, never inlined, so a diagram can't run script in the window.

## Storage (`node:sqlite`, `PRAGMA user_version` migrations)

```sql
project(id TEXT PRIMARY KEY, repo_git TEXT NOT NULL UNIQUE, repo_path TEXT NOT NULL, name TEXT NOT NULL, created_at TEXT NOT NULL)
review(id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project, title TEXT NOT NULL, base TEXT NOT NULL, tip TEXT NOT NULL,
       created_at TEXT NOT NULL, archived_at TEXT)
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
     created_at TEXT NOT NULL, closed_at TEXT, active_at TEXT NOT NULL, link TEXT, PRIMARY KEY(review_id, n))
blob(hash TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL)   -- the bytes live in blobs\<hash>
ui_pref(key TEXT PRIMARY KEY, value_json TEXT NOT NULL)
```

`item_revision.content_json` is an `ItemContent<StoredImage>`. A removed item keeps its revisions and loses its `item` row. `thread.start_sha` is the commit a worktree thread's branch was cut from, which tells a branch with no commits yet (`empty`) from one whose commits the tip now holds (`merged`). `thread.state` is one of the four stored states, and holds nothing git said: whether a started thread's branch is merged is read from git each time. `thread.link` is the thread's page in T3, an `http://` or `https://` address as T3 gave it when the app asked, and null while T3 has given none. A null link on a thread that has a T3 id is asked for again at each start of the app, unless the thread is stored as `closed` or its review is archived. The migration to version 2 keeps a link the old snapshot held only when it is such an address.

The schema is at version 2. Before a migration changes a database that already holds data, the app saves a copy of it as it was beside it, as `review.v<old version>.db` or the first `review.v<old version>-<n>.db` that no file has. If the copy can't be written the app doesn't migrate, and the open fails saying so. Each migration runs in one transaction, so one that fails part-way leaves the database at the version it had. It also refuses at startup to open a database whose version is newer than the build knows.

Each actor writes its own rows. An agent's commit writes `chapter`, `item`, `item_revision` and `blob`, and its removal of an item stores `closed` on the item's threads. Rob writes `verdict`, `draft`, `thread` (start, close, reopen), `review` (refs, title, archive) and `ui_pref`, and his approval stores `closed` on the item's threads. A start writes what T3 answered to the thread's row, and the pass that asks for missing links as the app starts writes `thread.link` alone. Git writes nothing: the tracker and every read only read it.

## Server modules

- `src/core/` is plain Node with no Electron and no HTTP.
  - `types.ts`: the contract.
  - `machines.ts`: the rules as pure functions (`threadPhase`, `isOpen`, `approvalOf`, `freshnessOf`, `itemStatus`, `tally`, `nextUnreviewed`, `formatThreadMessage`, `threadBranch`, `threadTitle`). The window imports them too, so both derive the same words from the same facts.
  - `git.ts`: every `git` call, and the fingerprint.
  - `workingCopy.ts`: `item.json` and `review.json` in both directions, the content hash, and `GUIDE.md`.
  - `store.ts`: SQL only, private to the service.
  - `reviews.ts`: the `Reviews` service. One method per agent command, `list`, `view`, `item`, `diff`, `act`, `newReview`, `importReview`, `prefs`, `setPrefs`, `tick` and `subscribe`.
  - `bridge/t3.ts`: the only file that knows the `t3` CLI. It starts a thread and reads its link. `docs/t3-cli.md` records what it relies on.
  - `importArtifact.ts`: reads a published guide's HTML into a working copy.
  - `prefs.ts`: the `ui_pref` rows and Settings.
- `src/server/http.ts`: auth, Host and Origin checks, body parsing into domain types, `Failure` to HTTP status, SSE, blobs, static files.
- `src/server/index.ts`: `startServer({ home, bridge, git, trackerMs, pickFolder, skill, onSettings })`.

## Renderer

Brainstorm's shell and kit: Vite, React 19, Tailwind v4, shadcn components in their Base UI flavour under `src/renderer/components/ui`, the tokens of `src/core/design.ts`, light and dark by `prefers-color-scheme`. A frameless window whose header is the drag region, a quiet sidebar on the app background, and the main panel as an inset rounded card.

- **Home.** With no review open: every review as a card grouped by project, with its progress, how many of its threads couldn't start ("1 couldn't start"), how many are open ("2 threads open"), and how long ago it moved. A review with no items yet says "A thread was started to write it" when one was. The app sidebar's row for a review shows its title and how long ago it moved, with a mark when a thread of it couldn't start. A New review button opens a dialog: a repo folder, a title, base and tip refs from the repo's branches, and what to attend to. It starts the T3 thread that writes the review.
- **Review sidebar.** "All reviews" to go back, Overview, then two tabs.
  - **Review items** is an accordion of the chapters (`SidebarMenu` rows over the kit's `Collapsible`). A chapter's row has its number, its title, how many of its items are approved, and the mark of a thread inside it (one that couldn't start, else one that is open), so a shut chapter still says there is a thread in it. One chapter is open at a time: the chapter of the item on the page, which opens as Rob arrives in it by a click, J and K or Next unreviewed. On the overview every chapter is shut, so the list is the whole review at a glance. The open chapter's items sit indented under a rule (`SidebarMenuSub`, its `tall` rows running to two lines), each with its status mark, the one on the page filled with the selection tint and kept in view. The open chapter's row sticks to the top of the list while its items scroll. The list has no filters.
  - **Files** is the tree of changed files, each folder rolled up, turning green as the items covering a file are approved; uncovered files are marked. It sits under a row of filter chips that show their counts without opening anything: All files, Not yet approved and No item covers.
- **Header.** The project and review as a breadcrumb, the refs, a progress meter (approved, in a thread, changed, not reviewed), and Next unreviewed.
- **Overview.** The review's numbers, the review's open threads with the review's own closed and merged threads folded under them, uncovered files with "Start a thread to cover them", a card per chapter, and a composer for a thread about the review as a whole. A review with no items shows "Start a thread to write it", and keeps showing it once a thread was started, above a threads block headed "A thread was started to write this review". The uncovered files likewise keep their action and add "A thread was started to cover them." The app says what it did, since it can't tell whether the agent is still at work. Each open thread is the line the item page shows, under the name of its item or of what it is for. An item's title above the line opens the item and stands in for the thread's own, so the line starts at "owns changes on branch" or "works on". A thread about the whole review keeps its quoted title. Under the open lines, "N closed threads" folds away the threads about the whole review that are closed or merged, each the same line, with Reopen on the closed ones. An item's closed threads are on the item's page.
- **Item page.** The guide's sections in the guide's order: the summary with its tags, What you ruled, Before and after, How it fits together, The code that carries it, For and Against, Questions for you, Tests behind it, Files this item touches, then Threads, with one line for each of the item's open threads. A stale approval or a description behind the code shows as a banner with one action.
- **A thread's line** (`ThreadLine` in `Threads.tsx`) is the one component that shows a thread, at the foot of an item page under Threads and on the overview.
  - A worktree thread reads `Thread "<title>" owns changes on branch <branch>`, then what git knows of the branch: "no commits yet", "N commits ahead of `<tip>`", "merged" or "branch gone". A thread on the tip branch reads `Thread "<title>" works on <tip>`.
  - Then Open in T3, only when the row has a link, and Close while the thread is open. Each button's accessible name says which thread it acts on, as in `Close thread "<title>"`.
  - A branch that is ahead has a small disclosure that lists its files, each with Full diff, which opens that file's diff against the tip in the viewer.
  - A start on its way reads `Thread "<title>" is starting in T3`. A start that failed shows its error, with Retry and Close.
  - Threads that are no longer open sit behind "N closed threads", at the foot of the item page and of the overview's Threads block. A closed thread is the same line with Reopen. A merged thread is the same line ending "merged", with Open in T3 and neither Close nor Reopen, since it is open again by itself once its branch is ahead of the tip.
- **Verdict bar**, sticky at the foot of an item: the thread composer (a message box, the worktree or tip switch, Start thread), then Previous, Approve, and Approve and next.
- **Viewer.** A panel on the right, resizable, holding one screenshot pair (before, after, both; fit or actual size) or one file's diff (side by side or unified, wrap, changed parts of a line marked). `[` and `]` step through the item's screenshots or files.
- **Keys.** `A` approve and go on, `J` / `K` next and previous, `N` next unreviewed, `T` focus the composer, `B` flip before and after, `Esc` close the viewer, Ctrl+Enter send.
- **Live.** The window refetches the review list on each `reviews` event, and the open review and item on each `review` event that names it, and both when the stream reconnects.

## Verification

- **Fake T3.** `test/fake-t3/` is a stand-in for the `t3` CLI, driven by a JSON state file named in `REVIEW_FAKE_T3_STATE`. `control.mjs` reads what it started, makes its commands fail, and holds them back.
- **Unit tests** (`vitest`) cover `machines.ts`, `git.ts` against a temp repo, `workingCopy.ts`, `importArtifact.ts`, the bridge against the fake T3, the migration of a version 1 database with the copy it keeps and every row it had no business with left as it was, a migration that fails part-way, the refusal of a newer one, the window's alerts (`notify.ts`), and the service through its HTTP routes with a fake bridge.
- **`npm run verify:1`** drives the built CLI and the headless server against a temp repo and the fake T3: new, pull, commit, context, and a thread from its start, through a commit on its branch and the merge after which it reads merged, to a new commit that opens it again by itself. T3 stops answering once the thread has started, and the rest still holds.
- **`npm run verify:2`** opens the Electron app on a temp home with a seeded review, starts a thread from an item, commits on its branch and merges it as an agent would, checks that the thread then sits behind the closed fold reading merged with neither Reopen nor Close, and that the item reads as behind the code, commits on the branch again and sees the thread back among the open lines without a click, deletes its branch, and approves. It then starts a thread to cover the uncovered files, closes it and reopens it from the overview's fold, and makes a review with no items, reading what the window says of each. It saves screenshots to `test-results/`.
- **`npm run seed`** opens the app on a temp home with a demo review, for looking at the window.
- **A screenshot fixture** is kept on Rob's machine and out of git, because its content is made from a real published guide: `src/renderer/fixture.ts` (an in-memory server the window loads for `#fixture`), its content `src/renderer/fixture-data.ts`, and the scripts `scripts/verify/shots.mjs` and `scripts/verify/make-fixture.mjs`. It reaches states the seed doesn't, such as git unavailable. A copy without those files says so when asked for `#fixture`.

## Decided for v0.2, not yet built

Rob settled these changes on 2026-11-20. Each numbered part lands as one commit. That commit moves its part into the sections above and deletes it here. The commit that lands the last part removes this section and changes the title to v0.2.

Why they exist: an item was hard to read. Every section was open, the questions and costs sat halfway down the page, and nothing held an agent to a length. A question about an item needed a new conversation.

### 2. A review is settled, and a settled review can be deleted

Settle replaces Archive.

- Settled reviews sit in a Settled group on Home and in the sidebar. Bring back restores one.
- Settling closes the review's open threads in the app.
- Settling sends each started thread that Rob had not closed one message through `t3 thread send`. Its first line ends `· settled`, and the skill tells the agent to settle its own T3 thread and stop. The app can't settle a T3 thread itself, because the `t3` CLI has no command for it.
- The confirm dialog warns when an open thread's branch has commits the tip lacks: "2 threads have branches that aren't merged into `<tip>`". Settling never touches git.
- A settled review is frozen. The app stops asking git about it, and its approvals read as they were given.
- A review's card suggests settling when every item is approved and the tip is an ancestor of the base: "Merged into `<base>` · Settle". The app never settles a review by itself. A squash merge leaves the tip off the base's history, so the card can't see one.
- Delete is offered only on a settled review, behind a confirm dialog that names the review. It removes the review's rows and each image no other review uses. It never touches git or T3.

### 3. An item reads top down

An item page has a skim layer and, under it, folds that start shut. No field is new: the layout draws on what `item.json` already holds.

The skim layer, in order:

1. The banners for a stale approval and for words behind the code.
2. The title and the tags.
3. The summary.
4. The first screenshot pair. A visible item with no screenshot shows its `noShots` reason here.
5. **Needs you**: the `open` questions, each with Answer. Left out when there are none.
6. **Risk**: the first two `cons`. The skill tells the agent to put the costliest first.

The folds, in order: What you ruled, Before and after (the pairs after the first), How it fits together, The code, For and against, Tests, Files, How it got here.

- A fold shows a one-line preview while shut, such as "2 tests · 1 checked by mutation".
- A section with nothing in it is left out.
- The app remembers which folds Rob opens, by kind, in `ui_pref`. A fold he opens on one item is open on every item.

`review validate` and `review commit` warn about length and voice. The warnings never block a commit.

- `over_limit`: a title over 90 characters, a summary over 3 sentences, more than 3 `open` questions, or more than 3 `excerpts`.
- `style`: an em dash, an en dash used as a dash, a curly quote, a word on the banned list, or a bold label that opens a line.
- The checks read every prose field. They skip `quotes[].answer`, which holds Rob's exact words, and they skip code.
- The skill gains `references/voice.md`, which holds the rules an agent writes to. The banned words live in code, and `npm run lint:skill` fails when `voice.md` names a different list.

### 4. A review has a reading order

`review.json` gains an optional `path`: the order to read the items in, as groups that each say why their items belong together.

```json
"path": [
  { "why": "Data model comes first", "items": ["orders-schema", "orders-migration"] },
  { "why": "Same failed-save path", "items": ["order-save-banner", "order-save-retry"] }
]
```

- A group can hold items from any chapter. Chapters stay as they are.
- A `why` of more than 5 words is an error. So is an item in two groups, and an id the review doesn't have.
- An item in no group is a warning. The window shows it in a last group, "Not placed yet".
- A commit that leaves `path` out keeps the stored one. `review.json` stays at format 1.
- The agent that writes a review writes the `path` last, when every chapter exists. A `cover` thread places each item it adds.
- The sidebar has an In order toggle beside Review items and Files. It shows only on Review items. With it on, the accordion's groups are the path's groups, and each group's row is its `why`.
- The toggle is off and disabled while the review has no `path`, with the hint "This review has no reading order yet".
- With In order on, Next unreviewed, `J` and `K` follow the path.
- The overview offers a thread when the review has no `path` or has items with `over_limit` or `style` warnings: "38 items need tightening, and there is no reading order". That thread has the purpose `tighten`. It rewrites those items to the limits and the voice rules, then writes the `path`. It writes no code, so it starts the way a `generate` thread does. Rob's approvals survive it, because an approval is tied to the item's files and not to its words.

### 5. Rob asks about an item where he reads it

A dive is a question Rob asks from a selection on an item page. A new T3 thread answers it, and the answer lands in the section he selected in.

**Starting one.**

- Rob selects prose or code inside one section of an item page. A pill reading "Dive deeper" shows centred under the selection. `D` does the same. A selection across two sections belongs to the section it starts in.
- A selection inside a landed dive starts a dive nested in that one.
- Every dive, nested or not, starts its own T3 thread. The thread runs with no worktree, in the checkout that has the tip out, or in a worktree of the tip when no checkout has it.
- The thread's title is `DEEP_DIVE_<chapter title> - <item id>`, with a number after it from the item's second dive on.
- The first message ends `· dive item <item>` and quotes the selection. `review context` gives the agent the item, the section, the selection, and every dive this one is nested in.

**The conversation.**

- A chat window opens where the pill was, with a text box that works at once.
- The agent asks with `review ask <review> <question> --option <text>...`. The window shows the options as buttons. The app holds the question, so it never reads a T3 message.
- Rob's choice or his typed words go to the thread through `t3 thread send`. Words he sends before the agent asks reach the agent as its next turn.
- The agent asks again, or lands the dive with `review dive <review> --from <dive.json>`.
- After Rob's last answer the window shrinks to a row where the dive will land. An unfinished dive waits there, on any later visit, until Rob answers or discards it. The row reopens the chat.
- The sidebar marks an item that has a dive waiting on Rob.
- Any number of dives can be in progress at once.
- Discard sends the thread a message whose first line ends `· dropped`. The agent settles its thread and stops.
- For a dive in progress the app asks T3 for the thread's status, and only its status, every 3 seconds. A run that failed, or that ended with no question and no dive, shows on the row with Open in T3, Retry and Discard.
- The questions and answers are not kept once the dive lands. The dive links to its thread.

**A landed dive.**

```json
{
  "topic": "No-reason failures",
  "answer": "The banner falls back to \"Couldn't save the order\", because reasonOf returns null for an error with no body.",
  "detail": "Optional. Paragraphs, lists, inline code and code blocks.",
  "snippets": [{ "file": "src/orders/saveFailure.ts", "caption": "The fallback branch", "code": "return reason === null ? …" }]
}
```

- It shows at the foot of its section as a fold, "Deeper dive: `<topic>`", shut by default. Open, it shows the selection as a quote, then the answer, the detail and the snippets.
- `over_limit` warns for a `topic` over 6 words, an `answer` over 2 sentences, a `detail` over 150 words, or more than 2 `snippets`. The `style` checks apply.
- A snippet shows the code as the tip has it. Its file opens the full diff when the review's diff changes that file.
- The agent settles its own T3 thread once `review dive` succeeds.
- A dive lives apart from the item's words, keyed by item, section and the dive it is nested in. A rewrite of the item never touches it.
- A dive records the fingerprint of the item's files when it landed. When that differs from the tip's, the dive reads "Written before the code changed" and offers Ask again, which starts a new dive with the same selection and topic.
- A bin button in the dive's header removes it and every dive nested in it, with Undo for a few seconds.
- A section left with nothing but dives still shows.
- A fold's preview counts its dives.
- Dives exist on item pages only. An agent that rewrites an item does not see them.
- Settling a review discards its dives in progress.
