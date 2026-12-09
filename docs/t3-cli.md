# T3 CLI facts Review Assistant relies on

Observed on 2026-11-20 against `t3 v0.1.11-nightly.20261119.4928` (`%USERPROFILE%\.t3\bin\t3.cmd`), and on 2026-11-21 against `t3 v0.1.12-nightly.20261120.5009`. `src/core/bridge/t3.ts` is the only code that depends on these. Re-check them with `t3 thread <command> --help` when T3 updates.

Each fact below says how it is known. "Observed" was run or read from `--help` on 2026-11-20. "Observed on 2026-11-21" was seen in the run described next. "Carried over" comes from Brainstorm's record of 2026-11-05 (`docs/t3-cli.md` in that repo) and was not checked again.

The run of 2026-11-21 used three real threads. Each was started with `t3 thread start --title <t> --json . -` from a worktree folder of this repo, one with no model flags and two with `--provider`, `--model` and `--option`. Each was then sent one message with `t3 thread send <id> -`, and read with `t3 thread show <id> --json --messages 6`.

A second run of 2026-11-21, against the same `t3 v0.1.12-nightly.20261120.5009`, timed a thread's runs for dives. It used four real threads and read each with `thread show` as fast as the CLI answers, about once every 0.43 s. "Measured for dives" below holds what it found, and a fact from it is marked M1 to M11.

## What the app uses

The bridge runs three commands:

1. `t3 thread start`, when the user starts a thread from the overview or from an item whose words are behind the code, or a dive, presses Discuss in T3 in a comment chain, and when a round finds the review with no author or with one T3 no longer has. It starts the thread and prints its id.
2. `t3 thread show`, for two things. One is a thread's link. For a review thread and a chain's disposable thread it runs right after a start that succeeded, when an agent attaches its own thread with `review new --thread`, and again each time the app starts for a thread that still has no link. The other is the status of a dive's thread while the dive is in progress, which also gives the dive its link, and of the review's author while a round it was sent owes replies.
3. `t3 thread send`, for every message a thread gets after its first. Settling a review sends one to each T3 thread the settle closes. A dive's thread is sent the user's answers and words, a retry, and the message that says the dive was dropped. The review's author is sent each round.

For a review thread the app asks T3 for the link and nothing else, except the author, whose status it also reads while a round owes replies. It follows the thread's branch in git, and the user follows the thread in T3. For a chain's disposable thread it asks for the link and nothing else, and sends it nothing after its first message. For a dive's thread it also asks for the status, and only the status. From every `show` it also reads the thread's worktree, and says so when an Ask's thread, a disposable thread or a dive's thread has one it did not ask for. It never reads a message from T3. A dive's question reaches the app through `review ask`, and its answer through `review dive`.

Everything else on this page is not used by the app. Those facts stay because they were observed, and each is marked.

## `t3 thread start [flags] <project> <message|->`

Used by the app.

Observed from `--help`: it starts a thread in a project and prints its id. `<project>` is a project id or a path inside the project, such as `.`, and `-` reads the message from stdin. Observed on 2026-11-21: a path inside a T3 worktree of the project, passed as `.`, names the project.

- `--title <t>` names the thread. Without it the title is the message's first line.
- `--worktree <base-ref>` runs the thread in a new git worktree based on that branch, tag or commit, and `--branch <name>` names that worktree's branch. Without `--worktree` the thread runs in the project folder.
- `--provider <id>`, `--model <slug>` and `--option id=value` choose the agent. The model defaults to the project's. Observed on 2026-11-21: `--provider claudeAgent --model claude-haiku-5-5 --option effort=low` and `--provider codex --model gpt-6.1-sol --option reasoningEffort=low` were accepted. With no flags the thread ran on the project's default model.
- `--wait` waits for the reply. It exits 1 if the run fails and 2 if the agent waits for an answer.
- `--json` prints JSON. Carried over: the shape is `{ "threadId": "…", "projectId": "…", "runId": "…" | null }`. Observed on 2026-11-21: the JSON came back in 0.6 to 0.8 s, and the thread id in it has the form `mcp:<uuid>`, with a colon in it.
- `--base-dir <dir>` picks another T3 data directory, like `T3CODE_HOME`.

Review Assistant runs this, with a folder of the repo as the working directory and the first message on stdin:

