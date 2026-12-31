# Events, resuming and reading positions

How a second client sees the first one's progress, and how a client that lost its event stream picks it up again. This text is for the Host and HTTP parts of [architecture.md](architecture.md).

## The rule

An event says that something changed and never what it changed to. A client reads the changed thing again through the ordinary routes. A client that was away is either sent every event it missed, or told `reset`, which means: read everything again. It is never left to believe that it is up to date when it may not be.

## The event stream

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

### Epochs

An epoch is one run of the event log. It is a random string, made when the store opens and never written down. So every restart of the host is a new epoch, and a client that comes back across one gets `reset`. This is what makes the rule hold in the cases where the record cannot be trusted:

- **The host was killed between saving a change and recording its event.** Events are recorded after the change is saved, from more than a hundred places, so nothing can prove that every saved change was announced. The new run does not try.
- **The database was replaced by an older copy.** A stored epoch would come back with the copy and look right.
- **Opening the service changed rows.** It repairs interrupted work before anyone listens.

The cost is one full read per client per host restart.

The epoch also changes while the host runs, and every open stream is sent `reset`, when an event could not be recorded (a full or busy disk), or when another connection has written to the database. `PRAGMA data_version` shows the second, which happens when the assessment lab opens a case that a host is serving. It is looked at when an event is recorded and when a client connects. There is no timer for it.

Replace the database file only while the host is stopped. A running host goes on serving the file it opened.

### The record

`EventLog` in `src/core/sync/events.ts` owns the table `host_event`. `ReviewContext.emit` gathers the events of one microtask, records them in one transaction, and then tells the listeners. The newest 1000 rows are kept, and old ones are deleted once in every 100. A client that is further behind gets `reset`.

A publish of 12 items took a median of 76 ms with recording and 76 ms without it (177 of each, taken in turn on a busy Mac). Recording itself took 0.11 ms at the median and 0.43 ms at the 99th percentile.

### What no event announces

- **Git.** The host watches git only for reviews that someone is reading. A client reads the list again at each connection, resumed or not, and a phone should also do so when it comes to the foreground.
- **Layout, drafts and settings of the desktop.** Only the desktop writes them, so it does not read them again after a `reset`.

### A second listener

`eventStreams` in `src/server/eventStream.ts` holds everything above and no authentication. A listener for paired devices makes its own instance. It authenticates the request, then calls `open(req, res, hears)`, where `hears` says which kinds of event this caller may have. `reset` always goes out. `open` answers with a function that ends that one stream at once, for a device that was revoked. A stream whose reader has stopped reading is cut when more than 1 MB waits for it, and its client resumes. A stream whose filter throws is cut too. It does not go on with a gap, and the other streams hear the event.

A filtered client's ID falls behind while only hidden events pass. It gets `reset` once it is more than about 1000 events behind, which costs a read and hides nothing.

## The desktop as a client

`src/renderer/eventReader.ts` reads the stream. The ID moves on only after the event has been handed to the page.

An ID proves nothing if the read that the event asked for failed. So the reads that events ask for (the list, a review, an item, its marks, its positions and what the page keeps of it) are watched. When one fails with `unavailable` or `internal`, or gets no answer, the page reads everything again after 2 seconds, then 4, and so on up to once a minute while such reads go on failing. A read that has no answer after two minutes counts as failed. The next read of the same route then gets twice as long, up to an hour, so an answer that is only slow comes in the end. If the stream is closed at that moment, the next connection reads everything. Any other client needs the same rule.

`src/renderer/workspace/marks.ts` holds the marks of the open review. One read of them runs at a time and at most one more waits. A mark that is being written keeps its local value, and the marks are read again once that write is over. A write can be long without an answer, so until then the other marks are still read and shown. It counts as unanswered after two minutes. The open item is marked read once for each time it is opened, so an item that another client marks unread stays unread.

A decision about a file comes from two places: the answer to the desktop's own write, and the review as it is read. If the review was read while the write had no answer yet, either can be the newer one, so the review is read once more.

