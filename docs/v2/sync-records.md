# Commit pins and decision records

A later version will let the user approve on the phone while the host is unreachable. The host will then judge that approval against the version the user read. That needs two things: the commits of that version must still be in the repository, and the decision must say which version it was.

## Pins

A review compares a base and a tip. Rebasing the branch leaves the old tip on no branch, and a later garbage collection deletes it. revdoc keeps such a commit with a ref of its own, called a pin.

### What is pinned, and when

A pin is the ref `refs/revdoc/<review>/<commit>`, where `<commit>` is the full commit ID and also what the ref points to. Naming the ref after the commit means that pinning a commit twice changes nothing, and that a commit which is the base of one comparison and the tip of another needs one ref.

Three commits are pinned for a comparison: the base, the merge base and the tip.

| When | What is pinned |
| --- | --- |
| An agent commits to the review (`review commit`) | The review's comparison at that moment. `review validate` pins nothing. |
| A guide is imported | The review's comparison, when both refs resolve and share history, and the commit the guide was written against |
| A decision is stored: approving or reopening an item, marking or reopening a file, undoing an approval, accepting a fix that restores an approval, or reopening items after a dependency changed | The comparison on screen, and the one the decision is bound to when that is another. For an undo, those of the decision it puts back. |

The transaction that stores a decision also stores which commits it needs, in `review_pin`. The refs are written straight after it, before the request is answered. If the app stops in between, the next start writes them.

These are not pinned:

- A comparison that was only read. A review pack for the phone must list its commits with `PinRows.want` and call `ReviewPins.hold`.
- The commit of a writer's own branch, until it reaches the review's tip.
- The tip that **Finish** records, and the commits behind a resolved request, unless a decision or a publication was made on them.
- The objects of a submodule. They are in the submodule's own repository.

### When a pin can't be written

The decision and the publication stand. Refusing them would stop a review in a read-only repository, which works today, and would protect nothing, because the user has already read the code. `review_pin` says what happened to each commit.

| State | Meaning | Tried again |
| --- | --- | --- |
| `wanted` | Not tried yet, or the app stopped first | At the next decision, publication or start |
| `held` | The ref is there and points to the commit | The same, if the ref has gone since |
| `failed` | Git couldn't write the ref: the repository is gone, read-only or locked, git took longer than 10 seconds for the review's pins, the repository gets no pins, or the commit is damaged or can't be read | The same |
| `gone` | The repository no longer has the commit, or another tool has pointed the ref at something else | Only when a decision or publication is made on the commit again |

A problem is written to `server.log` when a commit's state changes to `failed` or `gone`, and not again at each start. The app shows nothing.

**Damaged commits.** Git accepts a ref to a commit whose tree, parent or file it has already deleted. The user's own `git gc` and `git fetch` then fail on it. So before it writes a ref, revdoc has Git walk everything the commit needs that no ref already keeps. A commit that fails the walk gets no ref. The walk finds objects that are missing, not files whose stored contents are damaged. Like the check that `git fetch` makes, it takes a commit that a branch already reaches to be whole. It fetches nothing in a partial clone.

A branch or another ref that points to a missing commit makes every walk in the repository fail, so nothing is pinned there until it is repaired. `git gc` and `git prune` refuse to run in such a repository too, so they delete nothing meanwhile.

**Repositories that get no pins.** revdoc writes none where a pin would leave the machine or could do harm:

- One with a mirror remote (`remote.<name>.mirror`, which `git clone --mirror` sets) or a push setting that takes in the pins, such as `refs/*:refs/*`. A plain `git push` would publish the pinned commits. The settings of each linked worktree count, and one is enough.
- One that borrows objects from another repository (`git clone --shared` or `--reference`). The other repository can delete a borrowed object, and `git gc` then fails here on the pin.

### When pins are removed

- **Deleted review.** All its pins are removed. The delete moves their names to `review_pin_release`, and the rows go once Git has removed the refs. A repository that is gone or read-only at that moment is tried again at each start, with a line in the log each time. A locked ref holds back only its own review's pins.
- **Settled review.** Its pins stay. The user can bring a settled review back, and its approvals must still show what was approved.
- **Changed base or tip.** The older pins stay, because decisions refer to them.

revdoc removes only refs it has stored the names of, wherever they point by then. It never touches another ref under `refs/revdoc/`, because another home may own it.

### Reviews from before this change

The upgrade lists the commits of every stored decision as `wanted`, for open and settled reviews. The first start pins those that are still whole and marks the missing ones `gone`. A review with no decision, and an approval that was imported or made before decisions were stored, names no commit. The next publication or decision pins the comparison it is made on.

### What the user's repository sees

Pins change no file, index, `HEAD`, branch, tag or setting. The refs are written to the repository's common folder, so a review in a linked worktree pins in the same place, and removing the worktree keeps the pins. The user's hooks don't run for them, neither those in a hooks folder nor those set in Git's configuration. They get no reflog.

Checked with Git 2.54:

