# Devices: how a phone reaches the host

A paired phone is a second client of the host. This guide describes how it gets in: the listener it talks to, how it is paired, how it proves itself on each request, what it may call, and how it is revoked. It is milestone 4 of the [mobile plan](mobile-v1-plan.md#milestones). [sync.md](sync.md) describes what the host gives any client once it is in.

No phone app uses this yet. The app's own pairing screen, its key in the Keychain and Face ID are milestone 5. Everything here was run from tests that do what the app will do, with the same texts and signatures.

| Part | Code |
| --- | --- |
| The texts both sides sign, and the pairing link | `src/core/devices/protocol.ts` |
| The device routes, and what each needs | `src/core/http/device.ts` |
| Pairing, signing in, tokens, signatures, revoking | `src/core/devices/devices.ts` |
| The host's own key | `src/core/devices/hostKey.ts` |
| The `device` table | `src/core/devices/schema.ts`, `src/core/devices/book.ts` |
| The listener | `src/server/deviceListener.ts` |
| Opening and closing it, and turning phone access on | `src/server/deviceAccess.ts` |
| Tailscale Serve | `src/server/tailscale.ts` |
| The QR code | `src/core/qr.ts` |
| The Phones page of Settings | `src/renderer/phones/` |

`protocol.ts` and `device.ts` use nothing of Node, so the phone app imports them and builds the same requests and texts the host checks.

## The listener

The host has two HTTP servers, both bound to `127.0.0.1`.

| | The window's listener | The device listener |
| --- | --- | --- |
| Serves | The page, the UI routes, the agent routes, the local routes | `/v1/device/*` and nothing else |
| Port | Any free one, kept from run to run | 47443, or `REVIEW_DEVICE_PORT` |
| Open | Always | Only while phone access is on and a phone is paired or a pairing is in progress |
| Proof | The UI token, the agent token, a local signature | A session token, and for some requests the phone's signature |

Neither takes the other's proof. A UI or agent token opens nothing on the device listener, and a device route asked of the window's listener is refused whatever token comes with it.

The device listener answers no page, no renderer file and no image but a review's own. A path it does not serve gets the same answer whether another listener serves it or nobody does.

A host with the device listener open does not exit when idle. A phone can call at any time, and nothing else would start the host for it. Start at login is milestone 7. Until then the host has to be started once after a reboot, by opening the app or running a `review` command.

### Tailscale Serve

A phone never reaches the loopback port itself. Turning phone access on runs:

```sh
tailscale serve --bg --https=7443 http://127.0.0.1:47443
```

revdoc reads `tailscale serve status --json` first and changes nothing but port 7443. It never resets Serve, and it leaves every other port as it is. When port 7443 already does something else, it refuses and leaves that alone. It also refuses when Funnel publishes port 7443, although Funnel only publishes 443, 8443 and 10000. Turning phone access off removes port 7443 from Serve when what is there is revdoc's own.

The machine's name comes from `tailscale status --json`. Turning phone access on is refused, with what to do, when Tailscale is not connected, the machine has no name in the tailnet, or HTTPS certificates are off for the tailnet.

Serve keeps its settings across restarts, and a user can clear them or rename the machine meanwhile. So each time the host starts with the listener open it reads Serve again. It puts its own port back when that is free. When the port does something else now, or the machine has another name, phone access stays on and the Phones page and `review device status` say why no phone can connect. The host does not wait for this check to start, and asks Tailscale nothing while no phone is paired.

While no phone was paired nothing held the port and nobody looked at Serve. So starting a pairing opens the listener and looks at Serve in the same way first, and shows a code only when a phone can then connect. Otherwise it says what is wrong.

`REVIEW_TAILSCALE` names the `tailscale` command for a machine that keeps it somewhere unusual.

### What every request is held to

In this order, and refused at the first that fails:

1. **`Host`.** It must be sent once and equal the machine's tailnet name and port exactly, such as `<name>.ts.net:7443`. Serve passes on whatever `Host` it was sent, so this check is the only one there is.
2. **No `Origin`.** Only a browser sends one, and no page has any business here.
3. **The route.** One of the device routes.
4. **The session token,** for every route but pairing and signing in. Its device must not be revoked.
5. **The Tailscale login.** Serve adds `Tailscale-User-Login` to what it passes on. It must be the login the device was paired under. A program on the same machine can send that header to the loopback port itself, so it is never taken as proof alone: it only ever narrows what a token or a signature already proved.
6. **The allowance.** 600 requests a minute for a signed-in device, with 240 at once. A caller that has not proved itself draws on the allowance of the tailnet address it came from: 30 a minute. Over it, the answer is `unavailable` with `Retry-After`.
7. **The capability.** What the device was paired to do.
8. **The signature,** for a request that directs the writer.

A body is 1 MB at most. A caller that takes more than 10 seconds over its headers or 30 over its request is dropped. Upgrades are refused.

What went wrong inside the host is written to `server.log`. A phone is told only that something did. The same goes for what git said when it can't read the repository, and for any refusal that names a folder of the computer.

## Pairing

The computer's user starts a pairing in Settings or with `review device pair`. The host makes one secret of 32 random bytes, good once, for five minutes, and shows a link as a QR code:

```
revdoc://pair?v=1&url=https://<name>.ts.net:7443&host=<host ID>&key=<host public key>&secret=<secret>
```

Then:

1. **The phone scans it** and makes an Ed25519 key pair for this host.
2. **The phone posts** `/v1/device/pair` with the secret, its name, its platform, its public key, and a signature over all of them made with that key. The signature shows it holds the key it offers.
3. **The host checks** the secret and the signature, and that the request arrived under a Tailscale login. It gives the phone a device ID and answers with a six-digit code, signed with the host's own key. Nothing is granted yet.
4. **The phone checks** the answer's signature against the host key from the link, and works the code out itself. Both screens now show the same six digits.
5. **The computer's user compares the codes and allows or refuses.** Allowing stores the device. The answer names the code, so it can only ever be about the phone whose code was on screen.
6. **The phone signs in.** Until the user has answered, signing in answers `waiting`.

| Rule | Why |
| --- | --- |
| The secret is spent by the first well-formed request that carries it, also when its signature is wrong or its key was paired before. One that is not well-formed is told so and nothing of the secret | A second holder of a photographed code is refused. If the stranger was first, the user sees a name and a code their own phone does not show |
| The phone that waits can send the same request again and gets the same answer | Its first answer may have been lost on a poor network |
| Every way a code can be no good gets the same refusal | A caller learns nothing by trying |
| Five wrong secrets withdraw the code | It ends a flood early. Nobody guesses 256 bits |
| A request with no Tailscale login is refused, and the code stays usable | A device is bound to the login it was paired under, so there has to be one. A tagged machine has none and can't be paired |
| A public key is paired once, revoked or not | A revoked key can't come back |
| Starting another pairing ends the one in progress | One code is live at a time |
| A pairing, and a phone waiting in it, are held in memory only | A host that restarts forgets them. The user shows a new code |

The pairing code is the first four bytes of the SHA-256 of the host key, the device key and the secret, as a number modulo 1,000,000.

### The host's key

`<home>/device-host.key` holds the host's Ed25519 private key, written for its owner alone on first use. Its public half is in every pairing link, and a phone checks the host's answers against it from then on. The host ID is `h_` and 22 characters made from the public key.

A file that is there and can't be read as a key is never replaced. Every paired phone trusts the key it was given, so a new one would quietly end all of them. The error says how to start over.

The key is not in `review.db`, so the copies a migration saves never hold it.

## Signing in

A phone holds no long-lived token. It proves itself with its key:

1. `POST /v1/device/session/challenge` with its device ID and 32 random bytes of its own answers a nonce: 32 random bytes, good once, for one minute, for that device alone. The host signs the answer with its own key, over the host ID, the device ID, the phone's bytes and the nonce.
2. **The phone checks that signature** against the host key from the pairing link, and goes no further when it is not right.
3. `POST /v1/device/session` with the nonce and the phone's signature over it answers a session token, good for 15 minutes, and what the device may do.

The host's signature is there because Tailscale Serve passes port 7443 on to port 47443 whoever holds that port. While the host is not running, after a restart of the computer for one, any program on it can take the port. Such a program can't make the signature. Answers after the sign-in are not signed, so a phone signs in again when its event stream drops, before it believes anything more.

The host keeps the SHA-256 of a token, never the token. A device holds eight live tokens at most. Tokens and nonces are in memory only, so a host that restarts forgets them and the phone signs in again.

An event stream ends when the token that opened it runs out. The phone signs in again and resumes with `Last-Event-ID`, as [sync.md](sync.md#the-event-stream) describes.

## A signed request

A request that directs the writer also carries `x-review-signature: v1.<time>.<signature>`. The phone signs:

```
revdoc-device-v1 request
<host ID>
<device ID>
<method>
<path with its query, as sent>
<SHA-256 of the body's bytes, in hex>
<the operation ID in x-review-operation>
<time in milliseconds>
```

The host refuses a time more than five minutes from its own clock. Inside that window a copy of the request changes nothing, because the signature covers the operation ID and the host applies a write with that ID once, then answers every later copy from its record ([sync.md](sync.md#client-operations)). A request the host turned away before it began, over the allowance or with a token that had run out, has no record, so a copy of it can still be carried out once, with a live token. `test/deviceListener.test.ts` holds that every route that needs a signature is such a write.

Every text a phone or the host signs starts with a line that says what it is for, so a signature made for one purpose is none for another. A field that held a line break could make one text read as another, so it is refused.

## What a device may call

A device is paired with `read`, or `read` and `review`, or all three. All three is the default.

| Capability | Route, by the name of the UI route it stands for |
| --- | --- |
| `read` | `about`, `list`, `view`, `item`, `diff`, `history`, `workspace`, `topics`, `session`, `fixPreview`, `blob`, `positions`, `savePosition`, `pushToken`, the event stream |
| `review` | `mark`; `converse` that does not send at once; `reassess`; `act` with `approve`, `unapprove`, `check`, `part`, `treatment`, `approve_chain`, `withdraw_chain` or `retry_ask`; `verify` with `check` |
| `direct`, signed | `converse` that sends at once; `act` with `send_round` or `retry_round`; `control`, which includes answering a tool approval; `verify` with `run_tests` or `stop_tests`; `finish` |

A device route answers what the UI route of the same name answers, with these differences:

- **`list`** holds no folder of the computer.
- **`diff`** answers for the files in the review's own comparison. It refuses a writer's branch, and a file the comparison doesn't change, which the window can open as plain text beside the review.
- **`history`** names and reads only files of the comparison, and the file it was asked about. A commit can hold more: a file that it added and a later commit took out again is in no comparison.
- **`control`** lets a phone allow a request only when the whole of it was shown. A request with something cut off, hidden or never said carries `partial`, and a phone can deny it. What is hidden could be anything, and text in a repository can push the part that matters there.
- **`topics`** reads and does not rename.
- **Events.** A device hears `review`, `reviews`, `position` and `reset`. It does not hear the desktop's own news: settings, updates and worktrees.
- **Every write carries an operation ID,** and the host refuses one without.
- **A decision, a note, a reminder and a test run say what their user saw** (`expected`, `previous`, and `previousNotes` for a note), and the host refuses one that does not. [sync.md](sync.md#what-a-device-has-to-send) has the list.
- **A reading position carries the number of the move** (`order`), and the host refuses one that does not.
- **`diff` with `context=file`** answers the file's text in `whole` when the file was only renamed or only its mode changed. Its diff has no line to show then. The window is answered the same.

Each write is recorded in `client_operation` with the device as its client, the operation and the outcome, and one that is sent again is answered from there. A reading position is the exception: it has to carry an operation ID like any write, and its own number is what keeps an old one from replacing a newer. A decision's row in `review_decision` names the device too.

`pushToken` stands for no UI route. The last registration the host takes stands, and one that is sent again with its own operation ID changes nothing. A phone sends its token at each sign-in, so one that was lost or came late is put right then.

### What a device can't call

Everything else. There is no device route for saving or reverting source, deleting a review, changing the agent or the writer's access, creating or planning a review, a project, a preference, opening the editor or a folder dialog, the desktop's layout and drafts (`navigation`), chat, Learn, advice, updates, or the actions `set_refs`, `rename`, `settle`, `send_sync` and `send_tighten`. `source` is left out as well: the desktop's reads the checkout's working copy for its editor, and a phone reads a whole file with `diff?context=file`, which answers from the commit.

`test/fixtures/deviceRoutes.txt` lists the device routes, and a test fails when the list changes without the file. A phone names a plan to run tests and never a command or a path.

## Storage

Step 24 of `review.db` adds two tables. A build from before it refuses the database once it has run, as [sync.md](sync.md#the-database) describes.

The `device` table holds one row for each phone that was ever paired: its ID, name, platform, public key, the Tailscale login it was paired under, what it may do, its push token, and when it was paired, last seen and revoked. A device's ID is its `ClientId`, so the row is what says who made a write. It is never deleted.

`device_access` holds one row: whether phone access is on, and the name and port a request's `Host` has to equal.

Last seen is written at most once a minute for each device.

## Revoking

In Settings or with `review device revoke <id>`. In the same tick the host does this, also while it waits for Tailscale to answer something else:

- marks the device revoked and forgets its push token,
- drops its session tokens and nonces,
- ends its open event streams.

A request whose body was still arriving is refused when the rest of it comes. One that the host had begun to carry out is finished.

When no paired phone is left and no pairing is in progress, the device listener closes.

Turning phone access off ends every session and closes the listener in the same way, at once. Taking the port off Serve comes after, and can wait for Tailscale. Turning phone access on, or a pairing, that was still under way then is given up. The paired phones stay paired for when it is turned on again.

## From the computer

| Command | Does |
| --- | --- |
| `review device status` | Says whether phone access is on, the address, and the paired phones |
| `review device on`, `review device off` | Turns phone access on or off |
| `review device pair [--read-only] [--no-direct]` | Shows the QR code and the link, and returns. `status` then says who scanned it and the six digits |
| `review device cancel` | Ends the pairing in progress |
| `review device allow <code>`, `review device deny <code>` | Answers the phone that is waiting |
| `review device revoke <id>` | Revokes a phone |

The commands are local routes, signed with the home's `authoring.key`, so only a program that can read the home can pair or revoke. Inside a session that revdoc runs for a writer the command is refused before it asks the host anything, `status` included, since a writer has no business with phones. That is a guard against a writer's mistake and no wall: a writer runs as the user and can read the home.

Only `pair` prints the link. `status` and the JSON of every other command leave it out, because it holds the secret.

## Checks

| Run | Covers |
| --- | --- |
| `npx vitest run test/deviceProtocol.test.ts test/devices.test.ts` | The pairing link, the signed texts, pairing, signing in, tokens, signatures and revoking, with a clock the test moves |
| `npx vitest run test/deviceListener.test.ts test/deviceRoutes.test.ts` | A real host with both listeners: the route list, a forged or doubled `Host`, an `Origin`, another login, the window's tokens, a signature sent again or changed, the capabilities, the excluded actions, the files of a history, a command shown in part, what is said when git can't be read, the allowance, and a revocation that ends a live stream |
| `npx vitest run test/deviceAccess.test.ts test/tailscale.test.ts` | When the listener is open and on which address, what is asked of Tailscale Serve, what a start finds of it, revoking and turning off while it is slow, and a caller that is slow |
| `npx vitest run test/devicesUi.test.ts test/cliDevice.test.ts` | Settings and `review device` against a real host: pairing to the end, who is refused, the `devices` event, and that no log or answer holds a secret |
| `npx vitest run test/clientReceipts.test.ts test/migration.test.ts` | A phone and the desktop that use one operation ID, and the upgrade to version 24 |
| `npx vitest run test/renderer/phoneAccess.test.ts test/renderer/phonesPage.test.ts` | The Phones page: what it shows in each state, what each press asks of the host, and that it reads again on the `devices` event |
| `npx vitest run test/qr.test.ts` | Each size of QR code, read back by a decoder that shares no code with the encoder |

## Not done

- **A phone.** Nothing here was reached from a phone. The spike could not look up the tailnet name from the phone ([the runbook](../../mobile/SPIKE.md)), and that is still open.
- **Tailscale Serve itself.** The tests ask a stand-in for the `tailscale` command. The real one was only read (`status`, `serve status`), not changed, in building this. The plan's own trial of Serve on port 7443 is what the `Host` and header rules rest on.
- **Windows, beyond the unit tests.** Those run there in the repository's checks, except the one that runs a real command in place of `tailscale`. The key file's mode means nothing there, and the home folder's own permissions are what protect it.
- **The app's side.** Scanning, the key in the Keychain with Face ID, dropping the key after five minutes in the background.
- **The Phones page in a window.** It was drawn in tests only. Nobody has seen it in the app, in light or dark, or pointed a camera at its code.
- **Why a code went away.** A pairing that runs out, is cancelled or is ended by wrong secrets is just gone, and the page can't say which it was.
- **A long command.** revdoc shows 1,000 characters of a request. A phone can't allow a longer one, or one with something hidden in it as a credential. Milestone 8, where a phone approves tools, has to show the whole text, which the desktop would gain from too.
- **Push.** The token is stored and nothing is sent. Milestone 9.
- **The view still names folders.** `list` holds no folder. `view` and `session` are answered as the desktop gets them, with the project's folder and the checkout's in them.