```
t3 thread start --title "<safe title>" [--worktree <tip> --branch review/<review>/<item>-<n>] --json . -
```

- The project is `.`, so no path reaches the command line. The user's words travel on stdin.
- The title goes on the command line, so `safeTitle` in the bridge keeps only letters, digits, spaces and `,.'()?+=/_-`, cuts it to 80 characters and quotes it.
- `--worktree` and `--branch` take ref names, which the bridge checks against `REF_PATTERN` in `src/core/types.ts` first.
- It never passes `--wait`.
- The bridge reads only `threadId` from the answer. Its pattern for a thread id takes a prefix such as `mcp:`.
- It allows 15 s for a start in the project folder and 120 s for one that makes a worktree, since T3 checks the repo out first.
- A dive's thread always starts with no `--worktree`, under the title `DEEP_DIVE_<chapter title> - <item id>`. M8: a thread started with `.` from a T3 worktree folder of the project ran in the project's own folder, and not in that worktree. So `review context` tells a dive's agent where the tip is checked out. M8 is inferred. The agents were asked for `git log -1` and named the commit the project folder had out, while the worktree had another.
- A chain's disposable thread starts with no `--worktree` too, from the folders a dive's thread starts from, under the title `DISP - ` and the start of the chain's first words. Its first message's first line ends `· chain <n> · discuss`. The message carries the chain so far, but it quotes no more than 8,000 characters of the chain's words, newest first, and leaves the rest to `review context`, so a long chain doesn't make the start too big.

The starts of 2026-11-21 passed no `--worktree`. Not yet observed against a real T3: `--worktree` together with `--branch`, a branch name with slashes in it, and what a start prints when the branch already exists. `npm run verify:1` covers those against the fake T3 only.

## `t3 thread show <thread> --json --messages N`

Used by the app as `t3 thread show <id> --json --messages 1`, for a thread's link and for the status of a dive's thread.

For the link, it runs for each thread the app starts or an agent attaches. It runs once for a thread whose link it gets, and again each time the app starts for a thread that still has none.

```json
{ "thread": { "threadId": "…", "projectId": "…", "title": "…",
              "link": "https://app.t3.codes/threads/…/…",
              "status": "running", "latestRunId": "run:thread:…:ordinal:1", "activeRunId": "run:thread:…:ordinal:1",
              "pendingRequestCount": 0, "worktreePath": null, "branch": "master", "archived": false, "settled": false },
  "messages": [ { "role": "assistant", "runId": "run:thread:…:ordinal:1", "text": "…" } ] }
```

For a review thread the bridge reads `thread.link` and `thread.worktreePath`, and uses only the link. The link opens the thread in T3. The app stores it on the thread's row, and the window shows it as Open in T3.

- The call gets 15 s.
- The link counts only when it is an `http://` or `https://` address. A call that fails, times out, or prints anything other than JSON with such a `thread.link` gives the thread no link. The start still counts, and the thread's line has no Open in T3.
- The app asks again each time it starts. It takes each thread that has a T3 id and no link, one at a time, and leaves out settled reviews and threads it stores as closed. It doesn't ask again while it runs. A dive that has a thread and no link is asked the same way, unless it was dropped, and so is each chain's latest disposable thread, unless its review is settled. A disposable thread's link is read once that way and never again, since the app reads nothing else of the thread.
- `thread start` doesn't print the link, which is why this call exists.

### The worktree a thread runs in

`thread.worktreePath` is the folder of the worktree the thread runs in, and `null` for one in the project folder. The bridge reads it from every `show`, for the link and for the status alike, and stores it nowhere. A value that is missing or not a string reads as none, so a change to it never costs the link or the status.

An Ask's thread, a disposable thread, a dive's thread, the author a round starts and a thread started on the tip all start with no `--worktree`, and `thread start` has no flag that refuses one. So T3's `defaultThreadEnvMode` decides.

Observed on 2026-12-08 against T3 server 0.1.13-nightly, through T3's own tools: `defaultThreadEnvMode` takes `local` or `worktree`. It is set at two levels: in T3's preferences, for every project, and on each project, where null means "use the preference". In the T3 that was read, the preference was `worktree` and no project set its own. So a thread that asks for no worktree gets one unless its project or the preference says `local`.

Not yet observed: whether `worktreePath` is already set on the `thread show` that follows a start, or only once the worktree is ready. The app reads it from every reading, so a later reading finds it either way.

