# The review loop

Review Assistant stores reviews in its own database. You edit a disposable working copy that `pull` writes and `commit` reads. The user's approvals, their comments and their threads live in the app, never in the working copy. Diffs, line counts and the file map come from git each time the app looks, so nothing you write stores them.

## Commands

```
review new      --title <t> --base <ref> --tip <ref>      # an empty review of tip against base, for this thread to write
review list                                              # the reviews of this folder's repo
review context  <review> [--item <id>]                    # what this thread is for, and what to run next
review pull     <review> [--item <id>]... [--out <dir>]    # default .review/<review>; with no --item, every item
review validate <review> [--from <dir>]                   # commit's checks, with nothing written
review commit   <review> [--from <dir>] [--note <text>]
review remove   <review> <item>...
review ask      <review> <question> [--option <text>]...   # a dive's question for the user, from the dive's own thread
review dive     <review> --from <dive.json>               # land a dive's answer, from the dive's own thread
review reply    <review> <chain> -- <text>                # answer a comment chain, from the review's author thread or the chain's Ask thread
```

- `--thread` defaults to `$T3CODE_THREAD_ID` and `--project` to the current folder. Leave both off.
- The `--from` of `review dive` names one file and has no default.
- Run `pull`, `validate` and `commit` from the root of your checkout, so their default `.review/<review>` is one folder. `pull` writes a `.gitignore` there, so the copy stays out of git.
- When the thread's first message gives a `node "<path>"` form, that is the `review` command in this thread. When it names `REVIEW_HOME`, set it on every command.
- Text output is compiler-style and enough to act on. Add `--json` when you need a field exactly, or the whole list of uncovered files, which the text output cuts at 60. It prints one `{ "ok": true, "data": … }` or `{ "ok": false, "error": { "code", "message", … } }`.
- Exit codes are 0 for ok, 1 when the server rejected the request, 2 for bad usage and 3 when the app is unavailable. On 3, tell the user in one line that Review Assistant isn't reachable and stop.
- `validate` gives a commit's errors and warnings and saves nothing. A commit that changes an item saves a new revision of it, warnings included, so validate first and commit once.

## The message

```
[review] review r_8f2k3a · thread 4 · item search-back-position
Back still jumps to the top when a filter is on. Keep the place there too.

Handle with the use-review skill: run `review context r_8f2k3a`.
If `review` is not on your PATH, run it as `node "C:\…\bin\review.mjs"`.
```

The first line names the review, the thread's number in it, and the scope: `item <id>`, `review`, `generate`, `cover`, `tighten` or `settled`. Of these the app starts only `generate` threads now, and an `item`, `review`, `cover` or `tighten` thread is one an earlier version started. The user's words follow. A `generate` thread's words can also be a message the app wrote: `context` labels the line `review plan` for one made from the user's choices, and `agent handoff` for one that holds another agent's claims. `context` repeats all of it and adds what the message can't hold: the mode, the branch, whether the thread is closed, the refs as they resolve now, the item's files as the diff has them, each item's freshness, the uncovered files, and `next`.

`settled` is the one scope with nothing to read or commit. It arrives in a thread that already did its work, when the user settles the review: settle this T3 thread and stop, as the skill's **Settle the thread** says.

The review's author, the thread that wrote it, also gets the user's rounds. Its first message may be a round, when Send changes, Sync or Tighten started it.

```
[review] review r_8f2k3a · round 2
The user asks for changes in 3 comment chains.

Handle with the use-review skill: run `review context r_8f2k3a`.
```

| The first line ends | The turn is |
|---|---|
| `· round <n>` | The user's requests from comment chains, sent together. Answer them as the skill's **Answer a round** says. |
| `· round <n> · sync` | The tip's code moved. Bring each item behind the code up to date, and cover each changed file with no item. It takes no reply. |
| `· round <n> · tighten` | Rewrite the items whose words draw a warning, write or keep the reading order, and write the PR description when there is none. It takes no reply. |

**A round** below says what it asks of you.

A dive's thread has five first lines of its own. Each names the dive's number where a thread's line names the thread's, as in `[review] review r_8f2k3a · dive 3 · answer 1`.

| The first line ends | The turn is |
|---|---|
| `· dive <n> · dive item <item>` | The dive's start. The user's selection follows as a quote. |
| `· dive <n> · answer <q>` | The user's answer to your question `<q>`. |
| `· dive <n> · words` | Words the user sent with no question in front of them. |
| `· dive <n> · retry` | A nudge. Your last turn left no question for the user and no dive. |
| `· dive <n> · dropped` | The end. The user dropped the dive, so settle this T3 thread and stop. |

