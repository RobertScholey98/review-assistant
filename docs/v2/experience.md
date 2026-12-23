# Reading, navigation and feedback

## A typical session

Open the review overview. Learn what the change sets out to do, the implementation strategy and where judgment matters. Follow a suggested path through chapters, or jump straight to Telematics. Selecting a reference opens the full source alongside the document at the referenced range. Following symbols, exploring another item and returning restores the original position in both panes.

The main action is **Next** with the destination title. It advances without approval. Show where I am, what I've seen and what's coming up. Track reading separately from approval. In a chapter with nine approvals, two open requests and one parked item, all twelve may have been read. At the end, offer to send pending feedback and show the next chapter's introduction in the same transition. Keep going without forcing a batch submission.

An optional **Follow review** toggle in the editor header governs automatic navigation between items. Explicit reference clicks always navigate. Keep the pane open until I close it. Remember the split size, allow maximising either pane and preserve separate Back histories. Let me put the panes in any order and move any of them to a window of its own. Every window shows the same place in the review. Closing one puts its panes back in the main window. A file annotation summarises the purpose of its block in place. Expand it to understand an item, inspect its evidence or act on it. Deletions must be inspectable. Offer conventional diff and plain source views too.

When available, **Run application** starts the configured services and reports readiness, dynamic ports, logs, errors and stop/restart controls. Resolve item links to actual routes in the running checkout. Surface required parameters and state, and make it clear if the running revision differs. Opening a screen alone proves nothing about the behaviour.

## What stays accessible

| Place | Purpose |
| --- | --- |
| Home | Projects, new reviews, active work and history |
| Overview | Stable explanation and reading path for this change |
| Review | Chapter outline, prose, contextual references, files and decisions |
| Status | Resume reading, questions blocking work, proposed fixes, reassessment, in-flight requests, parked items, coverage and tests |
| Messages | The same discussions as their inline anchors, grouped by outcome and status. Return to their origin in one step. |
| Activity | Browse notifications by type and jump to their source |
| Writer details | Inspect actual assignments, models, sessions, tool events, errors and cancellation controls when needed |

The title bar’s **Activity** bell counts unread notifications across open reviews. Use **All reviews** or **This review** to choose the scope. Each type lists the newest notifications first, with location and time. The type with the most recent update comes first. Each reply has its own row. Opening or closing the feed leaves the count alone. Selecting a row marks only that event read, closes the feed and takes you to the message or source. Read messages stay in the list. A new reply that arrives in view while you are reading that conversation is already read. Replies, decisions and retries belong at the destination.

Persist the active chapter, item, passage or code anchor, scroll offsets, open files, panel state, the order of the panes and the windows they are in, expanded explainers, drafts and navigation history per review. Coming back restores the workspace without opening a catch-up dialog. A notification opens its target directly. A visit to an item reply in the current review offers a return to the original passage. Preserve the last known anchor across edits or show the old excerpt if ambiguous.

## Keep reading while the writer works

The outline keeps approval on the left. The right edge shows a hollow circle for work in progress, an amber dot for a question or a teal dot for a change to check. Open a marked item to see its update. Use **Review updates** below the outline or at a chapter break to visit all outstanding updates, questions first. With the outline closed the dot beside its toggle offers the same visit.

A visit keeps a single way back to the passage, including the draft and text selection when the text is unchanged. **Next update** skips decisions already made elsewhere. New arrivals wait for a later visit. Returning early leaves outstanding decisions available. Opening a reply marks that event read in Activity. Only an explicit answer or decision changes the conversation.

Choose **Answer** on a writer question. Check the audience and any earlier messages that will be shared before sending. **Check change** shows the original request and commit evidence. Check later changes and the effect on item approval before choosing **Approve change**. When the evidence cannot support approval the conversation can still require separate inspection or resolution. Session permissions, recovery and cancellation stay in **Writer details**.

## One selection, three actions

Selections can originate in prose, the editor, an item or a review. Keep the exact excerpt, version and origin. A conversation can span multiple assignments and a fix can address multiple conversations.

**Comment.** Questions and requests share one thread. Answer a question without editing. Clarify ambiguous intent before changing code. A later explicit request in the same conversation can trigger work. A read-only control prevents writing even when the text asks for it. Offer **Send now** and **Add to pending review**. Sending one batch leaves subsequent drafts pending. Approving an item resolves its answered questions. Surface pending changes and unanswered questions before proceeding. Keep the history.

**Learn.** A small model suggests questions without delaying the free-text input. Blank submission generates a general explainer. Use a resizable document dialog with a single follow-up composer. Support T3-style citations, including several passages with separate comments. Revise the document where the question arose. Use collapsible sections for tangents when helpful. Highlight changes, preserve position and keep revisions for undo. Closing the dialog lets generation continue. Link back from the source and keep personal copies available in a searchable library. Preserve the original shared explanation.

**Note.** Private reminders stay out of agent and PR messages. Allow intentional promotion with an explicit preview of the shared context. A reminder about permissions can reappear in the relevant chapter.

**Park** is a one-click decision with optional context. Distinguish “ask Sarah about historical reports” from “waiting for Sarah” and “waiting for the validation fix”. Offer help formulating the missing question. Resurface dependencies when relevant. Never send a stakeholder message automatically.
