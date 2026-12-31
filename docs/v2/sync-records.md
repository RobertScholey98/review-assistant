# Commit pins and decision records

A later version will let the user approve on the phone while the host is unreachable. The host will then judge that approval against the version the user read. That needs two things: the commits of that version must still be in the repository, and the decision must say which version it was.

## Pins

A review compares a base and a tip. Rebasing the branch leaves the old tip on no branch, and the next garbage collection may delete it. revdoc keeps such a commit with a ref of its own, called a pin.

### What is pinned, and when

A pin is the ref `refs/revdoc/<review>/<commit>`, where `<commit>` is the full commit ID and also what the ref points to. Naming the ref after the commit means that pinning a commit twice changes nothing, and that a commit which is the base of one comparison and the tip of another needs one ref.

Three commits are pinned for a comparison: the base, the merge base and the tip.

| When | What is pinned |
| --- | --- |
| An agent commits items to the review (`review commit`) | The comparison the items were checked against. `review validate` pins nothing. |
| A guide is imported | The comparison, when both refs resolve, and the commit the guide was written against |
| The user approves or reopens an item, or marks or reopens a file | The comparison on screen |
| The user accepts a fix that restores an approval, undoes an approval, or reopens items after a dependency changed | The comparison on screen |

The pin is written before the decision is stored, and before the last check that the comparison is still current. A refused decision can therefore leave a pin. It goes with the review.

A comparison that was only read is not pinned. A review pack for the phone must call `hold` in `src/core/review/pins.ts` for the comparison it carries.

### When a pin can't be written

The decision and the publication stand. Refusing them would stop a review in a read-only repository, which works today, and would protect nothing, because the user has already read the code. The `review_pin` table says what happened to each commit.

| State | Meaning | Tried again |
| --- | --- | --- |
| `wanted` | Not tried yet, or the app stopped first | At the next start |
| `held` | The ref was written | At the next start, if the ref has gone since |
| `failed` | Git couldn't write the ref: the repository is gone, read-only, locked or too slow | At the next start |
| `gone` | Git can't read the commit, or something the commit needs | Only when it is published or decided on again |

A new problem is written to `server.log` once. The app shows nothing.

**Damaged commits.** Git accepts a ref to a commit whose tree, parent or file it has already deleted. The user's own `git gc` and `git fetch` then fail on it. So before it writes a new ref, revdoc asks Git to walk everything the commit needs that no ref already keeps, with the check that `git fetch` makes. A commit that fails is `gone` and gets no ref. The check fetches nothing in a partial clone.

### When pins are removed

- **Deleted review.** All its pins are removed. The delete stores a row in `review_pin_release`, and the row goes once Git has removed the refs. A repository that is gone or read-only at that moment is tried again at each start.
- **Settled review.** Its pins stay. The user can bring a settled review back, and its approvals must still show what was approved.
- **Changed base or tip.** The older pins stay, because decisions refer to them.

Refs under `refs/revdoc/` for a review this home doesn't know are never touched. Another home may own them.

### Reviews from before this change

The upgrade lists the commits of every stored decision as `wanted`, for open and settled reviews. The first start pins those that are still whole and marks the others `gone`. A review with no decision, and an approval imported or made before decisions were stored, names no commit. The next publication or decision pins the comparison it is made on.

### What the user's repository sees

Pins change no file, index, `HEAD`, branch, tag or setting. The refs are written to the repository's common folder, so a review in a linked worktree pins in the same place, and removing the worktree keeps the pins. The user's hooks don't run for them, and they get no reflog.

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
| `git push --mirror` | **Pushed**, and so are the commits. `git clone --mirror` of the repository copies them too. |
| `git fetch --prune` in a mirror clone | **Deleted**. The next start or decision writes them again if the commits are still there. |

Git before 2.38 also prints the ref's name beside a pinned commit in `git log`.

revdoc doesn't change the user's Git settings to hide pins from a mirror push.

### How many there are

A comparison adds at most three refs, and one that shares its base with the last adds one. In a test repository with 12,000 commits, 10,000 pins from 2,000 reviews changed the time of `git status`, `git log` and `git commit` by nothing measurable. Until `git gc` packed the refs, `git fetch` took 0.65 seconds instead of 0.04, and the refs took 39 MB. Packed, they took 1 MB and `git fetch` was as fast as before.

To remove every pin by hand, with the host stopped:

```sh
git for-each-ref --format='delete %(refname)' refs/revdoc/ | git update-ref --stdin
```

The next start writes the pins of existing reviews again.

### Limits

- A copy of `review.db` in another home has the same review IDs. Deleting a review in the copy removes the pins that the original uses. The original writes them again at its next start or decision.
- A repository that moved keeps its pins. revdoc knows the review by the old path and can no longer remove them.
- `git filter-repo` and `git filter-branch -- --all` rewrite pins as they rewrite every ref. The old commits are then lost.

## What was read

Each row of `review_decision` says what the user had on screen, in columns of its own.

| Column | Item decision | File decision |
| --- | --- | --- |
| `item_revision` | The item's revision | The item's revision when approving an item marked the file. Empty when the user marked the file itself, because a file has no revisions. |
| `content_hash` | The hash of that revision | The file's fingerprint, which covers both versions, the names and the mode |
| `base_sha`, `merge_base`, `tip_sha` | The comparison on screen | The same |
| `token` | What the client sent to show which version it had: the decision token, the fix token or the dependency's token | The file's fingerprint, or the item's token |
| `client`, `operation` | The `Origin` of the write | The same |

The existing `comparison` in the row's JSON is the comparison a decision is bound to. It is the same as the columns for an approval. For a reopening it is the comparison of the approval that was withdrawn, and the columns say what the user saw when they reopened it.

**Undo.** The quick undo of an approval puts the earlier decision back. The new row copies what was read from that earlier decision, because the restored approval holds for that version and not for the one on screen. `client` and `operation` are those of the undo.

**Imported approvals.** An approval that came with an imported guide has no decision row. Reopening it now stores one, so a reopening is always recorded.

Rows from before this change have these columns empty. `client` and `operation` are also empty when the caller sent no origin.

`DecisionHistory.provenance` in `src/core/decisions/history.ts` reads them back.

## Fingerprints on reads

| Response | Says which content | Says which commits |
| --- | --- | --- |
| `diff` of a changed file | `fingerprint`, the one a file decision is made with | `comparison` |
| `diff` of an unchanged file, with `context=file` | `plain.fingerprint` | `comparison` |
| `diff` of a writer's branch | Nothing. No decision is made on it. | `comparison`, from the review's tip to the branch |
| `source` | `fingerprint` | `comparison` |

`comparison` has the shape of `git` in the review's view: `baseSha`, `mergeBase` and `tipSha`.

A fingerprint names the file's two versions. It doesn't cover how Git draws the patch, which follows the `context` asked for and the user's Git settings, or the annotations, which follow the review.
