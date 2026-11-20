# Review Assistant v0.1 design

This is the contract the code builds against. `src/core/types.ts` holds the same contract as types. When code and this file disagree, fix the code or change this file in the same commit, and say why.

## What it is

A review is a guide to everything on one branch (the **tip**) that is not yet on another (the **base**): chapters of **items**, each one behaviour or decision Rob can say yes or no to. An agent writes the items once. After that the review is a living overview:

- Diffs, line counts and the file map are read from git every time, never stored.
- Rob approves an item, or starts a **thread** from it. A thread is a T3 Code thread whose first message names the item. It replaces the "Note for Claude" box and the Needs change button of the published guide this app grew from.
- The item shows its thread live: its phase, its latest messages, the agent's own progress lines, and what its branch changes.
- When the agent changes the code, it rewrites the item's words through the `review` CLI, and the window gets the change at once.

Review Assistant is built on the shape of Brainstorm, a sibling app: Electron main, a local HTTP server with SQLite, a React window, a CLI for agents, a skill that teaches agents the CLI, and one bridge file over the `t3` CLI.

## Process topology

| Process | Owns | Talks over |
|---|---|---|
| Electron main (`src/electron/main.ts`) | Starts the server in-process and opens one frameless window. The only file that imports `electron`. | Imports `startServer` from `src/server` |
| Server (`src/server`, plain Node) | HTTP API, SQLite, the blob store, the thread tracker, git reads, the T3 bridge, static serving of the renderer | HTTP on 127.0.0.1 |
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
  - **Freshness.** A revision of an item's words stores the fingerprint of the commit they were written against. `current` when that equals the tip's; `pending` when it equals an open worktree thread's branch; `behind` otherwise, meaning the code moved and nobody rewrote the item.
- A changed file that no item lists is **uncovered**. The overview counts them and offers a thread to cover them.

Git results are cached by the resolved commits, so a view that changes nothing runs no `git diff`. When git can't answer (the repo moved, a ref was deleted), `GitState` is `unavailable` with the reason, the file map is empty, and approvals and freshness read as they last were (`unknown` freshness, approvals never stale).

## Threads

Rob starts a thread from an item, or from the review as a whole. Each has a **mode**, chosen in the composer and remembered:

- **Own worktree** (default): `t3 thread start --worktree <tip> --branch review/<review>/<item>-<n>`. Threads on different items can run at once. The item shows the branch as pending work against the tip: how many commits, which files, and a diff per file. `merged` once the tip holds its commits.
- **On the tip branch**: no `--worktree`. The thread runs in the project folder, and `review context` tells the agent which checkout has the tip branch out. Offered only when some checkout has it (`ReviewView.tipCheckout`).

The bridge starts a thread with a folder of the repo as the CLI's working directory and `.` as the project, so no path reaches a command line. Ref names are checked against `REF_PATTERN` first.

T3 knows a project by a folder, and nothing the app can read says which of a repo's folders that is; a bare repo has no folder of its own to be one. So a start is tried from each likely folder in turn: the one that worked last time, the repo's own folder, the checkouts that have the base and the tip out, then the checkouts beside a bare repo. T3 refuses a folder it doesn't know at once and starts nothing, and the next is tried. When none is known the thread reads "Couldn't start" and says to add one of the repo's folders as a project in T3 Code.

**The first message** (`formatThreadMessage` in `machines.ts`):

```
[review] review r_8f2k3a · thread 4 · item search-back-position
Back still jumps to the top when a filter is on. Keep the place there too.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

The scope after the last `·` is `item <id>`, `generate`, `cover` or `review`. A third line names `REVIEW_HOME` when the app runs on a home other than the default.

**Phases** (`threadPhase` in `machines.ts`, from the stored row and the last look at T3):

| Stored | T3 says | Phase | Rob can |
|---|---|---|---|
| starting | not asked yet | Starting in T3 | wait |
| start_failed | | Couldn't start the thread: `<error>` | Retry, Close |
| started | never seen | Queued in T3 | Open in T3, Close |
| started | missing | Thread lost | Close |
| started | an active run, waiting on an answer | The agent is asking something in T3 | Open in T3 |
| started | an active run | The agent is working | Open in T3, Follow up |
| started | no run yet, or a message no run has taken | Queued in T3 | Open in T3 |
| started | run ended, thread failed | The agent's run failed in T3 | Follow up, Close |
| started | run ended | The agent replied | Follow up, Close, Approve |
| closed | | Closed | Reopen |

**The tracker** (`tick`, every 3 s) asks T3 about each open thread: every tick while it is busy, every 20 s otherwise. It records the snapshot (the last 12 messages, of which the window shows 8, each cut at 12,000 characters), and tells the window when a phase, a message or a branch moved. Every 5 s it also looks for a branch that moved in each review that has a started thread or was read in the last two minutes, so a commit shows without a refresh. `check` (on window focus, and every 15 s for the open review) asks at once.

**Rules.**
- A thread is **open** until Rob closes it. An item with an open thread is "in a thread".
- Approving an item closes its open threads that are not busy or asking. A busy thread stays open.
- A follow-up is `t3 thread send` with Rob's words. T3 keeps the conversation; the app shows the thread's latest messages.
- Closing a thread never touches T3 or git. Its branch and worktree stay.
- Any number of threads can be open on one item.
- Removing an item closes its open threads.
- A start still in flight when the app closes reads as failed on the next open, with a note to look in T3 before retrying, since T3 may have started it.
- The New review dialog's thread writes no code, so it runs in the project folder when that has the tip out, and in a worktree of the tip otherwise. A thread an agent attaches with `review new` is recorded as working on the tip.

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
review note     <review> <text> [--item <id>] [--thread <id>]  # a progress line, shown live
review import   <guide.html> --project <path> [--base <ref>] [--tip <ref>] [--title <t>] [--verdicts <file.json>] [--allow-missing-images]
```

