# Writing a review

The user reads a review to decide, item by item, whether the tip is what they want. A good item lets them say yes or no without opening the diff, and tells them what the yes costs. The diff is one click away in the app, so an item never repeats it.

## Read before you write

`review context <review>` gives the two refs as they resolve now and their merge base. The review covers `mergeBase..tip`, which is what a pull request would show.

- Read what the thread was given first. A review plan holds what git established, the chapters to write, the reviewer's answers and other people's claims, each under its own heading. A handoff holds an agent's claims about its own change.
- Read the whole range: `git diff --stat <mergeBase>..<tip>` for its shape, `git log --oneline <mergeBase>..<tip>` for its order, then the diffs themselves.
- Read the project's decision records for that range: ADRs, briefs, design docs, commit bodies, and notes of earlier threads. The user's rulings come from these and from nowhere else.
- Work out the intent from the strongest source there is: the user's words, then a decision record, then what the author wrote, then the code. Where the code and a claim disagree, describe the code and say what the claim says. Where the code fits more than one intent, name each, and ask in `open` when the answer changes what the user would decide.
- When the change moves many files onto one pattern, compare them with each other as well as with the base. A file that breaks the pattern is either meant to or was missed. Show both paths, and ask which when nothing says.
- Find the project's own way to show a screen: its Storybook, its Playwright gallery, its e2e screenshots. Screenshots come from there.

## Split the diff into chapters and items

A **chapter** is an area of the product or a kind of work: "Checkout", "Search", "Build and tooling". Order the chapters so each builds on the ones before it, with the foundations first and the rules that hold the code in place last. Give each a title and a one-sentence blurb.

An **item** is one behaviour or decision the user can say yes or no to.

- Test the split with one question. Could the user approve this and send its neighbour back? If so they are two items. If approving one forces the other, they are one.
- Title the item with the behaviour as a fact: "Back returns to the same place in the results". An area name such as "Search fixes" tells the user nothing to approve.
- Changes with no behaviour of their own, such as renames and test upkeep, share one under-the-hood item per chapter.
- Give each id a short chapter prefix and a kebab-case name: `search-back-position`, `checkout-card-declined`. An id is permanent.
- Cover every changed file. A file belongs in every item whose behaviour it carries, so one file can sit in several. `context` lists the files no item covers, and the review is complete when that list is empty.

## Cover every change

`context` counts a file as covered once an item lists it. That says nothing of the separate changes inside it, so check those yourself.

- Account for each change in a file's diff: an excerpt of the item it belongs to, or a sentence in `fileNotes` for one that needs no more.
- A repeated pattern is explained once and still covered everywhere. Give every file that follows it an excerpt of its own, and say in words only what differs there.
- When a change has no reason you can find, give it an item that says what it does and that nothing explains it. Never fold it into a neighbour that doesn't mention it.
- Include deletions, renames and binary files. They have no lines to excerpt on the tip, so name each in `fileNotes`, or in `noEvidence` when the item has nothing else.

## Commit chapter by chapter

1. Pull the working copy with `review pull <review>`, and write the full chapter list into `review.json`.
2. Write one chapter's items, add their ids to `review.json` `items` in the order they sit in the chapter, and run `review validate <review>`, then `review commit <review> --note "Chapter 3: Checkout"`. A chapter with no item yet shows in the app as still to come.
3. Write the next chapter the same way.

Each commit only adds or changes the items in the copy, so the copy can stay in place across chapters within one turn.

## A reading order

Chapters sort the items by area. The reading order sorts them for reading: the user turns on In order in the app and reads the items group by group. `path` in `review.json` holds it.

```json
"path": [
  { "why": "Data model comes first", "items": ["orders-schema", "orders-migration"] },
  { "why": "Same failed-save path", "items": ["order-save-banner", "order-save-retry"] }
]
```

