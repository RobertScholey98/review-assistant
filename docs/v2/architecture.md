# Runtime and review integrity

## Ownership

Keep the Electron app and repository. Extract a one-time copy of the required T3 backend and selected UI primitives, retaining source provenance and licences. No upstream synchronisation workflow. The project owns future SDK, protocol, security and migration work.

| Layer | Owns | Must not assume |
| --- | --- | --- |
| Host | The review server, `review.db`, the trackers and the private runtime's lifetime | An open window or a running desktop app |
| Desktop and CLI | Trusted selection of project and revision, workspace restoration, finding or starting the host | A T3 desktop installation, author credentials, a live originating session or a host that is already running |
| Review service | Review IDs, changes, decisions, provenance, discussions, planning, approval history and coordination | A long-lived model context or one session per comment |
| Execution runtime | Provider drivers, sessions, tool permissions, cancellation, streams, tasks, checkpoints and recovery | Whether a code change satisfies a review or a PR can be published |
| Renderer | Reading, navigation, contextual actions and explicit user consent | Access to provider credentials, agent control tokens or raw SQL |

Start with Codex and Claude. Select providers by capability and role. Keep model-specific settings behind drivers. Preserve a lightweight text role for prompts and short copy. Source control adapters are a separate concern from model providers.

## Application imports

Each directory under `src/` can import its own modules. Keep dependencies between directories in this direction.

| Directory | Other application directories it can import |
| --- | --- |
| `core` | None |
| `server` | `core` |
| `cli` and `electron` | `core`, `server` |
| `renderer` | `core` |

