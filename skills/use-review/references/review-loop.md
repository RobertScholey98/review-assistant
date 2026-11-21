# The review loop

Review Assistant stores reviews in its own database. You edit a disposable working copy that `pull` writes and `commit` reads. Rob's approvals, his drafts and his threads live in the app, never in the working copy. Diffs, line counts and the file map come from git each time the app looks, so nothing you write stores them.

## Commands

```
review new      --title <t> --base <ref> --tip <ref>      # an empty review of tip against base, for this thread to write
review list                                              # the reviews of this folder's repo
review context  <review> [--item <id>]                    # what this thread is for, and what to run next
review pull     <review> [--item <id>]... [--out <dir>]    # default .review/<review>; with no --item, every item
review validate <review> [--from <dir>]                   # commit's checks, with nothing written
review commit   <review> [--from <dir>] [--note <text>]
review remove   <review> <item>...
```

- `--thread` defaults to `$T3CODE_THREAD_ID` and `--project` to the current folder. Leave both off.
- Run `pull`, `validate` and `commit` from the root of your checkout, so their default `.review/<review>` is one folder. `pull` writes a `.gitignore` there, so the copy stays out of git.
- When the thread's first message gives a `node "<path>"` form, that is the `review` command in this thread. When it names `REVIEW_HOME`, set it on every command.
- Text output is compiler-style and enough to act on. Add `--json` when you need a field exactly, or the whole list of uncovered files, which the text output cuts at 60. It prints one `{ "ok": true, "data": … }` or `{ "ok": false, "error": { "code", "message", … } }`.
- Exit codes are 0 for ok, 1 when the server rejected the request, 2 for bad usage and 3 when the app is unavailable. On 3, tell Rob in one line that Review Assistant isn't reachable and stop.
- `validate` gives a commit's errors and warnings and saves nothing. A commit that changes an item saves a new revision of it, warnings included, so validate first and commit once.

## The message

```
[review] review r_8f2k3a · thread 4 · item search-back-position
Back still jumps to the top when a filter is on. Keep the place there too.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

The first line names the review, the thread's number in it, and the scope: `item <id>`, `review`, `generate`, `cover`, `tighten` or `settled`. Rob's words follow. `context` repeats all of it and adds what the message can't hold: the mode, the branch, whether the thread is closed, the refs as they resolve now, the item's files as the diff has them, each item's freshness, the uncovered files, and `next`.

`settled` is the one scope with nothing to read or commit. It arrives in a thread that already did its work, when Rob settles the review: settle this T3 thread and stop, as the skill's **Settle the thread** says.

## Modes

Rob picks a mode when he starts a thread. `context` says which this thread has.

**Own worktree.** T3 made a new git worktree for this thread on a branch of its own, `review/<review>/<item>-<n>`, cut from the tip. The thread already runs there.

- Commit on that branch. A new worktree has no installed dependencies, so install them the project's way before you run its checks.
- Rob sees the branch on the item's thread line: how many commits it is ahead of the tip, its files, and each file's diff against the tip.
- Merge, rebase or push it only when Rob asks. When he asks for a merge, merge the branch into the tip with a merge commit or a fast-forward, and not with a squash or a rebase, because the app reads the thread as merged only while the tip's history holds the branch's own commits. Say so in the reply. The thread then reads merged in the app and is no longer open. It is open again by itself if you commit to the branch after that.

**On the tip branch.** The thread runs in the project folder, and `context` names the checkout that has the tip branch out. Work in that checkout.

- Commit on the tip. The item shows the change as soon as the commit lands.
- Other threads may share that working tree. Stage only the files you changed, and leave every other change as it is.
- If `context` says no checkout has the tip out, add a worktree for it with `git worktree add` and work there. The project folder keeps the branch Rob left it on.

## Working copy

```
.review/<review>/
  .gitignore                    written by pull
  GUIDE.md                      generated format reference
  review.json                   edit "chapters", "items" and "path"
  items/<item-id>/item.json     one item; the folder name is its id
  items/<item-id>/<image>       the screenshots and diagrams item.json names