**A dive** below says what each one asks of you.

A comment chain's Ask thread has two first lines of its own. Each names the chain's number, as in `[review] review r_8f2k3a · chain 4 · ask`.

| The first line ends | The turn is |
|---|---|
| `· chain <n> · ask` | The user's question in the chain. What the chain is about and the question follow as quotes. Every later Ask in the chain comes the same way. |
| `· chain <n> · settled` | The end. The user settled the review, so settle this T3 thread and stop. |

**An Ask** below says what it asks of you.

A comment chain's disposable thread has one first line of its own, as in `[review] review r_8f2k3a · chain 4 · discuss`.

| The first line ends | The turn is |
|---|---|
| `· chain <n> · discuss` | The start. The user wants to talk the chain through. What the chain is about, the chain so far with who wrote each entry, where to read the code and the thread's rules follow. |

**A disposable thread** below says what it asks of you.

## Modes

A thread runs in one of two modes, and `context` says which this thread has. The thread the app starts to write the review and the author a round starts run on the tip branch. Only a thread an earlier version started, or Retry on one, can have a worktree of its own.

**Own worktree.** T3 made a new git worktree for this thread on a branch of its own, `review/<review>/<item>-<n>`, cut from the tip. The thread already runs there.

- Commit on that branch. A new worktree has no installed dependencies, so install them the project's way before you run its checks.
- The user sees the branch on the item's thread line: how many commits it is ahead of the tip, its files, and each file's diff against the tip.
- Merge, rebase or push it only when the user asks. When they ask for a merge, merge the branch into the tip with a merge commit or a fast-forward, and not with a squash or a rebase, because the app reads the thread as merged only while the tip's history holds the branch's own commits. Say so in the reply. The thread then reads merged in the app and is no longer open. It is open again by itself if you commit to the branch after that.

**On the tip branch.** The thread runs in the project folder, and `context` names the checkout that has the tip branch out. Work in that checkout.

- Commit on the tip. The item shows the change as soon as the commit lands.
- Other threads may share that working tree. Stage only the files you changed, and leave every other change as it is.
- If `context` says no checkout has the tip out, add a worktree for it with `git worktree add` and work there. The project folder keeps the branch the user left it on.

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

## A closed thread

The user can close a thread while you still work in it. A thread is closed too when its item is approved or removed, and when the user settles the review. It stays closed when they bring the review back. `context` then prints `closed` on the thread's line, and `--json` gives `"closed": true` in `thread`.

- On a thread in its own worktree, the item you commit reads `behind`, because a closed thread's branch never makes an item `pending`. That is expected. Another commit of the code or of the item changes nothing, so make none for it.
- Finish what the user asked. Commit the code once and the item once, as on an open thread.
- Say in the reply that the thread was closed, so the user knows why the item reads behind.
- When the item the thread was started for was removed, `context` says so, and prints no item and no `next`. With `--json`, `item` is null and `next` is empty. There is nothing to rewrite, so commit no item, and say in the reply that the item is no longer in the review.

## A thread that settles itself

An earlier version's Update all started one thread on each item whose words were behind the code and that had no open thread. Its message asks for the item's words to be brought up to date. `context` prints `settles itself` on the thread's line, and `--json` gives `"settles": true` in `thread`.

- Change no code. The thread exists to rewrite the item's words.
- Commit the item even when its words still hold. A commit with no change says so, and the item reads `current` again.
- The commit closes the thread. `context` then prints `closed`, which here is expected, so commit nothing more.
- The user won't read the thread. Settle this T3 thread with T3's thread-organize tool, and reply in one line. If the commit failed and you can't fix it, leave the thread open and say why in the reply, so the user finds it in a thread.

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

## A dive

The user selects words on an item's page, or in a file's diff beside it, and asks to dive deeper. The app starts one T3 thread for that question, with no worktree. The thread asks the user with `review ask`, reads the code, and lands its answer with `review dive`. The item's page then shows the answer in a fold, under the section they selected in, or under The files for a selection in a diff. The skill's **Answer a dive** has the steps.

`context` from a dive's thread prints the dive where a thread's line stands. The block gives the dive's item and section, where to read the code, the user's selection with the file and lines of a diff they selected it in, each dive this one is nested in, the section's words, and the question that waits on the user when there is one. It prints no chapters, items or uncovered files. With `--json`, the block is `dive`.