A form that is open while its subject changes elsewhere keeps its words. A save of a note or a reminder names what the user saw (`previous`, and `previousNotes` for a note), and so does a click on Park or Unpark. The host compares that with what is stored, in the same transaction as the write, and refuses the save if they differ. So a change that the page has not read yet is not written over either. A client that leaves `previous` out is not checked.

A save can be stored although its answer is lost. When what is stored is already what the save asks for, the host answers that it is saved, changes nothing and tells nobody. So any of these saves can be sent again. A removal of a reminder that had no answer is offered again until a park or a reminder of that item is saved, also after the user has left the item or the review, since a close asks about it until then.

`src/renderer/navigation/backgroundReads.ts` reads the reviews that are not open, for the notifications. A review that is open is read by its own page, but the user can leave before that read is made or answered. So a change to it is remembered while it is open, and read once it has been left.

## Reading positions

`reading_position` holds one row for each client in each review: `review_id`, `client`, `place_json` and `at`. A client writes only its own row and reads all of them.

- `GET /v1/ui/reviews/:review/positions` answers all positions.
- `POST` to the same path takes a place, writes it as the caller's own, and answers all positions.

The client is worked out from how the caller authenticated. On this listener it is always `DESKTOP`. A body with a `client` field is refused.

A place (`src/core/sync/place.ts`) is an item, or a file with a line and the item it was opened from. It holds no scroll offset, since screens wrap differently. The line is one of the file at the tip. It can be off if the branch has moved since.

The host stamps `at`. No two positions in a review share a time, and a later write is always the newer one, even after the clock went back. Writing the same place again while it is the newest changes nothing. So `at` says when the place last changed, not when the client was last there: it is no sign that someone is still reading.

A position whose item has gone is answered with `place: null` and keeps its time. If it were left out, an older position would look like the newest.

`clientName` in `src/core/sync/clientName.ts` names a client for a sentence such as "Continue from Mac". Any client other than the desktop is "another device" until pairing gives devices names.

### On the desktop

The desktop writes its place when the user opens an item or a file, or scrolls in a file. What the page does by itself, such as restoring a review or following an item with its tabs, is not a move. A file is the place only once the panel shows it, so one that is slow to load is written when it has loaded, and one that fails is never written. The editor of a file takes the place of its lines, so opening it, typing in it and closing it are no moves, and neither are the lines that come back when it closes. The first move is written at once. Later ones are written a second after the last of them, and every five seconds while they go on. A failed write is dropped. A position is not the user's words, so the app never asks about it before closing.

When the newest position of another client is newer than the desktop's own, a strip at the foot of the review offers "Continue from" that client. Nothing moves until the user takes it, and Back returns to where they were. The Back stop keeps whether they were in a file and where that file stood, so this also holds after the review was closed and opened again. A layout of more than 2,000,000 bytes is not saved at all. So the oldest stops forget where the file stood once these places take more than 200,000 bytes, or the stops with them more than 1,500,000. Back redraws the file, but a decision being written about a gap in it is kept (`src/renderer/inspection/gapDrafts.ts`). The strip is not shown for a place the page already shows (its item, or the line its file stands at; inside a long deletion that is no line), for one whose item has gone, or for one the user has dismissed. It is shown for a file that no longer exists, since only opening it tells. Taking that one shows that the file can't be read. A dismissal is kept with the review. In a settled review a file place is not offered, since a settled review shows no files.

A position is an offer and not a decision. If two clients write within the same second, the later write to arrive counts as the newer one.

## Checks

- `npx vitest run test/eventLog.test.ts test/eventStream.test.ts test/eventReaderWire.test.ts test/markEvents.test.ts test/readingPositions.test.ts test/hostEvents.test.ts`. The last one kills and restarts real hosts.
- `npm run build && npm run verify:sync` runs the built page against a second client in a headless browser, cuts its stream, and lets it come back. Marks and places are two parts that run at the same time. `SYNC_PART=marks` or `SYNC_PART=places` runs one.