`electron` can import `server` modules such as `hostClient` and `appData`. It never imports `src/server/index`, because the server runs in the [host](#host) and not in the desktop's process.

The renderer calls the server through the HTTP contracts and uses the preload bridge for desktop operations. Keep React in the renderer and imports of `electron` and `electron-updater` in the desktop process and preload. A core module used by the browser must also work there. Storage and Git code in core can still use Node.

- **Appearance.** `core/appearance` holds the shared palettes, file parser, theme selection and colour calculations. Preferences validate the same colour roles that the desktop and renderer display. The renderer reads T3 and VS Code files, asks before including custom CSS and filters external loads before sharing rules with detached windows. A light/dark pair selects built-in or saved themes. Older single-palette settings remain readable. Keep the copied T3 sources with their licence.
- **Dictation.** `electron/dictation.ts` validates IPC requests and owns cancellation. `electron/speechRuntime.ts` selects the pinned models, starts the worker and returns a text stream. Only this adapter imports the built worker, the vendored speech catalogue and Silero metadata. `electron/speechModels.ts` verifies files and manages the local cache. The build places the worker in `dist/electron/speech.mjs` beside the main bundle for loading on demand.

Run `npx vitest run test/architecture.test.ts` to check direct imports, including re-exports and type imports. The same test fails when a file under `src/electron` imports `src/server/index`, or loads a module that does. The renderer entry uses a Vite glob for its demo fixture. The check cannot resolve computed paths there. The v2 checks also exercise theme persistence and speech startup. After a build, run `node scripts/verify/speech.mjs` to exercise the bundled worker with synthetic audio and simulated models.

## Host

The review server runs in its own background process, the host. One host serves one review home. Closing or quitting the desktop app leaves reviews, writers and tests running in the host.

| Process | Entry | Owns |
| --- | --- | --- |
| Host | `src/server/host.ts`, built to `dist/server/host.js` | `review.db`, the HTTP server, the trackers, the private runtime |
| Desktop | `src/electron/main.ts` | Windows, panes, the browser pane, dictation, the folder dialog |
| CLI | `src/cli/main.ts` | Nothing that outlives the command |

`startServer` in `src/server/index.ts` is the one place a server is built. The host calls it, and tests call it directly.

In a checkout, Node runs the host. In an installed app, or when the desktop starts the host, the app's own executable runs it with `ELECTRON_RUN_AS_NODE=1`, so no second runtime ships. The host starts detached, with no window. Its stderr goes to `server.log` in the home. It prints its address only to a terminal, because the address carries the UI token and any other stdout could be a log.

`src/server/hostClient.ts` does not pass the caller's `ELECTRON_RUN_AS_NODE` or `T3CODE_THREAD_ID` on to the host or the window. An agent inside an Electron program such as T3 can hand `ELECTRON_RUN_AS_NODE` down, which would start the window as plain Node. The host and the window outlive the thread that launched them, so neither may pass for that thread. The host clears `ELECTRON_RUN_AS_NODE` from its own environment as it starts, so an Electron app that the host starts does not come up as plain Node either.

[Not done](#not-done) lists what the host does not do yet.

### Single instance

`src/server/hostLock.ts` holds an exclusive lock on `<home>/host-lock.db` for the life of a server, through an open SQLite transaction. The operating system releases the lock when the process dies. `startServer` takes the lock before it opens `review.db` and releases it last in `close()`.

A second server on the same home fails with an error that names the running one. That holds whenever the running server answers `/health`, whether or not it has the lock. An older app takes no lock, so a server that gets the lock still asks the server that `api.json` names.

A holder that does not answer `/health` is starting or closing. The second server waits for the lock, two seconds longer than [a close may take](#when-the-host-stops), and then fails with an error that says another process has the home.

An app from before the host takes no lock. It opens a home only when `<home>/runtime-mode` reads exactly `private`. So a server that holds the lock writes `private-host <pid>` to that file, with its own process ID, before it opens `review.db`. A clean `close()` writes `private` back just before it releases the lock. The older app is therefore refused while a host runs, and stays refused after a host crashed or failed to close. A host that then runs on the home and stops cleanly sets the file back to `private`. Every build with a host accepts both values.

The file no longer decides alone. A host with the sync contract brings `review.db` to version 22 or later, and an app from before the host reads up to version 19. So once such a host has opened a home, the older app gives up on it with "was written by a newer revdoc", whatever the file says, and writes nothing there. The upgrade leaves a copy of the database as it was, `review.v19.db`, beside it. `test/hostOlderApp.test.ts` runs the older app against both refusals.

A start also looks for an older app that is already there. It gives up when that app answers `/health`, or stays silent for the whole wait while its process lives. An older app that is quitting closes its port before its database, so a start waits up to 12 seconds for its process to go.

### Discovery

A client finds a server through `api.json` in the home. The file carries two fields for the host.

| Field | Meaning |
| --- | --- |
| `host` | `true` when a host process wrote the file. An older app that runs the server inside its window leaves the field out. |
| `build` | The build that is running, from `buildId()` in `src/server/appData.ts`. |

`GET /health` also answers `build`, and `clients`, the number of open UI event streams. Both are optional in the type, because an older server answers without them.

`scripts/build.mjs` writes `dist/build-id` on every build, and the file ships in the packaged app. `buildId()` reads it and answers `"dev"` when it is missing. A server reads its build once, as it starts, so a rebuild under a running host does not change the build that the host reports.

The host tries the port it last used, which it reads from the `api.json` that the last host left, and takes a free port when that one is busy.

A host that dies leaves a stale `api.json`. A client treats a file whose server does not answer `/health` with the same `pid` as no server.

### Host client

The CLI and the desktop find, start, attach to and stop a host only through `src/server/hostClient.ts`.

| Function | What it does |
| --- | --- |
| `connectHost` | Finds the home's healthy server, or starts a host and waits 20 seconds for it to answer. When the host is [closing](#when-the-host-stops), it first waits for that process to go, for as long as `stopHost` waits, and counts the 20 seconds from then. With `start: false` it only looks, and answers `not_found` at once when the host is closing. |
| `attachHost` | Asks the host for the window's address and UI token. An older app's server has no such route, and the call fails with `unavailable`. A host that is not the one the caller found answers `not_found`. |
| `stopHost` | Asks the host to stop and waits for its process to go, 17 seconds unless the caller names a time (`STOP_TIMEOUT_MS`). It waits for a host that is already closing and asks it nothing. It never asks a host that took the home after the caller read `api.json`, and answers success then, because the host it was given has gone. |
| `openDesktop` | Opens the desktop app's window, which then attaches. |

Callers that start a host at the same moment wait behind `start.lock` in the home, which holds its owner's process ID. A waiting caller takes the lock over when that process has gone, or has held the lock for longer than a start may take, and then starts the host itself. Two callers can both win in a narrow window, and the [single-instance lock](#single-instance) then decides which host serves the home.

### Local routes

`src/core/http/local.ts` declares three routes under `/v1/local`, in the `local` access group. They are for programs on this machine that can read the home's `authoring.key`. Neither takes a bearer token. Each needs the local signature that the CLI already sends as `x-review-grant` (`localSignature` in `src/server/authoring.ts`), made over the path and the JSON body.

| Route | Body | Answers |
| --- | --- | --- |
| `POST /v1/local/attach` | `{ pid: number; startedAt: string }` | `{ url, uiToken, port, build }`. `url` is the window's address with the token in its hash. |
| `POST /v1/local/shutdown` | `{ pid: number; startedAt: string; force?: boolean }` | `{ stopping: true }`, then the host closes and exits. The host refuses with `invalid_action` while [work is active](#when-the-host-stops), unless `force` is set. |
| `POST /v1/local/devices` | `{ pid: number; startedAt: string; command }` | How [phone access](devices.md#from-the-computer) stands after the command. |

Each body names the host the caller means, with the `pid` and `startedAt` of the `api.json` it read. One host can end and the next take its port between that read and the call, and the home's key signs a call to either. A host whose own process ID or start time differs answers `not_found` with `That host is no longer running here.` and does nothing else, `force` or not. Both fields are required. A body without them is a usage error, and so is one with any other field.

Every attach answers the same UI token for the life of the host. A server that a test builds with `startServer` is no host. It answers the shutdown route with `unavailable`, because it stops with the process that runs it.

### Settings event

The UI event stream carries a `settings` event whenever a saved change touches the settings. Its data is the `AppSettings` as JSON. The desktop's main process reads the stream with the UI token and applies the theme from the event. The renderer ignores it.

### When the host stops

- **A signal or a request.** The host stops on `SIGINT`, `SIGTERM` or `SIGHUP`, or on `POST /v1/local/shutdown`.
- **Idle exit.** The host exits by itself after `REVIEW_HOST_IDLE_MS` with no open UI event stream, no unfinished request, no active work and no listener open for phones. The default is ten minutes, and `0` means never. A request that the host refuses does not count, so a window with a stale token cannot keep an idle host alive. Each preview build has its own home, so hosts that never stopped would leave one process per preview.

Work is active while a stop would cut off an agent or a test run, or might. That covers a writer, a generation, a setup suggestion and tests. `active()` in `src/core/reviews.ts` decides. An assignment that waits in the queue or on the user does not count, and neither does an application that the user runs from a review. The shutdown route also counts a `POST` or `DELETE` request that has not finished.

A close runs in this order.

1. The host answers every request from here on with status 503 and `unavailable`, `/health` included. It ends the event streams and cuts the open connections.
2. It closes the service and the private runtime.
3. It lets go of the port, then of the lock, and exits.

The host keeps its port until step 3, because a window sends what the user wrote to that address, and no other program may get it. A client that finds the host closing [waits for its process to go](#host-client) before it starts another. A host that starts beside a closing one all the same [waits for the lock](#single-instance).

A close may take at most 15 seconds (`HOST_CLOSE_MS` in `src/server/hostTimes.ts`). After that the host ends its process with an error, so a close that hangs cannot keep the home from the next host. A host that waits for the lock and a client that waits for a stop take the same number and wait two seconds longer, because a stop's own answer can take up to a second to leave before the close begins. A stop that comes while the host is still starting ends the start where it can, and a start that ends this way writes no `api.json`.

### Desktop

`src/electron/main.ts` builds no server. `src/electron/hostLink.ts` finds the home's host or starts one, attaches to it, and keeps the window on a host for as long as the app runs. `src/electron/page.ts` keeps the main window's page on that host.

- **Attach.** The desktop calls `connectHost`, then `attachHost`, and loads the address it is given. It attaches only when the answer's port, build and address are those of the host it found, because another host can take the home between the two requests.
- **Token.** The window loads the host's address without the UI token, then gives the page the token as a change of hash. The page keeps the token in memory and wipes it from its address. Electron prints the whole address of a failed load to stderr, which can be a log file, so the token never travels in a load.
- **Different build.** When the host's `build` differs from the desktop's, the desktop stops the host and starts its own. The desktop reads its own build from disk for each comparison, so a rebuild under an open app counts. If the host refuses because work is active, the desktop shows one question with **Restart now** and **Quit**. While the question is open, the desktop keeps asking the host to stop without force. When the work ends, the host stops, the question closes itself and the desktop starts its own host. **Restart now** forces the stop, which interrupts the work, and the window says that revdoc is restarting its server until the page comes. A writer that was cut off runs again on the new host, and a handoff in its checkout is refused while it does. What a forced stop does to a generation or to tests under way has not been checked. **Quit** closes the desktop and leaves the host and its work running.
- **Older app.** A healthy server whose `api.json` has no `host` field belongs to an older app, whose server closes with its window. The desktop says so and neither attaches to it nor stops it. A launch that finds another copy of the app open on the home quits. When that copy is an older app, the launch says the same first.
- **Host lost.** The desktop follows the host's event stream. When the stream ends, the page loads nothing from the host and sends it nothing until the same host answers again, so another program on the old port cannot take a draft. A host whose process has gone is lost at once. A host that is alive but busy or closing gets half a minute to open the stream again. The desktop then connects again, which starts a host when none is running. On the same port and build, the page carries on with the new token and loses nothing. On another port or build, the page has to load again. The desktop first asks the page what that would lose, by the same rule as a quit, and asks the user before it loads again over anything. After three hosts in a row that each last under a minute, the desktop asks before it starts another.
- **Quit.** The desktop asks the page whether a quit would lose anything, and the page answers yes or no (`src/renderer/closing.ts`). The page saves its drafts and waits for every write that the user started: an approval, a comment, a mark, a batch send, a finish or an attachment. The desktop then asks whether to keep reviewing when a write failed or got no answer, or when a field holds words that are saved nowhere. The page never sends a write again by itself, because a write that got no answer may have gone through. Scroll places and layout never ask. The desktop does not stop the host.
- **Folder dialog.** The preload exposes `window.reviewDesktop.pickFolder()`, which asks the main process over IPC. The renderer uses it when present and falls back to the `pickFolder` route. That route answers `unavailable` where there is no window.
- **Settings.** The main process reads the saved settings before it makes the window, and again each time the event stream opens. After that it follows the `settings` event.

### CLI

A command connects through `connectHost`, which starts the host when none is running and opens no window. The two exceptions are `review host status` and `review host stop`, which only look for a host.

- **`review handoff` and `review new`.** Each also opens the desktop window when the server is a host and its `/health` reports no clients. Set `REVIEW_APP=headless` to keep the window closed.
- **`review host status`.** Reports the home's host and whether a window is open on it. For a host that is closing, it says so, and its JSON is `{ running: false, closing: true, home, pid }`. For a server that an older app runs, it says so.
- **`review host start`.** Starts the host with no window, or reports the one that is running.
- **`review host stop [--force]`.** Asks the host to stop and waits for its process to go. It waits the same way for a host that is already closing. With no host running it succeeds. The host refuses while work is active, unless you pass `--force`.
- **A writer's session.** `review host start` and `review host stop` fail with `invalid_action` when `REVIEW_MANAGED` or `REVIEW_WRITER_TOKEN` is set, before the command looks for a host. One writer could otherwise stop the host under every other review. `review host status` still answers.
- **An older server.** A server that an older app runs on the home still works for every command that existed before the host, because the agent routes are unchanged. `review host stop` fails on it and says to quit that app.

### Verification

After a build, run `npm run verify:host` (`scripts/verify/host.mjs`). It runs 14 steps on a temporary home, with the real host, CLI and desktop app, and a real writer on a mock model. It takes about a minute and opens the app eight times.

1. An idle host exits and leaves a stale `api.json`, and `review host status` starts none.
2. Two `review host start` at once give one host, and a third host on the same home fails and names the first.
3. `review handoff` opens the window when none is open, and a further `review new` starts no second app. With `REVIEW_APP=headless` a handoff opens none.
4. The host refuses a stop while a writer is working.
5. The window comes up in the saved colours and follows a save.
6. Closing the window leaves the writer working. It finishes with no window open, and the app, opened again, shows its reply.
7. A host killed under the open window is replaced on the same port. The page carries on without loading again, with the words typed before and after the kill, and the app then quits without a question.
8. A host comes back on another port, because another program took the old one. The app asks before it gives up words the page could not save, and **Load again** loads the page from the new port with the saved words. The program on the old port is sent nothing that the page started after its host had gone.
9. A new host of another build makes the page save and load again, with no question and with every word that was typed and not sent.
10. A desktop of another build replaces a host that has no work, with no question.
11. A desktop of another build asks before it stops a host at work, and **Quit** leaves the host and its writer.
12. That question closes itself when the work ends. The app then replaces the host, and its window says that the server is restarting until the page comes.
13. **Restart now** replaces a host at work. The writer that was cut off runs again on the new host, and a second handoff in its checkout is refused.
14. `review host stop --force` stops a host whose writer is working.

A line of its output that starts with `FAULT` is a fault in the app that the run does not fail on, because whether it happens depends on milliseconds. Step 8 prints one for the request that [Not done](#not-done) describes.

Every verification script that starts the app or the host goes through `scripts/lib/launch.mjs`. The helper gives the run a temporary home, stops the host at the end even when the script fails, and sets `REVIEW_HOST_IDLE_MS` to 60 seconds. A script that only closed the window would leave a host running on its temporary home.

The helper also preloads `scripts/lib/unattendedApp.cjs` into each app that a script starts from a checkout. The module shows none of the app's questions and records each one. A script that expects a question answers it, as `verify:host` does. Any other script fails when its app asked a question or showed an error box, because a user would have been stopped there. A packaged app takes no preload, so its questions still reach the screen.

### Not done

- **Start at login, sleep and installers.** The host does not start at login, an installer does not stop it, and it does not keep the machine awake. Those are later milestones of the [mobile plan](mobile-v1-plan.md#host).
- **Windows.** Nothing in this section has been run on Windows. The host, its launch through the app's own executable, the lock, the marker and `npm run verify:host` have run on macOS only. The branches of that script for Windows, which list processes through PowerShell and quit the app with `taskkill`, are written and untested. The host tests that send `SIGTERM`, read file modes or suspend a process are skipped there.
- **Page files come from the build on disk.** The host reads `dist/renderer` for each request. After a rebuild or an update, a host that is still running serves the new page files from the old server, until a desktop of the new build replaces it.
- **Words are not carried to a host on another port.** When a lost host comes back on another port or build, the page has to load again from the new address. Words that the old host never saved cannot be handed to the new one. The desktop asks first, and the user can keep the page open to copy them.
- **Words can be lost inside the page.** The question before a close covers a quit and a page that loads again. Switching the settings page, the topic or the file while a field holds words asks nothing.
- **A request under way when the host dies is sent again.** When a host is killed while a request from the page is under way, the request is sent again to the same port, with its token and body, and the desktop's check of where a request goes is not asked a second time. `verify:host` saw it sent again in 8 of 8 rounds. In 7 nothing listened and it was refused. It reached another program only when one had taken the port within milliseconds: in 2 of 15 runs of step 8, and in 1 of 16 rounds of a loop. The request was the page's own `POST /v1/ui/models`. The token is the dead host's and opens nothing. A write under way at that moment would carry its body, though no draft was seen to go. No request that the page started after the kill reached the port in any run. The cause is believed to be Chromium sending a request again when its connection is cut, and was not proven.
- **A desktop of another build can ask about work that is not there.** The host refuses an unforced stop while any `POST` is under way, the page's own `POST /v1/ui/models` included. A desktop of another build that opens within about 0.3 seconds of an earlier window therefore asks whether to restart, in 5 of 5 tries. At 0.7 seconds and more it did not, in 3 tries. The question closes itself about 2 seconds later.
- **A page that loads again starts at the list of reviews.** After the page loads again on a host of another build or port, it shows the list and not the review it was on. The typed words are kept, and are there when the review is opened.
- **A stop can wait 17 seconds behind a missed look.** `stopHost` waits its whole limit when its look at `/health` misses on a host that is alive, and the desktop's replacement of a host waits for it. This was read in the code and not seen in a run.
- **A write that got no answer can ask more than once.** One that the user edits before sending it again asks once at each quit. A part merge that got no answer can keep asking after a second try succeeds.
- **The question before a close misses some writes and words.** A review of the code found these and they are not fixed.
  - An attachment upload or removal that got no answer stops counting once its error is on screen.
  - After a review is left and opened again, an older mark that finishes last can clear the warning for a newer mark that got no answer.
  - A model ID typed by hand stops counting once Enter is pressed, and a default model that is being saved in Settings is not counted.
  - A PR draft whose last save failed keeps asking at each quit after its review is deleted for good. **Quit anyway** still works.
  - The send in `src/renderer/Rounds.tsx` loses a refusal when the review is left before the answer comes.
  - The rule in `test/architecture.test.ts` that every text field reports its unsaved words matches text only. A call in a comment, another guarded component in the same file, or an `Input` under another name gets past it. A partly typed hex colour in the theme editor is one field that it misses.
- **Some desktop behaviour is covered by unit tests only.** No run of the real app asked the quit question or chose **Keep reviewing**, chose **Keep the page open** and was asked again, held a replacement while a quit was being asked, or showed the notice for a refusal whose dialog had gone. The same is true of the stop on a page's input before it is replaced, of three hosts that each die within a minute, of a close that takes the whole 15 seconds, and of an open review page that stays in place while a busy host of another build is restarted.
- **The installer was not built.** The unpacked app was built from the final code with `npm run package:private`, and `npm run verify:package:mac` passed on it once, with both provider fixtures. The installer that `npm run dist` makes was not built, and `npm run verify:rc` was not run.
- **An older desktop stops a newer host.** The desktop replaces a host of any other build, whichever is newer. An older desktop that opens on a home stops a newer host that has no work, and its own host then refuses a database that the newer build has migrated. Nothing is lost, and the newer desktop starts its host again. This was read in the code and not tried.
- **The local routes trust every process of the user.** Any program that can read `authoring.key` can sign an attach or a shutdown. The CLI refuses `review host stop` and `review host start` in a writer's session, and the host has no such rule of its own.
- **An idle host stays while a session is out of reach.** A session whose run has not been read to its end counts as work that a stop might cut off, and one that the runtime cannot be asked about is such a session. The idle exit waits for it. This was read in `src/core/bridge/registry.ts` and not seen in a run.
- **Three faults on Windows are known from reading the code.** Tests that the host started can outlive a host that is killed, because their process tree is ended by the host (`src/core/verification/group.ts`), and the next host marks the run interrupted without finding them. A close ends the private runtime with a signal that Windows turns into a kill, so the runtime's own cleanup does not run (`src/core/bridge/private.ts`). The handoff check (`runtime/scripts/smoke.mjs`) builds a Unix environment and a home that Windows does not resolve the same way.

## Sync

A second client reads and decides the same reviews as the desktop. [sync.md](sync.md) describes what the host gives any client for that:

- **Events.** The stream carries IDs, a client that was away is sent what it missed or told to read everything again, and every saved mark is announced.
- **Reading positions.** Each client writes where it is reading and sees where the others are.
- **Client operations.** A write that carries an operation ID is applied once, however often it arrives. Each client has its own IDs and receipts.
- **The stale refusal.** A decision refused because something moved says what moved.
- **Commit pins.** The commits a review was read at are kept in the repository under `refs/revdoc/`.
- **What a decision records.** The version the user had on screen, and which client sent the decision.

The desktop is the only client in use. The host also has a listener for paired phones, which no phone app calls yet.

## Devices

A phone reaches the host through a second HTTP server, `src/server/deviceListener.ts`, with its own routes and its own proof. [devices.md](devices.md) describes pairing, signing in, what each route needs, and revoking.

- **Two listeners, no shared proof.** The window's listener takes the UI token, the agent token or a local signature. The device listener takes a phone's session token, and for what directs the writer the phone's signature too. Neither serves a route of the other.
- **Closed unless it is needed.** The device listener is open only while phone access is on and a phone is paired or a pairing is in progress.
- **`core/devices` uses no HTTP.** It decides who is calling from texts, keys and times it is given, so its tests move the clock and need no server. `core/devices/protocol.ts` and `core/http/device.ts` use nothing of Node, because the phone app imports them.
- **The same services.** A device route calls the method of `Reviews` that the UI route of that name calls, with the phone as its client.

## Agent runtime

The review service uses the required `AgentRuntime` interface in `src/core/agentRuntime.ts`. The CLI adapter in `src/core/bridge/private.ts` owns provider configuration, catalog reads and transport. A passive catalog read never starts a provider. The app can request discovery explicitly.

`ReviewSessions` tracks ownership, checkout leases and acknowledged run IDs. Send review work through that service. Read the answer for the acknowledged run, even after another turn starts on the same thread. A pending answer keeps the lease in place. The runtime links each restart or retry to its parent run and reports whether a continuation is pending. A failed continuation marked `mayResume` keeps the checkout until a later reading confirms the outcome or the user confirms that the writer stopped.

Run `npx vitest run test/providerControl.test.ts` for the contract shared by the CLI adapter and `FakeRuntime`. Use `npm run verify:providers` for the installed Codex and Claude CLIs against local mock endpoints.

## HTTP contracts

The CLI and renderer build requests from `src/core/http/agent.ts` and `src/core/http/ui.ts`. The host client builds the three [local routes](#local-routes) from `src/core/http/local.ts`. The routes of a paired phone are in `src/core/http/device.ts`, and `src/server/deviceListener.ts` serves them on a listener of their own. Each route declares its method, path, access group, transport and TypeScript input and success types. Path arguments come first in template order. A GET can take query fields, including repeated values. A JSON POST takes its body last.

Register a handler under the same name in `src/server/http.ts`. TypeScript checks handler coverage, path parameter names and success types. The server still authenticates the caller, enforces byte limits, decodes identifiers and validates untrusted input. The CLI and renderer each keep their own bearer token. A route in the `local` access group takes a signature and no token. Image bytes and the UI event stream use their own transport. Health is public.

Keep the agent wire format stable for existing writers. The compatibility test compares every method, access group, transport and path pattern against the pre-refactor server in `test/fixtures/httpRoutes.txt`. The reviews-only UI listing remains available to the verification harness while the window uses Home. Run `npx vitest run test/http test/renderer/httpClient.test.ts` to exercise the routes and clients.

## Renderer

The app keys each workspace by review ID. In `src/renderer/workspace`, `useReviewData` orders overlapping reads, checks and actions. A later view does not invalidate a write receipt. A successful action may clear only the notice visible when it started. Leaving a review retires its views and page callbacks. The app holds the latest action refusal, progress save failure or comment outcome that arrives while the review is closed and shows it on return. `useReviewDecisions` checks the displayed item and decision token before approval. Pane layout, focus and movement live in `panes/useWorkspacePanes.ts` and `panes/usePaneMoves.ts`.

`Chains.tsx` places conversations beside the document. Components under `feedback/` render cards, entries and whole-review comments. They use `WordsBox` and share delivery state by review and draft key in the renderer. A pending send follows the draft between placements. Only an accepted send clears the matching words. A refusal appears inline when the matching box is open and in a notice otherwise. Cards and the rounds toolbar share one pending retry per round.

Run `npm run verify:workspace` and `npm run verify:restore` for reading and draft continuity. The pane walkthroughs are `npm run verify:panes`, `npm run verify:pane-windows` and `npm run verify:pane-drags`.

## Review storage

`Store` calls `src/core/storage/migrate.ts` before constructing any services. The runner reads both published versions first, refuses newer files, and takes a backup under the write lock before each upgrade attempt. Backup names use the review version, even for journal-only changes. A retry keeps earlier copies and takes a fresh one because the file may have changed. Review steps 1–17, coordination steps 1–4, any missing verification tables or index, and the later steps up to version 24 are brought up to date in one transaction. Steps 20 to 23 belong to [sync](sync.md#the-database) and step 24 to [devices](devices.md#storage), and they live beside that code. Opening a current database needs no backup. `Reviews.open` marks unfinished test runs interrupted once at startup. Constructing a history reader leaves active tests alone. The v1 archive reader stays separate.

Keep the historical sequences fixed. For the next schema change, define the SQL or migration function with its feature and append it to `updates` in the runner. All features share SQLite’s `user_version` from 18 onwards. Test upgrades and rollback in `test/storage.test.ts` and `test/migration.test.ts`.

`store.records` reads and writes private JSON on the same connection and transaction as the review. Declare fixed keys or named collections in `src/core/storage/records.ts`. Names are part of the stored format. A null write deletes the value. Types constrain callers at compile time. Keep defaults for older rows and any runtime validation in the owning feature.

## Review service

`Reviews.open` creates one set of services for a store. HTTP and CLI callers continue to use `Reviews`. It wires the feature services, owns startup and shutdown, and collects the item facts used for writing suggestions. The review page types and user actions live in `src/core/review/contracts.ts` and remain available from `src/core/types.ts`.

- `ReviewActions` applies settlement and ownership rules before selecting a handler. Its handler map must cover every `UserAction` kind. Only `check` bypasses the write queue. The response view is read after the action releases its turn. Approval and fix receipts belong only to that response.
- `ReviewIndex` builds Home and project listings. `ReviewViews` builds overview and item responses. Use `view` for a consistent overview. Only call `readView` inside a larger consistent read, such as Finish. The overview and Finish use the same decision calculation, but only Finish rechecks readiness against the current checkout.

- `ReviewContext` owns the store, clock, events and per-review queue. Put ordered writes in `inTurn` once, at the entry point. Awaiting a second turn on the same review from inside a turn would deadlock. Different reviews can progress independently.
- `ReviewReadings` shares Git comparisons, item contents and watch state across features. A write that changes the comparison invalidates the cached reading. A review event also invalidates in-flight reads. Wrap a multi-step read in `consistent` so it can retry if a publication crosses an await.
- Writers, session controls, planning, feedback and publication share the same session registry and round coordinator. Each service receives the operations it needs from its collaborators. Keep the runtime transport and checkout leases behind their existing owners.

Use `npx vitest run test/reviewContext.test.ts test/reviewDispatch.test.ts test/http` to exercise the queue, overlapping reads, notifications and the HTTP contract. The HTTP suites share server setup and disposal in `test/httpHarness.ts`.

## Investigation of the existing code

- The current service stores projects, items, chains and rounds in SQLite. The CLI and UI share the service, but the external author creation route binds the caller as writer. The handoff must go through the independent writer route. Validate project/ref scope before allocating a run.
- The existing bridge starts, inspects, sends and polls. It cannot represent streamed text, approval prompts, cancellation or child activity. Use it as a transitional client. The server contracts expose command dispatch, thread and shell streams, output and turn diffs. Persist event cursors and stable job identifiers before making these the only route.
- The T3 orchestration layer also depends on persistence, project registration, workspaces, adapters, policy and MCP services. Copying only the orchestration directory misses actual delegation, provider setup and restart recovery. Keep upstream source separate from handwritten review policy. Remove unnecessary services from composition before exposing the runtime generally.
- The legacy Git reader is read-only and compares commits. A running checkout can contain additional edits. Distinguish the recorded comparison from uncommitted content. An editor save must never pass off another person's changes as the assistant's.
- The old home, CLI, database and installed skills must remain recoverable. During development, use a separate home and an explicit opt-in. Do not silently redirect an existing thread ID to a different backend.

## Runtime boundary

A private process serves one revdoc home on loopback. The [host](#host) starts it and owns its lifetime, so a writer keeps working after the desktop's window closes. Give it a dedicated data directory, project registry, state file and logs. Ignore inherited T3 connection settings. Ensure readiness refers to the child actually launched. Avoid duplicate starts on simultaneous requests. If startup fails, show an actionable failure and allow a new attempt. Never fall back to the author's live T3. Stop only owned processes. No automatic updates of the upstream client or unsolicited publication.

Keep arbitrary commands out of renderer input. Use typed operations, bounded output and explicit permission handling. Untrusted evidence, repository content, PR descriptions and author handoff text cannot authorise code changes or override scope. Any read-only interaction must remain read-only through tool calls and delegation.

## Coordinator and change journal

A project can opt into full writer access for new local reviews of the user's own work and for agent handoffs. The choice is local to the shared Git directory. A handoff cannot select permissions. Peer reviews always use Ask first. Pin the chosen access at creation so changing a project default never changes an existing review.

Give each review a consistent point of contact. A new session reconstructs relevant decisions from durable records. Keep the original request, cited revision and location, batch, work item, dependencies, assignments, tool approvals, attempts, test results and replies linked. Distinguish assignment completion, reviewer acceptance and external publication. Derive Messages and Status from these records.

1. Snapshot pending requests transactionally. Later comments stay pending. Detect duplicates, conflicting requests and overlap with work already in flight. Keep every request identifiable even when combined.
2. Group by behaviour and shared implementation. Investigations can run in parallel. Initially allow one writer per checkout, including editor writes. Enforce this in the app. Isolated worktrees are an exception for a deliberate reason.
3. Record the head and file versions at assignment. Before writing, compare against current content. Supply intervening changes with who, why and which request. Reassess obsolete or conflicting work. Stop for staged changes, overlapping edits and another writer’s unfinished work. A whole-review request covers the comparison, including both sides of renames.
4. Verify combined changes, preserve the commit and per-file delta and respond in the original discussions. Show failures honestly. If a commit succeeded but a response was interrupted, reconcile from the journal before attempting another write.
5. Reconcile changes from agents, user edits and the remote author. Provide the cumulative delta from the approved version and links to individual changes. Support safe reverts that account for later dependent edits.

Unrelated local work belongs to the user. It needs no acknowledgement. Record tracked edits by version and untracked files by path, grouping untracked directories as Git does. Refresh this record before dispatch and keep it local to the attempt across restarts. Flag changes to protected versions, including discarded edits, and commits that include protected paths. A retry cannot claim pre-existing files. Never overwrite a user's work.

The writer needs the request, relevant changes and its own unfinished work. Keep checkout inventories out of prompts and activity history. If the full request cannot fit, pause before dispatch and retain the original text. On retry, look for a commit answering the request before asking about local edits.

## Approval rules

Use file identity, base and tip content, explicit changed ranges and reviewed evidence. Never treat a bare line number or a file mention as approval. Retain an old decision as history after invalidation. Re-anchor only when the match is unambiguous.

| Event | Required result |
| --- | --- |
| Approve a block | Cover that range on this revision |
| Approve a file | Cover every change in it. Keep unconsidered behaviours open |
| Approve an item | Approve the behaviour and all verified implementation ranges. Resolve answered questions only |
| Import a guide that says an item is approved | Store the approval as a decision on the comparison the guide is checked against, with the same bindings as an approval in the app. Mark no file. Bring no approval over when that comparison can't be read |
| An approval with no stored decision | Hold it to what its rows do say: the fingerprint of its files at the tip, or the code its words described when it has no fingerprint. Read it as stale where those can't speak for the code or the words. [What a decision records](sync.md#what-a-decision-records) has the rules |
| All ranges covered | Mark the file complete. Retain any independent item decisions |
| File edits, including manual saves | Revoke file approval. Reopen directly affected blocks and items. Preserve demonstrably unchanged blocks |
| Indirect dependency changes | Group possible impact by reason, let the reviewer reopen selected consumers. Do not invalidate unchanged consumers automatically |
| Ambiguous mapping, new file or deletion | Keep an explicit coverage gap until checked |
| Tests ran on an earlier revision | Expose stale results and withhold ready status |

A useful fixture is a file with five changes. Item A owns three, D owns one, the fifth is unexplained. Approving A and D must leave one gap. Conversely, approving the file first must leave both behaviours open. Include renames, deletions, same-line overlaps, binary files and changed bases in tests.
