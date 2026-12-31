# Host split: the shared contract

This is milestone 2 of [the mobile plan](mobile-v1-plan.md): the review server leaves the desktop app's process and runs as its own background process on the same machine. Four teams build it in parallel, each in its own worktree. This page fixes what they share. Fold what survives into [architecture.md](architecture.md) when the work merges, then delete this page.

## What changes for the user

- Closing or quitting the desktop app leaves reviews, writers and tests running.
- The `review` command starts the host without opening a window.
- Opening the desktop app attaches to the running host, or starts one.

Out of scope here: start at login, installers stopping the host, keeping the machine awake, and anything for the phone. Those are later milestones. Write code that runs on macOS and Windows; Windows is checked on another machine later.

## Processes

| Process | Entry | Owns |
| --- | --- | --- |
| Host | `src/server/host.ts`, built to `dist/server/host.js` | `review.db`, the HTTP server, the trackers, the private runtime |
| Desktop | `src/electron/main.ts` | Windows, panes, the browser pane, dictation, the folder dialog |
| CLI | `src/cli/main.ts` | Nothing that outlives the command |

`src/server/headless.ts` is replaced by `host.ts`. `startServer` in `src/server/index.ts` stays the one place a server is built, and tests keep calling it directly.

The host is started with Node in a checkout, and with the app's own executable and `ELECTRON_RUN_AS_NODE=1` in an installed app or when the desktop starts it. It is spawned detached with no window, with `ELECTRON_RUN_AS_NODE` and `T3CODE_THREAD_ID` handled as `launch()` in `src/cli/main.ts` handles them today. It prints its address only to a terminal, because the address carries the UI token and any other stdout could be a log.

## Single instance

`src/server/hostLock.ts` holds an exclusive lock on `<home>/host-lock.db` for the life of a server, through an open SQLite transaction. The operating system releases it when the process dies. `startServer` takes the lock before it opens `review.db` and releases it in `close()`. A second server on the same home fails with an error that names the running one.

While a server holds the lock, `<home>/runtime-mode` reads `private-host <pid>` in place of `private`, and a clean close writes `private` back. An app from before the host opens a home only when the file reads exactly `private`, so it is refused while a host runs or after one crashed, until a host has stopped cleanly on that home.

## Discovery

`api.json` in the home stays the way a client finds a server. It gains two fields:

| Field | Meaning |
| --- | --- |
| `host` | `true` when a host process wrote the file. Absent from an older app that runs the server inside its window. |
| `build` | The build that is running, from `buildId()` in `src/server/appData.ts`. |

`GET /health` gains `build` and `clients`, the number of open UI event streams. Both are optional in the type, because an older server answers without them.

`scripts/build.mjs` writes `dist/build-id` on every build. `buildId()` reads it and answers `"dev"` when it is missing.

The host tries the port it last used, kept in the home, and takes a free one when that is busy.

## Local routes

Declared in `src/core/http/local.ts` under `/v1/local`. Both need the local signature that the CLI already sends as `x-review-grant` (`localSignature` in `src/server/authoring.ts`), made over the path and the JSON body. Neither takes a bearer token.

| Route | Body | Answers |
| --- | --- | --- |
| `POST /v1/local/attach` | `{ pid: number; startedAt: string }` | `{ url, uiToken, port, build }`. `url` is the window's address with the token in its hash. |
| `POST /v1/local/shutdown` | `{ pid: number; startedAt: string; force?: boolean }` | `{ stopping: true }`, then the host closes and exits. Refused with `invalid_action` while a writer, generation or test run is active, unless `force` is set. |

Both bodies name the host the caller means, with the `pid` and `startedAt` of the `api.json` it read. One host can end and the next take its port between that read and the call, and the home's key signs a call to either. A host whose own process ID or start time differs answers `not_found` with `That host is no longer running here.` and does nothing else, `force` or not. Both fields are required. A body without them is a usage error, and so is one with any other field.

Every attach answers the same UI token for the life of the host.

## Events

The UI event stream gains one event:

```
event: settings
data: <AppSettings as JSON>
```

