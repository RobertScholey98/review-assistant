// A stand-in for `t3 thread …`, driven by the JSON file named in REVIEW_FAKE_T3_STATE:
// { "fail": false | true | ["show", "start"],
//   "hold": ["start"],  commands that wait, before doing anything, until they are no longer listed
//   "garble": ["show"],  commands that exit 0 having printed something that is not JSON
//   "projects": ["C:\\repo"],  folders that are T3 projects; when absent, every folder is one
//   "createBranches": true,  a start with --worktree makes its branch in the repo, as T3's worktree does
//   "everyThreadWorktree": true,  a start with no --worktree gets a worktree too, as a project whose default makes one
//   "threads": { "<threadId>": { "projectId", "title", "status", "activeRunId", "latestRunId", "pendingRequestCount",
//                               "messages": [{ "role", "runId", "text" }], "worktreePath", "branch",
//                               "link" } },  a thread's "link" stands in for the one the fake makes up
//   "started": [{ "thread", "cwd", "title", "message", "worktree": { "base", "branch" } | null }],  newest last
//   "sent": [{ "thread", "message" }],  each message a thread got after its first, newest last
//   "refused": [{ "command", "thread", "message" }] }  each start or send "fail" refused, with the message it was given
// Nothing here moves by itself. A thread's run changes only when a command or a helper of control.mjs changes it, and
// each change is one the real T3 was measured to make: a start leaves run 1 preparing, a send to an idle thread starts
// the next run, and a send to a busy thread queues one behind the run in progress.
// Output mirrors the real shapes recorded in docs/t3-cli.md. control.mjs reads and sets this file for the verify scripts.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { replaceFile } from "./control.mjs";

const statePath = process.env.REVIEW_FAKE_T3_STATE;
if (!statePath) {
  process.stderr.write("REVIEW_FAKE_T3_STATE is not set\n");
  process.exit(1);
}

const load = () => JSON.parse(readFileSync(statePath, "utf8"));
const save = (state) => {
  writeFileSync(`${statePath}.${process.pid}.tmp`, JSON.stringify(state, null, 2));
  replaceFile(`${statePath}.${process.pid}.tmp`, statePath);
};
const fail = (message) => {
  process.stderr.write(`${message}\n`);
  process.exit(1);
};

const [group, command, ...rest] = process.argv.slice(2);
while (load().hold?.includes(command)) await new Promise((r) => setTimeout(r, 100));
const flags = new Map();
const positionals = [];
for (let i = 0; i < rest.length; i++) {
  const arg = rest[i];
  if (arg === "--json") flags.set("json", true);
  else if (arg.startsWith("--")) flags.set(arg.slice(2), rest[++i]);
  else positionals.push(arg);
}

// The real T3 takes any number of commands at once. Here two that write would each save over what the other wrote, so
// a command that writes holds a lock from its read to its exit. control.mjs takes the same lock. One left behind by a
// process that died is taken over after ten seconds.
if (command === "start" || command === "send") {
  const lock = `${statePath}.lock`;
  const giveUp = Date.now() + 10_000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      if (Date.now() > giveUp) break;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  process.on("exit", () => {
    try {
      rmdirSync(lock);
    } catch {
      // Another command took it over.
    }
  });
}

const state = load();
state.threads ??= {};
if (group !== "thread") fail(`fake t3 implements only "thread", not "${group}"`);
if (state.fail === true || (Array.isArray(state.fail) && state.fail.includes(command))) {
  if (command === "start" || command === "send") {
    const [target, message] = positionals;
    const text = message === "-" ? readFileSync(0, "utf8") : message;
    save({ ...state, refused: [...(state.refused ?? []), { command, thread: command === "send" ? target : null, message: text }] });
  }
  fail("fake t3 failure: the server is not responding");
}
if (state.garble?.includes(command)) {
  process.stdout.write("A newer t3 is out.\n");
  process.exit(0);
}

