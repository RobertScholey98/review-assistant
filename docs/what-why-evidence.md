# What, why, evidence: a proposed shape for an item

A proposal, written before the work began. `docs/design.md` describes the app as built, and is the one to trust where the two differ.

## Decisions

Taken on 10 December 2026, after a study of the page in Brainstorm and a map of the code. Each one replaces what a later section of this note says. A decision is built once `docs/design.md` describes it. The typed list, `fileNotes`, the `why` rule, what counts toward Tighten, costs placed by the agent and the code span were built first, and the rest come with the page, the comments and the overview.

- **The agent's sections are a typed list, not a json-render spec.** An item's `sections` is a list of at most three entries, each with a `key` and a `type` from the catalog. The sections are flat, with no nesting, actions or state, so one zod union validates them and the CLI needs no new dependency. "How json-render fits" below is not built.
- **A file's note is in `fileNotes`.** `files` stays a list of paths, since the app reads it to know when code moved. `fileNotes` maps a path to one sentence about what changed in it.
- **A missing `why` refuses the commit of a new item, and only warns on an item that already exists when the commit changes it.** The check runs at commit, where the app knows which items are new and which it leaves as they were.
- **A missing `why` or missing `steps` does not count toward Tighten.** Tighten reads no code, and writing either needs the code. An item written before this gains them when its author next rewrites it. Words that repeat do count, since a tighten can fix them.
- **Costs show when the agent places them**, and at most three sections can be added. The user kept both settings in the study.
- **A code span keeps its border.** The user chose the boxed chip in the study, which is what the app draws today.
- **An added section that draws on a field keeps that field's id** (`ruling`, `history`, `arch`, `risk`). One with words of its own is `page:<key>`. Every id an item had before stays valid, so stored comments and dives still find their place.
- **A comment whose section is no longer on the page shows at the top of Comments with a line that says so.** Today a comment whose quote has gone sits at the top of its section with no line. Only the first is new.
- **Comments read as a conversation**, with the user's words on the right, the replies on the left and one box at the foot. What a comment sends does not change.
- **The overview ends with a PR description to copy.** `review.json` gains `pr`, a title and a short body, which the review's author writes last. A review without one says so, and Tighten asks for it.

## The problem

The user reviews files through items. For each item they want to know what it does, why it is done that way, and what shows that the files do what the item says. They want those three first, easy to read, and everything else after.

An item today cannot give them that.

- An item has no field for why. The skill asks the summary for what the app did on the base and what it does on the tip. Of the 450 items in the user's open reviews, 44% give no reason in the summary, the history or an excerpt's caption.
- The evidence is in four places: the first screenshot pair on the page, and The code, Tests and Files each behind a fold.
- No item says how to reproduce the change, because no field holds the steps.
- Every item has the same twelve sections in the same order, whatever it is about.
- The first screen holds 250 words at the median. 95% of them are set at 12 to 14 px.

## What stays as it is

The flow through a review, comments and rounds, dives, the right-hand panel, chapters, approvals and how they go stale, the reading order, and every CLI command. An item keeps its id, its files and its place.

## The page

An item's page reads top to bottom.

1. Banners, when the item's state calls for one.
2. The title.
3. **What.** What the item does, in the user's terms.
4. **Why.** Why it is done this way.
5. **Evidence.** What shows that the files do what the item says.
6. **Needs you**, when the agent has a question only the user can answer.
7. **The agent's sections.** At most three, chosen and ordered by the agent that wrote the item.
8. **Also on file.** One quiet list of everything the item holds that the page has not shown.
9. Comments, then the verdict bar, as today.

Sections 3 to 5 are on every item, in that order. Section 6 shows whenever the item has a question, and the agent cannot leave it out. Section 7 is where one item differs from the next.

## The data

`item.json` gains four fields and keeps the rest.

| Field | Holds | Required |
|---|---|---|
| `summary` | The what. It keeps its name and its three-sentence limit. | Yes, as today |
| `why` | Why it is done this way and not another: the constraint, the option turned down, or the ruling it follows. Three sentences at most. | Yes |
| `steps` | Steps to reproduce: `setup` (one line, or null), `do` (a list of steps from a clean checkout) and `see` (what the user should then see). Null when the change cannot be seen running. | No |
| `noEvidence` | One sentence that says why nothing shows this item, as `noShots` does for screenshots. | Only when the item has no excerpt, test, screenshot or steps |
| `page` | The agent's sections, as a json-render spec. Null means none. | No |

`excerpts`, `tests`, `shots`, `arch`, `quotes`, `notRuled`, `pros`, `cons`, `open`, `history` and `files` stay as they are. They are the item's facts. The app still reads `files` to know when code moved, and still reads diffs from git.

The three sections are fields, and not parts of the spec, so `review validate` can check that each is there. json-render validates a spec's structure. It cannot tell that a section the user expects is missing.

## Evidence

The Evidence section draws four things from the item's fields, with one heading.

