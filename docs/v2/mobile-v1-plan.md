# Mobile companion: plan for the first version

This is the consensus of three independent plans (Fable 5.2, Opus 5.6 and Astra 6.3) written from the same brief on 2026-12-31, updated the same day with the user's decisions. [Decisions](#decisions) lists them. [Where the plans differed](#where-the-plans-differed) records each disagreement and how it was settled.

## What the first version is

On the phone, with the Mac or PC reachable over Tailscale, the user can:

1. Pair with each machine by scanning a QR code. Each machine keeps its own reviews, and the phone lists them together.
2. Get a "Review ready" notification when a review finishes generating.
3. Read the overview, chapters, items, diffs, full files and images.
4. Approve blocks, files and items, and park, note and comment.
5. Ask the reviewing agent, send change requests to the writer, answer its prompts and approve its tool requests, and check its fixes.
6. Run configured tests and finish under the desktop's readiness rules.

Progress appears on the other device as it happens. Each device offers "Continue from Mac" or "Continue from iPhone" and never moves the other.

The app is installed on the user's own iPhone from this Mac. It is not distributed. The code stays cross-platform so an Android build works too, apart from push.

Left out of the first version:

- Anything with the host unreachable: review packs, the outbox and offline approvals.
- The cloud piece and access without Tailscale.
- Push notifications on Android, and testing on an Android device.
- Creating or planning a review, project setup, editing or reverting source.
- Learn, private chat, the browser pane, and model and writer-access settings.

## Host

The host is a background process on the same Mac or PC as the checkout and the agents. Nothing in the first version runs on another server. The host cannot move to a remote server, because it reads the local git checkout and runs the agent sessions on that machine.

