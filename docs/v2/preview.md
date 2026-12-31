# Trying revdoc v2 on a Mac

revdoc runs its own review service and writer sessions by default. Leave T3 Code closed. The service runs in a background process, the host, which keeps running after you quit the app. The [README](../../README.md#the-review-command) says how to see and stop it. The desktop and CLI share `~/Library/Application Support/review-assistant-v2` unless you set `REVIEW_HOME` or open a revision-specific build.

## Upgrading from v1

Close v1 and open the regular v2 app on the same machine. With `REVIEW_HOME` unset, Home lists the old reviews by title, project and revisions. The original database and attachments stay in the v1 folder. Custom profiles and revision-specific previews skip this step.

Home also lists summaries if a development build opened that folder in external mode and upgraded its database through schema 16. Profiles marked private or using an unknown runtime stay separate.

- **Settle** moves a v1 entry to **Archived** in v2. You can still regenerate it there. Reviews already settled in v1 start there.
- **Regenerate** opens a comparison. Check the folder, tip and base. Branches may have moved, so enter full commit IDs if you want a specific pair. Confirm the displayed commits and start the writer to create a fresh review with the current instructions, private feedback and **Ask first**. No v1 conversations, decisions or drafts carry over.

The new review replaces the v1 entry on Home. If its writer fails, retry from that review. Deleting the replacement makes the original available in **Archived** again while the v1 profile is present.

## Open the separate Apple Silicon build

Open the supplied `release/hc-<revision>/mac-arm64/revdoc.app`. Each build has its own application ID and data folder under `~/Library/Application Support/review-assistant-v2-hc-<revision>`. The bundled CLI finds that same folder. Leave `REVIEW_HOME` unset. An explicit value overrides the default.

This is an ad hoc signed developer preview with automatic updates off. It has no installer or notarization. Keep it separate from the installed app. Neither opening the example nor inspecting its code needs a provider turn.

### Try the example

1. Open **Vehicle telemetry** and start with **Refresh vehicle data every 30 seconds**. Follow the shared explanation to `server.mjs`. The file is unchanged, so you can read it without making a decision.
2. Open `src/settings.mjs`. Pick **Side by side** and approve one block. Switch to **Diff** to find that same approval. Undo it in **Full file**. The item still needs your judgment.
3. Approve the two items covering fleet defaults. Together their evidence covers four changes. The last change has no linked item. Inspect it and decide separately. Approving a whole file first still leaves the behaviours open.
4. Park a decision, leave a private note and open **Status**. Try the guide pin and file pin separately. The guide can stay open while the file follows the review.
5. Choose **Verify** in the header, then **Application**. Read the command before you start the sample application. Check the Telematics page and follow its link from the item. The page opens in the **Browser** pane beside the review, and the small button beside the link opens it in your own browser instead. Stop the service when done. Run the tests and check **Finish** for the remaining decisions.
6. To exercise a real fix, select **Comment → Request change** and enter “Set the fleet refresh interval to 20 seconds and update its test.” Check the pending requests, then choose **Send changes**. Keep reading. Open the marked item in the outline or use **Review updates** at the chapter break. Answer the writer or check the changed lines beside the request, then return to your passage. Open file history for the cumulative change since approval. Run the tests again at the new commit.

Press **?** outside a text field for shortcuts. **⌘B** toggles the guide. **F6** moves between the panes of the window you are in, in the order they stand, and **Shift+F6** goes back. **Next** advances through the chapter without approving anything. The end of each chapter is a checkpoint.

**Real sessions consume provider allowance.** A change request can create local commits in the example repository. Questions, Learn, suggestions and generated drafts can also use a provider. A private note stays local until you explicitly share it. A later change request can share the preceding conversation in that thread with the writer.

## Use private Chat

Open **Chat** on the overview or on an item. Each has its own conversation, draft, attachments and model choice. Use the model name beside the microphone to choose Codex or Claude and a reasoning level. This leaves the review writer unchanged.

Use the paperclip, drop files into Chat or paste an image into the message. You can attach up to eight files totalling 32 MB, with a 10 MB limit per image. Remove a file with its × before sending. The selected provider receives the message and its attachments when you send. Text from large documents can be excerpted, and support for binary formats depends on the provider. Chat runs read-only. A comment you choose to add goes into the review's pending requests.

Click the microphone or press **⌘⇧D** to dictate in English. The preview includes T3's local speech engine. On first use it looks for verified [Parakeet Unified English](https://huggingface.co/handy-computer/parakeet-unified-en-0.6b-gguf) and [Silero](https://huggingface.co/handy-computer/silero-vad-v6.2-gguf) files in the local cache and T3's default model folder. It automatically downloads missing files from Hugging Face, about 733 MB for both. You can cancel during installation and retry. Verified weights are shared between previews.

Allow microphone access when macOS asks. Audio stays on your Mac. Press **⌘⇧D** again or choose the checkmark to insert editable text. **Escape** discards the recording. Sending is a separate step.

## Start another review

Choose **New review** and a trusted local repository or linked worktree. Select a base and tip, or provide a GitHub or Azure DevOps pull request URL. PR inspection uses your configured `gh` or `az` client. Both commits must be available locally. If a commit is missing, review the suggested fetch command before using it. A PR with no matching local branch stays on its selected commit. You can verify a matching detached checkout. Editing and automated fixes require a checked-out branch you own.

Expand **PR checks and linked work** to check the source provider’s verdicts, including decisions on earlier revisions. Azure checks cover build and status policies. Either provider can return partial information. The preview names missing sources. Comments refer to the file and line at the time of the discussion. In a review item, the writer can identify a reason as coming from a commit, the PR, linked work, a handoff, a direct answer or an inference. An older item may have no attribution.

Check the comparison before asking for generation. The review is based on commits. Uncommitted work is excluded from the comparison but can be visible to agents in the checkout. **Plan with me** lets you amend chapters and answer optional questions. Skipping uses the original plan. Verify ownership before starting. A review of somebody else's PR supports local investigation and a copyable reply.

In **New review**, choose a recent checkout or browse for a repository. Select the model beneath the review instructions to search Codex and Claude, browse each provider or star favourites. Use the arrow keys and Enter to choose a result. Effort and permissions sit beside the model.

The private window loads saved provider lists at startup and checks the installed clients in the background, then every five minutes while open. All model pickers share those lists. **Refresh available models** checks again immediately. These checks may contact the providers. They never send review content or start a model turn. If a model is missing, select its provider and use a custom ID. The runtime checks it when the session starts.

In **Settings → Agents**, choose **Auto**, **Codex** or **Claude** for new reviews and chats. **Auto** uses the launch provider for new reviews and follows the review writer’s provider in a new chat. Each provider has its own model and reasoning level. Choose **Use Codex recommendation** or **Use Claude recommendation** in its picker to reset just that provider. Existing writers and chats with a saved selection keep their choices. **Follow review** uses the writer’s provider and its default model for short writing tasks. These tasks stay read-only.

**Review orchestrator** follows the review writer’s exact model and reasoning level by default. You can select a different provider, model and level in **Settings → Agents**. Each Send starts a read-only planning turn with the review title, outgoing requests, their item and file references, relevant open requests from the same review and any plan you chose to send. The selected provider receives this information. Private chats, notes and unsent drafts stay out of planning.

**Allowed writers** in **Settings → Agents** limits which models and reasoning levels the orchestrator can assign. Tick one or more levels per model, across providers if you like, then choose **Save**. With a single choice every assignment uses it. With several, the planner picks one per group. Assigned providers receive their requests and review context. All writers inherit the review’s access. **Use review writer only** restores the default. Removing a choice prevents queued assignments from starting or resuming with it. Running sessions continue.

**Model guidance** accepts plain text, including bullet lists. For example, “Use Opus 5.5 High for most code, Astra 6.3 High for UI work and Fable for complex or interconnected changes.” Choose **Save guidance** to apply it across reviews. Only the orchestrator receives this text, and only when choosing between multiple allowed pairs. Preferences cannot enable other models, reasoning levels or permissions. Clear the text and save to remove it.

The orchestrator groups related requests and orders the assignments. Writers start automatically in that order, one at a time per checkout. Conflicting requests wait for a decision in **Writer details** while independent work continues. If the plan fails, the host restarts during planning or the batch changes, check **Requests** and retry. **Add guidance** lets you draft and edit additional instructions before sending.

New local reviews of your own changes default to **Auto** unless you’ve saved a different project preference. Choose **Ask first** before starting a writer in an unfamiliar checkout. Peer reviews always ask. Without a saved model or a provider list, the presets are Codex Astra 6.3 and Claude Opus 5.5. The launch defaults are `REVIEW_PROVIDER=codex` or `REVIEW_PROVIDER=claudeAgent`, with optional `REVIEW_MODEL` and `REVIEW_EFFORT`. The host reads them when it starts. To change them, run `review host stop`, then start the app from the new environment. There is no spending cap. To change an existing review’s writer, open **Writer details → Change agent**. If a model is unavailable, repair the choice before retrying. Check the comparison first. Changing the model does not restart a completed assignment.

Changing the provider, model or effort starts a new read-only session the next time you ask a follow-up. The selected provider receives earlier messages in that conversation. Saving settings alone starts no turn. Click a provider name on an answer to inspect the original session in **Writer details**. Older answers may lack a session link.

An external agent can hand off a comparison and optional context from a source checkout with a built CLI.

```sh
node bin/review.mjs handoff \
  --project /path/to/checkout --base main --tip feature \
  --title "Keep the search term when clearing filters" \
  --context-file - <<'CONTEXT'
Clearing filters should preserve the text query. The existing search tests passed locally.
CONTEXT
```

The command uses the default private profile. For a revision-specific app, use that app's `Contents/Resources/app/bin/review.mjs` instead. Omit the context flag for a fresh reading. The writer starts asynchronously. Check the overview before repeating a handoff, as each successful call creates another review. The external [start-review skill](../../skills/start-review/SKILL.md) can be used manually. The preview leaves installed skills alone.

## Questions, feedback and code

**Comment** starts a conversation anchored to the selected words or code. A question can become a change request in the same conversation. Choose read-only access for an investigation, or make an explicit request and review the pending batch before sending. If **Needs your reply** appears, answer the clarification or choose **Dismiss… → Dismiss and resolve** to drop it. Approving an item can resolve answered questions. It cannot dismiss a pending clarification.

Private questions and **Learn** read a copy of the selected Git revisions. It includes the committed tip, earlier versions of changed files and the patch where available. It omits links, binaries, likely secret files and oversized content. The limits are 20,000 files, 64 MiB in total and 1 MB per file. A token embedded in ordinary source may still be visible. Look for the revision and any incomplete-source notice on the reply. A follow-up after the branch changes uses the new revision and preserves earlier answers.

**Learn** opens an explanation. Pick a suggested question, type your own or leave it blank for a general explanation. Quote a passage to refine it. You can compare the new wording with the previous version, undo an expansion and retrieve the document from the library in **Messages**.

Each private note keeps its own selection. In **Preview feedback**, check both the excerpt and the text before sharing it. Existing notes with unknown origins open with a blank sharing field. A parked reminder can follow one question or request through later replies.

The **Before** and **After** labels mark changed lines in an example. Open the source to see the entire file in context. From a JavaScript or TypeScript file, press **⇧⌘O** for **Follow an import**. Search by symbol or file, then use the code pane’s Back button to return. A missing or ambiguous definition has no automatic jump.

Use **Edit** in the source pane for a local change. Review the proposed patch and commit subject before making a local commit. If another writer has changed the file, open **Compare with latest commit**. The original draft stays available until you discard or replace it. Content changes reopen the matching decisions. A file mode change requires a separate file decision.

## Permissions and recovery

- **Activity** groups notifications by type. Switch between **All reviews** and **This review** without marking anything read. Select a row to read it in context. Back returns to your previous place.
- **Writer details** shows the provider, model, access, recent messages, runs and requests. Grant one command, deny it, answer a clarification or interrupt the selected run. Closing Writer details leaves the work running. Reopen a session to see which actions were confirmed. A saved outcome can remain visible while its provider is offline. Check the live state before repeating an action.
- **Projects → select a repository → Edit → New review writers** sets the default for local reviews of your own work across that repository’s worktrees. You can override it in **New review**. Changing the project preference leaves existing reviews alone. A `review handoff` still asks unless you explicitly save **Full access** for the project.
- **Auto** allows commands, file reads and edits while the writer generates the review. Commands can run local code and some providers classify other tools as commands. Only use Auto for a checkout you trust. Questions and separate permission grants still wait for you. Review decisions and later fix requests stay separate.
- During generation, open **Writer settings** beside the model or **Writer details**. **Allow for this run** handles a waiting command and future tool prompts for that run. **Switch to Ask first** stops further automatic approvals. An action already sent can still run. Neither change restarts the writer. The host processes the prompts, with or without a window open. Auto pauses if delivery is uncertain. Check **Responses** before trying again.
- **Ask first** can prompt for tool access. Check the command, working directory and reason. **Approve once** records your decision for that command. Codex may still need permission to write. Verify the result in **Writer details** and the resulting commit in file history.
- **Full access** permits writes without those prompts. This provider setting stays fixed once the writer starts. Provider configuration, user hooks and repository scripts can run local code. The private runtime has separate session data. Installed clients may still use your credentials, settings and history. Use a trusted checkout. See the [runtime limits](../../runtime/UPSTREAM.md).
- Unrelated edits and untracked files need no acknowledgement. The writer checks the checkout before editing. revdoc flags changes to existing tracked edits and commits that include protected files. Staged changes, overlapping edits and another writer’s unfinished work can still pause a request.
- **Send changes** includes the displayed requests. New feedback waits for another send. Fixes, editor saves and test runs share checkout guards. Other applications can still edit the repository. Check the journal for existing commits before retrying. If the writer committed but its reply was lost, **Recover reply** can reconstruct a labelled reply from the recorded commit without starting another model turn. Inspect the patch before approving it.
- If a writer disconnects, verify that it has stopped before releasing the checkout in Status. Queued work may start immediately. Confirmations apply to the specific attempt shown.
- **File history** shows the change since approval and each individual commit. Reverting creates a new commit. A later unrelated edit can stay in place. Overlap or uncertain dependencies can prevent the revert. Review the affected files in the preview.
- **Related approvals** groups possible impacts through local imports, aliases and re-exports. Check the scan limits. Indirect data flow, runtime wiring and unsupported languages can hide dependencies. You choose which consumers to reopen.

## Run and finish

Choose **Verify** for supported scripts from the root `package.json`. Inspect each command and its hooks before running it. A listening server can still return a missing page. Use **Check page** to request the exact path on the running app. A redirect stops the check. A single-page app may serve its shell even on an unknown route, so open the link and check the behaviour too. The link opens in the [Browser pane](#test-pages-in-the-browser-pane), with your own browser still one click away.

### Let a model suggest the setup

**Suggest setup** in **Add project** and **Project setup** fills in the setup command, the start command and the preview address.

1. Choose the repository, then **Suggest setup**. The dialog names the model at work. You can keep editing, or choose **Cancel**.
2. Read the three fields and the reason under them. **Undo** brings back what the fields held before.
3. Choose **Add project** or **Save**. Nothing is saved before that, and nothing runs until you choose **Run application** in a review.

The model runs read-only in the repository. It gets a short list of facts the app read itself: the scripts, lockfiles, shared `t3.json` previews, workspaces and the names of tooling files. It can open other files in the repository too, and is told to leave `.env` files alone. The provider receives what it reads. Text in a repository can steer a model, so check the commands as you would check a stranger's.

The model is the one in **Settings → Agents → Short writing tasks**. With **Follow review** there, it is the default agent. It runs at low or medium effort where the model has either. A suggestion that takes longer than five minutes is stopped.

The first start after an install can say that the application started on other files, because the install added packages after the app had looked at the checkout. Choose **Restart** once.

### When the usual port is busy

The preview address in **Project setup**, or `previewUrl` in `t3.json`, is a path or a full localhost URL. With a path, the app chooses a free port and passes it as `PORT`. If the command listens on another port instead, the app opens it at once when it answers with a web page. Any other answer could be an API that started first, so the app waits until the ports have stayed the same for 5 seconds. With a full URL such as `http://localhost:3000/dashboard`, the port is the one the project usually uses.

When you start the application, the app checks whether another program already has that port. If the port is free, the command gets it as `PORT`. If it is taken, the command gets a free port instead, and the output says which. The app then looks at what the command itself listens on. It accepts the usual port, the `PORT` it passed, or, when the usual port was taken, a page on one of the 100 ports above it. Otherwise it waits until the ports have stayed the same for 5 seconds and takes the one that answers the preview path best. It never requests a page from the other program.

If the copy ends up on another port, **Verify → Application** says so. Every page link in the review leads to the review's copy.

The start fails if the command insists on the busy port. Make the command read `PORT`, let it try other ports, or stop the other program.

Some cases are not covered:

- If the project also starts an API with a fixed port, that API can still collide with the one the other copy started.
- Links written into the application's own pages are not changed. If one leads to the usual port, the Browser pane shows where the review's copy is.
- If the page opens its port more than 5 seconds after an API did, the API can be taken for it. Restart the application if that happens.

The project’s primary test stays required. Select any additional suites you need and run each separately. A pass applies to the recorded checkout and commit. A failed test needs a clean pass. Stopping a test on this version or deselecting it cannot certify that version. If a script disappears, decide whether the check is still needed.

If a writer still has the checkout, **Tests** points to its work, even in another review. A reply can arrive before the writer finishes and the app links its commit. Wait for the checkout to become free before running tests or finishing. No test starts automatically when the writer stops.

**Finish** links to the decisions that remain. Once those are settled and tests pass, edit and copy the local PR description or peer reply. Generating alternate wording is optional and uses a model. **Finish review** records a local decision. Archiving is separate. The app never submits a vote or publishes the draft.

## Arrange the panes

The review workspace has four panes: Review, Diff, Chat and Browser. They start in that order, left to right. You can put them in any order and give any of them a window of its own. The buttons in the main window's footer show and hide them. Those buttons keep their own order and work on a pane in any window.

### Move a pane

Drag a pane by its header, or by the small grip at the start of it. Review has no header, so drag it by the grip in its top-left corner. A press on a button, a tab or a text field in a header is never a drag. When only one pane is open anywhere it has nowhere to go, so it has no grip.

- A coloured line shows where the pane will land, in the gap between two panes or just inside the pane at an end of the row: before the pane under the pointer if you are over its left half, after it if you are over its right half. Inside a window, no line means that letting go changes nothing.
- A chip with the pane's name follows the pointer, outside the windows too. A dimmed name with a ban icon means the pane can't go there.
- Over another window, the line shows there and the pane joins that window.
- Outside every window, letting go gives the pane a window of its own, under the pointer. A pane that already has a window to itself takes that window along.
- **Escape** cancels the drag.

Click the grip for the same moves in a menu: **Move left**, **Move right**, **Move to new window**, **Move to main window**, and one entry for each other window, named by the panes in it. From the keyboard, focus the grip and press **Enter** or **Space**.

A pane keeps its drafts, open threads and scroll position when it moves. Pages in the Browser pane are the exception, described under [limits](#limits-of-pane-windows).

Every pane but the leftmost has a divider on its left edge. The leftmost takes the room the others leave. Widths are remembered for each set of panes open together, and separately when a different pane is leftmost. A window too narrow for its panes shows one at a time, with arrows to turn between them. To drop a pane beside one you can't see, hold the drag at the window's edge for a moment.

### Panes in other windows

A pane window has a slim strip along the top with the review's title. Drag the strip to move the window. The window can hold several panes, with the same dividers and order as the main one.

Every window shows the same place in the same review. Choose an item, a file or a reference in one and the others follow. The app's shortcuts work from any of them, and **F6** stays within the window you press it in. The item's controls follow Review to its window. Settings, **Verify** and the app's notices stay in the main window.

Close a pane window and its panes go back to the right-hand end of the main window. Moving the last pane out of a pane window closes it too. If you hide the only open pane in a window, the window closes, and showing the pane opens it there again.

Each review remembers the order of its panes, which window each is in, and where each window stood. They come back when you open the review again. If a window's screen is no longer connected, it opens on one that is.

### Limits of pane windows

- The main window always keeps one open pane. You can't hide that pane or move it away. If it closes another way, such as when you close its last file, a pane comes back from another window, Review first. So at most three other windows can be open.
- A Browser page is loaded again when its pane changes window, and when you hide and show a Browser pane that had a window to itself. Its tabs, addresses, back and forward history and the text in its forms come back. Anything a page held only in memory doesn't, and text you typed in the last second or so may not. A page that keeps several megabytes in its history gets back only the nearest part of it. A page that came from a submitted form loads its address without sending the form again. Moving the pane within its window leaves its pages running.
- Pane windows hide while you are on the **Messages** page or a chapter's checkpoint. They close when you go Home or open another review. Either way they come back with the review.
- Reloading the main window closes the pane windows, and they open again with the review. Closing the main window quits the app and leaves the host running, with its writers and tests.
- The app can't tell when another app covers one of its windows. Letting go there still drops the pane in the window underneath.
- **Maximise panel** in the Diff shows only while Diff and Review are in the same window.
- In a plain browser you can reorder the panes, but not give them windows.

## Test pages in the Browser pane

The review workspace has a fourth pane beside Review, Diff and Chat. Choose **Browser** in the footer's pane controls to show or hide it. It [moves like the others](#arrange-the-panes), between them or to another window. Each review remembers its width, whether it was open, and its tabs: their addresses and which was in front. Hiding the pane keeps its pages running, unless that leaves its window with no open pane. Then the window closes, and the pages load again when you show the pane. The checkpoint at the end of a chapter and the **Messages** page have no pane. Going to either closes the pages, and they load again when you come back. The pane exists only in the desktop app.

Page links open there. That covers the service link in **Verify → Application**, the **Pages in this review** list and the page link on an item. The query string and fragment are kept. To use your own browser instead, hold **⌘** or **Shift** as you click, middle-click the link, or choose the small **Open in your browser** button beside it. The pane has the same button for the page it shows.

With no page yet, the pane offers **Run application**, or a button that opens the running application's address. After the grip, the controls run left to right.

- **Back**, **Forward** and **Reload**. Reload becomes **Stop loading** while a page loads, and a bar under the controls shows the progress.
- The address bar. Type an address and press **Enter**. A bare local address such as `localhost:3000/path`, `127.0.0.1:3000` or `[::1]:3000` gets `http://`. Any other bare host gets `https://`, so type `http://` yourself for a plain HTTP server on another machine. The bar takes addresses only and does not search. **Escape** puts the current address back. With one tab and enough room, the page title sits beside it.
- **New tab** opens an empty tab.
- **Viewport size** lays the page out as an iPhone SE (375 × 667), an iPhone 14 Pro Max (430 × 932), an iPad Mini (768 × 1024) or a Laptop (1280 × 800), scaled down to fit. **Fit the pane** returns to the pane's own size. The choice applies to every tab and is not remembered.
- **Attach a screenshot to the chat** opens Chat and adds a picture of the part of the page in view to your draft. Nothing is sent until you send the message.
- **Inspect the page** opens DevTools for the page in its own window.
- **More** holds **Reload without the cache** and **Clear cookies and site data**. In a narrow pane the viewport sizes, the screenshot, **Inspect the page** and **Open in your browser** move in here too.
- **Open in your browser**, and **Close browser** unless it is the only pane open in the main window.

### Tabs

A row of tabs appears under the controls once there are two. A page link from the review brings forward the tab already showing that page, so what you typed there stays. That includes a link that redirects, such as `/` to `/login`, for as long as the tab is still where the link led. Any other link takes the front tab if it is empty, or opens a new one.

A tab behind the front one keeps its page running. After a restart, a remembered tab loads when you first bring it to the front.

Click a tab to switch to it, or pick it from the numbered list at the end of the row. With focus in the row, the arrow keys move along it, **Home** and **End** jump to the ends and **Delete** closes the tab. A middle click closes a tab too. Closing the last one leaves an empty tab.

A window the page asks for opens as a tab. It comes to the front if the page that asked is in front, and stays behind if that page is behind or asked for a background tab. A page gets at most one new tab a second. If the new tab never shows a page, because it was a download or a blocked address, it closes itself. A page that closes itself closes its tab.

Up to eight tabs can be open. With eight, **New tab** does nothing and a page's request for a window is refused with a notice. A link you click in the review still loads, in the front tab, and replaces its page.

### Shortcuts and the right-click menu

While focus is inside the page, the app takes these keys. Every other key stays with the page.

- **⌘B** toggles the guide. **F6** and **Shift+F6** move between the panes of the window the page is in.
- **⌘L** focuses the address bar.
- **⌘R** reloads the page and **⇧⌘R** reloads it without the cache.
- **⌘T** opens a tab and **⌘W** closes the one in front.

They all work from the pane's own controls too.

Right-click in the page for **Back**, **Forward**, **Reload** and **Inspect element**. A link adds **Open link in new tab**, which opens it behind, **Open link in your browser** and **Copy link address**. An image adds **Copy image** and **Copy image address**. A text field or a selection adds **Cut**, **Copy**, **Paste** and **Select all**.

If you set the review sidebar to **Overlay** in Settings, a two-finger sideways swipe opens and closes it, but not while the pointer is over the page.

### When a page doesn't load

If the page can't be reached, for example because the application stopped, the pane says so and offers **Try again**. For a local address with no application running it also offers **Run application**. When the review's copy runs on another port than the project's usual one, an address you type at the usual port opens as you typed it. A strip above the page then says that it is another copy of the project and where the review's copy is. **Open this page there** loads the same path, query and fragment from the review's copy in that tab.

If the application comes back on another port, every tab on the old address moves to the same path on the new one, and the links in the review follow the current address.

An address can answer without a page, such as a 204 or a download, or you can choose **Stop loading**. Either way the pane stays on the page it was on and shows that page's address again. If it was showing that a page can't be reached, it still does.

Reloading a page that came from a submitted form loads its address again without sending the form, and a notice says so.

A page that crashes reloads once by itself. If it crashes again within 30 seconds the pane shows **Reload page**.

### What the page can and can't do

revdoc treats every page in the pane as hostile, the application under review included.

- Each project's pages keep their own cookies and storage, apart from the app's and from every other project's. All reviews of the project share them. They last between launches, so a login usually survives a restart and carries over to the project's next review. A cookie the application sets without an expiry date ends when you quit.
- **More → Clear cookies and site data** clears the current project's cookies, storage, service workers and caches, then loads the open tabs again. Anything you typed in them is lost.
- It gets no Node, no preload script and no access to the app's internals.
- It can't reach revdoc's own server under any host name, by page, request or WebSocket. The app's token stays out of its reach.
- Only `http` and `https` addresses open. Local files, `data:` and `javascript:` addresses and custom schemes are refused. So is an address with a user name and password in it.
- It can write to the clipboard, so a page's own Copy button works. Every other permission is denied, including reading the clipboard, camera, microphone, location and notifications.
- Downloads are cancelled with a notice. Open the page in your own browser to save a file.
- Printing is off, and `window.print()` shows a notice instead. Open the page in your own browser to print. One gap remains: a frame from another site, or a sandboxed frame that is allowed dialogs, can still open the system print dialog.
- It can't hold you on a page. Its “leave this page?” question never appears, so the address bar, **Back**, **Reload** and closing the tab always work. Unsaved work in the page is lost without a warning.
- A link or script that asks for a new window gets a [tab](#tabs) at most. No window opens.
- It can't slow the app by flooding its console. A page that writes 10,000 lines within a second is stopped with a notice and loaded again once. If it does it again within 30 seconds, the pane shows **Reload page**.
- A page that asks for a client certificate is given none.
- Certificate errors are never bypassed, and a page that asks for an HTTP user name and password gets no prompt.

## Build and check from source

Use Node 24.10 or newer, pnpm 10.33 and npm. Install and sign in to the provider CLI you want to use. The runtime dependencies are public. The empty npm configuration keeps pnpm from trying to use incompatible private registry settings.

```sh
npm ci
(cd runtime && NPM_CONFIG_USERCONFIG=/dev/null pnpm install --frozen-lockfile && pnpm build)
npm start
```

`npm start` opens the app, which attaches to the profile's host or starts one. `node bin/review.mjs host start` starts the host with no window. Every build writes `dist/build-id`. When the app opens on a build other than the running host's, it stops that host and starts its own. To replace the host without opening the app, run `node bin/review.mjs host stop`. The next command starts a new one.

For an isolated, unpacked build use `REVIEW_PREVIEW_ID=hc-$(git rev-parse --short=12 HEAD) npm run package:private` on a clean checkout. The package includes the runtime and its native dependencies. Running without the ID produces the original developer preview in `release/preview` using the general `review-assistant-v2` profile.

### Offline checks

After `npm ci`, run `npm run test:v2` for the PR checks. They use temporary profiles and fixture processes. For the full offline run on macOS or Linux, install Chromium once with `npx playwright install chromium`, then run `npm run verify:v2`. It builds the app and tests startup, v1 settlement and regeneration, handoff, writer recovery, interruption after a commit, a 304-file comparison, workspace restoration, source inspection and workspace navigation. Neither command requires a runtime build or provider clients.

### Checks with the built runtime

`npm run verify:private` checks the runtime lifecycle. For `npm run verify:handoff`, also install the Codex and Claude clients. Both clients use a local model fixture. On macOS, run `npm run dist -- --dir --publish never` followed by `npm run verify:package:mac` to check the unpacked app and its CLI. For `npm run package:private`, pass `-- --preview` to the check or set the same `REVIEW_PREVIEW_ID` you used for the build.

### Individual checks

| Check | What it exercises |
| --- | --- |
| `node scripts/verify/reading.mjs` | Simulated writer question and change, draft and selection return in both layouts, Activity and explicit decisions |
| `npm run verify:workspace`, `npm run verify:restore` | Guide, pins, navigation, keyboard decisions, review switching, drafts, restart and individual notifications |
| `npm run verify:migration`, `npm run verify:overlap` | Scripted 304-file migration, fixture PR starts, overlapping items, multiple windows and file metadata |
| `npm run verify:inspection` | Editing, conflict recovery, approval changes, impact through aliases and safe reverts |
| `npm run verify:learning`, `npm run verify:orchestration` | Questions, evolving explanations, private notes, assignments, conflicts, interruptions and recovery |
| `npm run verify:verification` | Demo application, test failures, revision changes, completion blockers and copyable drafts |
| `npm run verify:browser` | The Browser pane in the real Electron app against a small fixture application: page links, the controls, tabs, shortcuts and the right-click menu, what a page is refused, loads that fail or give no page, a new port, a crash, clearing site data and the pane after a reload |
| `npm run verify:ports` | A project whose usual port another program holds, in the real Electron app: the copy that counts up, one that reads `PORT`, an API that starts first, a command that can't move, links, the strip in the Browser pane, and the usual port when it is free |
| `npm run verify:project-setup` | A model that fills in a project's setup, in the real Electron app with the installed Codex client and a local stand-in for its model: the working line, the fields, Undo, Cancel, an answer that can't be used, saving, and the suggested command run in a review |
| `npm run verify:panes` | Reordering the panes within the main window, by dragging and from the grip's menu: where a pane lands, what each pane keeps, widths and dividers, **F6**, a narrow window and the order after a reload |
| `npm run verify:pane-windows` | Panes in windows of their own, moved from the menu: what they keep, the windows staying in step, shortcuts, menus and dialogs in each, what a page is refused there, and closing, hiding, reloading and quitting |
| `npm run verify:pane-drags` | Panes dragged between windows and out to new ones: where they land, the label outside the windows, a Browser page's history and form text, refusals, and every way a drag can end |
| `npm run verify:host` | The background host: one host for two launches, a writer that keeps working through a closed window, a newer desktop replacing an older host, a refused and a forced stop, and the idle exit |
| `npm run verify:private`, `npm run verify:handoff`, `npm run verify:writer-recovery` | Private service lifecycle, linked checkout handoff and recovery from a missing model |
| `npm run verify:model-settings` | Settings picker fit and keyboard focus, provider reasoning levels, restart and changed availability, using scripted catalogues |
| `npm run verify:providers`, `npm run verify:provider-window` | Installed clients with local model fixtures, grants, denials, interruption after commit, a queued writer and local reply recovery |
| `npm run verify:package:mac` | Handoff from the packaged CLI, both local provider fixtures and the writer reply in Writer details. Set the same `REVIEW_PREVIEW_ID` used for packaging |
| `npm run verify:workspace`, `npm run verify:inspection` | Walk through the v2 workspace and inspect changes offline |

Run `npm run build` after source edits and rebuild the runtime after runtime edits. The scripts above use disposable data and simulated providers. A script that starts the app or the host stops its host when it ends, even when it fails. Separately authorised live runs are needed to assess model behaviour.

## Return to the regular app

Quit the revision-specific preview and open the regular app with `REVIEW_HOME` unset. It will reopen the stable v2 profile. The preview's host keeps running on its own profile until it has had nothing to do for ten minutes. Older builds may reject newer databases. Keep each older preview on its own profile. V2 refuses to open a v1 profile and leaves its reviews in place.