- **Startup** is Brainstorm's: read `api.json`, check `/health`, else start the app detached behind `start.lock` and wait up to 20 s. `REVIEW_APP=headless` starts `node dist/server/headless.js` instead.
- **`--thread`** defaults to `$T3CODE_THREAD_ID`. A commit without a thread is accepted and credited to no thread. A note needs a thread the review knows, since it is shown under that thread.
- **`--project`** defaults to the current folder. The server resolves it to the repo's main checkout.
- **`new`** makes an empty review and, with a thread, records that thread as its `generate` thread. The New review dialog does the same from the window and starts the thread itself.
- **`context`** prints the review, its refs as they resolve now, the calling thread's record (scope, mode, branch, Rob's message), the item in scope with its files as the diff has them, the uncovered files, and `next`, the exact commands to run. For a worktree thread it says to commit on the thread's branch and not to merge unless Rob asks; for a tip thread it names the checkout that has the tip.
- **`pull`** with no `--item` writes every item; with some, only those. It refuses a non-empty directory that isn't a working copy of the same review, then replaces `items/` wholesale.
- **`commit`** hashes each image, asks the server which hashes it lacks, uploads those, then sends the text files and the hashes. The words are stamped with the fingerprint of the committing thread's branch (a worktree thread) or of the tip, so the agent commits its code with git before it commits the item. An item thread that commits its own item unchanged marks the words current again without writing a revision: the agent's way of saying they still hold.
- **`note`** adds a line under the calling thread in the window: "Running the e2e suite". The thread's item is the default `--item`.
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
| `POST /v1/agent/reviews/:id/notes` | `{ thread, item, text }` | `AgentNote` |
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
     snapshot_json TEXT, lost_at TEXT, check_error TEXT, checked_at TEXT,
     created_at TEXT NOT NULL, closed_at TEXT, active_at TEXT NOT NULL, PRIMARY KEY(review_id, n))
note(review_id TEXT NOT NULL, thread_n INTEGER NOT NULL, seq INTEGER NOT NULL, text TEXT NOT NULL, at TEXT NOT NULL,
     PRIMARY KEY(review_id, thread_n, seq))
