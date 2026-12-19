# The review loop

Review Assistant stores reviews in its own database. You edit a disposable working copy that `pull` writes and `commit` reads. The user's approvals, their comments and their threads live in the app, never in the working copy. Diffs, line counts and the file map come from git each time the app looks, so nothing you write stores them.

## Commands

```
review list                                              # the reviews of this folder's repo
review context  <review> [--item <id>]                    # what this thread is for, and what to run next
review pull     <review> [--item <id>]... [--out <dir>]    # default .review/<review>; with no --item, every item
review validate <review> [--from <dir>]                   # commit's checks, with nothing written
review commit   <review> [--from <dir>] [--note <text>]
review remove   <review> <item>...
review reply    <review> <chain> [--assignment <number>] [--outcome changed|unchanged|question] -- <text>
```

- `--thread` defaults to `$T3CODE_THREAD_ID` and `--project` to the current folder. Leave both off.
- Run `pull`, `validate` and `commit` from the root of your checkout, so their default `.review/<review>` is one folder. `pull` writes a `.gitignore` there, so the copy stays out of git.
- When the thread's first message gives a `node "<path>"` form, that is the `review` command in this thread. When it names `REVIEW_HOME`, set it on every command.
- Text output is compiler-style and enough to act on. Add `--json` when you need a field exactly, or the whole list of uncovered files, which the text output cuts at 60. It prints one `{ "ok": true, "data": … }` or `{ "ok": false, "error": { "code", "message", … } }`.
- Exit codes are 0 for ok, 1 when the server rejected the request, 2 for bad usage and 3 when the app is unavailable. On 3, tell the user in one line that Review Assistant isn't reachable and stop.
- `validate` gives a commit's errors and warnings and saves nothing. A commit that changes an item saves a new revision of it, warnings included, so validate first and commit once.

## The message

An independent writer receives a first line such as `[review] review r_8f2k3a · thread 1 · generate`. Use the supplied review ID for every command. The app may later send a round for the same review.

| The first line ends | The turn is |
|---|---|
| `· round <n>` | The user's requests from comment chains, sent together. Answer them as the skill's **Answer a round** says. |
| `· round <n> · sync` | The tip's code moved. Bring each item behind the code up to date, and cover each changed file with no item. It takes no reply. |
| `· round <n> · tighten` | Rewrite the items whose words draw a warning, write or keep the reading order, and write the PR description when there is none. It takes no reply. |

## Modes

Use the checkout named by the app. Run `review context <id>` to check the current comparison. The runtime may use a linked checkout or a worktree it created for this review. Never switch the user's branch or create another checkout to get around a missing revision. Stop and report the missing revision instead.

Only a change request authorises code edits. A generation, sync or tighten updates review content through the CLI. For an assigned change, use the assigned checkout, preserve unrelated changes and stage only the files you changed.

## Working copy

```
.review/<review>/
  .gitignore                    written by pull
  GUIDE.md                      generated format reference
  review.json                   edit "chapters", "items", "path", "pr" and "guide"
  items/<item-id>/item.json     one item; the folder name is its id
  items/<item-id>/<image>       the screenshots and diagrams item.json names
```

`GUIDE.md` is generated from the code that validates your commit and gives every field of `item.json`. Where it and this skill disagree, follow `GUIDE.md`. [The worked example](example/) is a valid working copy with one item.