- A group is a run of items the user should read together, in the order to read them. Its items can come from any chapter.
- `why` says in at most 5 words why the group's items belong together. It heads the group in the app, so write one plain line.
- Put every item of the review in exactly one group. An item no group names draws an `unplaced_item` warning, and the app lists it under "Not placed yet".
- Order the groups so each prepares the next, with what the rest depends on first.
- The agent that writes a review writes `path` last, when every chapter exists.
- When the review has a reading order, a `cover` thread adds each item it writes to the group it belongs with, or to a new group. When it has none, the thread leaves `path` out.
- A commit that leaves `path` out keeps the order the review has.

## A guide

The overview opens with the guide: `guide` in `review.json`. Only `purpose` is required.

```json
"guide": {
  "purpose": "A failed save says why on the form, and keeps what the user typed.",
  "approach": "Every order failure gets its words from one function, and the form shows them above Save.",
  "explainers": [
    { "id": "failure-words", "title": "Where the words come from", "summary": "One function turns an API error into a sentence.", "body": "`describeSaveFailure` puts what failed first, then the API's reason when it gives one.", "files": ["src/orders/saveFailure.ts"], "items": ["order-save-banner"] }
  ]
}
```

- `purpose` says what the change sets out to do, in a sentence or two. Name the source of stated intent, and label an inference.
- `approach` says how it goes about it, in the order that helps someone read the code. Leave it out for a change of one idea.
- When an overview points to a specific decision, list the relevant item IDs in `attentionItems` so the reader can jump straight to them.
- `attention` says where the user's judgement is needed: an ambiguity, an exception, a change nothing explains. Leave it out when there is nothing, and never fill it with a general risk.
- An explainer covers one thing several items rest on: a shared component, a hook, a layout, a decision. Write one when it saves the same paragraph in two or more items, whether the change introduces the code, modifies it or only relies on it. Say which, and say what changed for the code that uses it.
- Link by `items`. Each of those items shows the explainer, so the item says only what is particular to it.
- An explainer covers no file. A shared file the change touches still has an item, with its own evidence.
- A commit with `guide` replaces the whole guide, so start from the one `pull` wrote. Leave it out and the review keeps the one it has. Update it when a round changes what it says.

## A PR description

The overview ends with a PR description the user copies into the pull request: a title, and a short body in Markdown. `pr` in `review.json` holds it. Each part has its own copy button, and the user pastes it as you wrote it.

```json
"pr": {
  "title": "Say why an order didn't save, and keep what the user typed",
  "body": "When saving an order fails, the form now keeps every field as typed, and a banner above Save names the fault.\n\nChecked with the order form's tests, and by hand with a delivery date in the past."
}
```

