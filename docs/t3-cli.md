# T3 CLI facts Review Assistant relies on

Observed on 2026-11-20 against `t3 v0.1.11-nightly.20261119.4928` (`%USERPROFILE%\.t3\bin\t3.cmd`). `src/core/bridge/t3.ts` is the only code that depends on these. Re-check them with `t3 thread <command> --help` when T3 updates.

Each fact below says how it is known. "Observed" was run or read from `--help` on that date. "Carried over" comes from Brainstorm's record of 2026-11-05 (`docs/t3-cli.md` in that repo) and was not run again, because checking it would start or message a real thread.

## `t3 thread show <thread> --json --messages N`

```json
{ "thread": { "threadId": "…", "projectId": "…", "title": "…",
              "link": "https://app.t3.codes/threads/…/…",
              "status": "running", "latestRunId": "run:thread:…:ordinal:1", "activeRunId": "run:thread:…:ordinal:1",
              "pendingRequestCount": 0, "worktreePath": null, "branch": "master", "archived": false, "settled": false },
  "messages": [ { "role": "assistant", "runId": "run:thread:…:ordinal:1", "text": "…" } ] }
```

Fields the bridge reads:

- `thread.threadId`, `thread.projectId`, `thread.title` and `thread.link`. The link opens the thread in T3, and the window shows it as Open in T3.
- `thread.status`. Observed: `running`. Carried over: `completed`, `failed`, and `waiting` for an idle thread whose run finished, which the bridge reads as `completed`. `starting` and `preparing` appear while a new run spins up, and the bridge reads them as `unknown`.
- `thread.activeRunId`, null when idle, and `thread.latestRunId`. Together they tell a finished run from a message queued as the next turn.
- `thread.pendingRequestCount`. Above 0 means the agent is waiting for an answer.
- `thread.worktreePath` and `thread.branch`. Observed: `null` and `"master"` for a thread running in the project folder. The bridge reads a missing, null or empty value as null.
- `messages[].role`, `runId` and `text`. Observed roles: `user` and `assistant`. The bridge reads any other role as `other`.

The thread object carries more that the bridge ignores: `createdBy`, `creationSource`, `model`, `providerInstanceId`, `runtimeMode`, `interactionMode`, `runCount`, `itemCount`, `pinned`, `snoozed`, `snoozedUntil`, `settledAt`, `blockedOnThreadWait`, `pendingBackgroundTasks`, `parentThreadId`, `relationshipToParent`, the pull request fields, `createdAt` and `updatedAt`.

The messages hold text only. There is no tool activity in them, which is why an agent says what it is doing with `review note`.

Observed: a missing or deleted thread exits 1 and prints `Thread <id> is no longer available.` The bridge matches `is no longer available` and reports the thread as missing. Any other failure is a failed check, and the window keeps the last snapshot it saw.

## `t3 thread start [flags] <project> <message|->`

Observed from `--help`: it starts a thread in a project and prints its id. `<project>` is a project id or a path inside the project, such as `.`, and `-` reads the message from stdin.

- `--title <t>` names the thread. Without it the title is the message's first line.
- `--worktree <base-ref>` runs the thread in a new git worktree based on that branch, tag or commit, and `--branch <name>` names that worktree's branch. Without `--worktree` the thread runs in the project folder.
- `--provider <id>`, `--model <slug>` and `--option id=value` choose the agent. The model defaults to the project's.
- `--wait` waits for the reply. It exits 1 if the run fails and 2 if the agent waits for an answer.
- `--json` prints JSON. Carried over: the shape is `{ "threadId": "…", "projectId": "…", "runId": "…" | null }`.
- `--base-dir <dir>` picks another T3 data directory, like `T3CODE_HOME`.

Review Assistant runs this, with the repo's main checkout as the working directory and the first message on stdin:

```
t3 thread start --title "<safe title>" [--worktree <tip> --branch review/<review>/<item>-<n>] --json . -
```

- The project is `.`, so no path reaches the command line. Rob's words travel on stdin.
- The title goes on the command line, so `safeTitle` in the bridge keeps only letters, digits, spaces and `,.'()?+=/_-`, cuts it to 80 characters and quotes it.
- `--worktree` and `--branch` take ref names, which the bridge checks against `REF_PATTERN` in `src/core/types.ts` first.
- It never passes `--wait`. The tracker follows the thread with `thread show`.
- The bridge reads only `threadId` from the answer.
- It allows 15 s for a start in the project folder and 120 s for one that makes a worktree, since T3 checks the repo out first.

Not yet observed against a real T3: `--worktree` together with `--branch`, a branch name with slashes in it, and what a start prints when the branch already exists. `npm run verify:1` covers the command line against the fake T3 only.

## `t3 thread send <thread> <message|->`

Observed from `--help`: a busy thread gets the message as its next turn, and nothing is interrupted. `--wait` exits 1 if the run fails and 2 if the agent waits for an answer. Review Assistant sends a follow-up without `--wait`, with the message on stdin (`-`).

## `t3 thread list [--project <id|path>] [--json]`

Observed: with no `--project` it lists the threads of the project the current folder is in, newest first. `--json` prints an array whose rows have `threadId`, `projectId`, `title`, `link`, `status`, `latestRunId`, `createdAt`, `updatedAt` and the fields `show` ignores. A row has no `activeRunId`, `pendingRequestCount`, `worktreePath` or `branch`. A project with no threads prints `[]`, so the list can't give the project id of a folder that has never had a thread.

The bridge doesn't call it in v0.1. It is recorded because it is the only read that names a folder's T3 project without starting a thread.

## What the CLI doesn't offer

- **No push.** There is no stream or watch command, so the tracker polls `thread show`: every 3 s for a busy thread and every 20 s for an idle one.
- **No list of projects.** `t3 project` has `add`, `remove` and `rename`. A review's project is therefore a folder Rob picks, and the app names it after the repo.
- **No close or archive for a thread.** `t3 thread` has `list`, `start`, `send` and `show`. Closing a thread in the window changes the app's own record and never touches T3.

## Environment

Observed: an agent running in T3 gets `T3CODE_THREAD_ID`, its own thread, and `T3CODE_CLI_PATH`, here `%USERPROFILE%\.t3\bin\t3.cmd`.

- The `review` CLI takes `--thread` from `T3CODE_THREAD_ID`.
- The bridge finds the T3 CLI at `REVIEW_T3_CLI`, then `T3CODE_CLI_PATH`, then `%USERPROFILE%\.t3\bin\t3.cmd` (`~/.t3/bin/t3` on macOS and Linux).
- T3 starts each agent with its own environment. A thread the app starts on a home other than the default is told `REVIEW_HOME` in its first message for that reason.
