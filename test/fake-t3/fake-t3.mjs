// A stand-in for `t3 thread …`, driven by the JSON file named in REVIEW_FAKE_T3_STATE:
// { "fail": false | true | ["show", "start"],
//   "hold": ["start"],  commands that wait, before doing anything, until they are no longer listed
//   "garble": ["show"],  commands that exit 0 having printed something that is not JSON
//   "projects": ["C:\\repo"],  folders that are T3 projects; when absent, every folder is one
//   "createBranches": true,  a start with --worktree makes its branch in the repo, as T3's worktree does
//   "threads": { "<threadId>": { "projectId", "title", "status", "activeRunId", "latestRunId", "pendingRequestCount",
//                               "messages": [{ "role", "runId", "text" }], "worktreePath", "branch",
//                               "link" } },  a thread's "link" stands in for the one the fake makes up
//   "started": [{ "thread", "cwd", "title", "message", "worktree": { "base", "branch" } | null }],  newest last
//   "sent": [{ "thread", "message" }] }  each message a thread got after its first, newest last
// Output mirrors the real shapes recorded in docs/t3-cli.md. control.mjs reads and sets this file for the verify scripts.
import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

const statePath = process.env.REVIEW_FAKE_T3_STATE;
if (!statePath) {
  process.stderr.write("REVIEW_FAKE_T3_STATE is not set\n");
  process.exit(1);
}

const load = () => JSON.parse(readFileSync(statePath, "utf8"));
const save = (state) => {
  writeFileSync(`${statePath}.${process.pid}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${statePath}.${process.pid}.tmp`, statePath);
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

const state = load();
state.threads ??= {};
if (group !== "thread") fail(`fake t3 implements only "thread", not "${group}"`);
if (state.fail === true || (Array.isArray(state.fail) && state.fail.includes(command))) fail("fake t3 failure: the server is not responding");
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
  worktreePath: t.worktreePath ?? null,
  branch: t.branch ?? null,
  archived: false,
  settled: false,
  createdAt: t.createdAt ?? "2026-01-01T00:00:00.000Z",
  updatedAt: t.createdAt ?? "2026-01-01T00:00:00.000Z",
});

const findThread = (id) => {
  const t = state.threads[id];
  if (t === undefined) fail(`Thread ${id} is no longer available.`);
  return t;
};

const inside = (folder, root) => {
  const [f, r] = [resolve(folder).toLowerCase(), resolve(root).toLowerCase()];
  return f === r || f.startsWith(r + sep);
};

switch (command) {
  case "show": {
    const [id] = positionals;
    const t = findThread(id);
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
      projectId: state.projectId ?? "fake-project", title, status: "completed", activeRunId: null, latestRunId: null, pendingRequestCount: 0,
      messages: [{ role: "user", runId: null, text }], createdAt: new Date().toISOString(),
      worktreePath: worktree === null ? null : join(folder, ".fake-worktrees", String(n)), branch: worktree?.branch ?? null,
    };
    state.started = [...(state.started ?? []), { thread: id, cwd: folder, title, message: text, worktree }];
    save(state);
    process.stdout.write(flags.get("json") ? JSON.stringify({ threadId: id, projectId: state.projectId ?? "fake-project", runId: null }) : `Started ${id}.\n`);
    break;
  }
  case "send": {
    // `thread send <thread> -`: one more message for a thread that exists, from stdin.
    const [id, message] = positionals;
    const t = findThread(id);
    const text = message === "-" ? readFileSync(0, "utf8") : message;
    t.messages = [...(t.messages ?? []), { role: "user", runId: null, text }];
    state.sent = [...(state.sent ?? []), { thread: id, message: text }];
    save(state);
    process.stdout.write(`Sent to ${id}.\n`);
    break;
  }
  default:
    fail(`fake t3 does not implement "thread ${command}"`);
}