When a thread the app started with no worktree reads with a `worktreePath` that is set, the window says so once in each run of the app for each class, threads that change no code and threads that work on the tip. It names `defaultThreadEnvMode` and both of its levels, and says to set it to `local`. A thread the app started with a worktree, and one an agent attached with `review new --thread`, are never checked.

### Used for a dive in progress, and for a round's author

The same command gives the status of a dive's thread, and of the review's author while a round owes replies. The bridge's `status` reads four more fields besides the link and the worktree, and stores none of them:

- `thread.status`. `preparing` and `running` are a run at work. The app reads any other word as idle once `activeRunId` is null, and `failed` then says the run failed. M2: the first `show` after a start read `preparing`, and about 5.6 s later `running`. M3: when the agent's reply was in, it read `waiting` for about 0.9 s with `activeRunId` still set, then `completed`. Carried over: `failed`, and `starting` while a new run spins up.
- `thread.activeRunId`, the run in progress, and null when no run is. M6: in every reading taken, null meant that no run was running and none was queued. So the app reads a thread as idle only when it is null.
- `thread.latestRunId`, the newest run, which may be one queued behind the active run. The app compares it only between two readings, to tell one idle stretch from the next. It stores no run id.
- `thread.pendingRequestCount`. Above 0 means the agent waits on a request of its own, such as a permission, and the dive reads as blocked. M11: it was 0 in every reading, so a blocked dive has not been seen on a real thread.
- `thread.link`, as above. A status call that answers with a link gives the dive its link, so a dive needs no call of its own for it.
- `thread.worktreePath`, as above.

How the app asks:

- Each call gets 5 s. `--messages 1` stays on the command, and the bridge parses no message.
- The app asks every 3 seconds, for each dive that is in progress, has a thread, and is in a review that is not settled. At most four calls run at once. It also asks once right after a start answers and after each send that succeeds.
- A dive that has read the same way for 20 polls in a row while it waits on the user is left alone until something is written to it. So a dive the user forgot costs no `t3` process.
- The author is asked on the same interval, once for all the rounds it owes replies, while a sent round in a review that is not settled has a request with no reply. A round that reads stopped, failed or lost is left alone after that one reading, until the user's Retry sends it again. Rounds and dives share the poller's code, and each keeps its own memory and its own limit of four calls.
- M7: `show` for an id T3 does not have exits 1 with `Thread <id> is no longer available.` The bridge reads that as gone, and the dive reads as lost. Any other failure, a timeout, or an answer it can't read is unreachable, which says nothing about a run. Neither is stored.
- A run counts as ended after two polls in a row read idle on the same `latestRunId`, 3 s apart. A reading made right after a send doesn't count toward the two.

The rest of what `show` prints is not used by the app:

- `thread.threadId`, `thread.projectId` and `thread.title`.
- `thread.settled`, `thread.settledAt` and `thread.archived`. Observed on 2026-11-21: once a thread's agent had settled it, `settled` read `true` with a `settledAt` time, and `archived` stayed `false`. M9: agents on three models (Claude Opus 5.5, Claude Haiku 5.5 and Codex gpt-6.1-sol) each settled their own thread, and `show` read `settled: true` once that turn ended.
- `thread.branch`. Observed: `"master"` for a thread running in the project folder, where `worktreePath` read `null`.
- `messages[].role`, `runId` and `text`. Observed roles: `user` and `assistant`. The messages hold text only, with no tool activity in them.
- `createdBy`, `creationSource`, `model`, `providerInstanceId`, `runtimeMode`, `interactionMode`, `runCount`, `itemCount`, `pinned`, `snoozed`, `snoozedUntil`, `blockedOnThreadWait`, `pendingBackgroundTasks`, `parentThreadId`, `relationshipToParent`, the pull request fields, `createdAt` and `updatedAt`.

Observed: a missing or deleted thread exits 1 and prints `Thread <id> is no longer available.`

## `t3 thread send <thread> <message|->`

Used by the app for every message a thread gets after its first: the settled message, what a dive's thread is sent, and each round the review's author is sent.

Observed from `--help`: a busy thread gets the message as its next turn, and nothing is interrupted. `--wait` exits 1 if the run fails and 2 if the agent waits for an answer. `-` reads the message from stdin.