It is sent whenever a saved change touches the settings. The desktop's main process reads the stream with the UI token and applies the theme from it. The renderer ignores it.

## When the host stops

- A signal, or `POST /v1/local/shutdown`.
- Idle exit: no open UI event stream, no request, and no active writer, generation or test run for `REVIEW_HOST_IDLE_MS`. The default is ten minutes; `0` means never. Preview builds each have their own home, so a host that never stopped would leave one process per preview.

A host that dies leaves a stale `api.json`. Clients treat a file whose server does not answer `/health` with the same `pid` as no server.

## Host client

`src/server/hostClient.ts` is the one way the CLI and the desktop reach a host. The signatures are in the file. In words:

- `connectHost` finds the home's healthy server, or starts a host and waits for it. It keeps the `start.lock` behaviour that `connect()` has today.
- `attachHost` asks for the window's address and token.
- `stopHost` asks the host to stop and waits for its process to go.
- `openDesktop` opens the desktop app's window.

## Desktop

- `src/electron/main.ts` no longer imports `startServer`. It connects, attaches and loads the address it is given.
- **Different build.** When the host's `build` differs from the desktop's, the desktop stops the host and starts its own. If the host refuses because work is active, the desktop shows one question with Restart now and Quit. Leaving it open is waiting, and it closes itself when the work ends.
- **Older app.** A healthy server whose `api.json` has no `host` field belongs to an older app. The desktop says so and does not attach. A second launch that finds an older app running says the same.
- **Host lost.** When the stream ends and the host no longer answers, the desktop connects again. On the same port and build the page carries on with the new token and loses nothing. On a new port or build the page saves and loads again. Until the host answers, the page sends it nothing, so another program on the old port cannot take a draft. After three hosts in a row that each last under a minute, the desktop asks before starting another.
- **Quit.** The desktop still waits for the page to save its drafts, then exits. It does not stop the host.
- **Folder dialog.** The preload exposes `window.reviewDesktop.pickFolder()`, which asks the main process over IPC. The renderer uses it when present and falls back to the `pickFolder` route, which keeps answering `unavailable` where there is no window.
- **Settings.** The main process reads the saved settings once after attaching and then follows the `settings` event.

## CLI

- Every command connects through `connectHost`, which starts the host and opens no window.
- `review handoff` and `review new` also open the desktop window when `/health` reports no clients, unless `REVIEW_APP=headless`.
- New commands: `review host status`, `review host start`, `review host stop [--force]`.
- An older server on the home still works for every existing command, because the agent routes are unchanged.

## Who owns which files

A team edits only its own files. If it needs a change in another team's file, it makes the smallest change that works and names it in its report.

| Team | Files |
| --- | --- |
| A, host core | `src/server/host.ts`, `src/server/headless.ts`, `src/server/hostLock.ts`, `src/server/index.ts`, `src/server/http.ts`, `src/server/appData.ts`, `src/core/http/local.ts`, `src/core/http/route.ts`, `src/core/http/agent.ts`, `scripts/build.mjs`, new tests under `test/` named `host*.test.ts`, `test/http/**`, `test/fixtures/httpRoutes.txt` |
| B, host client and CLI | `src/server/hostClient.ts`, `src/cli/**`, `bin/**`, new tests named `hostClient*.test.ts` and `cliHost*.test.ts` |
| C, desktop | `src/electron/**`, `src/renderer/**`, `test/renderer/**` |
| D, verification, packaging and docs | `scripts/verify/**`, every other file under `scripts/`, `runtime/scripts/**`, `electron-builder.yml`, `package.json`, `docs/**`, `README.md`, `test/architecture.test.ts`, `test/httpHarness.ts` |

## Done means

- `npm run typecheck` and `npm test` pass.
- Closing the window while a writer is working leaves it working, and reopening the app shows it.
- Two launches on one home give one host.
- A desktop built after the running host replaces it.
- The existing checks pass: `npm run verify:workspace`, `verify:restore`, `verify:panes`, `verify:pane-windows`, `verify:handoff`.