| Command | Effect |
| --- | --- |
| `git status`, `git branch -a`, `git tag`, `git log`, `git describe` | Nothing |
| `git push`, `git push --all`, `git push --tags` | Not pushed |
| `git fetch`, `git fetch --prune`, `git pull`, `git clone` | Not fetched, pruned or copied |
| `git rebase --update-refs` | Not moved |
| `git gc`, `git prune` | Kept, with everything the commit needs. `gc` packs the refs into one file. |
| `git log --all`, `git for-each-ref`, `git show-ref`, `git describe --all`, `git bundle create --all` | Included, because these ask for every ref. After a rebase, `git log --all` still lists the old commits. |
| `git name-rev` | Can name a commit by its pin when no branch or tag reaches it |
| `git fetch --prune` in a clone whose fetch setting takes in every ref (`git clone --mirror`, `git remote add --mirror=fetch`) | **Deleted**. The next start or decision writes them again, if the commits are still there and the clone may get pins. |
| `git push --mirror` | **Pushed**, and so are the commits. `git clone --mirror` of the repository copies them too. |
| `git ls-remote` and `git fetch` from another clone of this repository | Listed, and fetched when asked for by name |

Git before 2.38 also prints the ref's name beside a pinned commit in `git log`.

A mirror remote that is added after a review was pinned does push the pins that are there. So does a push setting that applies only while some branch is checked out. revdoc doesn't change the user's Git settings to prevent it.

### How many there are

A comparison adds at most three refs, and one that shares its base with the last adds one. Writing them takes about 50 milliseconds of an approval, and finding them there about 10. In a test repository with 12,000 commits, 10,000 pins from 2,000 reviews changed the time of `git status`, `git log` and `git commit` by nothing measurable. Until `git gc` packed the refs, `git fetch` took 0.65 seconds instead of 0.04, and the refs took 39 MB. Packed, they took 1 MB and `git fetch` was as fast as before.

To remove every pin by hand, with the host stopped:

```sh
git for-each-ref --format='delete %(refname)' refs/revdoc/ | git update-ref --no-deref --stdin
```

The next start writes the pins of existing reviews again, unless the repository gets no pins by then. To keep a commit from being pinned again, delete the review.

### Limits

- A copy of `review.db` in another home has the same review IDs. Deleting a review in the copy removes the pins that the original uses. The original writes them again at its next start or decision.
- A repository that moved keeps its pins. revdoc knows the review by the old path and can no longer remove them.
- `git filter-repo` and `git filter-branch -- --all` rewrite pins as they rewrite every ref. revdoc leaves a rewritten pin as it is until the review is deleted, so it doesn't bring back history that was removed on purpose.

## What was read

Each row of `review_decision` says what the user had on screen, in columns of its own.

| Column | Item decision | File decision |
| --- | --- | --- |
| `item_revision` | The item's revision | The item's revision when approving an item marked the file. Empty when the user marked the file itself, because a file has no revisions. |
| `content_hash` | The hash of that revision | The file's fingerprint, which covers both versions, the names and the mode |
| `base_sha`, `merge_base`, `tip_sha` | The comparison on screen | The comparison the mark was checked against |
| `token` | What the client sent to show which version it had: the decision token, the fix token or the dependency's token | The file's fingerprint, or the token that approved the item or accepted the fix |
| `client`, `operation` | The `Origin` of the write | The same |
| `restores` | For an undo, the `seq` of the decision it puts back | The same |

`comparison` in the row's JSON is the comparison a decision is bound to. For an approval and a file decision it is the same as the columns. For the reopening of an item, the JSON keeps the comparison, the revision and the files of the approval that was withdrawn, and the columns say what the user saw when they reopened it.

**Undo.** The quick undo of an approval puts the earlier decision back as a new row. The row copies what was read from that earlier decision, because the restored approval holds for that version and not for the one on screen. `client` and `operation` are those of the undo. An undo with no earlier decision to put back stores a withdrawal, with what was on screen. It does so too when it brings back an approval that came with an imported guide, because that approval has no row. The newest row then says withdrawn while the item shows as approved.

**Marks on files.** A mark names the file's version by its fingerprint and says nothing of the comparison. When another file changed between reading and marking, the columns hold the newer comparison, in which this file is the same.

**Selections.** A file decision holds the file's whole selection after it, blocks from earlier decisions included.

**Imported approvals.** An approval that came with an imported guide has no decision row. Reopening it now stores one, with the comparison on screen in both places.

Rows from before this change have these columns empty, and so has an undo that puts such a row back, apart from `restores` and its origin. `client` and `operation` are also empty when the caller sent no origin.

`DecisionHistory.provenance` in `src/core/decisions/history.ts` reads them back.

## Fingerprints on reads

| Response | Says which content | Says which commits |
| --- | --- | --- |
| `diff` of a changed file | `fingerprint`, the one a file decision is made with | `comparison` |
| `diff` of an unchanged file, with `context=file` | `plain.fingerprint` | `comparison` |
| `diff` of a writer's branch | Nothing. No decision is made on it. | `comparison`, from the review's tip to the branch |
| `source` | `fingerprint` | `comparison` |

`comparison` has the shape of `git` in the review's view: `baseSha`, `mergeBase` and `tipSha`.

A fingerprint names the file's two versions, the one at the merge base and the one at the tip. When only the base moves on, `baseSha` changes and the fingerprint doesn't. `plain.fingerprint` covers the file's path and content but not its mode, and no decision is made with it.

In a repository that uses `git replace`, the text shown is the replacement's and the fingerprint names the original, so the two can disagree.

A fingerprint doesn't cover how Git draws the patch, which follows the `context` asked for and the user's Git settings, or the annotations, which follow the review.

`diff` can answer from a reading up to 1.5 seconds old. Its fingerprint and commits are then those of that reading, and a decision made with them is refused if the file has changed since.
