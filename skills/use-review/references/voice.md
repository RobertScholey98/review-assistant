# Length and voice

The user reads an item from the top and stops as soon as they can decide. Write it short and plain. `review validate` checks the rules a machine can check and warns about each break.

## What the user reads first

Lead with a short summary and give a reason where it adds something. You can [compose the explanation](writing-a-review.md#compose-the-explanation) with story blocks in the order the reader needs them. Keep optional detail folded. The page also uses these fields.

1. What it does, which is the `summary`.
2. Why it is done this way, which is the `why`.
3. Evidence, which leads with the kind `evidenceLead` names: the first screenshot pair or the `noShots` reason, the steps, or the file whose code or test shows the change.
4. Needs you, which lists every question in `open` with a box under each for the user's answer. The bar over the page counts the questions, and a reply never lowers the count.

Choose the evidence that makes the decision easiest.

- Name in `evidenceLead` the kind that shows the change best.
- Put the most telling screenshot pair first.
- Put the costliest con first. Every con waits under What it costs in Also on file.
- Keep `open` for a question the user must answer before they can approve. Settle every other question yourself, or leave it out.

## Limits

| Field | Limit |
|---|---|
| `title` | 90 characters |
| `summary` | 3 sentences |
| `why` | 3 sentences |
| `open` | 3 questions |
| `excerpts` | 3 excerpts |
| `sections` | 3 sections |
| `pr.title` | 72 characters |
| `pr.body` | 150 words |

A title is counted as the user reads it, without the backticks around its code. An item with more than 3 `sections` is refused, and the others only draw a warning. The last two rows hold the review's PR description in `review.json`. Its title is counted as it is pasted, backticks and all, and a code block in its body counts toward no limit.

Cut an item that runs over a limit. If the cut would lose something the user needs, the item holds two decisions, so split it into two items.

## Voice

- Write short declarative sentences with one idea each.
- Use the active voice and name the actor. Write "the form keeps the fields", and never "the fields are kept".
- Say what the code does, and leave out how it feels. Give the mechanism or a number, as in "a rejected save leaves every field as typed".
- Give as many points as there are. A list padded to three, or cut to three, reads as a formula.
- State the point directly. Leave out the frame "not just X, but Y".
- Use no em dash, and no en dash as a dash. End the sentence, or use a comma. An en dash with no space on either side, as in a range of numbers, is fine.
- Use straight quotes, never curly ones.
- Start a line with its sentence. A bold label and a colon, such as `**Why:**`, adds nothing the sentence can't say.
- Pick the plain word, such as "use", "help", "many" and "show".

An item uses none of these words:

```banned-words
additionally, crucial, delve, enduring, enhance, facilitate, foster, garner, interplay,
intricate, leverage, numerous, pivotal, showcase, tapestry, testament, utilize, vibrant
```

A chapter's `title` and `blurb` in `review.json` follow the same voice rules, with no limit on their length. So do the PR description's `title` and `body`, within the limits above.

## Code and exact strings

Put code and an exact UI string in backticks, as in `describeSaveFailure` and `Couldn't save the order`. The item page draws what sits between a pair of backticks as code. The checks skip it, so a string that holds a dash or a banned word draws no warning. Keep both backticks of a pair on one line.

The checks also skip the user's own words in a quote's `answer`, which you copy exactly, and every `before` and `after`.

## A dive

A dive answers one question the user asked about words they selected on an item's page. They read it in a fold under those words, so write it shorter than an item.

| Part of a dive | Limit |
|---|---|
| `topic` | 6 words |
| `answer` | 2 sentences |
| `detail` | 150 words |
| `snippets` | 2 snippets |

- The `topic` is the fold's title. Name the thing the user asked about, as in "No-reason failures".
- The `answer` answers outright in its first sentence. The user may read nothing else.
- The `detail` is optional. Use it for the steps or the cases behind the answer. A code block in it counts toward no limit.
- A snippet shows the lines the answer rests on. Copy whole lines that sit next to each other in the file, with no ellipsis, and say in the `caption` what they show.

The voice rules above hold for the `topic`, the `answer`, the `detail` and each `caption`. The checks skip a snippet's `code`, a code block in the `detail`, and what sits between a pair of backticks.

## What validate warns about

`review validate` and `review commit` print two warnings for these rules:

- `over_limit` says a title, a summary, a `why`, `open`, `excerpts` or a part of the PR description is past its limit.
- `style` says a field holds an em dash, an en dash used as a dash, a curly quote, a banned word or a bold label that opens a line. The message names what it found, and the pointer names the field. A field draws one `style` warning for each rule it breaks, and the warning names the first break. Fix it and validate again to see the next.
- `style` also says the `why` or an added section repeats a sentence of the summary, the `why` or a section before it. It compares each sentence of four words or more, and finds a repeat only when the two are the same once lower-cased and with the closing mark dropped, so it misses a reworded sentence. Titles and table cells are left out. Say each thing once, in the place it belongs, reworded or not.

`review dive` prints the same two warnings for a dive, with `over_limit` for a part past its limit in **A dive** above. A warning never blocks a landing either. Fix the file and run `review dive` again, which replaces the dive.

When several files in one chapter make the same edit for the same reason, you may give them one item. Read each file in context. Quote every file's own edit. The three-excerpt limit applies per file when the before and after examples are identical or differ only by the name of each file. Give any difference in behaviour or intent a separate item.

Keep that one warning when necessary. Fix the other warnings you caused and validate again before you commit. The checks can't see a passive sentence, a padded list or a vague claim. Catch those yourself.
