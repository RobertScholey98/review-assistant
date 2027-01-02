# Sync: what a second client needs

A phone will read and decide the same reviews as the desktop. This guide describes what the host gives any client for that: events it can resume, writes it can send twice, a refusal that says what moved, reading positions, pinned commits and a record of what was read. It is milestone 3 of the [mobile plan](mobile-v1-plan.md#milestones).

[devices.md](devices.md) describes how a phone is paired and the listener it calls. That listener uses everything here. No phone app calls it yet, so the only client in use is the desktop.

| Part | Code |
| --- | --- |
| Who is calling | `src/core/sync/client.ts` |
| The event log and the stream | `src/core/sync/events.ts`, `src/server/eventStream.ts`, `src/renderer/eventReader.ts` |
| Reading positions | `src/core/sync/positions.ts`, `src/core/sync/place.ts`, `src/renderer/workspace/readingPlace.ts` |
| Client operations | `src/core/sync/operations.ts`, `src/server/operations.ts`, `once` in `src/renderer/api.ts` |
| The stale refusal | `src/core/sync/stale.ts` |
| Commit pins | `src/core/review/pins.ts`, `src/core/storage/pinRows.ts` |
| What a decision records | `src/core/decisions/history.ts` |

## Clients

A `ClientId` names who is calling. The desktop app and the CLI on this machine are one client, `DESKTOP`. Each paired phone is one more, by its device ID. The host works the client out from how the caller proved itself, never from a field in the request.

An `Origin` is the client and the operation ID it gave a write, if it gave one. The listener builds it for every write and passes it to `act`, `mark`, `reassess`, `verify` and `converse`. It ends up in the decision's row, marks the operation applied, and says whose receipt a write keeps. A caller that passes no `Origin` is the desktop (`clientOf` in `src/core/sync/client.ts`): the agent's CLI and the service's own work are on this machine.

## The database

Four steps bring `review.db` from version 19 to 23, and a fifth adds what [devices.md](devices.md#storage) needs. Each lives beside the code that owns it, and `src/core/storage/migrate.ts` runs them in one transaction with the copy it saves first.

| Version | File | Adds |
| --- | --- | --- |
| 20 | `src/core/sync/eventSchema.ts` | `host_event`, `reading_position` |
| 21 | `src/core/sync/operationSchema.ts` | `client_operation` |
| 22 | `src/core/sync/recordSchema.ts` | The columns of `review_decision` that say what was read, `review_pin`, `review_pin_release` |
| 23 | `src/core/sync/clientSchema.ts` | `client` in `request_operation` and `accepted_send`, which are now keyed by review, client and ID. `client_order` in `reading_position`. `n`, a run's number among its command's runs, in `verification_run` |
| 24 | `src/core/devices/schema.ts` | `device`, `device_access` |

A build from before one of these steps refuses the database once that step has run. That includes an app from before the host, which gives up with "was written by a newer revdoc" and writes nothing.

Step 23 cannot change a table's key in place, so it makes `request_operation` and `accepted_send` again and copies their rows. Every row that was there becomes the desktop's, and a send keeps its number, so the entries chosen for it still name it. The test runs that are kept are numbered from 1, in order. Running the step again changes nothing.

## Events

### The rule

An event says that something changed and never what it changed to. A client reads the changed thing again through the ordinary routes. A client that was away is either sent every event it missed, or told `reset`, which means: read everything again. It is never left to believe that it is up to date when it may not be.

### The event stream

`GET /v1/ui/events` is a server-sent event stream. Each event that is recorded has an ID, `<epoch>.<seq>`.

| Event | Data | ID | What to read again |
| --- | --- | --- | --- |
| `review` | `{"review": id}` | Yes | The review, its open items, its marks |
| `review` | `{"review": id, "only": "marks"}` | Yes | Its read marks and notes. A client that does not know the `only` it gets reads the whole review |
| `reviews` | `{}` | Yes | The list |
| `position` | `{"review": id}` | Yes | Its reading positions |
| `reset` | `{}` | Yes | Everything |
| `worktree`, `settings`, `update` | As before | No | Nothing. The data is the news |

A client keeps the ID of the last whole frame it has handled, and sends it as `Last-Event-ID` when it connects again.

| The request | The answer |
| --- | --- |
| No `Last-Event-ID` | A greeting that carries the current ID and no event, then live events. The client has read nothing yet, so it reads everything |
| An ID the host can account for | A greeting with no ID, the events after that ID in order, then live events |
| Any other ID | A greeting with no ID, `reset` with the current ID, then live events |

The greeting carries an ID only when none was offered. If it carried one before a `reset`, a connection that dropped between the two would leave the client with a current ID and old data.

#### Epochs

An epoch is one run of the event log. It is a random string, made when the store opens and never written down. So every restart of the host is a new epoch, and a client that comes back across one gets `reset`. This is what makes the rule hold in the cases where the record cannot be trusted:

- **The host was killed between saving a change and recording its event.** Events are recorded after the change is saved, from more than a hundred places, so nothing can prove that every saved change was announced. The new run does not try.
- **The database was replaced by an older copy.** A stored epoch would come back with the copy and look right.
- **Opening the service changed rows.** It repairs interrupted work before anyone listens.

The cost is one full read per client per host restart.

The epoch also changes while the host runs, and every open stream is sent `reset`, when an event could not be recorded (a full or busy disk), or when another connection has written to the database. `PRAGMA data_version` shows the second, which happens when the assessment lab opens a case that a host is serving. It is looked at when an event is recorded and when a client connects. There is no timer for it.

Replace the database file only while the host is stopped. A running host goes on serving the file it opened.

#### The record

`EventLog` in `src/core/sync/events.ts` owns the table `host_event`. `ReviewContext.emit` gathers the events of one microtask, records them in one transaction, and then tells the listeners. The newest 1000 rows are kept, and old ones are deleted once in every 100. A client that is further behind gets `reset`.

A publish of 12 items took a median of 76 ms with recording and 76 ms without it (177 of each, taken in turn on a busy Mac). Recording itself took 0.11 ms at the median and 0.43 ms at the 99th percentile.

#### What no event announces

- **Git.** The host watches git only for reviews that someone is reading. A client reads the list again at each connection, resumed or not, and a phone should also do so when it comes to the foreground.
- **Layout, drafts and settings of the desktop.** Only the desktop writes them, so it does not read them again after a `reset`.

#### A second listener

`eventStreams` in `src/server/eventStream.ts` holds everything above and no authentication. A listener for paired devices makes its own instance. It authenticates the request, then calls `open(req, res, hears)`, where `hears` says which kinds of event this caller may have. `reset` always goes out. `open` answers with a function that ends that one stream at once, for a device that was revoked. A stream whose reader has stopped reading is cut when more than 1 MB waits for it, and its client resumes. A stream whose filter throws is cut too. It does not go on with a gap, and the other streams hear the event.

A filtered client's ID falls behind while only hidden events pass. It gets `reset` once it is more than about 1000 events behind, which costs a read and hides nothing.

### The desktop as a client

`src/renderer/eventReader.ts` reads the stream. The ID moves on only after the event has been handed to the page.

An ID proves nothing if the read that the event asked for failed. So the reads that events ask for (the list, a review, an item, its marks, its positions and what the page keeps of it) are watched. When one fails with `unavailable` or `internal`, or gets no answer, the page reads everything again after 2 seconds, then 4, and so on up to once a minute while such reads go on failing. A read that has no answer after two minutes counts as failed. The next read of the same route then gets twice as long, up to an hour, so an answer that is only slow comes in the end. If the stream is closed at that moment, the next connection reads everything. Any other client needs the same rule.

`src/renderer/workspace/marks.ts` holds the marks of the open review. One read of them runs at a time and at most one more waits. A mark that is being written keeps its local value, and the marks are read again once that write is over. A write can be long without an answer, so until then the other marks are still read and shown. It counts as unanswered after two minutes. The open item is marked read once for each time it is opened, so an item that another client marks unread stays unread.

A decision about a file comes from two places: the answer to the desktop's own write, and the review as it is read. If the review was read while the write had no answer yet, either can be the newer one, so the review is read once more.

A form that is open while its subject changes elsewhere keeps its words. A save of a note or a reminder names what the user saw (`previous`, and `previousNotes` for a note), and so does a click on Park or Unpark. The host compares that with what is stored, in the same transaction as the write, and refuses the save if they differ. So a change that the page has not read yet is not written over either. A client that leaves `previous` out is not checked.

A save can be stored although its answer is lost. When what is stored is already what the save asks for, the host answers that it is saved, changes nothing and tells nobody. So any of these saves can be sent again.

A save with other words can follow one whose answer was lost. Its form still names what it opened with, and the first save has replaced that, so the host refuses the second. Nobody else changed anything. The page therefore keeps what it asked to have stored in each save of a note or a park that had no answer (`unanswered` in `src/renderer/workspace/marks.ts`), until a save of that mark is answered as made. When the host refuses a later save, the page sends it again and names its own earlier save as `previous`: the newest first, and no more than four. The host takes it only when that is what is stored, so a change from another window is still refused, and only then is the user told of one. The refused save wrote nothing, so no write is made twice. A form that is open while the marks are read again finds its own words stored. It names them as what was read, and does not say that they changed elsewhere.

The host's refusal does not say what is stored, and its code, `invalid_action`, is also the one for a note it cannot take as written. The page does not need either: naming its own save is the test. A save refused for another reason is sent again as well, and refused the same.

A removal of a reminder that had no answer is offered again until a park or a reminder of that item is saved, also after the user has left the item or the review, since a close asks about it until then.

`src/renderer/navigation/backgroundReads.ts` reads the reviews that are not open, for the notifications. A review that is open is read by its own page, but the user can leave before that read is made or answered. So a change to it is remembered while it is open, and read once it has been left.

## Reading positions

`reading_position` holds one row for each client in each review: `review_id`, `client`, `place_json`, `at` and `client_order`. A client writes only its own row and reads all of them.

- `GET /v1/ui/reviews/:review/positions` answers all positions.
- `POST` to the same path takes a place and the number of the move, `order`, beside the place's own fields. It writes the place as the caller's own and answers all positions.

The client is worked out from how the caller authenticated. On this listener it is always `DESKTOP`. A body with a `client` field is refused.

A place (`src/core/sync/place.ts`) is an item, or a file with a line and the item it was opened from. It holds no scroll offset, since screens wrap differently. The line is one of the file at the tip. It can be off if the branch has moved since.

The host stamps `at`. No two positions in a review share a time, and a later write is always the newer one, even after the clock went back. Writing the same place again while it is the newest changes nothing. So `at` says when the place last changed, not when the client was last there: it is no sign that someone is still reading. Neither is the number of a move, below, which a client raises only when it moves.

A position whose item has gone is answered with `place: null` and keeps its time. If it were left out, an older position would look like the newest.

### The order of a client's moves

A position write can arrive late, after a newer one from the same client, or twice. The host cannot tell that from its own clock, so the client says it: each write carries `order`, a whole number from 1 to 9007199254740991 that the client raises with every move it makes in the review.

- **What the host keeps.** `client_order` is the highest number it has taken from that client in that review. It is stored, so it outlasts a restart of the host.
- **A number that is higher.** The write is taken, as above.
- **A number that is not higher.** The write was made before one the host already has, or it is that one again. Nothing changes, nobody is told, and the answer is the positions as they stand.
- **The same place again.** When the client is already the newest at that place, nothing is written and nobody is told, and the higher number is still kept.
- **No number.** The write is taken as the client's newest, as every write was before there were numbers, and the number the host holds stays. `parseMove` in `src/core/sync/place.ts` reads the body. The window's listener calls it as it is. A listener that passes `ordered` refuses a write with no number, with `usage`.

The number orders one client's moves in one review and nothing else. Two clients' numbers are never compared: which position is the newest is still said by `at`, which the host stamps. The number need not be a time.

The answer tells a client the number the host holds for it: its own position, the one with `mine`, carries `order`. No other position does. A client needs this because it can lose count:

| What happened | What the client does |
| --- | --- |
| The page was loaded again, or the app was restarted | It reads the positions when it opens the review, and numbers its next move above its own `order`. |
| The app was installed again and is the same client | The same. It kept nothing, and the host kept the number. |
| The clock went back, for a client that numbers by its clock | The same. The number it reads is higher than its clock, and it goes on from the number. |
| It wrote before it had read | Its write is passed over if the number was too low. The answer carries the host's number, and it writes its place again with a higher one. |
| The host's database was replaced by an older copy | The host's number went back, so the client's numbers are higher and are taken. |

A client that was paired again as a new client has a new row and starts anywhere.

A position sent with an operation ID is treated no differently. The number already makes a write that is sent again change nothing, and it also holds a write that arrives late, which an ID does not.

`clientName` in `src/core/sync/clientName.ts` names a client for a sentence such as "Continue from Mac". A phone has the name it gave itself when it was paired. A client that no phone's row names is "another device".

### On the desktop

The desktop numbers its writes with `MoveOrder` in `src/renderer/workspace/readingPlace.ts`: the clock in milliseconds, raised above every number the page has sent and above the `order` of its own position in any answer. The clock lets a page that was loaded again go on above the page before it, and puts the writes of two windows in the order they were made. It is not relied on. When it has gone back, the first answer that lists the positions gives the higher number. A move written before that answer is passed over, and the page does not write it again: the next move is written.

The desktop writes its place when the user opens an item or a file, or scrolls in a file. What the page does by itself, such as restoring a review or following an item with its tabs, is not a move. A file is the place only once the panel shows it, so one that is slow to load is written when it has loaded, and one that fails is never written. The editor of a file takes the place of its lines, so opening it, typing in it and closing it are no moves, and neither are the lines that come back when it closes. The first move is written at once. Later ones are written a second after the last of them, and every five seconds while they go on. A failed write is dropped. A position is not the user's words, so the app never asks about it before closing.

When the newest position of another client is newer than the desktop's own, a strip at the foot of the review offers "Continue from" that client. Nothing moves until the user takes it, and Back returns to where they were. The Back stop keeps whether they were in a file and where that file stood, so this also holds after the review was closed and opened again. A layout of more than 2,000,000 bytes is not saved at all. So the oldest stops forget where the file stood once these places take more than 200,000 bytes, or the stops with them more than 1,500,000. Back redraws the file, but a decision being written about a gap in it is kept (`src/renderer/inspection/gapDrafts.ts`). The strip is not shown for a place the page already shows (its item, or the line its file stands at; inside a long deletion that is no line), for one whose item has gone, or for one the user has dismissed. It is shown for a file that no longer exists, since only opening it tells. Taking that one shows that the file can't be read. A dismissal is kept with the review. In a settled review a file place is not offered, since a settled review shows no files.

A position is an offer and not a decision. If two clients write within the same second, the later write to arrive counts as the newer one.

## Client operations

A client can give a write an operation ID. The host applies a write with an ID once, and answers every later request with the same ID from its record.

### What a client sends

- **Header.** The ID travels in the request header `x-review-operation`. It is 8 to 128 characters of letters, digits, `.`, `_`, `:` and `-`. A UUID fits. A header of another form is a `usage` failure on any `POST` or `DELETE` of the UI listener, and nothing runs.
- **Client.** The host works out the client from how the caller proved itself, never from the request. A caller with the UI token is `DESKTOP` (`src/core/sync/client.ts`). On the UI listener the ID is optional. A request without one runs as it did before, and no row is written.
- **Same request.** Two requests are the same when their method, path and JSON body are the same. The host digests the body with its object keys sorted, so the order of keys does not matter.

### What the host answers

| The host has | It answers |
| --- | --- |
| No row for this client and ID | It runs the write and records what the write did. |
| A row with the same request, refused | The same refusal again. Nothing runs. |
| A row with the same request, made | The answer again, built from the current state and from what the row kept. Nothing runs. See [What a replay answers](#what-a-replay-answers). |
| A row with another request | `invalid_action`, status 409, at once. Nothing runs. |
| A row with the same request, still running in this process | It waits for the first and gives the same answer. |
| A row that a host left unfinished when it died | By the kind of write, below. |

One ID gets one outcome. A client that wants to try again after a refusal makes a new ID. A handler that throws is recorded as the `internal` failure the listener answers.

Two cases leave a row unfinished on purpose.

- **Closing.** A request that the host turns away because it is closing leaves no row, so the same ID can be sent to the next host. A handler that a stop cut off cannot be believed, so an answer that comes once the service is closing is not recorded. Its row stays `running`, and the next host treats it as one a dead host left.
- **A `converse` without an answer.** A `converse` can fail after its receipt is committed. Its row stays `running`, so a retry runs the handler and the receipt answers.

### A write that was made and cannot be answered

A write and its answer are two things. An action on a review (`act`) and a verification action (`verify`, such as running the tests) write first and then read the review to answer with it, and the read can fail when the write did not. What the row records is what the write did.

- **The answer.** The failure code `applied`, status 503: the write was made, and what would show it could not be given. Nothing is wrong with the write. The client reads the current state. A request without an ID is answered the same way.
- **The row.** `ReviewActions.act` marks the row `applied` as soon as the action was made, and `ReviewCompletion.verify` as soon as the command was accepted, before anything is read. A read that fails after that is recorded as a success. A command that is refused before it is accepted is a refusal, recorded as one. Accepted is not the same as started: the worker's process is launched after the command is accepted, so a launch that fails is still recorded as a success and answered `applied`. The run itself is stored as failed, with no exit code, and that is what the next read shows.
- **The same ID again.** The host builds the answer again and writes nothing. While the review still cannot be read it answers `applied` again.
- **Writes outside the two.** A Learn action and the stop of an advisory answer `applied` in the same way when what they changed cannot be read afterwards (`ReviewFeedback.learn`, `Advisory.handle`). They have no mark to put on the row, so the runner takes the answer `applied` itself as the record that the write was made, and keeps a success.
- **The commit a new request was written against** is noted after the request is stored. When that fails, the request still stands and is answered as made: a conversation, a `request_chain`, a follow-up or a `converse`. The failure goes to `server.log`, and the commit is noted with the next request or found when the batch is sent.
- **Other cases of `applied`.** A replay whose answer cannot be read from current state now, and a success whose first answer was too large to keep or was not kept.

Why the read failed goes to `server.log`, not to the client.

### Kinds of write

`src/server/operations.ts` names the kind of every `POST` and `DELETE` route of the UI listener, sometimes by what the body names. A route that is in neither that table nor its list of `GET` routes does not compile, and `test/httpOperations.test.ts` checks that the two lists split the routes by method.

| Kind | Which | After a host dies in the middle |
| --- | --- | --- |
| `atomic` | `approve`, `unapprove` without quick undo, `approve_chain` with a `fix`, `reassess`, `mark` | The service marks the row `applied` in the same transaction as the decision (`Store.effect`). A row marked `applied` is answered from the current state and nothing runs. A row still `running` never took effect, so the write runs. Either way it is applied once. |
| `receipt` | `converse`, and the actions `send_round`, `part` and `treatment` | The service already keeps a receipt in `request_operation` for the client, committed with the write. The host passes the ID on to it and runs the handler again, and the receipt answers when the write had been made. |
| `plain` | Every other write | Nothing is recorded until the write has been made, so nobody can say whether a row left `running` was applied. The row becomes `interrupted` and answers `invalid_action` for good: revdoc stopped while it was doing this, and the user should look at the review before asking again. The write never runs a second time, so a retry cannot dispatch a writer twice. |
| Not an operation | See below | It runs every time and no row is written, with or without an ID. |

`test/httpWriteKinds.test.ts` holds this table. Its ledgers name every route and every kind of action a body can carry, and a new kind does not compile until it is in one. Each operation is sent twice with one ID there, or in the test the ledger names.

A question is answered from its receipt before its session starts. When the host dies between the two, the next host starts no session for it. It cannot tell a start that was never asked for from one it never heard back from, and the app sends nothing twice by itself. The question reads as not sent, with a note that says to look in Work first, and the user's Retry sends it once. The same ID sent again is answered as the first was.

Accepting a fix stores its decisions, the mark on the row and what it answers (`fixAccepted`) in one transaction, so the host that comes after a kill still has the answer. `approve_chain` without a `fix` only resolves, and is `plain`. The wait for the commit pins comes after the transaction in an approval, a reopening, a fix and a reassessment, so a kill there finds the row `applied`.

The quick undo of an approval is `plain`, because the next host does not remember what to put back. Its transaction still marks the row `applied`, so one that was made before the host died is answered from the current state.

These are not operations:

- **Reads and polling.** `inspectPlan`, `fixPreview`, `history`, `imports`, `source`, `startModels`, the action `check`, `verify` with `check`, `coordinate` with `check`, `advisory` with `status` or `preview`, `advice` by key, and `topics` other than a rename.
- **Writes the service already applies once.** `settleV1`, `dismissAdaptation`, `cancelSetup`, and `chat` with `attach`, `detach`, `send` or `comment`. See [Chat writes](#chat-writes). An attachment is up to 32 MB and is never digested.
- **`saveNavigation`.** A patch of up to 24 MB that the page stamps, as `_writtenAt`. The store takes a field only from a stamp above the one it holds, so a patch that is sent again, or that arrives after a later one, changes nothing. See [The saved layout](#the-saved-layout).
- **`savePosition`.** Where a client is reading. The client numbers its moves and the host takes none whose number is not higher than the last, so a write that is sent again or arrives late changes nothing. See [The order of a client's moves](#the-order-of-a-clients-moves). An ID on it is ignored, since it would stop only the second copy of one request. A write with no number is still taken every time.
- **Phone access.** The commands of the Phones page (`deviceCommand`). A second pairing replaces the first, an answer names the code it is for, and turning it on or off and revoking find nothing to do the second time. See [devices.md](devices.md).
- **Nothing in the database.** `openEditor`, `pickFolder` and the three update routes.

### Chat writes

A chat write names what makes it one write, in its body. The service applies it once by that name, and no row is written for it in `client_operation`, with or without an ID in the header. The name is looked for first: a write that was made is answered as made before anything that can have changed since is checked.

| Write | Its name | The same again | Other content under the name |
| --- | --- | --- | --- |
| `send` | The message's `key`, in the review | Answered as sent. It is one turn and one session. | Refused with `invalid_action`, and nothing is sent. Other content is other parts, files or model, or another chat of the review. Parts are compared in their order, and the order of an object's fields does not matter. |
| `attach` | The file's `id`, in the review | Answered as attached, also when the review was settled since. Nothing is written. | Refused with `invalid_action`, and the first file stays. Other content is other bytes, another name, type or size, or another chat. |
| `detach` | The file's `id` | Answered as removed, also when the review was settled since. | |
| `comment` | The answer it is made from: the chat and its `turn` | Answered as made, also when the chat has gone on or the review was settled since. It is one request. | Refused with `invalid_action`: the answer already has a comment. |

A removal is final for the file's ID. The ID is marked removed (`chat-removed` in the review's private records), also when it held no file yet, so an attach that arrives after its removal stores nothing and is refused. The page makes a new ID each time a file is chosen. A file that a message carries is not removed, and neither is one of another chat.

A `send` or an `attach` that was refused took nothing, so its key or ID is still free, as with a receipt. A key is the review's, not one client's: two clients that use the same key for different messages get one message and one refusal, and the refused client makes a new key.

### The saved layout

`review_navigation` holds the layout and the drafts of a review field by field, each with the stamp of the save that set it. Only the window writes it. No device route reads or writes it, since it holds desktop drafts.

- **The host takes a field only from a higher stamp.** A save with the stamp that is held changes nothing, whatever it carries. It is the same save again, or one of two that were given one stamp. So any save sent again changes nothing, and no order of arrival puts an older value over a newer one.
- **One page never gives two different saves the same stamp.** Each edit is stamped above the last, by at least a thousandth of a millisecond, and a save carries the stamp of its newest edit (`ReviewMemory` in `src/renderer/navigation/storage.ts`). A save that failed is sent again with its own stamp and only the fields that were not edited since.
- **A page starts above what the host holds.** The read of the layout answers `_writtenAt` beside the fields: the highest stamp of any of them. The page stamps every edit above it. The stamp is the page's clock where that is higher, so two windows order their saves by when they were made. Where the clock has gone back since the page before saved, the stamps go on from the host's, and the new page's text is still the newer value.
- **A stamp far ahead is refused.** A save stamped more than a minute ahead of both the host's clock and the highest stamp it holds is a `usage` failure, since it would hold its fields against every later save.

Two windows on one review can give two saves of one field the same stamp, to the thousandth of a millisecond. The save that arrives first then stays, in both orders of arrival, and the other window is not told.

### Passing the ID on to a receipt

`converse`, `send_round`, `part` and `treatment` carried an ID in their body before, as `operation`, and still do. When the header carries an ID and the body has none, the host puts the header's ID into the body before the handler reads it, so the receipt is kept under that ID. When both are present they must be equal, or the request is a `usage` failure. The digest is taken of the body with the ID in it. With no header, the body's ID works as before and no row is written.

The receipt is looked for first. For `send_round`, `part` and `treatment`, `ReviewActions` looks once the review is found, and before anything that can have changed since the write was made: whether the review is settled, whose it is, and where git stands. An exact receipt is answered as made. The same ID with another payload is refused. Only a request with no receipt is held to how the review stands now. This is so for an ID in the header and for one in the body alone. `converse` looks as early.

A receipt remembers only a write that was accepted. A request with an ID in its body and no header can therefore be sent again with a changed body after a refusal, and the desktop does this when a batch changes under a send. A request with the header follows the stricter rule above.

A receipt belongs to the client that sent the write. `request_operation` is keyed by review, client and ID, and so is `accepted_send`, which holds a send that waits for its plan. The client is the one in the `Origin`, never a field of the body. So two clients that give different writes the same ID each have their write made once, and each is answered from its own receipt when it sends again. One client that gives another payload the ID it used before is refused, as it was. The receipts from before step 23 are the desktop's and answer the same IDs. A writer's report is kept there too, under `report/<assignment>/<attempt>`, as the desktop's.

### What a replay answers

A refusal is kept and answered as it was. A success is built again, and the host never stores a `ReviewView`.

- **An action.** The review as it is now, read again by the function that built the first answer (`ReviewActions.shown`). A `send_round` carries its `receipt`, read from the review's own receipts. An accepted fix carries `fixAccepted`, which is the one thing an action's row keeps. Its `restored` is true only while the approval that stands is the one the fix put back. The fix's decision holds the fix token, and a token names one acceptance, so the newest decision on the item says whose the approval is. Once the approval was taken back, no longer covers the item, or was replaced by one the user gave since, `restored` is false with a reason that says which. An undo that puts the fix's own decision back leaves it true.
- **No quick undo.** `justApproved` is in the first answer of an approval only, and only while its undo is the live one (`ReviewApprovals.holdsUndo`). The host keeps one undo for a review, in the memory of the process that made the approval, and the next approval of the review takes it. So a replay never offers it, and neither does a first answer that another window's approval overtook. An approval clicked again has a new ID and is no replay. When it is [answered as made](#a-decision-that-was-already-made), its answer offers the undo by the same rule. An undo also puts back the file selections, the answered questions and the threads that the approval changed. Once one of those was decided again, the host refuses the undo, and `holdsUndo` asks the undo itself whether it could still be done (`holds` in `src/core/decisions/undo.ts`), so the answer offers none then either. A row that an earlier build wrote with `justApproved` in it is answered without it.
- **A mark.** The mark as the workspace holds it now, answered as saved. That can be another client's value. When a note or a reminder was saved, its answer was lost, and another client then replaced it, the retry is answered as a success with the other client's words. Nothing is lost by this. The first save was stored, and the write that replaced it named those words as `previous`, so the other client's user had seen them. Without the lost answer the user would have seen the same two states in the other order. A client shows what the answer holds, not what it sent. A client whose user typed more before the retry sends another body, so it uses another ID, and the host refuses it as a conflict and writes nothing. `test/markReplay.test.ts` holds each of these cases.
- **Read again from current state.** `learnAction`, `verify`, `finish`, `suggestDraft`, `setPrefs` and `advisory`.
- **A small answer.** Stored whole and given again as it was.

An outcome over 256 KiB is recorded without what it said. A replay of such a success answers `applied`, and of such a refusal a refusal that says to read the current state. Every route with an answer that large is rebuilt from current state, so this should not happen.

### The table

`client_operation`, made by step 21 in `src/core/sync/operationSchema.ts`, has one row for each client and ID. `src/core/sync/operations.ts` holds its SQL (`OperationBook`, on the store as `store.operations`) and the runner (`Operations`, on the service as `service.operations`).

| Column | Holds |
| --- | --- |
| `client`, `operation` | Who sent the write and the ID they gave it. Together they are the key. |
| `digest` | The digest of the method, path and body. |
| `method`, `path`, `kind` | What was asked. `kind` is what the body named, such as an action's or a mark's kind. The body is never stored. |
| `state` | `running`, `applied`, `done` or `interrupted`. |
| `outcome_json` | What is kept of the answer, or the refusal. A row that is `applied` holds what the write's own transaction kept, if it kept anything. |
| `started_at`, `ended_at` | When the host took the write and when it answered. |

The rows are also the record of who wrote what, which the plan's security section asks for: each write with an ID is recorded with its client, the operation and the outcome. A row that is `running` and old belongs to a write that was cut off and never asked for again.

A row is kept for 30 days from when it started and is then deleted. Old rows go when the service starts, and then at most once a day as a write begins, so a row can last a day longer. A client must not send an ID again after 30 days, because the host would apply it as a new write.

### The desktop

The page gives every write the user makes a new operation ID, in the header (`once` in `src/renderer/api.ts`). It never uses an ID a second time. A click made again is a new write with a new ID, whatever became of the first.

The page used to decide by itself whether a click was a retry of an earlier request or a new one. It first kept a request's ID until an answer came, and then gave it up once the review had been read again. Each rule was wrong somewhere. Under the first a new Sync was answered with the old round and started nothing. Under the second a Rerun still was, and a read made in the background let a real retry run twice. The page cannot know what the user has seen, so it no longer guesses.

What the ID still does on the desktop:

- **It names the write** in `client_operation` and in the decision's row.
- **It makes one request apply once.** A request under way when the host dies is believed to be sent again by Chromium, with the same headers.
- **It lets `applied` stand for one request.**

What holds a click made again is what its body says the user read, as it was before there were IDs. `test/repeatedClick.test.ts` loses the answer to each of these after the host made the write, clicks again, and holds the outcome, with a new ID in the header for each click and with no header at all. The two end the same. Both run on today's host, so the test does not show what the desktop did before there were IDs. It has no case for a reminder, a park or a part. `test/ownSave.test.ts` holds a note, a reminder and a park saved again with other words. An independent comparison with the build before this work found the same outcomes in every row but one: a note saved again was refused then and is answered as saved now. One note is stored either way. An approval, a reopening and a file mark clicked again were refused by that build and by this work at first, and are answered as made since. One decision is stored either way.

| The click made again | What the host does |
| --- | --- |
| An approval | Answers it as made. Its `expected` is from before the first click's approval, and that approval is the newest decision on the item, made by this client with this token. One approval is stored. See [A decision that was already made](#a-decision-that-was-already-made). |
| A reopening | Answers it as made, by the same rule. One reopening is stored. |
| A file mark | Answers it as made, by the same rule. The one decision stands. |
| A note, a reminder, a park | Answers it as saved, since it already stands as asked. With other words it is refused as the form sent it, and taken once the page names its own first save as what was read. |
| A comment, a part | Answers from the receipt, by the `operation` in the body, which the page keeps with the draft. Every box that sends a comment does: the standard comment box, the preview of a note (`feedback/Promotion.tsx`), a suggestion in an item's story (`document/Story.tsx`) and a question about a reply (`document/ReplyQuestion.tsx`). The ID stands for the words and for how they are sent. Other words, or the same words sent as a question where they were a request, get a new one, and so does a send after a refusal of the words as they stand. |
| A batch | Refuses it: its requests are no longer pending. The Pending panel makes the body's `operation` anew for each click, as the direct-review box does for a `treatment`. |
| Sync, Tighten | Answers it as made while exactly one round of that kind was sent after the last one the user saw. One round is sent, whether it is at work or over when the click comes. Once the page has shown that round, a click is a new one. See [A round or a test run that was already started](#a-round-or-a-test-run-that-was-already-started). |
| Rerun tests | Answers it as made by the same rule, against the last run of that command the user saw. The command runs once. Once the page has shown that run, a click is a new one. |
| A review's rename | Sets the same title again. |
| Settle | Answers it as done. The review keeps its first settled time. |

A review's rename is the one of these whose body says nothing of what the user read. It runs again, and sets the title it set before. The page learns what became of a write whose answer was lost from the event stream, which has it read the review again.

A request whose body already names an `operation` gets no header. Reads, and what the app sends by itself, get none. The page still never sends a write again by itself when it may have been made. The one request it repeats is a note or a park that the host refused, which wrote nothing, with its own unanswered save named as what was read.

The checks before a close (`src/renderer/closing.ts`) do not look at IDs. A write that was never answered goes on counting until the same request succeeds. An `applied` answer counts as the write made. An approval, a reopening or a file mark clicked again is answered as made when the first click made it, so that click ends the asking. The button of a Sync, a Tighten or a test run is off while the work it started goes on, so the page also stops asking about one of these once a review or the checks it reads show a round or a run after the one the click named. Only what the page asked for after the click can show that. An answer that was on its way when the click was made shows the review from before it, and settles nothing. Two clicks that asked for the same and were never answered are settled one by one. `previous` is left out of what tells one write from another here, so the click made again after a read is the same write.

An `applied` answer is shown as what it is, by every caller of a write. The caller clears up as after a success, says "Done, but the review couldn't be read again" without a failure's heading or tone, and reads again what the answer would have brought. Where the success needs something only the answer carries, such as a new conversation's number, the caller does the rest and reads again. An opinion asked about a reply has nothing to read again, since the answer would have brought the key the opinion is read by. The page says it was asked, shows no failure, and does not ask a second time. A setting is held as the user chose it, so its save only counts as made, and what the host merges (what is remembered) is read again.

A host that starts again has a new UI token. A request that was under way when the old host died, and that reaches the new one with the old token, is answered `unauthorized` and runs nothing, with or without an ID. The same click made after that is a new write.

These user writes go out with no ID: a chat attachment and its removal, `suggestSetup`, `cancelSetup`, the update routes, `openEditor`, the `pickFolder` route, an advisory preview and a route check.

### What a device has to send

The device routes call `runWrite` in `src/server/operations.ts`, as the UI listener does. They pass the device's `ClientId`, the name of the UI route they stand for, and `required: true`, which refuses a write without the header. `parseAction` and `parseMark` in `src/server/http.ts` take `strict`, which refuses a write that does not say what the caller read (`missingExpected` in `src/core/sync/stale.ts`): an approval or a reopening without `expected`, and a file decision, a note, a reminder, a Sync, a Tighten or a test run without `previous`, where null says that there was none. A note is sent with `previousNotes` too, the notes as they were read. Each names the version of the code it is about, and two can have the same words. `parseVerification` takes `strict` for the last of these. The window's listener asks for `previous` on none of them but the file decision, and the window always sends both. A caller that left it out there would write over words its user never saw, or start work that was already done.

A device's position route calls `parseMove` with `ordered`, so a device always numbers its moves. It reads the positions of a review before it writes one there, and sends a number above its own `order`. When an answer shows its own position with a higher `order` than it last sent and another place, its write was passed over, and it writes its place again.

A retry that carries the same ID is for a client that keeps the operation as an object and offers Retry on it, which is how the phone app will work. Such a client knows that a Retry is the first write again and that a new tap is a new one, so it has nothing to guess. Everything this section says of the host is for it: one ID, one outcome, the first answer again, and the kinds of write after a host dies. The desktop keeps no such object and never sends an ID twice. A device shows what a replayed mark holds, and reads the review again on `applied`.

## The stale refusal

A decision that is refused because what the user read has moved answers the failure code `stale`, status 409. Nothing is decided.

| Field | Holds |
| --- | --- |
| `reason` | What moved: `item_rewritten`, `code_changed`, `decided_elsewhere`, `check_needed`, `round_sent` or `tests_run`. Or `read_again`, when nothing moved and the token is from before revdoc was updated. |
| `revision` | The item's current revision, or null when the decision is not about one item. |
| `token` | What the caller would have to send now: for an item its decision token, for a file its fingerprint, for `part` and `approve_chain` the comparison. Null when it is not at hand. |
| `check` | What `confirmed` would have to be now, where the item has something to check. |
| `round` | With `round_sent`, the number of the review's last round of that kind, which is what `previous` would have to be now. |
| `run` | With `tests_run`, the ID of the command's last run, for the same use. |
| `message` | One sentence for the user, which ends by saying that nothing was approved, changed, sent or run. |

When more than one thing moved, the reason is the first in that order. `read_again` stands outside the order, because it says that nothing moved. `round_sent` and `tests_run` are each the only reason of their write.

A refusal says where things stood at one reading of git. A commit that lands after that reading is not in its `token`, `check` or `reason`, and reading git once more would only move that gap, since the answer is old as soon as it is sent. So the host never believes a token because it gave it. The next try is compared with git again, and is refused again when the refusal was behind.

### Where it is answered

| Write | Reason |
| --- | --- |
| `approve` and `unapprove` whose `expected` is the old single hash of the item as it stands | `read_again`. |
| `approve` and `unapprove` whose `expected` is any other token that is not the current one | The first part of the token that differs. |
| `approve` whose `confirmed` is not the current check token | `check_needed`. |
| `approve` when something moved while its evidence was read, and `unapprove` when something moved while the comparison was | The first of `item_rewritten`, `code_changed`, `decided_elsewhere` and `check_needed` that the second look finds. A quick undo is an `unapprove`. |
| A file or block approval (`mark` of kind `file`) | `code_changed` when the file's fingerprint differs, the file left the comparison or the comparison moved. `decided_elsewhere` when the selection is one the file can have and is not the one that stands. |
| The actions `part` and `approve_chain` | `code_changed` when the comparison they name is not the current one. `approve_chain` is held to it for a question as for a request, on an item or on the whole review. One that accepts a fix is held to the fix token instead. |
| The action `treatment` | `code_changed` when the comparison moved, `decided_elsewhere` when the decision is already made or already undone. |
| The actions `send_sync` and `send_tighten` | `round_sent` when more than one round of that kind came after `previous`. |
| `verify` with `run_tests` | `tests_run` when the command ran more than once after `previous`. |

A writer's publication or removal is held to its basis, which names the comparison, the checkout and the commit of each branch that carries work on the review. T3 is asked about the writer's session after the first look at them, and that takes time, so all of them are read once more after T3's last answer (`#refsAfterSession` in `src/core/review/publication.ts`). When one has moved, nothing is stored and the writer is told to pull again.

`withdraw_chain` is not held to the comparison. It takes back words that were never sent, which says nothing about the code.

Each of these writes looks at the refs a second time just before it stores anything (`ReviewReadings.lookAgain`). When git names other commits at that look, the refusal is `code_changed`. When git can't be read at that look, nothing is known to have moved, so the write is not refused as `stale`. It answers `git_unavailable`, status 409, with the sentence "Git couldn't be read just now, so it isn't known whether the code changed. Refresh the comparison and try again." and what was not done. Nothing is decided, and the same request can be sent again with what the user read, once git answers. An item that was rewritten between the two looks is still refused as `item_rewritten`, because that is known whatever became of the code.

When git can't be read at first, `approve_chain` answers `git_unavailable`. A conversation with no open request is still resolved when it was read in that same state, so a question can be closed after its repository is gone. The host reads git twice before it closes one, and refuses as `code_changed` when the code is back at the second reading. The second reading is the last thing done before the question is closed. Code that comes back inside it, after git has been asked, is not seen, as a commit that lands inside the last look at a readable repository is not. Closing a question stores no decision about code, and an approval of its item still needs the token of the code as it is then.

An approval's refusal carries `check` whenever the item has something to check now, because an item whose code moved usually gains something. A reopening's carries none.

A `part`, a `treatment` or a `send_round` that was already made is not refused as stale when it is sent again. Its receipt answers it before git is looked at. See [Passing the ID on to a receipt](#passing-the-id-on-to-a-receipt).

A file decision whose selection can't be one of the file's is the caller's mistake, and is refused as `usage`, status 400, whatever stands: a change the file doesn't have, changes out of order or named twice, a `block` the file doesn't have, a `value` that checking or unchecking `block` in `previous` would not give, or some of the changes with no `block`. `decide` in `src/core/coverage.ts` judges what the mark says before it compares it with what is stored. The fingerprint names the version of the file, so the changes counted are those the caller read.

These stay `invalid_action`, because nothing moved or the host cannot tell what did: an approval or reopening with no `expected`, an `approve_chain` whose `expected` names no comparison, a fix that changed, the refusals about open requests and unanswered questions, a file decision with no `previous`, a quick undo that is no longer there, a `previous` that names no round or run of the review, and a `treatment` whose token differs with nothing else to go on.

### A decision that was already made

An approval, a reopening or a file mark can be stored although its answer is lost. The user then makes the same click, with what they read before the first one. That is no longer current, and only because of the first click's own decision. The host answers such a request as made. It stores nothing, tells no client and pins nothing, as it does for a note, a reminder and a park that already stand as asked.

Each decision's row says which client sent it and with which token. A request is the one that made the newest decision on its item or file when all of these hold:

- **The same client.** The row's `client` is the caller's. A caller with no client is never taken for it.
- **The same token.** The row's `token` is what the request carries: `expected` for an approval or a reopening, the fingerprint for a file mark.
- **No undo.** `restores` is empty. An approval that an undo put back holds the earlier approval's token, and the click did not make it.
- **An approval** is an approval of the item's current revision, on the commits the comparison has now, and the item still has it. A `confirmed` that the request sends is the one stored.
- **A reopening** is a withdrawal made on the item's current revision and the commits the comparison has now, and the item has no approval.
- **A file mark** was made by a mark, not by an approval or a fix, and the request would have made exactly that decision from how the file stood before it. For a block only that block is compared, as for any block mark.

Everything else is refused as before. Another client that sends the same token is refused as `decided_elsewhere`, since it did not make the decision. So is a request for an item that was reopened or approved again since, and a mark of a file that was decided again since. A token that differs in the item's words is `item_rewritten`, and one that differs in the commits is `code_changed`. Two windows of the desktop are one client, so a second window that read the same token is answered as made too.

A quick undo sent again is not answered this way and is refused as `decided_elsewhere`. What it stores is the earlier decision put back, with that decision's token, and nothing in the row says which click stored it.

The answer to an approval offers the quick undo by the rule of a first answer: only when the request asked for it with `advance`, and only while `ReviewApprovals.holdsUndo` says the review's one undo is this approval's and can still be done. A later host knows the click by its decision and has no undo to offer.

The request has a row of its own in `client_operation` when it has an ID, recorded as made. `ReviewApprovals` and `Coverage.repeated` hold the rule, and `test/repeatedClick.test.ts` holds each case above.

### A round or a test run that was already started

A Sync, a Tighten and a run of a test command decide nothing. Each starts work, and a second request for one starts it again. So each carries `previous`, the last one of its kind the user was shown: the number of the review's last sync or tighten round (`lastRound` in the review), or the ID of the command's last run (`last` in its standing, which is not always the `run` shown: that can be an older one that passed). It is null when there was none. The two kinds of round are counted apart, so a Tighten sent meanwhile does not answer a Sync. The host compares it with what it has stored:

| Started after `previous` | Answer |
| --- | --- |
| None | The round or run starts. |
| Exactly one | That is the one this request asks for. It is answered as made, nothing starts and nobody is told. This is looked at before anything that would refuse a new one, such as a round at work or a settled review. |
| More than one | `stale`, with `round_sent` or `tests_run` and the last round or run. Nothing starts. |
| The host has no such round or run | `invalid_action`. Old runs are deleted, so a run the user read long ago can be one of these. |

Runs are counted by their number among the command's runs (`n` in `verification_run`), so a run between that was deleted since still counts.

The host does not ask who started the one that came after. When two clients read the same state and both press Sync, one round is sent and both are answered as made, which is what both asked for.

A request without `previous` is taken as it always was: refused while the first is at work, and started again once it is over. The window's listener still accepts one, and a listener that passes `strict` does not.

### How the host tells what moved

An item's decision token is 64 hex characters in four parts of 16: the item's words, the three commits, the decisions on the item, and the requests and conversations there are to check on it (`itemToken` in `src/core/sync/stale.ts`). The host compares the token a client sent with the current one, part by part. A client treats the token as one opaque value.

Before the token had parts it was one hash of the same things, also 64 hex characters (`itemDigest` in the same file). A page that was loaded before revdoc was updated still sends it. The host looks for it first: a token that is the old hash of the item exactly as it stands is refused as `read_again`, with the sentence "You read this before revdoc was updated. Read it as it is now, then decide again." and the current token. It is still refused, since the page has to read the item in the updated revdoc. An old token for an item that has changed since cannot be told from any other token that differs. It is one hash, so it differs in the first part and is answered as `item_rewritten`, whatever moved.

A finished review saves a token that used to hash each item's decision token. It now hashes `decisionDigest` in `src/core/coverage.ts`, which answers that old hash, so a review finished earlier still reads as finished.

### The desktop and the CLI

The window reads the review and the item again on any `stale` refusal, and shows its sentence as it shows any refusal. The CLI prints `error stale: <reason>: <message>` and exits as for any refusal.

## Commit pins

A review compares a base and a tip. Rebasing the branch leaves the old tip on no branch, and a later garbage collection deletes it. revdoc keeps such a commit with a ref of its own, called a pin.

### What is pinned, and when

A pin is the ref `refs/revdoc/<review>/<commit>`, where `<commit>` is the full commit ID and also what the ref points to. Naming the ref after the commit means that pinning a commit twice changes nothing, and that a commit which is the base of one comparison and the tip of another needs one ref.

Three commits are pinned for a comparison: the base, the merge base and the tip.

| When | What is pinned |
| --- | --- |
| An agent commits to the review (`review commit`) | The review's comparison at that moment. `review validate` pins nothing. |
| A guide is imported | The review's comparison, when both refs resolve and share history, and the commit the guide was written against |
| A decision is stored: approving or reopening an item, marking or reopening a file, undoing an approval, accepting a fix that restores an approval, or reopening items after a dependency changed | The comparison on screen, and the one the decision is bound to when that is another. For an undo, those of the decision it puts back. |

The transaction that stores a decision also stores which commits it needs, in `review_pin`. The refs are written straight after it, before the request is answered. If the app stops in between, the next start writes them.

These are not pinned:

- A comparison that was only read. A review pack for the phone must list its commits with `PinRows.want` and call `ReviewPins.hold`.
- The commit of a writer's own branch, until it reaches the review's tip.
- The tip that **Finish** records, and the commits behind a resolved request, unless a decision or a publication was made on them.
- The objects of a submodule. They are in the submodule's own repository.

### When a pin can't be written

The decision and the publication stand. Refusing them would stop a review in a read-only repository, which works today, and would protect nothing, because the user has already read the code. `review_pin` says what happened to each commit.

| State | Meaning | Tried again |
| --- | --- | --- |
| `wanted` | Not tried yet, or the app stopped first | At the next decision, publication or start |
| `held` | The ref is there and points to the commit | The same, if the ref has gone since |
| `failed` | Git couldn't write the ref: the repository is gone, read-only or locked, git took longer than 10 seconds for the review's pins, the repository gets no pins, or the commit is damaged or can't be read | The same |
| `gone` | The repository no longer has the commit, or another tool has pointed the ref at something else | Only when a decision or publication is made on the commit again |

A problem is written to `server.log` when a commit's state changes to `failed` or `gone`, and not again at each start. The app shows nothing.

**Damaged commits.** Git accepts a ref to a commit whose tree, parent or file it has already deleted. The user's own `git gc` and `git fetch` then fail on it. So before it writes a ref, revdoc has Git walk everything the commit needs that no ref already keeps. A commit that fails the walk gets no ref. The walk finds objects that are missing, not files whose stored contents are damaged. Like the check that `git fetch` makes, it takes a commit that a branch already reaches to be whole. It fetches nothing in a partial clone.

A branch or another ref that points to a missing commit makes every walk in the repository fail, so nothing is pinned there until it is repaired. `git gc` and `git prune` refuse to run in such a repository too, so they delete nothing meanwhile.

**Repositories that get no pins.** revdoc writes none where a pin would leave the machine or could do harm:

- One with a mirror remote (`remote.<name>.mirror`, which `git clone --mirror` sets) or a push setting that takes in the pins, such as `refs/*:refs/*`. A plain `git push` would publish the pinned commits. The settings of each linked worktree count, and one is enough.
- One that borrows objects from another repository (`git clone --shared` or `--reference`). The other repository can delete a borrowed object, and `git gc` then fails here on the pin.

### When pins are removed

- **Deleted review.** All its pins are removed. The delete moves their names to `review_pin_release`, and the rows go once Git has removed the refs. A repository that is gone or read-only at that moment is tried again at each start, with a line in the log each time. A locked ref holds back only its own review's pins.
- **Settled review.** Its pins stay. The user can bring a settled review back, and its approvals must still show what was approved.
- **Changed base or tip.** The older pins stay, because decisions refer to them.

revdoc removes only refs it has stored the names of, wherever they point by then. It never touches another ref under `refs/revdoc/`, because another home may own it.

### Reviews from before this change

The upgrade lists the commits of every stored decision as `wanted`, for open and settled reviews. The first start pins those that are still whole and marks the missing ones `gone`. A review with no decision, and an approval that was made before decisions were stored or imported before an import stored one, names no commit. The next publication or decision pins the comparison it is made on.

### What the user's repository sees

Pins change no file, index, `HEAD`, branch, tag or setting. The refs are written to the repository's common folder, so a review in a linked worktree pins in the same place, and removing the worktree keeps the pins. The user's hooks don't run for them, neither those in a hooks folder nor those set in Git's configuration. They get no reflog.

Checked with Git 2.54:

| Command | Effect |
| --- | --- |
| `git status`, `git branch -a`, `git tag`, `git log`, `git describe` | Nothing |
| `git push`, `git push --all`, `git push --tags` | Not pushed |
| `git fetch`, `git fetch --prune`, `git pull`, `git clone` | Not fetched, pruned or copied |
| `git rebase --update-refs` | Not moved |
| `git gc`, `git prune` | Kept, with everything the commit needs. `gc` packs the refs into one file. |
| `git log --all`, `git for-each-ref`, `git show-ref`, `git describe --all`, `git bundle create --all` | Included, because these ask for every ref. After a rebase, `git log --all` still lists the old commits. |
| `git name-rev` | Can name a commit by its pin when no branch or tag reaches it |
| `git fetch --prune` in a clone whose fetch setting takes in every ref (`git clone --mirror`, `git remote add --mirror=fetch`) | **Deleted**. The next start or decision writes them again, if the commits are still there and the clone may get pins. |
| `git push --mirror` | **Pushed**, and so are the commits. `git clone --mirror` of the repository copies them too. |
| `git ls-remote` and `git fetch` from another clone of this repository | Listed, and fetched when asked for by name |

Git before 2.38 also prints the ref's name beside a pinned commit in `git log`.

A mirror remote that is added after a review was pinned does push the pins that are there. So does a push setting that applies only while some branch is checked out. revdoc doesn't change the user's Git settings to prevent it.

### Kinds of repository

`test/pinKinds.test.ts` publishes and approves a review in each of these, rebases the branch, collects the garbage and reads the approved commit again.

| Repository | What differs |
| --- | --- |
| Objects named by SHA-256 | The commit ID in the pin's name is 64 characters long |
| Refs stored in a reftable | A pin is no file under `refs/` |
| Bare, with a linked worktree | The pins are in the bare repository, and stay when the worktree is removed |
| Shallow clone | Nothing. The history that was cut off is below the base |
| With a submodule | The outer repository and the submodule each hold the pins of their own reviews. A review made in the submodule's folder pins in `.git/modules/` |

A kind that the installed Git cannot make is skipped. A clone that leaves out file contents until they are needed, and a repository of 20,000 commits, were pinned once by hand and have no test.

### How many there are

A comparison adds at most three refs, and one that shares its base with the last adds one. Writing them takes about 50 milliseconds of an approval, and finding them there about 10. In a test repository with 12,000 commits, 10,000 pins from 2,000 reviews changed the time of `git status`, `git log` and `git commit` by nothing measurable. Until `git gc` packed the refs, `git fetch` took 0.65 seconds instead of 0.04, and the refs took 39 MB. Packed, they took 1 MB and `git fetch` was as fast as before.

To remove every pin by hand, with the host stopped:

```sh
git for-each-ref --format='delete %(refname)' refs/revdoc/ | git update-ref --no-deref --stdin
```

The next start writes the pins of existing reviews again, unless the repository gets no pins by then. To keep a commit from being pinned again, delete the review.

### Limits

- A copy of `review.db` in another home has the same review IDs. Deleting a review in the copy removes the pins that the original uses. The original writes them again at its next start or decision.
- A repository that moved keeps its pins. revdoc knows the review by the old path and can no longer remove them.
- `git filter-repo` and `git filter-branch -- --all` rewrite pins as they rewrite every ref. revdoc leaves a rewritten pin as it is until the review is deleted, so it doesn't bring back history that was removed on purpose.

## What a decision records

Each row of `review_decision` says what the user had on screen, in columns of its own.

| Column | Item decision | File decision |
| --- | --- | --- |
| `item_revision` | The item's revision | The item's revision when approving an item marked the file. Empty when the user marked the file itself, because a file has no revisions. |
| `content_hash` | The hash of that revision | The file's fingerprint, which covers both versions, the names and the mode |
| `base_sha`, `merge_base`, `tip_sha` | The comparison on screen | The comparison the mark was checked against |
| `token` | What the client sent to show which version it had: the decision token, the fix token or the dependency's token | The file's fingerprint, or the token that approved the item or accepted the fix |
| `client`, `operation` | The `Origin` of the write | The same |
| `restores` | For an undo, the `seq` of the decision it puts back | The same |

`comparison` in the row's JSON is the comparison a decision is bound to. For an approval and a file decision it is the same as the columns. For the reopening of an item, the JSON keeps the comparison, the revision and the files of the approval that was withdrawn, and the columns say what the user saw when they reopened it.

**Undo.** The quick undo of an approval puts the earlier decision back as a new row. The row copies what was read from that earlier decision, because the restored approval holds for that version and not for the one on screen. `client` and `operation` are those of the undo. An undo with no earlier decision to put back stores a withdrawal, with what was on screen. It does so too when it brings back an approval that has no row, which is one made before decisions were stored or imported before an import stored one. The newest row then says withdrawn while the item shows as approved. Such an approval is treated as the one without a decision it was: a revision that changes the item's claim or evidence clears it, and one that changes only its title or place leaves it, though the item asks for a check while its words are behind the code. An approval with no decision holds for the words the item had when it was given. So one that an earlier version left on a rewritten item reads as stale.

**Marks on files.** A mark names the file's version by its fingerprint and says nothing of the comparison. When another file changed between reading and marking, the columns hold the newer comparison, in which this file is the same.

**Selections.** A file decision holds the file's whole selection after it, blocks from earlier decisions included. It holds each block twice: by its number, and by an anchor made of what the change says and where it stands in the base. The number counts the blocks as Git divided the file then. So some of a file's changes are always found by their anchors, also while the file is the same, and a change that can't be found is not checked. All of the same file is all of it, however it is divided.

**Marks from before decisions.** A file's mark from that time is kept with the review's private marks and has no row. It counts until the file has a decision. An approval adds to it as to a decision, and the quick undo of that approval stores it as a decision, with nothing said of what was read for it. It holds numbers only, so nothing can tell when they no longer name the same changes. A number the file has no change for does show that the file was divided another way then, and the whole mark counts for nothing.

**Imported approvals.** An approval that comes with an imported guide is stored as a decision of the item's first revision. Its `comparison` is the one the guide was checked against at the import: the review's base and the commit the guide was written against. It holds a binding for each file the item lists, as an approval in the app does, so it reads stale when either side of a file changes, and when a file it lists under its old name changes under its new one. It stands while the files are as they were, also once the base has taken the branch in. The comparison then no longer says that a file was renamed, so the host reads the one the approval is bound to again and compares the file under the name it got, its mode included. The user's Git settings can make that comparison read another way than it did: with a low `diff.renameLimit` a rename is a deletion and an addition. So what is read has to give the fingerprint the approval was stored with. When it does not, or can't be read, the approval reads stale. An approval given in the app follows the same rule. The columns that say what was on screen are empty, since nobody read the item in the app, and so are `client` and `operation`.

A guide's approval is not brought over when the comparison can't be read at the import, because nothing would say which code it was given for. The item keeps the note that it was approved in the guide.

**Approvals with no decision.** An approval imported before this, or made by a host from before decisions were stored, has no row. All it says of its code is the fingerprint of the item's files at the tip, which is `rev` in `verdict`. That fingerprint holds nothing of the base side, so such an approval still stands when only the base side of a file changes. It also holds no blob for a path the tip lacks. So the approval reads stale while a file it lists has another name at the tip and the item does not list that name too. It also reads stale once neither side of the comparison has the path. The base has then taken in a rename or a deletion, and nothing says which.

An earlier host stored an approval with no fingerprint at all when git could not be read at that moment. Such an approval is held to the code its words described: each revision of an item keeps the fingerprint of its files as they were when it was written. The approval stands while the files are as each revision it may have been given for described them. A later revision written on newer code says nothing for it, so a new title does not make changed code read as approved. Where the revision it was given for names no code either, it reads stale. When a writer commits the item unchanged to say that its words hold for newer code, the revision's fingerprint is replaced, and nothing would be left to name the code the approval was given for. That commit withdraws the approval. When the item was approved again before that commit, the quick undo of the new approval does not put the old one back either. Without git it reads approved, as every approval does, because code is never called changed unread.

Nothing names the words such an approval was given for, so the times on the rows have to. It was given for the revision that was current at its time, among those up to the first decision on the item. The times are trusted only while they rise in the order the rows were written: the review's own row, then each revision and each decision on the item. A review dated later than its own first revision shows that the clock changed, like a revision dated before the one it replaced. When the times are out of that order, or fit more than one revision, the approval stands only if it would for every revision it may have been given for.

An approval imported before an import stored a decision is placed the same way, because its rows do not say that it came with an import. So when a later revision has the same or an earlier time and the guide's words then come back, it reads stale though it is still right. An approval imported now names its revision and its words in its decision, and no time is asked.

Reopening an approval with no decision stores a decision, with the comparison on screen in both places, also when an undo had put the approval back.

Rows from before this change have these columns empty, and so has an undo that puts such a row back, apart from `restores` and its origin. `client` and `operation` are also empty when the caller sent no origin.

`DecisionHistory.provenance` in `src/core/decisions/history.ts` reads them back.

## Fingerprints on reads

| Response | Says which content | Says which commits |
| --- | --- | --- |
| `diff` of a changed file | `fingerprint`, the one a file decision is made with | `comparison` |
| `diff` of an unchanged file, with `context=file` | `plain.fingerprint` | `comparison` |
| `diff` of a writer's branch | Nothing. No decision is made on it. | `comparison`, from the review's tip to the branch |
| `source` | `fingerprint` | `comparison` |

`comparison` has the shape of `git` in the review's view: `baseSha`, `mergeBase` and `tipSha`.

A fingerprint names the file's two versions, the one at the merge base and the one at the tip. When only the base moves on, `baseSha` changes and the fingerprint doesn't. `plain.fingerprint` covers the file's path and content but not its mode, and no decision is made with it.

In a repository that uses `git replace`, the text shown is the replacement's and the fingerprint names the original, so the two can disagree.

A fingerprint doesn't cover how Git draws the patch, which follows the `context` asked for, or the annotations, which follow the review. The host names everything else that changes a patch itself (`DRAWN` in `src/core/git.ts`): the algorithm, the heuristic for indented lines and how hunks are joined. So neither the user's Git settings nor a driver in the repository's attributes divides a file into other changes than the ones the user checked.

The review names the commit each writer's branch is at, as `work.head` of its thread. The desktop keeps a branch's diff by that commit and reads it again when the commit changes. The count of commits ahead, which it went by before, stays the same when a commit is amended.

`diff` can answer from a reading up to 1.5 seconds old. Its fingerprint and commits are then those of that reading, and a decision made with them is refused if the file has changed since.

## Checks

| Run | Covers |
| --- | --- |
| `npx vitest run test/eventLog.test.ts test/eventStream.test.ts test/eventReaderWire.test.ts test/markEvents.test.ts test/readingPositions.test.ts test/hostEvents.test.ts` | The event log, the stream with two clients, the page's reader, the events of marks, and positions. The last file kills and restarts real hosts. |
| `npm run build && npm run verify:sync` | The built page against a second client in a headless browser, which cuts its stream and lets it come back. Marks and places are two parts that run at the same time. `SYNC_PART=marks` or `SYNC_PART=places` runs one. |
| `npx vitest run test/operations.test.ts test/operationSchema.test.ts test/httpOperations.test.ts test/httpWriteKinds.test.ts` | The runner and its states, a fresh database and an upgrade from before step 21, and replays over HTTP: the same ID twice, another body, two at once and the header. The last file sends every kind of write in the table of operations twice with one ID, or names the test that does. |
| `npx vitest run test/hostOperations.test.ts` | Real host processes killed with a write in flight, and the same ID sent to the next host: an approval before its effect and between its effect and its answer, a file mark, a plain write before and after it wrote, a part and a comment before and after their receipt, and a question after its receipt and before its session. Skipped on Windows. |
| `npx vitest run test/operationWriters.test.ts` | A retried `converse`, `part` and `send_round` dispatch once: sent twice, sent while the first is held, sent across a restart, and refused with another body. |
| `npx vitest run test/staleRefusal.test.ts test/finishedToken.test.ts` | Each reason over HTTP, with nothing decided and the current revision and token in the answer, and the digest a finished review rests on. |
| `npx vitest run test/repeatedClick.test.ts test/operationFaults.test.ts` | A click made again after its answer was lost, for each kind of write, with a new ID and with none. That includes an approval, a reopening and a file mark that are answered as made, each case in which they are not, and a Sync, a Tighten and a test run by what came after `previous`. A write that was made when the read or the step after it failed, a write answered from its receipt on a review that changed since, and the quick undo. |
| `npx vitest run test/clientReceipts.test.ts test/chatOnce.test.ts test/savedLayout.test.ts` | Two clients that use one ID, and the upgrade that gives the receipts to the desktop. Each chat write sent twice, late, and with other content under its name. A layout saved twice, out of order, and by a page whose clock went back. |
| `npx vitest run test/renderer/operationIds.test.ts test/renderer/reviewMarks.test.ts test/renderer/readingPlace.test.ts` | The page's operation IDs, its reload of marks and its own unanswered saves, and the place it writes, numbers and offers. |
| `npx vitest run test/commentResend.test.ts test/ownSave.test.ts test/appliedInPage.test.ts` | Parts of the page over a real host in the test's process: a comment sent again after a lost answer from each box that sends one, a note, a reminder and a park saved again with other words, and a write answered `applied`. |
| `npx vitest run test/renderer/appliedEveryCaller.test.ts test/renderer/replyQuestion.test.ts` | Every caller of a write in the page given `applied` and given a refusal. |
| `npx vitest run test/renderer/httpClient.test.ts test/renderer/closing.test.ts` | What a close asks about, and that it stops asking about a Sync, a Tighten or a test run once the page has read, after the click, what became of it. |
| `npx vitest run test/verification.test.ts test/advisory.test.ts` | The test commands and the application, with a restart that is refused before the running application is stopped, and the stop of an advisory whose answer could not be read. |
| `npx vitest run test/git.test.ts test/coverage.test.ts` | That a patch is drawn the same way under any Git setting, and that a checked change is found by what it says. |
| `npx vitest run test/tightenText.test.ts test/threadHead.test.ts test/renderer/viewerDiffKey.test.ts test/renderer/noteSelection.test.ts test/renderer/rememberedEdit.test.ts` | What the app says of a tighten against what becomes of the approvals, a branch's diff read again after an amend, and a picked note or entry found again after a reload. |
| `npx vitest run test/pins.test.ts test/pinFailures.test.ts test/pinKinds.test.ts` | Pins in real temporary repositories: publish and decide, then rebase, expire the reflog and run `git gc --prune=now`. The same in a linked worktree and in each [kind of repository](#kinds-of-repository). Each failure, and each removal. |
| `npx vitest run test/decisionRecords.test.ts test/readFingerprints.test.ts` | What each kind of decision's row says was read, which approvals outlast a new revision of the item, the client and operation of a decision that came over HTTP, and the fingerprints and commits of `diff` and `source`. |
| `npx vitest run test/importedApprovals.test.ts test/oldVerdicts.test.ts test/writerLastLook.test.ts` | Which changes an imported approval and an approval with no decision outlast, on databases built as older versions left them, and a commit on the base, the reviewed branch or a worktree's branch that lands during a writer's last check. |
| `npx vitest run test/migration.test.ts test/storage.test.ts test/hostOlderApp.test.ts` | The upgrade to version 23 with its saved copy, and the refusal an app from before the host gives the upgraded database. |
| `npm run verify:overlap`, `npm run verify:migration` | From the page: an approval that is out of date is refused as stale with its reason. A repository's own refs are as they were after reviews ran in it, with the pins left out of the comparison. |

The crash test for an approval between its effect and its answer depends on how long the host keeps a reading of git (`LIVE_TTL_MS`, 1.5 seconds). It holds git for 1.8 seconds first, and fails with "git to be asked after the effect" if that time grows past it.

## Not done

**Not tried**

- **Windows, beyond the unit tests.** Those run there in the repository's checks. `test/hostOperations.test.ts` skips itself, so no host was killed there with a write in flight, and the app was not tried.
- **The desktop app.** `npm run verify:host` and the window checks pass with this code, and none of them sends a write twice, cuts the event stream or takes "Continue from". Those were seen in a headless browser and in tests. What the page shows for `applied`, for a repeated click and for its own refused save was seen in tests only.
- **Some kills were not made on a real host.** Nothing is awaited between a mark's effect and its answer, so no kill lands there, and that state is set by hand in `test/httpOperations.test.ts`. A reopening and a `treatment` were not killed. For an accepted fix and a reassessment the kill is a copy of the database taken while the pins were being written, served by a new host. A comment that is sent at once and a batch start sessions, so they were sent again across a clean restart in process, not across a kill.
- **A git process that hangs.** A script stands in for it in the pin tests.
- **Two kinds of repository.** A clone without file contents and a repository of 20,000 commits were pinned once by hand, and no test keeps that true.
- **A retry with the same ID has no caller outside the tests.** The listener for phones asks for an ID, and for all that `strict` and `ordered` ask for, and no phone app calls it yet. The desktop never sends an ID twice in the header.

**Limits that stay**

- **A rename clicked again sets the same title again.** It can put back a title that another client changed in between.
- **A refused note or park can be sent up to four more times.** When the page holds unanswered saves of that mark and the host refuses a later one with `invalid_action`, the page sends it again naming each of its own saves as what was read. A refusal for another reason has the same code, so it is sent again too and refused the same. Nothing is written.
- **Two desktop windows are one client.** A second window that read the same token and makes the same decision is answered as made, although the first window made it. The decision is the one both asked for.
- **An opinion that was started and could not be answered with** cannot be shown in that window. The page says it was asked and does not ask again.
- **A question whose session never started waits for the user.** After a kill between the receipt and the session, the next host starts none by itself, because it can't tell a start that was never asked for from one it never heard back from. The question reads as not sent, with Retry.
- **A restart can still end with the application stopped.** The code can change while the old one stops, and nothing the user was shown can be started then. The refusal says that it was stopped.
- **A question can close on code that came back during the second read** of a repository that could not be read, and **a refusal can be a commit behind**. Both are the gap after the last look at git, and another look would have the same gap. Neither stores a decision about code. See [Where it is answered](#where-it-is-answered) and [The stale refusal](#the-stale-refusal).
- **Two old approvals can still read as approved for words they were not given for.** One given in the app while the clock ran fast, when the rows it left look in order. And one stored by the host of schema 14 for words published while it was still reading git. Their rows are the same as those of a sound approval.
- **An approval imported before imports stored decisions can read stale when it is still right.** Its rows don't say that it came with an import. It also holds nothing of the base side of its code, so it still stands when only that changes.
- **A file's mark from before decisions were stored holds numbers only.** It counts while the file is the same and has a change for each number, and nothing can tell whether the numbers still name the changes that were checked. The app drew patches by the user's Git settings then, and it draws them by its own now.
- **A database from an unfinished build.** A build between the commit that reserved steps 20 to 22 and the one that filled them stamped a database 22 without the tables, and the host then fails on it. Only temporary test homes were opened by such a build.

**Open questions for the owner**

- **Whether the app should say that a pin failed.** The failure is in `server.log` and in `review_pin`, and the app shows nothing. Where it should show, and how loudly, is a product decision.
- **Whether pins should be on by default.** A pin can be seen and can leave the machine. `git log --all` and anything else that asks for every ref lists the pins, and after a rebase it still lists the old commits. `git push --mirror` pushes them. [What the user's repository sees](#what-the-users-repository-sees) has the whole list. Without pins, approved code can be deleted by `git gc`.
- **What counts as reading, for a push.** A position's time and number say when the place last changed. The plan skips a push when a client "reported a position within the last minute", which would miss a person who reads without moving. That rule needs a signal of its own, and it belongs to milestone 9.