- **Pictures.** The screenshot pairs. A press on a side shows it in the panel, as today.
- **The code.** Each excerpt with its caption and Full diff.
- **Tests.** Each test with what it proves, and the mutation when the agent ran one.
- **See it yourself.** The steps to reproduce, numbered, ending in what the user should see.

Under them, one line for each of the item's files says which excerpt or test names it. A file that nothing names reads "no evidence shown for this file". Today an excerpt or a test names half of an item's files, at the median.

The agent picks which of the four leads, in `evidenceLead`. An item under the hood leads with the code or a test. When the item has none of the four, the section shows `noEvidence` and nothing else.

## The agent's sections

The agent composes these from a small catalog. Each component owns its type sizes and spacing, so the agent decides what goes on the page and in what order, and cannot change how it looks.

| Component | Shows | Draws on |
|---|---|---|
| `Costs` | What the change costs | `cons`, all or the ones named |
| `BeforeAfter` | Two short statements side by side, the base and the tip | its own words |
| `Table` | Rows of two or three columns | its own words |
| `Points` | A titled list | its own words |
| `Diagram` | How the pieces fit together | `arch` |
| `Ruling` | What the user ruled, in their words | `quotes`, `notRuled` |
| `History` | How the branch got here | `history` |
| `Note` | One or two sentences that fit nowhere else | its own words |

A component that draws on a field shows that field's content. The agent does not retype it.

## How json-render fits

`@json-render/core` and `@json-render/react` at 0.24.0 need zod 4 and React 18 or 19. The app has both.

- The catalog lives in `src/core`, as zod schemas made with `defineCatalog`. The CLI and the window read the same one.
- The window registers a React component for each entry with `defineRegistry`, and draws a spec with `Renderer`.
- A spec is json-render's flat map: `{ "root": "page", "elements": { "<key>": { "type", "props", "children" } } }`.
- The catalog declares no actions and no state. A page is for reading. Nothing an agent composes can press a button, bind a value or open an address.
- Every string prop goes through `Prose`, as an item's words do today. The window never parses an agent's words as HTML.

## What `review validate` checks

Errors refuse the commit. Warnings let it through and count toward Tighten.

| Check | Level |
|---|---|
| `page` names a component the catalog lacks, or props that fail its schema | Error |
| `page` has more than three sections | Error |
| `why` is missing on an item written after this ships | Error |
| The item has no excerpt, test, screenshot or steps, and no `noEvidence` | Error |
| `why` repeats a sentence of `summary` | Warning |
| A section's words repeat a sentence from the what, the why or another section | Warning |
| A file of the item is named by no excerpt and no test | Warning |
| A visible item has no `steps` | Warning |
| `why` is missing on an item written before this ships | Warning |

## What the skill tells the agent

- **What.** Say what it does now and what it did before, in the terms of someone using it. Unchanged from today.
- **Why.** Say why this way and not another. Name the option you turned down, the constraint that forced it, or the ruling it follows. Do not say again what it does.
- **Evidence.** For each thing the what claims, point at something that shows it. Write steps a person can follow from a clean checkout, and end them with what they will see. If nothing shows the item, say so in one sentence.
- **Your sections.** Add a section only when it would change what the user decides or where they look. Three at most. Put first the one they most need. Leave out anything the three sections above already say.

## Reading

The components carry these, so no agent can undo them.

- Running text is 60 to 80 characters a line.
- Four sizes, each a clear step from the next: the title, the what, the body, and the small print of Also on file.
- The what and the why are the only running text set larger than the body.
- A code span in a sentence is a tint with no border.
- One block at most on a page takes the accent colour, and it is Needs you.

## Comments, dives and anchors

A comment or a dive stores the section it was made in. Today that is one of twelve fixed ids.

- `summary` stays, and is the what. `why` and `evidence` are new ids. `evidence` covers pictures, code, tests, steps and files, each with its own id as now.
- An agent's section takes its id from its key in the spec, as `page:<key>`. The skill tells agents to keep a key when they rewrite a section.
- When a rewrite drops a section that a comment or a dive is anchored to, the comment shows at the top of the item with a line that says its section has gone. A quote that no longer occurs behaves the same way today.

## Items written before this

An item with no `why` and no `page` still draws. Its page shows the what, a line that says no reason was written, the evidence it has, and Also on file. The item draws a warning, so Tighten asks the review's author to write its why and its steps. Nothing is rewritten unasked.

## Open decisions

1. Costs. Today the first two cons are always on the first screen under Risk. Here they show only when the agent places `Costs`. The alternative is a fourth section the page always has.
2. Whether a missing `why` refuses the commit, as above, or only warns.
3. The limit of three agent sections.
4. Whether `steps` should be required on every visible item.

## Order of work

1. The fields, the catalog, the checks in `review validate`, and the skill's words. An agent can write the new shape before the window draws it.
2. The page: the three sections, Needs you, Also on file.
3. The agent's sections, drawn with json-render.
4. Anchors for comments and dives on the new sections.
5. The scripted walk and the data script from the audit, run on the same reviews before and after.