Milestone 2 is built, on its own branch, and is not on `master` yet. The unit suite passes. `npm run verify:host` passes its 14 steps on macOS, with the real host, CLI and desktop app, and so do the checks of the workspace, restore, panes, Browser pane, ports, project setup and handoff on the same build. The integrator also ran the built CLI against a real host: `review host status`, `review host start`, a second `review host start`, `review list` and `review host stop`. Nothing has been checked on Windows. In that code the review server no longer runs inside the desktop app or stops when the last window closes. It moved into its own process first, before any phone work, so everything after is built on the final shape. The [architecture guide](architecture.md#host) describes the host as the code has it. The code covers the process, the single instance, attaching, the private runtime and the part of upgrades that replaces a host from another build. Start at login, sleep and an installer that stops the host are still to do.

- **Process.** `src/server/host.ts` replaces `headless.ts`. Packaged builds run it with revdoc's own executable and `ELECTRON_RUN_AS_NODE=1`, so no second runtime ships.
- **Single instance.** Before the split nothing stopped two servers opening one `review.db`, because `start.lock` only guards launches. `src/server/hostLock.ts` holds an exclusive SQLite transaction on `<home>/host-lock.db`, which the operating system releases after a crash.
- **Attaching.** `connect()` and `launch()` moved from `src/cli/main.ts` into `src/server/hostClient.ts`, shared by the CLI and Electron. Electron no longer calls `startServer`. It attaches through a local route signed with the existing `authoring.key` and receives a UI token. The folder picker moved to preload IPC, and settings arrive as an event. Closing the desktop app leaves the host running.
- **Private runtime.** `src/core/bridge/private.ts` is unchanged and is the host's child, so writers survive the window closing.
- **Start at login.** A LaunchAgent on macOS and a per-user scheduled task on Windows, installed with `review host install`. A Windows Service would lack the user's Codex and Claude logins. Until this lands, opening the desktop app or running a CLI command starts the host. The host exits after ten minutes with nothing to do, so one started at login has to set `REVIEW_HOST_IDLE_MS=0`.
- **Upgrades.** `/health` carries a build ID. On a mismatch the desktop stops the host and starts its own. When a writer, generation or test run is active, it asks the user whether to restart now or quit, and it opens by itself when that work ends. Restarting now interrupts the work, and a writer that was cut off runs again on the new host. An installer does not stop the host yet.
- **Sleep.** A sleeping machine is unreachable, and this Mac is set to idle-sleep after one minute. The host keeps the machine awake while a session, generation or test run is active. While a phone is paired and the machine is on mains power, it also stays awake for up to eight hours after a review becomes ready. A setting turns this off. macOS uses `caffeinate`; Windows uses a helper that calls `SetThreadExecutionState`. A closed lid still sleeps.

Files: `src/server/host.ts`, `src/server/hostLock.ts`, `src/server/hostClient.ts`, `src/server/service/{macos,windows}.ts`, `src/electron/main.ts`, `src/electron/preload.ts`, `src/cli/main.ts`.

## Device access

**Listener.** A second HTTP server bound to `127.0.0.1` on a fixed port, open only while a device is paired or pairing is in progress. It has its own route table and serves no UI, agent or renderer routes. The existing loopback listener and its tokens are untouched.

**Tailscale.** When the user enables phone access, run `tailscale serve --bg --https=7443 http://127.0.0.1:<port>`. Read `tailscale serve status --json` first and never reset it, because port 443 on this Mac already serves T3. Port 7443 is chosen because Tailscale Funnel cannot publish it. The listener accepts only the machine's tailnet Host name and refuses any request carrying an `Origin`.

Serve was tried on this Mac on 2026-12-31 with Tailscale 1.104.4 and a throwaway server, from the Mac to its own tailnet name:

- It accepts port 7443 beside the service on 443 and leaves that service as it was.
- Events arrive as they are sent. Eight events half a second apart each arrived within 3 ms.
- The `Host` header reaches the listener as the tailnet name with the port, `<name>.ts.net:7443`. The exact Host check has to include the port.
- Serve does not check `Host`. A request sent to the right name with a forged `Host` header reached the server with the forged value, and `X-Forwarded-Host` carried the same forged value. The listener's own check is the only one.
- An `Origin` header is passed through unchanged, so the listener can refuse it.
- Serve adds `Tailscale-User-Login`, `Tailscale-User-Name` and `X-Forwarded-For` with the caller's tailnet address. A process on the same machine can send the same headers to the loopback port, which is why they are never trusted alone.
- The tailnet IP address and the short machine name do not connect. Only the full tailnet name does.

From the phone, on 2027-01-01, with the spike app: the phone reached Serve on port 7443 by this Mac's tailnet address and refused its certificate, as the last point expects. It could not look up this Mac's tailnet name, or any other machine's, though Tailscale was connected and its DNS setting was reported on, so no request got through and nothing else was measured. The cause was not found; [the runbook](../../mobile/SPIKE.md) has what was tried. Whatever it turns out to be, the app has to tell a name that cannot be found from a host that does not answer, and say which it is.

**Pairing.**

1. Desktop Settings, or `review device pair`, shows a QR code with the host URL, host ID, host public key and a single-use secret valid for five minutes.
2. The phone generates a signing key pair and stores the private key in the Keychain (the Keystore on Android) through `expo-secure-store`, with authentication required to read it.
3. The phone sends its public key and the secret. The host signs its reply.
4. The desktop shows the phone's name and a matching code, and the user clicks Allow.

**Unlocking.** Opening the app reads the key, which makes the operating system ask for Face ID. The key stays in memory while the app is in use and is dropped after five minutes in the background. Nothing inside the app asks for Face ID again.

**Tokens.** The phone signs a nonce for a 15-minute bearer token held in memory. A request that directs the writer also carries a signature over the method, path, body hash, operation ID and time, so it cannot be replayed.

**Routes.** `Auth` in `src/core/http/route.ts` gains `"device"`. New `src/core/http/device.ts` declares `/v1/device/*`, and handlers call the same `Reviews` methods as the UI routes. A `deviceRoutes.txt` fixture pins the list.

| Capability | Included, by the name of the existing UI route |
| --- | --- |
| `read` | review listing with local paths removed, `view`, `item`, `diff`, `source`, `history`, `workspace`, `topics`, `session`, `fixPreview`, `blob`, events |
| `review` | `mark`; `converse` without sending; `reassess`; `act` limited to approve, unapprove, check, part, treatment, approve_chain, withdraw_chain and retry_ask; `verify` limited to check |
| `direct` | `converse` with sending; `act` limited to send_round and retry_round; `control`, including tool approvals; `verify` limited to run_tests and stop_tests; `finish` |

`diff` and `source` answer only for files in the review, at committed revisions. New routes cover pairing, the session token, reading position and the push token.

Excluded: every agent route and every other UI route. That includes `saveSource`, `revert`, `deleteReview`, `writerApprovals`, `changeAgent`, the project and plan routes, `setPrefs`, `openEditor`, `pickFolder`, `navigation` (it holds desktop drafts), chat, Learn and updates, and the `set_refs`, `rename` and `settle` actions.

**Storage.** A `device` table, added through `src/core/storage/migrate.ts`: name, platform, public key, the Tailscale login seen at pairing, capabilities, push token, and paired, last-seen and revoked times.

**Revocation.** From desktop Settings or `review device revoke`. It drops tokens, closes open event streams and clears the push token at once.

**As built.** Milestone 4 built the computer's side of this section, and [devices.md](devices.md) describes it as the code has it. It differs from the plan in these places:

- There is no `source` route for a device. The desktop's reads the checkout's working copy for its editor. A phone reads a whole file with `diff`, which answers from the commit.
- `diff` refuses a writer's branch.
- The matching code is six digits that both sides work out from the keys and the secret, and the desktop's answer names it.
- A phone can be paired with fewer capabilities. All three is the default.
- A phone has to arrive under a Tailscale login, so a tagged machine can't be paired.
- The host does not stop when idle while the listener is open, because a phone could not start it again.
- The host signs its answer to each sign-in. The threats listed under [Security](#security) leave out a program that takes the listener's port while the host is not running, which Serve would pass the phone on to.
- The phone's steps, which are scanning, the key in the Keychain and Face ID, move to milestone 5.

**Before a second client exists.** An independent review of milestone 3 found five things that are harmless, or no worse than before, while the desktop is the only client. All five are settled, before any device route uses them. [sync.md](sync.md) describes each:

- **Sync, Tighten and Rerun tests said nothing of what the user saw.** A second request for one of them, sent after the first had ended, started a second round or run. Each now carries the last round or run the user was shown, and a device is refused without it. See [A round or a test run that was already started](sync.md#a-round-or-a-test-run-that-was-already-started).
- **Receipts were shared between clients.** `request_operation` and `accepted_send` are now keyed by client as well, and the receipts that were there are the desktop's.
- **A position sent again moved "Continue from" back.** An operation ID would have stopped only the second copy of one request, and not one that arrives late. Each position write now carries a number the client raises with every move, and a device is refused without it. See [The order of a client's moves](sync.md#the-order-of-a-clients-moves).
- **Chat sends are outside the table of operations**, and a chat key sent again with other words was accepted. It is refused now. Chat stays outside the table, because each of its writes already has a name of its own. See [Chat writes](sync.md#chat-writes).
- **A saved layout sent again could replace newer text** when two saves carried the same time. It can't now. The device routes still leave `navigation` out, and that must stay so.

## Sync and events

Milestone 3 built this section. [sync.md](sync.md) describes it as the code has it, and the list below is the plan it was built from. The build differs from the plan in three places:

- The table of operations is `client_operation`, keyed by client, so the desktop uses it as well as a device.
- An epoch is one run of the host and is never stored. Every restart of the host makes each client read everything once.
- The stale refusal has a fifth reason, `read_again`, for a token from before an update. There is also a failure code `applied`, for a write that was made when the review could not be read after it.
- A reading position's time says when the place last changed, not that someone is still there. The rule in [Notifications](#notifications) that skips a push for a recent position needs a signal of its own.

- **Missing events.** Read marks and notes are saved without an event (`src/core/review/workspace.ts`); only parking and file decisions tell other clients. The desktop also loads marks once per open review (`src/renderer/readingState.tsx`). Emit on every mark and reload marks on each review event.
- **Cursors.** A `host_event(seq, kind, review_id, at)` table written when an event is emitted. The stream sends `id: <epoch>.<seq>` and honours `Last-Event-ID`. An expired cursor or a new epoch sends `reset`. Events stay "review X changed"; clients refetch. The phone also revalidates when it returns to the foreground.
- **Idempotency.** Every device POST carries an operation ID. `device_operation(device, operation, digest, state, response)` replays a completed response and refuses the same ID with a different body. `converse`, `part` and `send_round` pass the ID on to the existing `request_operation` receipts, so a retry cannot dispatch a writer twice.
- **Reading position.** `reading_position(review_id, client, place_json, at)`, stamped by the host. Each client writes only its own row and reads the others.
- **Stale approval.** Today the refusal is a generic sentence (`src/core/review/approvals.ts`). Add a `stale` code with a reason (`item_rewritten`, `code_changed`, `decided_elsewhere`, `check_needed`) and the current revision and token. Nothing is approved. The phone shows what changed and asks again. Devices must always send `expected`.

## Mobile app

**Layout.** `mobile/` at the repository root, with its own `package.json` and lockfile so Expo's React version stays apart from the desktop's. Expo Router, TypeScript, and a development build from the start, built on this Mac with Xcode.

**Shared code.** Metro watches `src/core`. Only Node-free modules are imported: the route builders, the types, `changes.ts`, `reading.ts`, `machines.ts`. The pure parts of the renderer's `diff.ts`, markdown subset, syntax colouring and decision check move into `src/core`. `test/architecture.test.ts` is extended so mobile imports cannot reach a module that uses Node.

**Libraries.** TanStack Query held in memory, `expo/fetch` for the event stream, FlashList for diff rows, `expo-camera`, `expo-secure-store`, `expo-notifications`, a small JavaScript signing library, and a small on-device store for unsent drafts. No native module is written for the app, and no code is stored on the phone.

**Android.** Nothing above is specific to iOS. An Android build needs only a push sender for Google's service, which is left out of the first version.

| Screen | Data |
| --- | --- |
| Inbox, grouped by host | review listing per host |
| Overview: intent, chapters, progress | `view`, `workspace` |
| Item: prose, evidence, comments in place | `item`, `blob` |
| Files and reader, including unexplained changes | `view`, `diff`, `source` |
| Activity: notifications that link to their target | notices |
| Writer prompt and tool approval | `session`, `control` |
| Status and Finish | `verify`, `finish` |
| Hosts and pairing | local |

**Reading.** Inbox, then Overview, then one item per screen. A bottom bar holds Comment, Approve and Next. Next never approves. Diffs are unified, wrapped by default and virtualised, with a sticky header showing "Change 2 of 5", the explaining item and Approve block. Full file uses `diff?context=file` with unchanged regions folded. Only visible rows are highlighted.

**Deciding.** Approve states its reach, such as "7 blocks in 3 files, 2 not viewed". An approval shows as pending until the host answers; nothing is approved optimistically. There is no swipe or bulk approval. A tool approval shows the full command first, and there is no "approve all".

**Commenting.** Tap a line number, tap another to extend the range, then write. Comments stay anchored where they were made. Activity is an inbox that links to them, never a single thread per review. Unsent text is kept on the phone and never sent automatically later.

## Notifications

**Trigger.** A review is handed off only when the user asks an agent for one; the `start-review` skill stays as it is. "Ready" means the generating writer's run has ended and items exist. The existing `generating` flag clears at the first item, so it cannot be used. The notification facts are computed in the renderer today (`src/renderer/navigation/notifications.ts`); move the derivation into `src/core/notices/` with a `notice` table and per-device delivery, so each fact is pushed once.

**Idempotent handoff.** A handoff for the same project, base and tip branch with an open review returns that review, so a repeated command cannot start a second paid writer thread.

**Events that push.** Review ready, generation failed, writer needs an answer or a tool approval, reply received, fix ready to check, tests finished. A push is skipped when a client reported a position in that review within the last minute.

**Sending.** The host calls Apple's push service directly, in one small module behind a `PushSender` interface (`src/server/push/apns.ts`), using Node's `http2` and `crypto`. The key is imported on each host with `review push setup <key.p8>`. There is no gateway, because the app is a personal install.

**Payload.** Kind, review title, host ID, review ID and target. Titles show on the lock screen. No code and no comment text.

**Apple Developer membership.** Push needs a paid membership, so it is required from milestone 9. Everything before that runs with free signing, where an install lasts seven days.

## Security

| Threat | Control |
| --- | --- |
| Another device or user on the tailnet | Bearer token, plus a match on the Tailscale login recorded at pairing |
| Another process on the same machine calling the loopback port | Token required; Tailscale headers are never trusted alone |
| Lost or stolen phone | Face ID to open the app, enforced by the Keychain; the key is dropped after five minutes in the background; revocation |
| Photographed QR code | Single use, five minutes, confirmation on the desktop |
| Browser or DNS rebinding | Exact Host check; any `Origin` refused |
| Replayed request | Signed operation ID, body hash and time |
| Hostile text in a repository | Rendered as text only; the full command shown before a tool approval |
| A phone directing a writer that has a shell | `direct` capability; the phone sends plan IDs, never commands or paths; no route raises writer access |

Each device write is recorded with the device, operation and outcome. Rate and body limits apply to the device listener.

Accepted risk: someone holding the phone while the app is open and unlocked can direct the writer without a further check.

## Preparing for later phases

- **Pin reviewed commits** under `refs/revdoc/<review>/` at publication and at each decision, in a new `src/core/review/pins.ts`. Nothing protects them from a rebase and garbage collection today.
- **Record what was read.** An approval stores the item revision, content hash and the base, merge-base and tip commits beside the token, with the device and operation ID. Carry-forward can then judge the version the user read.
- **Self-contained operations.** A device write is a serialisable object with its own ID, so an outbox can queue it unchanged.
- **Content-addressed reads.** Diff and source responses carry fingerprints, so a pack is a bundle of existing responses.
- **Host public key in the QR code**, which gives encrypted packs a trust root.
- **One transport interface** in the app, so a mailbox can stand in for direct HTTP.

## Milestones

S is about one pull request, M is two to four, L is five or more.

| # | Delivers | Verified by | Size |
| --- | --- | --- | --- |
| 1 | Spike on the real iPhone: a 10,000-line diff in FlashList, the event stream through Tailscale Serve, and a Face ID-gated key signing a request. Built, and run in the iOS Simulator. Installed on the phone on 2027-01-01 and not yet measured there, because the phone could not look up the host's tailnet name: [the runbook](../../mobile/SPIKE.md) says what was tried and what is left. | Measured on the phone | S |
| 2 | Host as its own process; the desktop app attaches. Built. The unit suite passes, `npm run verify:host` passes with the real app, host and CLI on macOS, and the unpacked app passes `npm run verify:package:mac`. Nothing has been checked on Windows. The architecture guide lists what is [not done](architecture.md#not-done). | Close the window mid-write and the writer finishes; two launches give one host; existing workspace, restore and pane checks pass | L |
| 3 | Sync contract and commit pins. Built. The unit suite and the app, browser and window checks pass on macOS. On Windows only the unit suite has run. [sync.md](sync.md) describes it and lists what is [not done](sync.md#not-done). | Two-client tests, replay and crash tests, migration tests | M |
| 4 | Device listener and pairing. Built on the computer's side, with the Phones page in Settings and `review device`. Tests stand in for the phone and for Tailscale. Nothing has been tried from a phone or against the real Tailscale Serve, and on Windows only the unit suite has run. [devices.md](devices.md) describes it and lists what is [not done](devices.md#not-done). | Route fixture; forged Host, Origin and replay tests; revocation closes a live stream | M |
| 5 | Phone reads reviews | A real review matches the desktop | L |
| **6** | **Approve and comment: the first real change reviewed on the phone** | Approve on each device and watch the other; commit mid-read and get a stale refusal | M |
| 7 | Start at login, upgrades and keep-awake | Reboot, crash and upgrade on macOS and Windows | M |
| 8 | Direct the writer, approve tools, run tests, finish | The full request, fix, check and finish loop from the phone | M |
| 9 | Push and idempotent handoff | A handoff with the phone locked gives exactly one push, showing the title | M |
| 10 | Hardening | A 300-file review on cellular, VoiceOver, large text, a Windows host pass | M |

Milestones 1 and 2 do not depend on each other. The spike needs the phone in hand. The host split was built on its own branch in a separate worktree, and milestone 3 and the spike on a branch on top of it.

Development happens on this Mac, which iOS builds need. The Windows PC is on the tailnet and linked to T3, so the Windows checks in milestones 2, 7 and 10 can be run there.

## Risks

- **Reading a large diff on a phone may not feel trustworthy.** Milestone 1 measures it, and milestone 5 is built against a 300-file review.
- **Moving the host out of the desktop app regresses the desktop.** It ships alone, as milestone 2, before any device code, and the existing desktop checks gate it.
- **The computer sleeps or its lid closes.** Keep-awake covers idle sleep on mains power only. Offline packs are the real fix.
- **Windows is the least proven platform.** Its packages are unverified in the delivery checklist. Milestones 2 and 7 are tested there, not only milestone 10.
- **A listener that can direct a writer.** The capability split and the excluded routes, tested with adversarial fixtures.
- **Large reviews are slow on cellular.** `ReviewView` is one large object. Measure its compressed size in milestone 5 and add a smaller projection if it passes 300 KB.
- **macOS privacy prompts.** The app is ad hoc signed, so a background host may lose access to repositories in Documents or Desktop after an update.

Assumed and not yet verified: Funnel refuses port 7443 (Tailscale documents 443, 8443 and 10000 as the only Funnel ports, and it was not tried, because a mistake would publish the port); the stream is unbuffered from the phone, over a mobile network; `expo-secure-store` prompts for Face ID on reading a protected key in a development build; scheduled-task behaviour on Windows; the syntax highlighter runs under Hermes. What Serve does with port 7443, the Host header and the event stream was checked from this Mac, and [Device access](#device-access) has the results.

## Decisions

Made by the user on 2026-12-31:

1. **Host order.** The server moves to its own process first, before any phone work.
2. **Distribution.** A local install on the user's own iPhone. Public release is not a goal.
3. **Android.** The app should stay compatible; nothing iPhone-only is built in.
4. **Apple Developer membership.** To be bought once the app works, for push and for installs that last longer than a week.
5. **Face ID.** Only to open the app, never per action.
6. **Tool approvals and tests from the phone.** Allowed.
7. **Handoff.** Only when the user asks an agent for a review.
8. **Lock screen.** Review titles are shown.
9. **Where the work happens.** On this Mac.

Still to confirm: the keep-awake default in [Host](#host), which is eight hours on mains power after a review becomes ready while a phone is paired.

## Where the plans differed

| Point | Fable | Opus | Astra | Settled as |
| --- | --- | --- | --- | --- |
| Host process | Stay inside the desktop app at first, split later | Separate process first | Separate process first | Separate process first, by the user's decision |
| Sending pushes | Expo's push service | Direct to Apple | Direct to Apple | Direct to Apple |
| Device credentials | Long-lived bearer token in the Keychain | Two Secure Enclave keys, one needing Face ID per use | Secure Enclave key, signed proof on every request | One signing key in the Keychain, read with Face ID when the app opens. See the note below. |
| Reading position | A device-scoped field in `review_navigation` | New table, one row per client | New table, one shared row | New table, one row per client |
| Event cursor | In memory | Persisted table | Persisted table | Persisted table |
| Tool approvals on the phone | Yes, with Face ID | Yes, with Face ID | Desktop only | Yes, by the user's decision |
| Order after first review | Push, then the writer loop | Writer loop, then push | Writer loop, then push | Writer loop, then push |
| App location | `mobile/` | `mobile/` | `apps/mobile` workspace | `mobile/` |

**Note on device credentials.** The consensus was Opus's two Secure Enclave keys. Two of the user's decisions changed that. Face ID only on opening the app removes the reason for a second key that needs Face ID per use. Staying compatible with Android rules out a module written only for iOS. The settled scheme keeps a key pair, short tokens and signed requests, and stores the private key in the platform's protected store instead of the Secure Enclave. The cost is that the key is protected by the Keychain, not bound to the hardware.
