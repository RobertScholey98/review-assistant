# Client operations and the stale refusal

This is what the [architecture guide](architecture.md) should say about two parts of the sync contract in the [mobile plan](mobile-v1-plan.md#sync-and-events): a write that can be sent again without being applied twice, and a decision that says what moved when it is refused. No device listener exists yet. Everything here runs on the UI listener, where the client is always the desktop.

## Client operations

A client can give a write an operation ID. The host applies a write with an ID once, and answers every later request with the same ID from its record.

### What a client sends

- **Header.** The ID travels in the request header `x-review-operation`. It is 8 to 128 characters of letters, digits, `.`, `_`, `:` and `-`. A UUID fits. A header of another form is a `usage` failure on any `POST` or `DELETE` of the UI listener, and nothing runs.
- **Client.** The host works out the client from how the caller proved itself, never from the request. A caller with the UI token is `DESKTOP` (`src/core/sync/client.ts`). On the UI listener the ID is optional. A request without one runs as it did before, and no row is written.
- **Same request.** Two requests are the same when their method, path and JSON body are the same. The host digests the body with its object keys sorted, so the order of keys does not matter.

### What the host answers

| The host has | It answers |
| --- | --- |
| No row for this client and ID | It runs the write and records the answer. |
| A row with the same request, answered | The first answer again, a refusal included. Nothing runs. |
| A row with another request | `invalid_action`, status 409, at once. Nothing runs. |
| A row with the same request, still running in this process | It waits for the first and gives the same answer. |
| A row that a host left unfinished when it died | By the kind of write, below. |

One ID gets one answer. A client that wants to try again after a refusal makes a new ID. A handler that throws is recorded as the `internal` failure the listener answers.

Two cases leave a row unfinished on purpose.

- **Closing.** A request that the host turns away because it is closing leaves no row, so the same ID can be sent to the next host. A handler that a stop cut off cannot be believed, so an answer that comes once the service is closing is not recorded. Its row stays `running`, and the next host treats it as one a dead host left.
- **A receipt without an answer.** A write that keeps a receipt can fail after the receipt is committed. Its row stays `running`, so a retry runs the handler and the receipt answers.

### Kinds of write

`src/server/operations.ts` names the kind of every `POST` and `DELETE` route of the UI listener, sometimes by what the body names. A route that is in neither that table nor its list of `GET` routes does not compile, and `test/httpOperations.test.ts` checks that the two lists split the routes by method.

| Kind | Which | After a host dies in the middle |
| --- | --- | --- |
| `atomic` | `approve`, `unapprove` without quick undo, `mark` | The service marks the row `applied` in the same transaction as the decision (`Store.effect`). A row marked `applied` is answered from the current state and nothing runs. A row still `running` never took effect, so the write runs. Either way it is applied once. |
| `receipt` | `converse`, and the actions `send_round`, `part` and `treatment` | The service already keeps a receipt in `request_operation`, committed with the write. The host passes the ID on to it and runs the handler again, and the receipt answers when the write had been made. |
| `plain` | Every other write | The answer is recorded after the handler ends, so nobody can say whether the write was made. The row becomes `interrupted` and answers `invalid_action` for good: revdoc stopped while it was doing this, and the user should look at the review before asking again. The write never runs a second time, so a retry cannot dispatch a writer twice. |
| Not an operation | See below | It runs every time and no row is written, with or without an ID. |

The quick undo of an approval is `plain`, because the next host does not remember what to put back. Its transaction still marks the row `applied`, so one that was made before the host died is answered from the current state.

These are not operations:

- **Reads and polling.** `inspectPlan`, `fixPreview`, `history`, `imports`, `source`, `startModels`, the action `check`, `verify` with `check`, `coordinate` with `check`, `advisory` with `status` or `preview`, `advice` by key, and `topics` other than a rename.
- **Writes the service already applies once.** `settleV1`, `dismissAdaptation`, `cancelSetup`, and `chat` with `attach`, `detach`, `send` or `comment`, which go by the file's own ID, the key of the click or the answer they belong to. An attachment is up to 32 MB and is never digested.
- **`saveNavigation`.** A patch of up to 24 MB that the page stamps with its own time. The store keeps the newer of two values, so a patch sent again changes nothing.
- **Nothing in the database.** `openEditor`, `pickFolder` and the three update routes.

### Passing the ID on to a receipt

`converse`, `send_round`, `part` and `treatment` carried an ID in their body before, as `operation`, and still do. When the header carries an ID and the body has none, the host puts the header's ID into the body before the handler reads it, so the receipt is kept under that ID. When both are present they must be equal, or the request is a `usage` failure. The digest is taken of the body with the ID in it. With no header, the body's ID works as before and no row is written.

A receipt remembers only a write that was accepted. A request with an ID in its body and no header can therefore be sent again with a changed body after a refusal, and the desktop does this when a batch changes under a send. A request with the header follows the stricter rule above.

### What is kept of an answer

The host never stores a `ReviewView`. For `act` it keeps `justApproved`, `fixAccepted` and `receipt`, and reads the view again for a replay. A replay gives `justApproved` only while the item still stands as that approval left it, which is the rule of the first answer. A mark is read back from the workspace. `learnAction`, `verify`, `finish`, `suggestDraft`, `setPrefs` and `advisory` are read again from current state too. A small answer is stored whole.

An outcome over 256 KiB is recorded without what it said, and a replay then answers a refusal that says to read the current state. Every route with an answer that large is rebuilt from current state, so this should not happen.

### The table

`client_operation`, made by step 21 in `src/core/sync/operationSchema.ts`, has one row for each client and ID. `src/core/sync/operations.ts` holds its SQL (`OperationBook`, on the store as `store.operations`) and the runner (`Operations`, on the service as `service.operations`).

| Column | Holds |
| --- | --- |
| `client`, `operation` | Who sent the write and the ID they gave it. Together they are the key. |
| `digest` | The digest of the method, path and body. |
| `method`, `path`, `kind` | What was asked. `kind` is what the body named, such as an action's or a mark's kind. The body is never stored. |
| `state` | `running`, `applied`, `done` or `interrupted`. |
| `outcome_json` | What is kept of the answer, or the refusal. |
| `started_at`, `ended_at` | When the host took the write and when it answered. |

The rows are also the record of who wrote what, which the plan's security section asks for: each write with an ID is recorded with its client, the operation and the outcome. A row that is `running` and old belongs to a write that was cut off and never asked for again.

A row is kept for 30 days from when it started and is then deleted. Old rows go when the service starts, and then at most once a day as a write begins, so a row can last a day longer. A client must not send an ID again after 30 days, because the host would apply it as a new write.

### The desktop

The page gives each write the user makes an operation ID, in the header (`once` in `src/renderer/api.ts`). A request carries the ID of the one before it only when it is the same request, made again before the host answered it and before any other write to the same path. It is the same request when its method, path and whole body are the same. Every other write gets a new ID, and so does the same request once the host has answered it, with a refusal or a success. A write that got no answer, or that a stale token kept from running, keeps its ID until then. The page keeps one ID for each path, for the 200 paths written to last, in memory only.

A request whose body already names an `operation` gets no header. Reads, and what the app sends by itself, get none. The page still never sends a write again by itself, and the checks before a close are as they were.

A host that starts again has a new UI token. A request that was under way when the old host died, and that reaches the new one with the old token, is answered `unauthorized` and runs nothing, with or without an ID. The page counts that write as unanswered and keeps its ID. When the user makes the same request again, it carries the new token and the same ID, and the new host answers it by the kind of write: once for a decision, from the receipt for a write that keeps one, and with the refusal for a plain write.

These user writes go out with no ID: a chat attachment and its removal, `suggestSetup`, `cancelSetup`, the update routes, `openEditor`, the `pickFolder` route, an advisory preview and a route check.

### For milestone 4

The device routes call `runWrite` in `src/server/operations.ts`, as the UI listener does. They pass the device's `ClientId`, the name of the UI route they stand for, and `required: true`, which refuses a write without the header. `parseAction` and `parseMark` in `src/server/http.ts` take `strict`, which refuses a decision that does not say what the caller read (`missingExpected` in `src/core/sync/stale.ts`): an approval or a reopening without `expected`, and a file decision without `previous`.

## The stale refusal

A decision that is refused because what the user read has moved answers the failure code `stale`, status 409. Nothing is decided.

| Field | Holds |
| --- | --- |
| `reason` | What moved: `item_rewritten`, `code_changed`, `decided_elsewhere` or `check_needed`. |
| `revision` | The item's current revision, or null when the decision is not about one item. |
| `token` | What the caller would have to send now: for an item its decision token, for a file its fingerprint, for `part` and `approve_chain` the comparison. Null when it is not at hand. |
| `check` | What `confirmed` would have to be now, where the item has something to check. |
| `message` | One sentence for the user, which ends by saying that nothing was approved or changed. |

When more than one thing moved, the reason is the first in that order.

### Where it is answered

| Write | Reason |
| --- | --- |
| `approve` and `unapprove` whose `expected` is not the current token | The first part of the token that differs. |
| `approve` whose `confirmed` is not the current check token | `check_needed`. |
| `approve` when something moved while its evidence was read | `item_rewritten`, `code_changed` or `decided_elsewhere`, the first that the second look finds. |
| A file or block approval (`mark` of kind `file`) | `code_changed` when the file's fingerprint differs, the file left the comparison or the comparison moved. `decided_elsewhere` when the selection is not the one the user saw. |
| The actions `part` and `approve_chain` | `code_changed` when the comparison they name is not the current one. |
| The action `treatment` | `code_changed` when the comparison moved, `decided_elsewhere` when the decision is already made or already undone. |

An approval's refusal carries `check` whenever the item has something to check now, because an item whose code moved usually gains something. A reopening's carries none.

These stay `invalid_action`, because nothing moved or the host cannot tell what did: an approval or reopening with no `expected`, the refusals about open requests and unanswered questions, a file decision with no `previous`, a quick undo that is no longer there, and a `treatment` whose token differs with nothing else to go on.

### How the host tells what moved

An item's decision token is 64 hex characters in four parts of 16: the item's words, the three commits, the decisions on the item, and the requests and conversations there are to check on it (`itemToken` in `src/core/sync/stale.ts`). The host compares the token a client sent with the current one, part by part. A client treats the token as one opaque value.

A finished review saves a token that used to hash each item's decision token. It now hashes `decisionDigest` in `src/core/coverage.ts`, which is the one hash the token was before, so a review finished earlier still reads as finished.

### The desktop and the CLI

The window reads the review and the item again on any `stale` refusal, and shows its sentence as it shows any refusal. The CLI prints `error stale: <reason>: <message>` and exits as for any refusal.

## Verification

| Run | Covers |
| --- | --- |
| `npx vitest run test/operations.test.ts test/operationSchema.test.ts test/httpOperations.test.ts` | The runner and its states, a fresh database and an upgrade from before step 21, and replays over HTTP: the same ID twice, another body, two at once, the header, and the kinds of write that an in-process server can make succeed. |
| `npx vitest run test/hostOperations.test.ts` | Real host processes killed with a write in flight, and the same ID sent to the next host: an approval before its effect and between its effect and its answer, a file mark, a plain write before and after it wrote, and a part and a comment before and after their receipt. Skipped on Windows. |
| `npx vitest run test/operationWriters.test.ts` | A retried `converse`, `part` and `send_round` dispatch once: sent twice, sent while the first is held, sent across a restart, and refused with another body. |
| `npx vitest run test/staleRefusal.test.ts test/finishedToken.test.ts` | Each reason over HTTP, with nothing decided and the current revision and token in the answer, and the digest a finished review rests on. |
| `npx vitest run test/renderer/operationIds.test.ts` | The page's IDs. |

The crash test for an approval between its effect and its answer depends on how long the host keeps a reading of git (`LIVE_TTL_MS`, 1.5 seconds). It holds git for 1.8 seconds first, and fails with "git to be asked after the effect" if that time grows past it.

## Not done

- **A database that a build with the placeholder steps opened has no table.** The commit that reserved steps 20 to 22 set the version to 22 with empty steps. A home opened by a build from that commit, or by another team's branch, skips step 21 for good, and the host then fails at start with `no such table: client_operation`. Such a home has to be set back to version 20 or deleted.
- **Nothing was seen in the app.** The guide says a request under way when the host dies is sent again to the host that comes back. `test/hostOperations.test.ts` sends that identical request to the next host, which answers `unauthorized` because the token is the dead host's, and then the same request with the new token and the same ID. No run of the desktop app showed either. The ID does nothing about a request that reaches another program on the port.
- **A plain write that the user makes again after the host was killed under it now shows a refusal.** It is answered with the sentence that revdoc stopped while it was doing this, whether or not the first was made.
- **Some kills were not made on a real host.** Nothing is awaited between a mark's effect and its answer, so no kill lands there, and that state is set by hand in `test/httpOperations.test.ts`. A reopening and a `treatment` were not killed. A comment that is sent at once, a question to the reviewing agent and a batch start sessions, so they were sent again across a clean restart in process, not across a kill.
- **A question whose session never started.** `converse` answers from its receipt before the session of a question starts. After a kill between the two, a retry answers success, and the question is left to the delivery that runs at the next start. This was read in `src/core/review/feedback.ts` and not tried.
- **An ID can still answer for a later write in two cases.** A write that got no answer keeps its ID until another write goes to the same path. If the host had applied it and it was then undone through another path, by another window, by the CLI or by an agent, the same request made again carries the first one's ID and the host applies nothing. The same request made twice before the first is answered also carries one ID and is applied once.
- **A retry after another write to the same path is a new write.** It gets a new ID, so the host can apply it a second time when the first had been applied. The tokens `expected` and `previous` refuse most such repeats.
- **`code_changed` is also answered when git cannot be read on the second look.** `stillCurrent` is false then, and the refusal says the code changed, which is not known to be true.
- **A malformed file selection reads as `decided_elsewhere`.** `decide` in `src/core/coverage.ts` answers the same for a block out of range as for a real conflict.
- **Most kinds of write were classified by reading the code.** Only marks, approvals, reopenings, a rename, a settle, comments, parts and a batch were sent twice over HTTP. The table in `src/server/operations.ts` is untested for the others.
- **The page's fixture server was not checked.** It is kept out of git and was not in the worktree.
- **Nothing was run on Windows or in the app.**