const threadJson = (id, t) => ({
  threadId: id,
  projectId: t.projectId,
  title: t.title ?? "Fake thread",
  link: t.link ?? `https://app.t3.codes/threads/fake/${id}`,
  createdBy: "user",
  status: t.status ?? "completed",
  latestRunId: t.latestRunId ?? null,
  activeRunId: t.activeRunId ?? null,
  pendingRequestCount: t.pendingRequestCount ?? 0,
  pendingBackgroundTasks: t.pendingBackgroundTasks,
  worktreePath: t.worktreePath ?? null,
  branch: t.branch ?? null,
  archived: false,
  settled: false,
  createdAt: t.createdAt ?? "2026-01-01T00:00:00.000Z",
  updatedAt: t.createdAt ?? "2026-01-01T00:00:00.000Z",
});

const runId = (id, ordinal) => `run:${id}:ordinal:${ordinal}`;

const inside = (folder, root) => {
  const [f, r] = [resolve(folder).toLowerCase(), resolve(root).toLowerCase()];
  return f === r || f.startsWith(r + sep);
};

switch (command) {
  case "show": {
    const [id] = positionals;
    const t = state.threads[id];
    if (t === undefined) fail(`Thread ${id} is no longer available.`);
    const count = Number(flags.get("messages") ?? 20);
    process.stdout.write(JSON.stringify({ thread: threadJson(id, t), messages: (t.messages ?? []).slice(-count) }));
    break;
  }
  case "start": {
    // `thread start [--title <t>] [--worktree <base> --branch <name>] --json . -`: the project is the folder the CLI
    // runs in, and the first message comes from stdin.
    const [project, message] = positionals;
    const cwd = process.cwd();
    const folder = project === "." ? cwd : resolve(project);
    if (Array.isArray(state.projects) && !state.projects.some((root) => inside(folder, root))) {
      fail(`No T3 Code project matches '${project}'. Pass a project id or a path inside a project.`);
    }
    const text = message === "-" ? readFileSync(0, "utf8") : message;
    const worktree = flags.has("worktree") ? { base: flags.get("worktree"), branch: flags.get("branch") ?? null } : null;
    if (worktree !== null && worktree.branch === null) fail("--branch is required with --worktree in the fake t3");
    if (worktree !== null && state.createBranches) {
      try {
        execFileSync("git", ["branch", worktree.branch, worktree.base], { cwd: folder, stdio: "pipe" });
      } catch (e) {
        fail(`couldn't make the worktree's branch: ${String(e.stderr ?? e.message).trim()}`);
      }
    }
    const n = (state.started ?? []).length + 1;
    const id = `5a000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const title = flags.get("title") ?? text.split(/\r?\n/)[0];
    state.threads[id] = {
      projectId: state.projectId ?? "fake-project", title, status: "preparing", activeRunId: runId(id, 1), latestRunId: runId(id, 1), runCount: 1, pendingRequestCount: 0,
      messages: [{ role: "user", runId: runId(id, 1), text }], createdAt: new Date().toISOString(),
      worktreePath: worktree === null && !state.everyThreadWorktree ? null : join(folder, ".fake-worktrees", String(n)), branch: worktree?.branch ?? null,
    };
    state.started = [...(state.started ?? []), { thread: id, cwd: folder, title, message: text, worktree }];
    save(state);
    process.stdout.write(flags.get("json") ? JSON.stringify({ threadId: id, projectId: state.projectId ?? "fake-project", runId: runId(id, 1) }) : `Started ${id}.\n`);
    break;
  }
  case "send": {
    // `thread send <thread> -`: one more message for a thread that exists, from stdin.
    const [id, message] = positionals;
    const t = state.threads[id];
    if (t === undefined) fail(`Thread ${id} was not found.`);
    const text = message === "-" ? readFileSync(0, "utf8") : message;
    // T3 has made the run for a message by the time send returns: active at once on an idle thread, queued on a busy one.
    const busy = (t.activeRunId ?? null) !== null;
    t.runCount = (t.runCount ?? 0) + 1;
    t.latestRunId = runId(id, t.runCount);
    if (!busy) {
      t.activeRunId = t.latestRunId;
      t.status = "running";
    }
    t.messages = [...(t.messages ?? []), { role: "user", runId: t.latestRunId, text }];
    state.sent = [...(state.sent ?? []), { thread: id, message: text }];
    save(state);
    process.stdout.write(busy ? "Queued.\n" : "Sent.\n");
    break;
  }
  default:
    fail(`fake t3 does not implement "thread ${command}"`);
}