- Write it last, with the reading order, from what the items say. It needs no code you haven't read for the items.
- The title is one line of 72 characters or fewer. A line break in it is an `invalid_manifest` error, and a longer one draws an `over_limit` warning.
- The body is 150 words or fewer, fenced code aside, and draws an `over_limit` warning past that. Say what the branch does and why, in the user's terms, then how it was checked. Leave out the list of files, since the pull request shows them.
- It follows [the voice rules](voice.md#voice), and a break of one draws a `style` warning.
- A review with items and no `pr` draws a `no_pr_description` warning, and the app's Tighten asks for one. A warning never refuses a commit, so commit chapters before the description exists.
- A commit that leaves `pr` out keeps the description the review has. When a round changes what the branch does, rewrite `pr` so it still says what the branch does.

## Compose the explanation

Start with a concrete consequence. Give the reader just enough context to recognise the part of the product. A one-line change can deserve a worked example. A mechanical rename might only need a sentence and the changed line.

Use the optional `story` object when order matters. Ask what the reader needs to decide, then place evidence beside the claim it supports. Show a surprising interaction as soon as it matters, even when the other half lives in another chapter. Keep each fact in one place. Omit `why` if its entire point already appears in the story.

For example, an item with a summary of “A payment can fail without triggering the alert configured for it” might continue like this, given one matching entry in `excerpts`.

```json
{
  "story": {
    "blocks": [
      { "kind": "paragraph", "key": "limit", "text": "A rule fires when the failure count exceeds its threshold. The payment rule sets that threshold to 0." },
      { "kind": "excerpt", "index": 0 },
      { "kind": "example", "title": "When the first alert fires", "cases": [
        { "label": "Omitted", "input": "No threshold", "after": "The default is 5. Failure 6 triggers an alert." },
        { "label": "Zero", "input": "Threshold 0", "after": "The loader replaces 0 with 5. Failure 6 triggers an alert here too." }
      ] },
      { "kind": "inference", "text": "The example uses zero explicitly. That suggests the first failed payment should trigger an alert." },
      { "kind": "concern", "text": "Up to five failures in a sample go unreported.", "fix": "Keep explicit zero thresholds and test the payment rule." }
    ],
    "learn": ["Which other inputs can trigger this fallback?"],
    "cases": ["Does the payment rule fire on one failure?"]
  }
}
```

- Use up to 16 blocks. Preserve a block's unique `key` as you revise its wording. Recheck zero-based excerpt indices whenever you reorder the source examples.
- Put secondary explanations in `detail` blocks with a short `title` and `text`. Label uncertain rationale with `inference`. A `concern` needs a concrete consequence. Its optional `fix` opens an editable comment.
- Give an `example` 2 to 8 cases, each grounded in the code. You may include `before` and `explanation`. These illustrations never run code. Report actual checks separately in `tests`.
- `story.cases` suggests up to six useful checks. `story.learn` offers up to four questions for further exploration. Leave basic language lessons out of the main explanation unless the decision turns on them.
- For an inline code term, `story.docs` takes up to eight objects containing the exact `term` and a known public HTTPS `url` for official documentation. Omit guesses. Put up to three project conventions worth remembering in `story.knowledge` for the reader to confirm.
- A change request is an opportunity to check the idea against the implementation. If it would break working behaviour, explain the problem in that conversation, offer an alternative and ask for a decision. Continue unrelated requests separately.

## Write each field

`GUIDE.md` in the working copy gives each field's type. This is what to put in it. [The worked example](example/items/order-save-banner/item.json) shows one item written this way.

Use [the length and voice rules](voice.md) for the fields you need. A small item can be complete with its purpose, evidence and files. Leave out everything that does not change how someone would review it. They give the limits, the plain voice an item is written in, and the warnings `review validate` prints for a break. The user decides from the top of the item page, which shows the summary, the why, the evidence and the `open` questions.

**`summary`.** This is what the item does. Say what the reviewed app did on the base and what it does on the tip, in the terms of someone using it: the words on screen, the sizes, the order things happen in. Name files only in an under-the-hood item. Stay within [the limit](voice.md#limits).

**`whySource`.** When you give a reason, mark where it came from. Use `commit` for a recorded reason, `reviewer` for a direct answer, `handoff` for the originating agent’s account, `pull-request` for a PR description or comment, `linked-work` for a linked issue or work item, `inference` for an explanation suggested by the code, or `unknown` when the available evidence leaves intent open. A handoff cannot speak for the reviewer.

**`whyCommit`** lets the reader check the original message beside your explanation. If you use `whySource` of `commit`, give the full commit id from the comparison. Check that the message actually states the reason. Label a motive you deduced from the change as `inference`.

**`why`.** Explain the purpose, the constraint or the decision this follows. Name the source of recorded intent. Label an explanation inferred from the implementation as an inference. If intent is unknown, say what the code establishes and what remains unknown. Treat an author handoff as a claim to check. Do not say again what it does. Omit `why` when the summary already makes the purpose clear. Stay within [the limit](voice.md#limits).

**Evidence.** For each thing the summary claims, point at something that shows it: an excerpt, a test, a screenshot pair or `steps`. Pick the one that shows it best in `evidenceLead`: `"shots"`, `"code"`, `"tests"` or `"steps"`. If nothing shows the item, say so in one sentence in `noEvidence`, and leave `steps` null. A new item with no evidence and no `noEvidence` is refused.

When files in one chapter repeat a change, check how the edit affects each caller. They can share one item only if the behaviour and purpose match. Preserve an exact excerpt for each file, following [the exception for repeated edits](voice.md#limits).

**Exact excerpts.** The app matches an excerpt to the lines it shows, and only a match ties the user's approval to that code. For a match:

- Copy whole lines, with their own indentation, from the merge base for `before` and from the tip for `after`. Use no ellipsis, and leave no line out between the first and the last.
- Give both sides when both have lines. An edit needs the old lines in `before` and the new ones in `after`. One side alone leaves the change unmatched. `null` is only for a side that has no lines.
- Include every changed line of the edit. Add unchanged lines around it when the same lines appear elsewhere in the file, because an excerpt that fits two places matches neither.
- Use one excerpt for each separate edit that carries the behaviour. When a file has more edits than the limit allows, they are often more than one behaviour, so look at the split again before you drop one.

**Tests.** Keep three things apart: a test that exists, a test this change adds, and a test you ran. Say a test passed only when you ran it at this tip or a check on this commit says so, and name which. A result from an earlier commit is not a result for this one.

**`route`.** Give the path where the behaviour shows in the running app, such as `/orders/new`, when there is one. Take it from the app's own routes. Write `:id` for a value the reader has to choose, and say in `steps` which to use.

Review Assistant uses each item’s route with the server started in **Verify → Application**. When asked to set up a project, preserve existing entries in the root `t3.json` and add a named preview under `scripts`. For example, `{"name":"Web","command":"npm run dev -- --port 5173","previewUrl":"http://localhost:5173/"}` suits a dev script that accepts that flag. Use the project’s actual command and port. For an app that reads `PORT`, a path such as `/dashboard` lets Review Assistant choose the port. Leave starting it to the reviewer.

**`steps`.** Write steps a person can follow from a clean checkout, and end them with what they will see. `setup` is one line to run first, or null. `do` lists the steps in order. `see` says what the person should then see. A visible item with no `steps` draws a `no_steps` warning. Leave `steps` null when the change can't be seen running. When a user would see the change but it can't be run from a checkout, leave `steps` null and the warning standing, and keep `visible` true.

**`visible`.** True when a user of the reviewed app would see the change.

**`history`.** Fill it only when the route matters: the branch tried it another way first, or reverted something. Otherwise null.

**`ruling`, `quotes`, `notRuled`.** These say who decided.

- `ruled` needs the user's own words. Quote them exactly in `answer`, with what they were asked in `question`, the `date`, and the `source` where the words are: a file, a document section, a thread.
- `attributed` is for a record that says the user decided without giving their words. Put the recorded decision in `question` and leave `answer` null.
- `not-ruled` is everything else, and it is the common case.
- Set `partly` when their ruling covers part of the item, and list each choice it leaves open in `notRuled`.
- `answer` holds their exact words or null. A paraphrase there is a false record.

**`pros` and `cons`.** Both are optional. Include either independently when it would change the reviewer's decision. A benefit that restates the summary adds nothing. Describe a concrete cost with its evidence and who it affects. Put the most consequential first. An entire chapter can have no concerns.

**`open`.** Ask only questions that are the user's to decide, each one answerable with a yes, a no or a choice between named options. "Is this acceptable?" is the approval itself, so leave it out. The page lists every one under Needs you, so a question the user need not answer costs them a read.

**`excerpts`.** Show the few lines that carry the change, before and after, about fifteen lines a side at most. The caption says what to notice. `before` is null for new code, and `after` is null for code that went.

**`tests`.** List the tests that pin this behaviour: the file, the test's name as written, its kind, and in `proves` the behaviour it holds in one sentence. Fill `mutation` only when you put the old behaviour back and watched this test fail, and say what you put back. Leave the list empty when no test covers this change. Mention a gap only when you can identify a specific behaviour at risk.

**`arch`.** Add a diagram only when the structure changed: what imports what, or where a thing lives. Give each side an SVG per theme, or a few lines of text with `kind: "text"`. The app shows an SVG as an image, so keep it self-contained: inline styles, system fonts and no script.

**`files`.** List every repo path the item covers, with forward slashes, its tests and docs included. The app reads these files to know when the code has changed since the words were written and since the user approved. Name each file in an excerpt or a test, or it draws a `file_without_evidence` warning. An item with a `noEvidence` draws none.

**`fileNotes`.** Give a file one sentence on what changed in it when its path doesn't say. Key the note by the path as `files` lists it.

**`sections`.** Add a section only when it would change what the user decides or where they look. Three at most. Put first the one they most need. Leave out anything the summary, the why and the evidence already say, since a repeated sentence draws a warning. Choose a `type` from this catalog:

| Type | Shows | It holds |
|---|---|---|
| `Costs` | What the change costs, from `cons` | `cons`: the indexes of the cons to show, counted from 0, or null for all |
| `BeforeAfter` | Two short statements side by side, the base and the tip | `title`, `before`, `after` |
| `Table` | Rows of two or three columns | `title`, `columns`, `rows`, each row as long as `columns` |
| `Points` | A titled list | `title`, `points` |
| `Diagram` | How the pieces fit, from `arch` | nothing more |
| `Ruling` | What the user ruled, from `quotes` and `notRuled` | nothing more |
| `History` | How the branch got here, from `history` | nothing more |
| `Note` | One or two sentences that fit nowhere else | `title`, `text` |

`review validate` refuses a section that breaks one of these rules, with an `invalid_item` error that points at it:

- A `key` starts with a letter, is at most 32 characters of lower-case letters, digits and hyphens, and is unique in the item.
- `Costs`, `Diagram`, `Ruling` and `History` show one of the item's fields and carry no words of their own, so fill the field and leave the words there. Each appears at most once, and only when its field has something in it.
- A `Costs` list names at least one index. Each index is below the number of `cons`, and none is named twice.
- A `Table` has two or three columns, and every row has as many cells as `columns`.
- No title, point, cell or text is empty.

The page draws the sections after Needs you, in your order, each with the tag "Added by the agent", and the outline lists each one by its title. A section with words of its own is the section `page:<key>`, so a comment or a dive on it keeps its place for as long as the key stays. Keep the key when you rewrite the words. Change the key, or remove the section, and its comments move to the top of Comments with a line that says the part of the page is gone.

`Costs`, `Diagram`, `Ruling` and `History` draw a field and take its row out of Also on file, so the field shows once. Their comments and dives stay with the field. They sit in the section while it is there, and go back to the row when it is removed. A `Costs` that names some of the cons shows those, and the rest stay in Also on file under "Other costs".

## Screenshots

A visible item shows its screen before and after.

- Take both from the project's own harness with made-up data, at the same viewport and in the same state. Take the after shots on the tip. Take the before shots on the merge base, in a temporary `git worktree` that you remove afterwards.
- Save each as webp or png in the item's folder under a name that says what it is: `results-before.webp`, `results-after.webp`.
- Put the most telling pair first. The page draws every pair in Evidence, in your order.
- `label` says what to look at: "The results after going back: the fourth product at the top, the filter still set."
- A screen that is new has `before: null`. A screen that should not have moved, and didn't, is worth a shot with `same: true`.
- `note` holds a caveat about the pair, such as data that differs between the two.
- When a visible item has no screenshot, say why in `noShots` in one sentence: "The harness can't reach the MFA screen without a real code."

## Cover new changes

A `cover` thread, which an earlier version of the app started, covers the tip's changed files that no item lists, and so does a review you carry on with. Place each file `context` names:

- If an existing item's behaviour includes the file, add the path to that item's `files`. Bring the item's words up to date when the file changes what they say.
- If the file carries a behaviour no item describes, write a new item in the chapter it belongs to. Add a chapter only when no existing one fits. When the review has a reading order, place the new item in it as [A reading order](#a-reading-order) says.
- If the tip no longer changes a file an item lists, take the path out of that item. An item left with nothing to describe goes in the reply for the user to remove.

The job is complete when `review context <review>` lists no uncovered file.

## Finish

Read the review through in order once it is whole. Each item's title should make sense on its own in the app's contents list, and no two items should claim the same behaviour. Then reply in a few lines with the counts and the open questions that most need the user.