blob(hash TEXT PRIMARY KEY, mime TEXT NOT NULL, bytes INTEGER NOT NULL, created_at TEXT NOT NULL)   -- the bytes live in blobs\<hash>
ui_pref(key TEXT PRIMARY KEY, value_json TEXT NOT NULL)
```

`item_revision.content_json` is an `ItemContent<StoredImage>`. A removed item keeps its revisions and loses its `item` row. `thread.start_sha` is the tip's commit when a worktree thread started, which tells a branch with no commits yet (`empty`) from one whose commits the tip now holds (`merged`). `thread.snapshot_json` is the last `ThreadSnapshot` seen, so the window has something to show while T3 is down.

Each actor writes its own rows. An agent's commit writes `chapter`, `item`, `item_revision` and `blob`; its note writes `note`. Rob writes `verdict`, `draft`, `thread` (start, close, reopen), `review` (refs, title, archive) and `ui_pref`. The tracker writes a thread's `snapshot_json`, `lost_at`, `check_error` and `active_at`.

## Server modules

- `src/core/` is plain Node with no Electron and no HTTP.
  - `types.ts`: the contract.
  - `machines.ts`: the rules as pure functions (`threadPhase`, `observe`, `approvalOf`, `freshnessOf`, `itemStatus`, `tally`, `nextUnreviewed`, `formatThreadMessage`, `parseMarker`, `threadBranch`, `threadTitle`). The window imports them too, so both derive the same words from the same facts.
  - `git.ts`: every `git` call, and the fingerprint.
  - `workingCopy.ts`: `item.json` and `review.json` in both directions, the content hash, and `GUIDE.md`.
  - `store.ts`: SQL only, private to the service.
  - `reviews.ts`: the `Reviews` service. One method per agent command, `list`, `view`, `item`, `diff`, `act`, `newReview`, `importReview`, `prefs`, `setPrefs`, `tick` and `subscribe`.
  - `bridge/t3.ts`: the only file that knows the `t3` CLI. `docs/t3-cli.md` records what it relies on.
  - `importArtifact.ts`: reads a published guide's HTML into a working copy.
  - `prefs.ts`: the `ui_pref` rows and Settings.
- `src/server/http.ts`: auth, Host and Origin checks, body parsing into domain types, `Failure` to HTTP status, SSE, blobs, static files.
- `src/server/index.ts`: `startServer({ home, bridge, trackerMs, pickFolder, skill, onSettings })`.

## Renderer

Brainstorm's shell and kit: Vite, React 19, Tailwind v4, shadcn components in their Base UI flavour under `src/renderer/components/ui`, the tokens of `src/core/design.ts`, light and dark by `prefers-color-scheme`. A frameless window whose header is the drag region, a quiet sidebar on the app background, and the main panel as an inset rounded card.

- **Home.** With no review open: every review as a card grouped by project, with its progress, what its threads are doing, and how long ago it moved. A New review button opens a dialog: a repo folder, a title, base and tip refs from the repo's branches, and what to attend to. It starts the T3 thread that writes the review.
- **Review sidebar.** "All reviews" to go back, Overview, then two tabs, each under a row of filter chips that show their counts without opening anything.
  - **Review items** is an accordion of the chapters (`SidebarMenu` rows over the kit's `Collapsible`). A chapter's row has its number, its title, how many of its items are approved, and the mark of a thread inside it that waits on Rob or is working, so a shut chapter still says there is something to do in it. One chapter is open at a time: the chapter of the item on the page, which opens as Rob arrives in it by a click, J and K or Next unreviewed. On the overview every chapter is shut, so the list is the whole review at a glance. The open chapter's items sit indented under a rule (`SidebarMenuSub`, its `tall` rows running to two lines), each with its status mark, the one on the page filled with the selection tint and kept in view. The open chapter's row sticks to the top of the list while its items scroll.
  - Its chips are All, Needs you (a thread that asks, failed, was lost or has replied), Not reviewed, In a thread, Changed and Not ruled. A chip with nothing behind it is left out. A filter opens every chapter that has a match, and each chapter's count is then its matches.
  - **Files** is the tree of changed files, each folder rolled up, turning green as the items covering a file are approved; uncovered files are marked. Its chips are All files, Not yet approved and No item covers.
- **Header.** The project and review as a breadcrumb, the refs, a progress meter (approved, in a thread, changed, not reviewed), what the threads are doing, and Next unreviewed.
- **Overview.** The review's numbers, a card per chapter, the threads in flight across the review with their live phase, uncovered files with "Start a thread to cover them", and a composer for a thread about the review as a whole.
- **Item page.** The guide's sections in the guide's order: the summary with its tags, What you ruled, Before and after, How it fits together, The code that carries it, For and Against, Questions for you, Tests behind it, Files this item touches. Above the fold sits the item's **Threads** section: each thread with its live phase, the agent's latest message, its progress notes, its branch's pending work, Open in T3, a follow-up box, and Close. A stale approval or a description behind the code shows as a banner with one action.
- **Verdict bar**, sticky at the foot of an item: the thread composer (a message box, the worktree or tip switch, Start thread), then Previous, Approve, and Approve and next.
- **Viewer.** A panel on the right, resizable, holding one screenshot pair (before, after, both; fit or actual size) or one file's diff (side by side or unified, wrap, changed parts of a line marked). `[` and `]` step through the item's screenshots or files.
- **Keys.** `A` approve and go on, `J` / `K` next and previous, `N` next unreviewed, `T` focus the composer, `B` flip before and after, `Esc` close the viewer, Ctrl+Enter send.
- **Live.** The window refetches the review list on each `reviews` event, and the open review and item on each `review` event that names it, and both when the stream reconnects.

## Verification

- **Fake T3.** `test/fake-t3/` drives threads from a JSON state file named in `REVIEW_FAKE_T3_STATE`, and `control.mjs` moves a thread through runs the way T3 does.
- **Unit tests** (`vitest`) cover `machines.ts`, `git.ts` against a temp repo, `workingCopy.ts`, `importArtifact.ts`, and the service through its HTTP routes with a fake bridge.
- **`npm run verify:1`** drives the built CLI and the headless server against a temp repo and the fake T3: new, pull, commit, context, note, and a thread from start to reply.
- **`npm run verify:2`** opens the Electron app on a temp home with a seeded review, starts a thread from an item, moves it through its phases with the fake T3, and approves. It saves screenshots to `test-results/`.
- **`npm run seed`** opens the app on a temp home with a demo review, for looking at the window.
- **A screenshot fixture** is kept on Rob's machine and out of git, because its content is made from a real published guide: `src/renderer/fixture.ts` (an in-memory server the window loads for `#fixture`), its content `src/renderer/fixture-data.ts`, and the scripts `scripts/verify/shots.mjs` and `scripts/verify/make-fixture.mjs`. It reaches states the seed doesn't: a lost thread, a failed run, git unavailable. A copy without those files says so when asked for `#fixture`.
