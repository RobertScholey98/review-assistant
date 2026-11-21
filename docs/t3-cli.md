# T3 CLI facts Review Assistant relies on

Observed on 2026-11-20 against `t3 v0.1.11-nightly.20261119.4928` (`%USERPROFILE%\.t3\bin\t3.cmd`), and on 2026-11-21 against `t3 v0.1.12-nightly.20261120.5009`. `src/core/bridge/t3.ts` is the only code that depends on these. Re-check them with `t3 thread <command> --help` when T3 updates.

Each fact below says how it is known. "Observed" was run or read from `--help` on 2026-11-20. "Observed on 2026-11-21" was seen in the run described next. "Carried over" comes from Brainstorm's record of 2026-11-05 (`docs/t3-cli.md` in that repo) and was not checked again.

The run of 2026-11-21 used three real threads. Each was started with `t3 thread start --title <t> --json . -` from a worktree folder of this repo, one with no model flags and two with `--provider`, `--model` and `--option`. Each was then sent one message with `t3 thread send <id> -`, and read with `t3 thread show <id> --json --messages 6`.

## What the app uses

The bridge runs three commands:

1. `t3 thread start`, when Rob starts a thread. It starts the thread and prints its id.
2. `t3 thread show`, for a thread's link. It runs right after a start that succeeded, when an agent attaches its own thread with `review new --thread`, and again each time the app starts for a thread that still has no link.
3. `t3 thread send`, when Rob settles a review. It runs once for each T3 thread the settle closes, and tells that thread the review is settled.

The first two are all the app asks T3 about a thread, and the third is the one thing it tells a thread after the first message. It follows the thread's branch in git, and Rob follows the thread in T3.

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

- The project is `.`, so no path reaches the command line. Rob's words travel on stdin.
- The title goes on the command line, so `safeTitle` in the bridge keeps only letters, digits, spaces and `,.'()?+=/_-`, cuts it to 80 characters and quotes it.
- `--worktree` and `--branch` take ref names, which the bridge checks against `REF_PATTERN` in `src/core/types.ts` first.
- It never passes `--wait`.
- The bridge reads only `threadId` from the answer. Its pattern for a thread id takes a prefix such as `mcp:`.
- It allows 15 s for a start in the project folder and 120 s for one that makes a worktree, since T3 checks the repo out first.

The starts of 2026-11-21 passed no `--worktree`. Not yet observed against a real T3: `--worktree` together with `--branch`, a branch name with slashes in it, and what a start prints when the branch already exists. `npm run verify:1` covers those against the fake T3 only.

## `t3 thread show <thread> --json --messages N`

Used by the app for each thread it starts or an agent attaches, as `t3 thread show <id> --json --messages 1`. It runs once for a thread whose link it gets, and again each time the app starts for a thread that still has none.

```json
{ "thread": { "threadId": "…", "projectId": "…", "title": "…",
              "link": "https://app.t3.codes/threads/…/…",
              "status": "running", "latestRunId": "run:thread:…:ordinal:1", "activeRunId": "run:thread:…:ordinal:1",
              "pendingRequestCount": 0, "worktreePath": null, "branch": "master", "archived": false, "settled": false },
  "messages": [ { "role": "assistant", "runId": "run:thread:…:ordinal:1", "text": "…" } ] }
```

The bridge reads one field, `thread.link`. The link opens the thread in T3. The app stores it on the thread's row, and the window shows it as Open in T3.

- The call gets 15 s.
- The link counts only when it is an `http://` or `https://` address. A call that fails, times out, or prints anything other than JSON with such a `thread.link` gives the thread no link. The start still counts, and the thread's line has no Open in T3.
- The app asks again each time it starts. It takes each thread that has a T3 id and no link, one at a time, and leaves out settled reviews and threads it stores as closed. It doesn't ask again while it runs.
- `thread start` doesn't print the link, which is why this call exists.

The rest of what `show` prints is not used by the app:

- `thread.threadId`, `thread.projectId` and `thread.title`.
- `thread.status`. Observed: `running`. Observed on 2026-11-21: `preparing` for about 6 s after the start, then `running`. After the run ended it read `waiting` for a second or so on two of the three threads, then `completed`. Carried over: `failed`, and `starting` while a new run spins up. Brainstorm's record also had `waiting` as the status of an idle thread whose run finished, and in this run that status gave way to `completed`.
- `thread.activeRunId`, null when idle, and `thread.latestRunId`. Together they tell a finished run from a message queued as the next turn. Observed on 2026-11-21: `activeRunId` was null once the run had ended.
- `thread.settled`, `thread.settledAt` and `thread.archived`. Observed on 2026-11-21: once a thread's agent had settled it, `settled` read `true` with a `settledAt` time, and `archived` stayed `false`.
- `thread.pendingRequestCount`. Above 0 means the agent is waiting for an answer.
- `thread.worktreePath` and `thread.branch`. Observed: `null` and `"master"` for a thread running in the project folder.
- `messages[].role`, `runId` and `text`. Observed roles: `user` and `assistant`. The messages hold text only, with no tool activity in them.
- `createdBy`, `creationSource`, `model`, `providerInstanceId`, `runtimeMode`, `interactionMode`, `runCount`, `itemCount`, `pinned`, `snoozed`, `snoozedUntil`, `blockedOnThreadWait`, `pendingBackgroundTasks`, `parentThreadId`, `relationshipToParent`, the pull request fields, `createdAt` and `updatedAt`.

Observed: a missing or deleted thread exits 1 and prints `Thread <id> is no longer available.`

## `t3 thread send <thread> <message|->`

Used by the app, for the settled message only.

Observed from `--help`: a busy thread gets the message as its next turn, and nothing is interrupted. `--wait` exits 1 if the run fails and 2 if the agent waits for an answer. `-` reads the message from stdin.

Observed on 2026-11-21: `t3 thread send <id> -` with the message on stdin printed `Sent.` and exited 0 in about 0.4 s. `thread show` read `running` within a second, and the thread ran the message as its next turn.

Review Assistant runs this once for each T3 thread that settling a review closes, with the message on stdin:

```
t3 thread send <thread id> -
```

- The id goes on the command line, so the bridge checks it against the thread id pattern first. The message travels on stdin.
- It never passes `--wait`, so it doesn't wait for the agent's reply.
- The call gets 15 s. It counts as sent when the command exits 0, and the bridge reads nothing it prints.
- A send that fails or times out is written to `server.log` in the app's home, however the app was started, and dropped. Nothing sends it again.
- The message's first line ends `· settled`, and the skill has the agent settle its own T3 thread. The CLI has no command that settles one.

Observed on 2026-11-21: all three agents, the Codex one included, found T3's thread-organize tool and called its settle action on their own thread. `thread show` then read `settled: true` with a `settledAt` time, and `archived` stayed `false`.

Not yet observed against a real T3: the bridge making this call itself, and a send to a thread T3 has settled already. `npm run verify:1` runs the bridge against the fake T3 only.

## `t3 thread list [--project <id|path>] [--json]`

Not used by the app.

Observed: with no `--project` it lists the threads of the project the current folder is in, newest first. `--json` prints an array whose rows have `threadId`, `projectId`, `title`, `link`, `status`, `latestRunId`, `createdAt`, `updatedAt` and the fields the app doesn't use from `show`. A row has no `activeRunId`, `pendingRequestCount`, `worktreePath` or `branch`. A project with no threads prints `[]`, so the list can't give the project id of a folder that has never had a thread.

It is recorded because it is the only read that names a folder's T3 project without starting a thread.

## What the CLI doesn't offer

- **No push.** There is no stream or watch command, so following a thread would mean polling `thread show`. The app doesn't follow one.
- **No list of projects.** `t3 project` has `add`, `remove` and `rename`. A review's project is therefore a folder Rob picks, and the app names it after the repo.
- **No close or settle for a thread.** `t3 thread` has `list`, `start`, `send` and `show`. Closing a thread in the window changes the app's own record and never touches T3. Settling a review asks each thread's agent, through `send`, to settle its own thread. Observed on 2026-11-21: the CLI still has no settle command, and an agent asked through `send` settled its own thread with T3's thread-organize tool.

## Environment

Observed: an agent running in T3 gets `T3CODE_THREAD_ID`, its own thread, and `T3CODE_CLI_PATH`, here `%USERPROFILE%\.t3\bin\t3.cmd`.

- The `review` CLI takes `--thread` from `T3CODE_THREAD_ID`.
- The bridge finds the T3 CLI at `REVIEW_T3_CLI`, then `T3CODE_CLI_PATH`, then `%USERPROFILE%\.t3\bin\t3.cmd` (`~/.t3/bin/t3` on macOS and Linux).
- T3 starts each agent with its own environment. A thread the app starts on a home other than the default is told `REVIEW_HOME` in its first message for that reason.