```

`GUIDE.md` is generated from the code that validates your commit and gives every field of `item.json`. Where it and this skill disagree, follow `GUIDE.md`. [The worked example](example/) is a valid working copy with one item.

- A commit upserts. It writes the chapters, and each item in the copy whose content differs from what the review has. An item that is not in the copy is left alone, so pull one item to change one item.
- `pull` replaces `items/` wholesale. Pull into a fresh copy at the start of each turn, since Rob or another thread may have changed the review.
- `chapters` is the whole list. A chapter you leave out is removed, and a chapter with an item in it can't be removed.
- `items` is the order of every item in the review, chapter by chapter, whichever items the copy holds. Add a new item's id where it belongs.
- `path` is the reading order: groups of items, each with a `why`. Leave it out, or leave it as `pull` wrote it, and the review keeps the order it has. `"path": []` removes it. [A reading order](writing-a-review.md#a-reading-order) says how to write one.
- An item's id is its folder name, and it never changes: Rob's approval, his threads and the item's history hang off it. To call an item something else, change its `title`.
- An image is a file in the item's folder, named in `item.json` by its bare file name. `commit` uploads it.
- A commit that changes nothing saves nothing.

## Freshness

The app fingerprints the files an item lists, as they are at a commit. `context` turns that into each item's freshness. Its text output prints the phrase, and `--json` gives the word:

| Freshness | `context` prints | Do this |
|---|---|---|
| `current` | its words match the code | Nothing. |
| `pending` | its words describe a thread's branch that isn't in the tip yet | Nothing. It turns `current` when the branch is merged. |
| `behind` | the code has moved since its words were written | Rewrite the item, or commit it unchanged from its own thread if its words still hold. On a closed thread, follow **A closed thread** below. |
| `unknown` | git can't say whether its words match the code | Read `context`'s git line. If a ref or the repo is gone, tell Rob in one line. |

An item reads `pending` only from the branch of a started worktree thread that wrote its words or is the item's own, and only when that branch changes a file the item lists. Any other branch leaves it `behind`, even one that still has the code the words describe.

Three rules follow from the fingerprint:

- Commit the code with git before you run `review commit`. The app records the words against the commit your branch is on, so words committed first read `behind` as soon as the code lands.
- List every file the item covers in `files`, tests and docs included. A change to a file the item doesn't list never marks it `behind`, and never makes Rob's approval stale.
- When your change touched a file that other items list, those items are now `behind` too. Run `review pull <review>` for every item, search `items/*/item.json` for each path you changed, and rewrite each item that lists one. The commit warns `out_of_scope` for each, which is expected here.

## A closed thread

Rob can close a thread while you still work in it. A thread is closed too when its item is approved or removed, and when Rob settles the review. It stays closed when he brings the review back. `context` then prints `closed` on the thread's line, and `--json` gives `"closed": true` in `thread`.

- On a thread in its own worktree, the item you commit reads `behind`, because a closed thread's branch never makes an item `pending`. That is expected. Another commit of the code or of the item changes nothing, so make none for it.
- Finish what Rob asked. Commit the code once and the item once, as on an open thread.
- Say in the reply that the thread was closed, so Rob knows why the item reads behind.
- When the item the thread was started for was removed, `context` says so, and prints no item and no `next`. With `--json`, `item` is null and `next` is empty. There is nothing to rewrite, so commit no item, and say in the reply that the item is no longer in the review.

## A settled review

Rob settles a review when its work is done. A settled review is frozen. The app reads no git for it and takes no change to it until Rob brings it back. Settling closes every thread of the review, and sends each one T3 has the `settled` message.

That message arrives as your next turn, so a turn already under way can find the review settled first. Two answers say so:

- `review context` says the review is settled, and that there is nothing to do but settle this T3 thread and stop. It prints no diff and no `next`. With `--json`, `review.settledAt` is a time, `git` is `{ "kind": "unavailable", "reason": "settled" }`, every item's freshness is `unknown` and `next` is empty.
- `review validate`, `review commit` and `review remove` exit 1 with `invalid_action` and the message "This review is settled. Rob brings it back before anything more is committed to it." Nothing was saved.

On either answer:

- Stop committing. Don't run `review validate`, `review commit` or `review remove` again, and change no more code.
- Settle this T3 thread and reply in one line, as the skill's **Settle the thread** says in its steps 2 and 3.
- When `context` says this thread is not one the review knows, the thread is not the review's to settle. `context` then says not to settle it. Leave it as it is, and tell Rob in one line that the review is settled.

`review pull` and `review list` still answer on a settled review, and `list` marks it `(settled)`.

## Responses

Errors mean nothing was saved:

| Code | Do this |
|---|---|
| `validation_failed` | Fix every listed issue, then commit again. |
| `not_found` | The review or item id is wrong. Run `review list` for reviews, or `review context <review>` for its items. |
| `git_unavailable` | Git couldn't read the repo or one of the review's refs. Tell Rob which in one line and stop. |
| `invalid_action` | Rob settled the review, and it takes nothing more until he brings it back. Stop committing and follow **A settled review** above. |
| `usage` | Fix the command. |

Each issue names its file, and a JSON pointer when it is about one field:

| Issue | Do this |
|---|---|
| `invalid_json` | Fix the file's JSON syntax. |
| `invalid_manifest` | `review.json` is missing, has a field of the wrong type, or lists a chapter twice. Pull again if you deleted it. |
| `invalid_item` | A field of `item.json` is missing, misspelt or of the wrong type, or the folder's name is not an item id. A field `GUIDE.md` doesn't list is an error, so delete it. |
| `unknown_chapter` | The item's `chapter` is not in `review.json`. Add the chapter there, or correct the number. |
| `missing_image` | `item.json` names an image that is not in the item's folder. Add the file, or take the name out. |
| `bad_image` | The file is not an image the review can hold. Save it as png, webp, jpg, gif or svg. |
| `unexpected_file` | Delete it. A working copy holds `review.json`, and in each item's folder `item.json` and its images. |
| `review_mismatch` | The copy belongs to another review. Pull this review into its own folder. |
| `invalid_path` | A group of `review.json`'s `path` breaks a rule, and the pointer names the place. Give the group a `why` of at most 5 words and at least one item. Name each item once in the whole `path`, and only items the review has or this copy adds. |

Warnings arrive with a saved commit, or from `validate` before one. Fix the ones you caused and commit again:

| Warning | Do this |
|---|---|
| `file_not_in_diff` | A path in `files` that the review's diff doesn't change. Correct the path, or take it out if the tip no longer changes that file. |
| `no_files` | The item lists no files, so the review can't tell when its code changes. List them. Leave the warning only for a decision that touches no file. |
| `unused_image` | An image no `item.json` names, which is not kept. Name it, or delete it. |
| `out_of_scope` | An item thread rewrote an item other than its own. Keep the rewrite when your code change touched that item's files or Rob asked for it. Otherwise delete that item's folder from the copy before you commit, which leaves the item as it was. |
| `empty_review` | The review has no items and this commit adds none. Write the first chapter's items before you commit. |
| `over_limit` | A title, a summary, `open` or `excerpts` runs past its limit. Cut it, or split the item, as [the limits](voice.md#limits) say. |
| `unplaced_item` | The review has a reading order, and no group of it names this item. Add the item to the group it belongs with in `path`, or to a new group. |
| `style` | A field holds an em dash, an en dash used as a dash, a curly quote, a banned word or a bold label that opens a line. The message names what it found. Rewrite the sentence as [the voice rules](voice.md#voice) say. A group's `why` is checked the same way. |