- T3 runs the thread in the project's folder, which may have another branch out. Read where `context` says, which is the checkout it names, or `git show <sha>:<path>` when no checkout has the tip out.
- `review ask` takes one question of 300 characters at the most, and up to 4 `--option` values of 80 characters at the most, no two alike. The user sees them as buttons beside a text box.
- One question waits at a time, and a new question takes the place of the one before it. The same question asked twice is written once, and the command says it is already waiting.
- The user's answer is the thread's next turn, so end the turn after you ask.
- `review dive` checks each snippet against the tip once, as the dive lands. It compares whole lines, and ignores line endings, trailing spaces and the indentation every line of the snippet shares.
- Landing the same file twice writes once. A changed file replaces the dive, which is how you clear a warning.
- A dive's thread writes no item. `review commit` and `review remove` from it exit 1 with `invalid_action` and "A dive's thread answers a question. It writes no item."
- Once a dive is dropped or landed, `context` prints it as one line that says to settle this T3 thread and stop. When its item was removed from the review, `context` says so, and there is nothing to write.

`dive.json` holds four fields, and a field it doesn't list is an error. [The worked dive](example-dive.json) is a valid one.

- `topic` is the fold's title. It is required, and 120 characters at the most.
- `answer` is the answer itself. It is required, and 1,000 characters at the most.
- `detail` is optional Markdown of 8,000 characters at the most. It takes paragraphs, lists, inline code and code blocks.
- `snippets` is optional and holds 8 at the most. Each has a `file`, which is a repo path the tip has, a `caption`, and `code` of 8,000 characters at the most.