Observed on 2026-11-21: `t3 thread send <id> -` with the message on stdin printed `Sent.` and exited 0 in about 0.4 s. `thread show` read `running` within a second, and the thread ran the message as its next turn.

- M4: to an idle thread, `send` prints `Sent.` With `--json` it prints `{ "threadId", "link", "messageId", "runId", "status": "starting", "delivery": "started" }`. A `show` 0.4 s later read `running` with both run ids naming the new run. No `preparing` was seen after a send.
- M5: to a busy thread, `send` prints `Queued.`, and with `--json` `"status": "queued", "delivery": "queued"` with the `runId` the message will run as. `show` then read `activeRunId` naming the run in progress and `latestRunId` naming the queued one. When the run in progress ended, the status read `waiting` with `activeRunId` still naming it, and within about 0.9 s `running` with `activeRunId` naming the queued run. No reading between the two had `activeRunId: null`.
- M7: `send` to an id T3 does not have exits 1 with `Thread <id> was not found.` The bridge reads a failed send as gone when its output has that sentence for the thread it sent to, and keeps T3's words as the error. Other words that say "not found" read as a failure. A round that finds its author gone starts a new author with the round as its first message. A dive's send and the settled message treat gone as any failure.

Review Assistant runs this with the message on stdin:

```
t3 thread send <thread id> -
```

- The id goes on the command line, so the bridge checks it against the thread id pattern first. The message travels on stdin.
- It never passes `--wait`, so it doesn't wait for the agent's reply. It doesn't pass `--json` either.
- The call gets 15 s. It counts as sent when the command exits 0, and the bridge reads nothing it prints.

The app sends five kinds of message. Each has a first line the skill reads, and the app never sends one twice by itself.

| First line ends | Sent when | A send that fails |
|---|---|---|
| `· thread <n> · settled` | The user settles a review, once for each T3 thread the settle closes | Written to `server.log` and dropped |
| `· dive <n> · answer <q>` | The user answers a dive's question | The dive reads as not sent, and Retry sends it again |
| `· dive <n> · words` | The user writes to a dive with no question in front of them | The same |
| `· dive <n> · retry` | The user presses Retry on a dive whose run failed, or ended with no question and no dive | The same |
| `· dive <n> · dropped` | The user discards a dive, settles its review, or bins the dive it is nested in, or an agent removes its item | Written to `server.log` and dropped |

- A dive's messages go one at a time, in the order the user wrote them. Nothing is sent past one that failed.
- The app doesn't read the status before it sends. After a send that succeeds it asks for one status reading at once.
- A send the app was making when it stopped reads as not sent when it starts again. T3 may have that message already, so Retry can deliver it twice. The skill has the agent end a turn that repeats the one before it.
- `server.log` is in the app's home. A failed send is written there however the app was started.
- The settled and dropped messages have the agent settle its own T3 thread. The CLI has no command that settles one.
- A chain's disposable thread is sent nothing after its first message. A settle sends it nothing and Bring back changes nothing, so the user settles it in T3.

Observed on 2026-11-21: all three agents, the Codex one included, found T3's thread-organize tool and called its settle action on their own thread. `thread show` then read `settled: true` with a `settledAt` time, and `archived` stayed `false`.

Observed on 2026-11-21, in one run of the bridge itself against the real T3: `send` to an idle thread exited 0 in about 0.4 s, and the bridge read it as sent. M12: a send to a thread its agent had settled was taken the same way. The thread read `settled: false` at once and ran the message as its next turn. So a settled thread that is sent a message is not settled again until its agent settles it, which is why the settled and dropped messages both have the agent settle its thread. `npm run verify:1` runs the bridge against the fake T3 only.

## Measured for dives

Taken on 2026-11-21 against `t3 v0.1.12-nightly.20261120.5009`, with four real threads. M12 and M13 come from a fifth, which the bridge itself started. Each fact is used where its number appears above.