- A commit upserts. It writes the chapters, and each item in the copy whose content differs from what the review has. An item that is not in the copy is left alone, so pull one item to change one item.
- `pull` replaces `items/` wholesale. Pull into a fresh copy at the start of each turn, since the user or another thread may have changed the review.
- `chapters` is the whole list. A chapter you leave out is removed, and a chapter with an item in it can't be removed.
- `items` is the order of every item in the review, chapter by chapter, whichever items the copy holds. Add a new item's id where it belongs.
- `path` is the reading order: groups of items, each with a `why`. Leave it out, or leave it as `pull` wrote it, and the review keeps the order it has. `"path": []` removes it. [A reading order](writing-a-review.md#a-reading-order) says how to write one.
- `pr` is the PR description: a `title` and a `body`. Leave it out and the review keeps the one it has. [A PR description](writing-a-review.md#a-pr-description) says how to write one.
- `guide` is the overview's opening and its shared explainers. A commit with one replaces it whole, and a commit that leaves it out keeps the one the review has. [A guide](writing-a-review.md#a-guide) says how to write one.
- An item's id is its folder name, and it never changes: the user's approval, their threads and the item's history hang off it. To call an item something else, change its `title`.
- An image is a file in the item's folder, named in `item.json` by its bare file name. `commit` uploads it.
- A commit that changes nothing saves nothing.

## Freshness

The app fingerprints the files an item lists, as they are at a commit. `context` turns that into each item's freshness. Its text output prints the phrase, and `--json` gives the word:

| Freshness | `context` prints | Do this |
|---|---|---|
| `current` | its words match the code | Nothing. |
| `pending` | its words describe a thread's branch that isn't in the tip yet | Nothing. It turns `current` when the branch is merged. |
| `behind` | the code has moved since its words were written | Rewrite the item, or commit it unchanged from its own thread if its words still hold. On a closed thread, follow **A closed thread** below. |
| `unknown` | git can't say whether its words match the code | Read `context`'s git line. If a ref or the repo is gone, tell the user in one line. |

An item reads `pending` only from the branch of a started worktree thread that wrote its words or is the item's own, and only when that branch changes a file the item lists. Any other branch leaves it `behind`, even one that still has the code the words describe.

Three rules follow from the fingerprint:

- Commit the code with git before you run `review commit`. The app records the words against the commit your branch is on, so words committed first read `behind` as soon as the code lands.
- List every file the item covers in `files`, tests and docs included. A change to a file the item doesn't list never marks it `behind`, and never makes the user's approval stale.
- When your change touched a file that other items list, those items are now `behind` too. Run `review pull <review>` for every item, search `items/*/item.json` for each path you changed, and rewrite each item that lists one. The commit warns `out_of_scope` for each, which is expected here.

## A round

The user comments on a selection in an item's words or in its diff, on a whole item, or on the review as a whole, and each comment starts a **comment chain**. The comments they want acted on wait as requests, and Send changes sends them to the review's author as one round. The skill's **Answer a round** has the steps.

`context` from the author prints the round while a round sent to the thread owes a reply. Each chain gives its number, what it is about, the words the user selected, its entries oldest first with who wrote each, and its trailer. A chain reads `owes a reply`, `replied`, or `approved by the user, so it owes no reply`. Below the chains, `context` names the chains still owed a reply and the items behind the code, and `next` has a `review reply` line for each chain owed. With `--json`, the block is `rounds`. Once no round sent to the thread owes a reply, `context` prints no round, and the thread's line still names the checkout that has the tip out.

- The checkout has one writer. You make the changes yourself, one group after another, with no subagent or background agent editing beside you. A message that gives an assignment names its chains, the commit to start from and the edits that aren't yours. Its rules come before the skill's, and other requests wait for a later assignment.
- A round's commits land on the tip, in the checkout `context` names, whatever mode the thread was started in.
- A commit that answers a chain ends with the trailer `Review-Comment: <review>/<chain>`, one line for each chain it answers. The review's id is in it because one repo can hold several reviews.
- `review reply` takes a reply of 4,000 characters at the most, after `--`, so a reply that opens with a list is not read as an option. One reply answers every request before it in the chain. Another reply on the same chain is added beside it, so send one per chain.
- A reply draws the `style` warnings an item's words draw.
- `review reply` prints the chain it replied on. Then it prints the chains still owed a reply. Once none is, it prints the items behind the code with what `context` then says: pull each alone, read its files, rewrite it or leave it, and commit it, with a pull of each in `next`. It prints "The round is finished" once there are neither.
- `review reply` runs only in the review's author thread, on a chain a round sent to that thread. **Responses** below has what it refuses.

Sync and Tighten send the author a round too, with no chains. `context` prints the latest of each kind while it is not over, by number and kind, with what it asks for as the review stands now: for a sync, the items behind the code and the changed files with no item, and for a tighten, the items that draw a warning and what to do with the reading order and the PR description. For a sync, `next` has a `review pull <id> --item <item>` line for each of the first five items behind the code, and `review pull <id>` when a changed file has no item. For a tighten, `next` has `review validate`. With `--json`, they are `rounds.sync` and `rounds.tighten`. The skill's **Do a sync or a tighten** has the steps.

- Neither takes a reply. The round is over once the author shows a run that began after the round reached it, and that run comes to rest without failing. Then `context` prints it no more. An author that shows no run for about half a minute leaves the round stopped, not over, and the user can send it again.
- During a sync, `review commit` from the author prints what the sync still asks for, or that the review is up to date. While git can't be read, it says so, and that what is left is unknown, and `next` in `context` ends with `review context <id>`.
- An item the review's author pulls alone and commits unchanged reads as matching the code, whatever round it owes. An item left unchanged in a commit of the whole review keeps the mark it had.
- An item the author rewrites reads as matching the code, unless its files are as they were and a tighten is the only round it owes. Then it keeps the mark of the code its words were written against.
- Once no round owes the author anything, `context` names how many items are behind the code and says to bring each up to date alone, and `next` has a `review pull <id> --item <item>` line for each of the first five and the commit. With no item behind, it says no round is waiting, and `next` is empty.

## A settled review

Archiving closes a review for writing. Stop if the app says the review is settled. Leave the review and session lifecycle to the app. You can still use `review list` and `review pull`.

## Responses

Errors mean nothing was saved:

| Code | Do this |
|---|---|
| `validation_failed` | Fix every listed issue, then commit again. |
| `not_found` | The review or item id is wrong. Run `review list` for reviews, or `review context <review>` for its items. |
| `git_unavailable` | Git couldn't read the repo or one of the review's refs. Tell the user which in one line and stop. |
| `invalid_action` | Follow the reason in the response. Stop on a settled review, superseded assignment or changed comparison. |
| `usage` | Check the command, its arguments and the assignment in the request. |

Each issue names its file, and a JSON pointer when it is about one field:

| Issue | Do this |
|---|---|
| `invalid_json` | Fix the file's JSON syntax. |
| `invalid_manifest` | `review.json` is missing, has a field of the wrong type, lists a chapter or an explainer twice, or its `guide` names an item the review doesn't have. The pointer names the place. Pull again if you deleted it. |
| `invalid_item` | A field of `item.json` is missing, misspelt or of the wrong type, or the folder's name is not an item id. A field `GUIDE.md` doesn't list is an error, so delete it. In `sections` the pointer names the place: more than 3 sections, a type the catalog lacks, a key used twice, a type that shows a field used twice, a section that shows a field the item leaves empty, a `Costs` index past the end of `cons` or given twice, or a table row with more or fewer cells than `columns`. A `fileNotes` path must be in `files`, and `evidenceLead` must name evidence the item has. |
| `unknown_chapter` | The item's `chapter` is not in `review.json`. Add the chapter there, or correct the number. |
| `missing_image` | `item.json` names an image that is not in the item's folder. Add the file, or take the name out. |
| `bad_image` | The file is not an image the review can hold. Save it as png, webp, jpg, gif or svg. |
| `unexpected_file` | Delete it. A working copy holds `review.json`, and in each item's folder `item.json` and its images. |
| `review_mismatch` | The copy belongs to another review. Pull this review into its own folder. |
| `invalid_path` | A group of `review.json`'s `path` breaks a rule, and the pointer names the place. Give the group a `why` of at most 5 words and at least one item. Name each item once in the whole `path`, and only items the review has or this copy adds. |
| `no_evidence` | A new item has no excerpt, test, screenshot or `steps`, and no `noEvidence`. Point at what shows it, or say in `noEvidence` in one sentence why nothing can. An item the review already has draws a warning instead, and only when the commit changes it. |
| `invalid_dive` | An old explanation is invalid. Use Learn in the app for a new explanation. |

Warnings arrive with a saved commit, or from `validate` before one. Fix the ones you caused and commit again:

| Warning | Do this |
|---|---|
| `file_not_in_diff` | A path in `files` that the review's diff doesn't change. Correct the path, or take it out if the tip no longer changes that file. From an explainer in `guide`, a path that is neither at the tip nor in the diff. |
| `no_evidence` | An item the review already had is changed by the commit, shows nothing and has no `noEvidence`. An item the commit leaves as it was draws none. Add evidence when you rewrite it from the code. A tighten leaves it. |
| `no_steps` | A visible item the commit creates or changes gives no `steps`. Write steps a person can follow from a clean checkout, and end them with what they will see. When the change is visible but can't be run from a checkout, leave the warning standing and keep `visible` true. A tighten leaves it. |
| `file_without_evidence` | No excerpt and no test names one of the item's files, and the item has no `noEvidence`. Only an item the commit creates or changes draws it. Add an excerpt or a test that shows what changed in it. A tighten leaves it. |
| `no_files` | The item lists no files, so the review can't tell when its code changes. List them. Leave the warning only for a decision that touches no file. |
| `unused_image` | An image no `item.json` names, which is not kept. Name it, or delete it. |
| `out_of_scope` | An item thread rewrote an item other than its own. Keep the rewrite when your code change touched that item's files or the user asked for it. Otherwise delete that item's folder from the copy before you commit, which leaves the item as it was. |
| `empty_review` | The review has no items and this commit adds none. Write the first chapter's items before you commit. |
| `over_limit` | A title, a summary, a `why`, `open` or `excerpts` runs past its limit. Follow [the limits](voice.md#limits). Keep the excerpts needed to show every file in a repeated edit. |
| `unplaced_item` | The review has a reading order, and no group of it names this item. Add the item to the group it belongs with in `path`, or to a new group. |
| `no_pr_description` | The review has items and no PR description. Write `pr` in `review.json` last, from what the items say, as [A PR description](writing-a-review.md#a-pr-description) says. |
| `style` | A field holds an em dash, an en dash used as a dash, a curly quote, a banned word or a bold label that opens a line, or the `why` or an added section repeats a sentence said above it. The message names what it found. Rewrite the sentence as [the voice rules](voice.md#voice) say. A group's `why` is checked the same way. From `review reply`, the reply is saved, so write the next one without it. |