[A dive's limits](voice.md#a-dive) are far shorter than these caps, and `review dive` warns past them.

A dive lands under one section of the item's page. `context` and `review dive` name the section by its heading, and `--json` gives its id:

| Heading on the page | Section id | Holds |
|---|---|---|
| What it does | `summary` | `summary` |
| Why it is done this way | `why` | `why` |
| Evidence | `evidence` | the parts below, or `noEvidence` |
| Pictures | `shot` | the first pair of `shots`, or `noShots` |
| More pictures | `shots` | the other pairs of `shots` |
| See it yourself | `steps` | `steps` |
| The files | `files` | `files`, each with the code and tests on it |
| The code | `excerpts` | `excerpts`, in their file's row |
| Tests | `tests` | `tests`, in their file's row |
| Needs you | `needs` | `open` |
| What it costs | `risk` | `cons` |
| What speaks for it | `weigh` | `pros` |
| What you ruled | `ruling` | `quotes` and `notRuled` |
| How it got here | `history` | `history` |
| How it fits together | `arch` | `arch` |
| The section's `title` | `page:<key>` | a section you added with words of its own, by its `key` |

A `Costs`, `Diagram`, `Ruling` or `History` section is the section of the field it draws, `risk`, `arch`, `ruling` or `history`. Where the item no longer has a `page:<key>` section, `context` calls it "a section the agent added".

## An Ask

The user asks a question in a comment chain, about a selection in an item's words or its diff, a whole item, or the review as a whole. The chain's first Ask starts one T3 thread for the chain, with no worktree, titled `COMM - ` and the start of the question. Each later Ask in the chain goes to that thread as its next turn. The skill's **Answer an Ask** has the steps. With `--json`, `context` gives the chain as `ask`, whose `questions` lists every Ask the thread owes an answer, oldest first, and is empty once a reply answers them.

What the app refuses an Ask's thread:

- `review reply` on any chain but its own exits 1 with `invalid_action`, and so does a reply once the review is settled or the chain's item was removed. A reply takes the limits and gets the `style` warnings **A round** gives.
- An Ask's thread writes no item. `review commit` and `review remove` from it exit 1 with `invalid_action` and "An Ask's thread answers a question in its chain with review reply. It changes no code and writes no item."

## A disposable thread

The user presses Discuss in T3 in a comment chain to talk the chain through before they decide what to ask for. The app starts a T3 thread for it, with no worktree, titled `DISP - ` and the start of the chain's first words. The user's words, when they wrote any, go into the chain as a comment first. The skill's **Discuss a chain** has the steps. Pressing Discuss in T3 again starts another thread, and the earlier one stays in T3. The app keeps knowing every one of them as the chain's, so all that follows holds for each. The app sends a disposable thread nothing after its first message, not even when the review is settled. Every later turn is the user writing.

The first message quotes the newest entries of a long chain and says how many earlier ones it leaves out. `review context` from the thread prints the whole chain, where to read the code, the chain's item and the thread's rules, and its `next` is "Answer the user in this T3 thread." With `--json` the chain is `discuss`.

What the app refuses a disposable thread:

- Every command that writes: `review reply`, `review commit`, `review remove`, `review ask` and `review dive` exit 1 with `invalid_action` and "This thread is for talk, so it writes nothing to the review: the user asks for a change by writing a request in Review Assistant." That holds on a settled review too.
- `review pull` serves it as any thread.

## A settled review

The user settles a review when its work is done. A settled review is frozen. The app reads no git for it and takes no change to it until the user brings it back. Settling closes every thread of the review, and sends each one T3 has the `settled` message. It drops every dive still in progress too, and sends each one's thread the `dropped` message. Each chain's Ask thread that still owes an answer gets the chain's `settled` message. A disposable thread gets nothing, and stays open for the user to settle.

That message arrives as your next turn, so a turn already under way can find the review settled first, and so can a round that arrives after the settle. Four answers say so:

- `review context` says the review is settled, and that there is nothing to do but settle this T3 thread and stop. It prints no diff and no `next`. With `--json`, `review.settledAt` is a time, `git` is `{ "kind": "unavailable", "reason": "settled" }`, every item's freshness is `unknown` and `next` is empty.
- `review validate`, `review commit` and `review remove` exit 1 with `invalid_action` and the message "This review is settled. The user brings it back before anything more is committed to it." Nothing was saved.
- `review ask` and `review dive` exit 1 with `invalid_action` and the message "This review is settled, so its dives take nothing more. Settle this T3 thread and stop." Nothing was saved.
- `review reply` exits 1 with `invalid_action` and the message "This review is settled, so it takes no reply. Settle this T3 thread and stop." Nothing was saved.

On any of them:

- Stop committing. Don't run `review validate`, `review commit` or `review remove` again, and change no more code. In a dive's thread, don't run `review ask` or `review dive` again, and in the author's thread or an Ask's don't run `review reply` again.
- Settle this T3 thread and reply in one line, as the skill's **Settle the thread** says in its steps 2 and 3.
- When `context` says this thread is not one the review knows, the thread is not the review's to settle. `context` then says not to settle it. Leave it as it is, and tell the user in one line that the review is settled. A dive's thread and an Ask's are ones the review knows, so settle them. A disposable thread is the user's to settle: `context` says so, so keep answering the user and leave it open.

`review pull` and `review list` still answer on a settled review, and `list` marks it `(settled)`.

## Responses

Errors mean nothing was saved:

| Code | Do this |
|---|---|
| `validation_failed` | Fix every listed issue, then commit again. |
| `not_found` | The review or item id is wrong. Run `review list` for reviews, or `review context <review>` for its items. From `review ask` or `review dive`, the thread you ran it in is no dive of that review. From `review reply`, it is not the review's author, or the review has no chain of that number. |
| `git_unavailable` | Git couldn't read the repo or one of the review's refs. Tell the user which in one line and stop. From `review dive`, run it again, since nothing landed. |
| `invalid_action` | The message says which. The user settled the review, so follow **A settled review** above. Or the dive is dropped or landed, or a dive's thread tried to write an item, so follow **A dive** above. Or `review reply` named a chain no round sent this thread, so reply only on the chains `context` lists. Or an Ask's thread tried to write an item or reply on another chain, so follow **An Ask** above. |
| `usage` | Fix the command. `review ask` and `review dive` run only in a dive's own thread, and `review reply` only in the author's or a chain's Ask thread. |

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
| `invalid_dive` | `dive.json` lacks a `topic` or an `answer`, has a field the shape doesn't list, runs past a cap, or holds a snippet the tip doesn't have. The message says which, and the pointer names the place. For a snippet, copy whole lines that sit next to each other in the file as the tip has it, with no ellipsis. Then run `review dive` again. |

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
| `over_limit` | A title, a summary, a `why`, `open` or `excerpts` runs past its limit. Follow [the limits](voice.md#limits). Keep the excerpts needed to show every file in a repeated edit. From `review dive`, a dive's `topic`, `answer`, `detail` or `snippets` runs past [a dive's limits](voice.md#a-dive). Cut it and run `review dive` again. |
| `unplaced_item` | The review has a reading order, and no group of it names this item. Add the item to the group it belongs with in `path`, or to a new group. |
| `no_pr_description` | The review has items and no PR description. Write `pr` in `review.json` last, from what the items say, as [A PR description](writing-a-review.md#a-pr-description) says. |
| `style` | A field holds an em dash, an en dash used as a dash, a curly quote, a banned word or a bold label that opens a line, or the `why` or an added section repeats a sentence said above it. The message names what it found. Rewrite the sentence as [the voice rules](voice.md#voice) say. A group's `why` is checked the same way, and so are a dive's `topic`, `answer`, `detail` and captions. From `review reply`, the reply is saved, so write the next one without it. |