| # | What was measured |
|---|---|
| M1 | `t3 thread start --title <t> --json . -` answers `{ "threadId", "projectId", "runId" }` in 0.6 to 0.8 s. A thread id has the form `mcp:<uuid>`. The run id is there at once. |
| M2 | The first `thread show` after a start reads `status: "preparing"`, with `activeRunId` and `latestRunId` both naming run 1. About 5.6 s later it reads `"running"` with the same ids. |
| M3 | When the agent's reply is in, the status reads `"waiting"` for about 0.9 s with `activeRunId` still set. Then it reads `"completed"` with `activeRunId: null`, and `latestRunId` still names that run. |
| M4 | `send` to an idle thread prints `Sent.` and exits 0 in about 0.4 s. A `show` 0.4 s later reads `"running"` with both ids naming the new run. |
| M5 | `send` to a busy thread prints `Queued.` The queued run becomes the active one within about 0.9 s of the run before it ending, and no reading between the two has `activeRunId: null`. |
| M6 | In every reading taken, `activeRunId: null` meant that no run was running and none was queued. |
| M7 | `thread show` for an id T3 does not have exits 1 with `Thread <id> is no longer available.` `thread send` to it exits 1 with `Thread <id> was not found.` |
| M8 | A thread started with `.` from a T3 worktree folder of the project ran in the project's own folder, and not in that worktree. This is inferred from the commit each agent named. |
| M9 | Agents on three models each found T3's thread-organize tool and settled their own thread. `show` read `settled: true` once that turn ended. |
| M10 | The first reply was readable 10.7 to 15.4 s after the start on a trivial turn, of which about 6 s was `preparing`. A reply to a message sent to an idle thread was readable 2 to 8 s after the send. |
| M11 | `pendingRequestCount` was 0 in every reading. |
| M12 | `send` to a thread its agent had settled exits 0. A `show` 0.5 s later reads `settled: false` and `"running"` on a new run. The agent settled the thread again when the message asked it to. |
| M13 | The bridge's own `start`, `link`, `status` and `send` were run once against the real T3. The start answered in 1.0 s and each send in 0.4 s, and every status reading parsed. `status` read a made-up id as gone, and `send` to it failed with `Thread <id> was not found.` |

Not measured:

- A send while the thread prepares. The app sends the user's early words then, and either way `activeRunId` stays set.
- A run that fails. The app expects the status `failed` with `activeRunId: null`. Another idle word reads as a run that stopped, with the same buttons.
- `--messages 0`. The app keeps `--messages 1`.
- How long T3 takes to refuse a start from a folder it doesn't know.

`test/fake-t3/fake-t3.mjs` models M1 to M7. Nothing in it moves by itself: a run changes only when a command or a helper of `test/fake-t3/control.mjs` changes it.

## `t3 thread list [--project <id|path>] [--json]`

Not used by the app.

Observed: with no `--project` it lists the threads of the project the current folder is in, newest first. `--json` prints an array whose rows have `threadId`, `projectId`, `title`, `link`, `status`, `latestRunId`, `createdAt`, `updatedAt` and the fields the app doesn't use from `show`. A row has no `activeRunId`, `pendingRequestCount`, `worktreePath` or `branch`. A project with no threads prints `[]`, so the list can't give the project id of a folder that has never had a thread.

It is recorded because it is the only read that names a folder's T3 project without starting a thread.

## What the CLI doesn't offer

- **No push.** There is no stream or watch command, so following a thread means polling `thread show`. The app follows no review thread. It polls a dive's thread for its status, and only while the dive is in progress.
- **No list of projects.** `t3 project` has `add`, `remove` and `rename`. A review's project is therefore a folder the user picks, and the app names it after the repo.
- **No close or settle for a thread.** `t3 thread` has `list`, `start`, `send` and `show`. Closing a thread in the window changes the app's own record and never touches T3. Settling a review asks each thread's agent, through `send`, to settle its own thread. Observed on 2026-11-21: the CLI still has no settle command, and an agent asked through `send` settled its own thread with T3's thread-organize tool.

## Environment

Observed: an agent running in T3 gets `T3CODE_THREAD_ID`, its own thread, and `T3CODE_CLI_PATH`, here `%USERPROFILE%\.t3\bin\t3.cmd`.

- The `review` CLI takes `--thread` from `T3CODE_THREAD_ID`.
- The bridge finds the T3 CLI at `REVIEW_T3_CLI`, then `T3CODE_CLI_PATH`, then `%USERPROFILE%\.t3\bin\t3.cmd` (`~/.t3/bin/t3` on macOS and Linux).
- T3 starts each agent with its own environment. A thread the app starts on a home other than the default is told `REVIEW_HOME` in its first message for that reason.
