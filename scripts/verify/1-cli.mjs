// npm run verify:1 — the built CLI and the headless server against a temp repo and the fake T3, end to end: an agent
// writes a review, Rob starts a thread from an item, the agent commits on its branch, the review follows git alone, and
// Rob settles it and brings it back. Prints VERIFIED or exits non-zero with what failed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initFakeT3 } from "../../test/fake-t3/control.mjs";
import { cli, cliJson, commit, commitOnBranch, git, initRepo, mockPng, readJson, removeQuietly, requireBuilt, root, runEnv, startHeadless, tempDir, uiClient, write } from "../lib/harness.mjs";

requireBuilt("dist/cli/main.js", "dist/server/headless.js");

const home = tempDir("review-verify-home-");
const work = tempDir("review-verify-work-");
const statePath = join(work, "t3-state.json");
const repo = initRepo(join(work, "repo"));
const env = runEnv(home, statePath);
const t3 = initFakeT3(statePath, { createBranches: true });
const AGENT = "5a000000-0000-4000-8000-0000000000aa";

let failures = 0;
function check(what, ok, detail = "") {
  if (ok) return console.log(`ok    ${what}`);
  failures += 1;
  console.log(`FAIL  ${what}${detail === "" ? "" : `\n      ${String(detail).split("\n").join("\n      ")}`}`);
}
const said = (out) => `exit ${out.code}\n${out.stdout}${out.stderr}`;

let server = null;
let stray = null;
try {
  // ---- a repo with a base and a tip that really differ ----
  write(repo, "src/app.ts", "export const a = 1;\nexport const b = 2;\n");
  write(repo, "src/helper.ts", "export const help = () => 'help';\n");
  write(repo, "legacy.txt", "going away\n");
  commit(repo, "base");
  git(repo, "checkout", "-q", "-b", "feature");
  write(repo, "src/app.ts", "export const a = 1;\nexport const b = 20;\nexport const c = 3;\n");
  write(repo, "src/added.ts", "export const added = true;\n");
  git(repo, "rm", "-q", "legacy.txt");
  commit(repo, "feature work");

  server = await startHeadless(env);
  const ui = uiClient(server);

  // ---- an agent writes the review ----
  const bare = cli(env, []);
  check("no command prints the usage and exits 2", bare.code === 2 && bare.stdout.includes("review commit"), said(bare));

  const made = cliJson(env, ["new", "--title", "Feature work", "--base", "main", "--tip", "feature", "--thread", AGENT, "--project", repo]);
  check("review new makes a review with the calling thread on it", made.result.ok && made.result.data.thread === 1, JSON.stringify(made.result));
  const id = made.result.data.review.id;

  const badRef = cli(env, ["new", "--title", "X", "--base", "main", "--tip", "no-such", "--project", repo]);
  check("review new refuses a ref the repo doesn't have, exit 1", badRef.code === 1 && badRef.stderr.includes("git_unavailable"), said(badRef));

  const listed = cli(env, ["list", "--project", repo]);
  check("review list shows it", listed.code === 0 && listed.stdout.includes(id) && listed.stdout.includes("feature against main"), said(listed));

  const copy = join(work, "copy");
  const pulled = cli(env, ["pull", id, "--out", copy]);
  check("review pull writes an empty working copy with its guide", pulled.code === 0 && existsSync(join(copy, "GUIDE.md")) && readJson(join(copy, "review.json")).review === id, said(pulled));

  const nothing = cli(env, ["commit", id, "--from", copy]);
  check("committing it untouched changes nothing, and says the review is empty", nothing.code === 0 && nothing.stdout.includes("empty_review") && nothing.stdout.includes("nothing changed"), said(nothing));

  const shot = mockPng(64, 40, "#f6f5f2", [{ x: 0, y: 0, w: 64, h: 8, fill: "#0b7570" }]);
  writeFileSync(join(copy, "review.json"), JSON.stringify({ ...readJson(join(copy, "review.json")), chapters: [{ n: 1, title: "Core", blurb: "The app's own code." }], items: ["app-constants", "added-flag"] }, null, 2));
  write(copy, "items/app-constants/item.json", JSON.stringify({ chapter: 1, title: "b is 20, and c arrives", summary: "Two constants changed.", visible: true, files: ["src/app.ts"], shots: [{ label: "Settings", after: "after.png" }] }));
  writeFileSync(join(copy, "items", "app-constants", "after.png"), shot);
  write(copy, "items/added-flag/item.json", JSON.stringify({ chapter: 1, title: "A flag is added", sumary: "typo", files: ["src/added.ts"] }));

  const invalid = cli(env, ["validate", id, "--from", copy]);
  check("review validate reports a misspelt field by file, exit 1", invalid.code === 1 && invalid.stderr.includes("items/added-flag/item.json") && invalid.stderr.includes("invalid_item"), said(invalid));
  write(copy, "items/added-flag/item.json", JSON.stringify({ chapter: 1, title: "A flag is added", summary: "A new file exports a flag.", files: ["src/added.ts"] }));

  const valid = cli(env, ["validate", id, "--from", copy]);
  check("review validate says what a commit would do", valid.code === 0 && valid.stdout.includes("ok: would create added-flag, app-constants"), said(valid));
  check("validate wrote nothing", (await ui.view(id)).items.length === 0);

  const committed = cli(env, ["commit", id, "--from", copy, "--thread", AGENT, "--note", "First chapter"]);
  check("review commit creates the items", committed.code === 0 && committed.stdout.includes("created added-flag, app-constants") && committed.stdout.includes("chapters updated"), said(committed));
  const replay = cli(env, ["commit", id, "--from", copy, "--thread", AGENT]);
  check("committing again changes nothing", replay.code === 0 && replay.stdout.includes("nothing changed; 2 items unchanged"), said(replay));

  // ---- words that run long, or read like a machine, are warned about and taken all the same ----
  const wordy = "A new file exports a flag. It is true. Nothing reads it yet. Tests will leverage it soon.";
  write(copy, "items/added-flag/item.json", JSON.stringify({ chapter: 1, title: "A flag is added", summary: wordy, files: ["src/added.ts"] }));
  const warned = cli(env, ["validate", id, "--from", copy]);
  check(
    "review validate warns about a summary over its limit and a banned word, and exits 0",
    warned.code === 0 &&
      warned.stdout.includes("items/added-flag/item.json#/summary: warning over_limit: the summary is 4 sentences, over the limit of 3; cut it, or split the item") &&
      warned.stdout.includes('items/added-flag/item.json#/summary: warning style: "leverage" is a banned word; use a plain one') &&
      warned.stdout.includes("ok: would rewrite added-flag"),
    said(warned),
  );
  const taken = cli(env, ["commit", id, "--from", copy, "--thread", AGENT]);
  check("review commit prints the same warnings and commits the item", taken.code === 0 && taken.stdout.includes("warning over_limit:") && taken.stdout.includes("warning style:") && taken.stdout.includes("rewrote added-flag"), said(taken));
  check("the committed words are the ones warned about", (await ui.item(id, "added-flag")).content.summary === wordy);

  let view = await ui.view(id);
  check("the window reads the items in review.json's order", view.items.map((i) => i.id).join() === "app-constants,added-flag", JSON.stringify(view.items.map((i) => i.id)));
  check("the file map is read from git, with the file no item covers", view.files.map((f) => `${f.path}:${f.items.length}`).join() === "legacy.txt:0,src/added.ts:1,src/app.ts:1", JSON.stringify(view.files));
  const item = await ui.item(id, "app-constants");
  const stored = await fetch(`${server.origin}/v1/ui/blobs/${item.content.shots[0].after.blob}`, { headers: { authorization: `Bearer ${server.uiToken}` } });
  check("the screenshot was uploaded whole", Buffer.from(await stored.arrayBuffer()).equals(shot));

  const context = cli(env, ["context", id, "--thread", AGENT]);
  check("review context names the thread's job and what is uncovered", context.code === 0 && context.stdout.includes("thread 1 · generate") && context.stdout.includes("uncovered files: 1") && context.stdout.includes("  legacy.txt"), said(context));

  // ---- a reading order: the groups to read the items in, and why each group belongs together ----
  const manifestFile = join(copy, "review.json");
  const withPath = (path) => writeFileSync(manifestFile, JSON.stringify({ ...readJson(manifestFile), path }, null, 2));
  const noOrder = cli(env, ["context", id, "--thread", AGENT]);
  check("review context says a review has no reading order yet", noOrder.code === 0 && noOrder.stdout.includes("\nreading order: none yet\n"), said(noOrder));

  withPath([{ why: "Why the constants changed at all", items: ["app-constants", "added-flag"] }]);
  const longWhy = cli(env, ["validate", id, "--from", copy]);
  check(
    "review validate refuses a why over five words, with a pointer into review.json, exit 1",
    longWhy.code === 1 && longWhy.stderr.includes("review.json#/path/0/why: error invalid_path: the why is 6 words, over the limit of 5; cut it"),
    said(longWhy),
  );
  withPath([{ why: "The constants", items: ["app-constants", "no-such-item"] }]);
  const noSuchItem = cli(env, ["commit", id, "--from", copy, "--thread", AGENT]);
  check(
    "review commit refuses a group that names an item the review doesn't have, and writes nothing",
    noSuchItem.code === 1 &&
      noSuchItem.stderr.includes("review.json#/path/0/items/1: error invalid_path: the review has no item no-such-item, and this working copy adds none; name an item the review has, or take it out") &&
      (await ui.view(id)).path === null,
    said(noSuchItem),
  );

  withPath([{ why: "The constants", items: ["app-constants"] }]);
  const partial = cli(env, ["commit", id, "--from", copy, "--thread", AGENT, "--note", "The reading order"]);
  check(
    "review commit takes a reading order, and warns about the item no group names",
    partial.code === 0 &&
      partial.stdout.includes("review.json#/path: warning unplaced_item: no group of the reading order names added-flag; add it to a group of review.json's path") &&
      partial.stdout.includes("reading order updated"),
    said(partial),
  );
  const placedView = await ui.view(id);
  check(
    "the window reads the groups, and the item left out of them",
    JSON.stringify(placedView.path) === JSON.stringify({ groups: [{ why: "The constants", items: ["app-constants"] }], unplaced: ["added-flag"] }),
    JSON.stringify(placedView.path),
  );
  const someOrder = cli(env, ["context", id, "--thread", AGENT]);
  check("review context counts the groups and names the item not placed", someOrder.code === 0 && someOrder.stdout.includes("\nreading order: 1 group\n  not placed: added-flag\n"), said(someOrder));

  const repulled = join(work, "repulled");
  const pulledAgain = cli(env, ["pull", id, "--out", repulled]);
  check(
    "review pull writes the reading order back into review.json",
    pulledAgain.code === 0 && JSON.stringify(readJson(join(repulled, "review.json")).path) === JSON.stringify([{ why: "The constants", items: ["app-constants"] }]),
    said(pulledAgain),
  );
  const kept = cli(env, ["commit", id, "--from", repulled, "--thread", AGENT]);
  check("committing what pull wrote changes nothing, and still names the item not placed", kept.code === 0 && kept.stdout.includes("warning unplaced_item:") && kept.stdout.includes("nothing changed; 2 items unchanged"), said(kept));

  const foreign = join(work, "foreign");
  write(foreign, "notes.md", "mine\n");
  const refused = cli(env, ["pull", id, "--out", foreign]);
  check("review pull refuses a directory that holds something else, exit 2", refused.code === 2 && readFileSync(join(foreign, "notes.md"), "utf8") === "mine\n", said(refused));

  // ---- Rob starts a thread from an item, and the agent works in it ----
  view = await ui.act(id, { kind: "start_thread", scope: { kind: "item", item: "app-constants" }, message: "Why is b 20? Make it 42.", mode: "worktree" });
  view = await ui.until(id, (v) => v.threads[0]?.link != null, "T3 to start the thread and say where it is");
  const thread = view.threads[0];
  const started = t3.started().at(-1);
  const branch = `review/${id}/app-constants-2`;
  check("the thread starts in the repo, in a worktree of the tip", started.cwd.toLowerCase() === repo.toLowerCase() && started.worktree?.base === "feature" && started.worktree?.branch === branch, JSON.stringify(started));
  check("its first message is the marker, Rob's words and how to begin", started.message.startsWith(`[review] review ${id} · thread 2 · item app-constants\nWhy is b 20? Make it 42.\n\nHandle with the use-review skill: run \`review context ${id}\`.`), started.message);
  check("the message names this run's home, since it isn't the default", started.message.includes(`Set REVIEW_HOME=${home}`), started.message);
  check(
    "the item is in a thread that owns a branch with no commits yet",
    thread.phase.kind === "started" && thread.branch === branch && thread.work?.state === "empty" && view.items[0].status === "thread",
    JSON.stringify([thread.phase, thread.branch, thread.work, view.items[0].status]),
  );
  check("the thread has the link T3 gave for it", thread.link === `https://app.t3.codes/threads/fake/${thread.thread}`, String(thread.link));
  const counted = cli(env, ["list", "--project", repo]);
  check("review list counts the open threads", counted.code === 0 && counted.stdout.includes("2 open threads"), said(counted));

  // From here T3 answers nothing. The app has asked all it asks about this thread, and everything below comes from its own rows and git.
  t3.setFail(true);

  const agentEnv = { ...env, T3CODE_THREAD_ID: thread.thread };
  const itemContext = cli(agentEnv, ["context", id]);
  check(
    "inside the thread, review context finds the item and says where to commit",
    itemContext.code === 0 && itemContext.stdout.includes("thread 2 · item app-constants") && itemContext.stdout.includes(`you are on branch ${branch}`) && itemContext.stdout.includes(`review pull ${id} --item app-constants`),
    said(itemContext),
  );

  commitOnBranch(repo, branch, "b is 42", (tree) => write(tree, "src/app.ts", "export const a = 1;\nexport const b = 42;\nexport const c = 3;\n"));
  view = await ui.until(id, (v) => v.threads[0].work?.state === "ahead", "the branch's commit to show");
  const ahead = view.threads[0].work;
  check("a commit on the branch shows as ahead of the tip, with its file", ahead.ahead === 1 && ahead.files.map((f) => f.path).join() === "src/app.ts" && view.threads[0].phase.kind === "started", JSON.stringify(ahead));

  const mine = join(work, "mine");
  const one = cli(agentEnv, ["pull", id, "--item", "app-constants", "--out", mine]);
  check("review pull --item writes one item, with its image", one.code === 0 && existsSync(join(mine, "items", "app-constants", "after.png")) && !existsSync(join(mine, "items", "added-flag")), said(one));
  check("the pulled image is the one committed", readFileSync(join(mine, "items", "app-constants", "after.png")).equals(shot));
  const itemFile = join(mine, "items", "app-constants", "item.json");
  writeFileSync(itemFile, JSON.stringify({ ...readJson(itemFile), title: "b is 42, and c arrives", summary: "b is the answer now." }, null, 2));
  const rewrote = cli(agentEnv, ["commit", id, "--from", mine, "--note", "b is 42"]);
  check("the thread's commit rewrites its item", rewrote.code === 0 && rewrote.stdout.includes("rewrote app-constants"), said(rewrote));
  view = await ui.view(id);
  check("the item's words are marked as describing that branch", view.items[0].title === "b is 42, and c arrives" && view.items[0].freshness === "pending", JSON.stringify(view.items[0]));

  // Nobody asks for the review after the merge: the list reads the thread's branch from git by itself.
  git(repo, "merge", "-q", "--ff-only", branch);
  const openThreads = async () => (await ui.reviews()).find((r) => r.id === id).threads.open;
  const settles = async (count) => {
    const deadline = Date.now() + 30_000;
    while ((await openThreads()) !== count && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
    return openThreads();
  };
  check("the list stops counting the thread once its branch is merged into the tip", (await settles(1)) === 1, String(await openThreads()));
  view = await ui.view(id);
  const merged = view.threads.find((t) => t.n === 2);
  check("the thread reads as merged", merged.phase.kind === "merged" && merged.work?.state === "merged", JSON.stringify(merged));
  check("once merged, the item's words are current and it is out of the thread", view.items[0].freshness === "current" && view.items[0].status === "none", JSON.stringify(view.items[0]));

  commitOnBranch(repo, branch, "c is 7", (tree) => write(tree, "src/app.ts", "export const a = 1;\nexport const b = 42;\nexport const c = 7;\n"));
  check("a new commit on the merged branch has the list count the thread again", (await settles(2)) === 2, String(await openThreads()));
  view = await ui.act(id, { kind: "check" });
  const reopened = view.threads.find((t) => t.n === 2);
  check(
    "the thread is open again by itself, one commit ahead of the tip",
    reopened.phase.kind === "started" && reopened.work?.state === "ahead" && reopened.work.ahead === 1 && view.items[0].status === "thread",
    JSON.stringify([reopened.phase, reopened.work, view.items[0].status]),
  );

  // ---- approving an item closes every thread it has open ----
  t3.setFail(false);
  await ui.act(id, { kind: "start_thread", scope: { kind: "item", item: "app-constants" }, message: "And c?", mode: "tip" });
  await ui.act(id, { kind: "start_thread", scope: { kind: "item", item: "app-constants" }, message: "And a?", mode: "worktree" });
  view = await ui.until(id, (v) => v.items[0].threads.length === 3 && v.items[0].threads.every((t) => t.phase === "started"), "the two new threads to start");
  check("the item has three threads open", view.items[0].status === "thread" && view.items[0].threads.map((t) => t.n).sort().join() === "2,3,4", JSON.stringify(view.items[0].threads));
  view = await ui.act(id, { kind: "approve", item: "app-constants" });
  check(
    "approving the item closes all three",
    view.items[0].approval.state === "approved" && view.items[0].status === "approved" && view.items[0].threads.length === 0 && view.threads.filter((t) => t.n >= 2).every((t) => t.phase.kind === "closed") && view.tally.approved === 1,
    JSON.stringify([view.items[0], view.tally]),
  );

  // ---- an item is removed while a thread started for it is still at work ----
  await ui.act(id, { kind: "start_thread", scope: { kind: "item", item: "added-flag" }, message: "Is the flag still used?", mode: "tip" });
  view = await ui.until(id, (v) => v.threads[0].phase.kind === "started", "the thread on added-flag to start");
  const orphan = view.threads[0];
  const removed = cli(agentEnv, ["remove", id, "added-flag"]);
  check("review remove deletes an item", removed.code === 0 && (await ui.view(id)).items.length === 1, said(removed));
  const orphaned = cli({ ...env, T3CODE_THREAD_ID: orphan.thread }, ["context", id]);
  check(
    "review context tells a thread whose item was removed that there is nothing to rewrite, and gives it no next command",
    orphaned.code === 0 &&
      orphaned.stdout.includes(
        '\nthread 5 · item added-flag · closed\n  rob: "Is the flag still used?"\n  The item this thread was started for is no longer in the review, so there is nothing to rewrite.\n  Say so in your reply.\n',
      ) &&
      !orphaned.stdout.includes("next:") &&
      !orphaned.stdout.includes("review commit"),
    said(orphaned),
  );

  // ---- Rob settles the review: its threads close, the T3 thread that was open is told, and git is left alone ----
  await ui.act(id, { kind: "start_thread", scope: { kind: "review", purpose: "tighten" }, message: "Anything left to tighten?", mode: "tip" });
  view = await ui.until(id, (v) => v.threads[0].phase.kind === "started", "the last thread to start");
  const last = view.threads[0];
  const toTighten = cli({ ...env, T3CODE_THREAD_ID: last.thread }, ["context", id]);
  check(
    "review context tells a thread started to tighten the review what to rewrite, and to change no code",
    toTighten.code === 0 &&
      // The review has a reading order by now, so the thread is told to keep it.
      toTighten.stdout.includes("Tighten the review: rewrite each item review validate warns about, leaving its files as they are. Keep the reading order, and add each item it leaves out to a group. Change no code."),
    said(toTighten),
  );
  const unsettled = cli(env, ["list", "--project", repo]);
  check("review list says nothing of settling while the review is open", unsettled.code === 0 && unsettled.stdout.includes(`${id}  "Feature work"`) && !unsettled.stdout.includes("(settled)"), said(unsettled));

  view = await ui.act(id, { kind: "settle", settled: true });
  check(
    "settling closes every thread and stops reading git for the window",
    view.review.settledAt !== null && view.threads.length === 6 && view.threads.every((t) => t.phase.kind === "closed") && view.git.kind === "unavailable" && view.git.reason === "settled",
    JSON.stringify([view.review, view.threads.map((t) => t.phase.kind), view.git]),
  );
  // Two threads were open. The fake T3 never started the agent's own, so that message fails and is dropped, and the
  // settle stands all the same.
  const told = async () => {
    const deadline = Date.now() + 30_000;
    while (t3.sent().length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
    return t3.sent();
  };
  const settledMessage = `[review] review ${id} · thread 6 · settled\nRob settled this review. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.`;
  const sent = await told();
  check("the T3 thread that was open is sent the settled message, once", sent.length === 1 && sent[0].thread === last.thread && sent[0].message === settledMessage, JSON.stringify(sent));

  const settledList = cli(env, ["list", "--project", repo]);
  check(
    "review list marks the review as settled, with no open threads",
    settledList.code === 0 && settledList.stdout.includes(`${id}  "Feature work"  feature against main  1 of 1 item approved  (settled)`),
    said(settledList),
  );
  // The agent of thread 2 is still at work. It finds the review settled when it asks, and when it commits.
  const settledContext = cli(agentEnv, ["context", id]);
  check(
    "review context says the review is settled, and to settle the T3 thread and stop",
    settledContext.code === 0 &&
      settledContext.stdout.startsWith(`review ${id} "Feature work" · base main · tip feature · settled\n`) &&
      settledContext.stdout.includes("\nthread 2 · item app-constants · closed\n") &&
      settledContext.stdout.endsWith("\nRob settled this review. The app reads no git for it, and it takes no commit until Rob brings it back.\nThere is nothing to do but settle this T3 thread and stop.\n") &&
      !settledContext.stdout.includes("next:"),
    said(settledContext),
  );
  // A caller the review has no thread for, such as Rob's own thread, is told to leave its thread as it is.
  const stranger = cli(env, ["context", id]);
  check(
    "review context tells a thread the review doesn't know to tell Rob, and not to settle its T3 thread",
    stranger.code === 0 &&
      stranger.stdout.includes("\nthread: this thread is not one the review knows\n") &&
      stranger.stdout.endsWith(
        "\nRob settled this review. The app reads no git for it, and it takes no commit until Rob brings it back.\nThere is nothing to do in it. Tell Rob it is settled, and stop. Don't settle this T3 thread, which is not the review's to settle.\n",
      ),
    said(stranger),
  );
  writeFileSync(itemFile, JSON.stringify({ ...readJson(itemFile), summary: "Written after the settle." }, null, 2));
  const settledCommit = cli(agentEnv, ["commit", id, "--from", mine, "--note", "After the settle"]);
  check(
    "review commit is refused on a settled review, exit 1, and says Rob brings it back first",
    settledCommit.code === 1 && settledCommit.stdout === "" && settledCommit.stderr.includes("error invalid_action: This review is settled. Rob brings it back before anything more is committed to it."),
    said(settledCommit),
  );
  const unwritten = await ui.item(id, "app-constants");
  check("the refused commit wrote nothing", unwritten.content.summary === "b is the answer now." && unwritten.revision.n === 2, JSON.stringify([unwritten.content.summary, unwritten.revision]));
  const frozen = await fetch(`${server.origin}/v1/ui/reviews/${id}/actions`, {
    method: "POST",
    headers: { authorization: `Bearer ${server.uiToken}`, "content-type": "application/json" },
    body: JSON.stringify({ kind: "unapprove", item: "app-constants" }),
  });
  const refusal = await frozen.json();
  check("a settled review refuses a change to a verdict until it is brought back", frozen.status === 409 && refusal.error?.code === "invalid_action" && refusal.error.message === "This review is settled. Bring it back first.", JSON.stringify(refusal));

  view = await ui.act(id, { kind: "settle", settled: false });
  check(
    "bringing it back reads git again and reopens no thread",
    view.review.settledAt === null && view.git.kind === "ok" && view.threads.every((t) => t.phase.kind === "closed") && view.items[0].approval.state === "approved",
    JSON.stringify([view.review, view.git, view.threads.map((t) => t.phase.kind), view.items[0].approval]),
  );
  const broughtBack = cli(env, ["list", "--project", repo]);
  check("review list no longer marks it, and nothing more was sent to T3", broughtBack.code === 0 && !broughtBack.stdout.includes("(settled)") && t3.sent().length === 1, `${said(broughtBack)}\n${JSON.stringify(t3.sent())}`);
  const closedContext = cli(agentEnv, ["context", id]);
  check(
    "review context names the settle among the reasons a thread is closed, once the review is back",
    closedContext.code === 0 &&
      closedContext.stdout.includes(
        "\nthread 2 · item app-constants · closed\n  rob: \"Why is b 20? Make it 42.\"\n  This thread is closed. Rob closed it, or its item was approved or removed, or its review was settled. An item you commit from its branch reads as behind the code. That is expected, and committing again changes nothing.\n  Finish what you were asked, and say in your reply that the thread was closed.\n",
      ) &&
      closedContext.stdout.includes("\nnext:\n"),
    said(closedContext),
  );

  // ---- a published guide comes in as a new review ----
  const guide = join(root, "test", "fixtures", "guide.html");
  if (existsSync(guide)) {
    const strict = cli(env, ["import", guide, "--project", repo]);
    check("review import refuses a guide whose images aren't beside it, exit 2", strict.code === 2 && strict.stderr.includes("not beside it"), said(strict));
    const imported = cliJson(env, ["import", guide, "--project", repo, "--base", "main", "--tip", "feature", "--allow-missing-images"]);
    check("review import makes a new review from the guide", imported.result.ok && imported.result.data.items > 0 && imported.result.data.review.id !== id, JSON.stringify(imported.result));
  } else console.log("skip  review import (test/fixtures/guide.html is not there)");

  // ---- with no server running, the CLI starts one ----
  await server.stop();
  server = null;
  const again = cliJson(env, ["list", "--project", repo]);
  check("the CLI starts the app when none is running, on the same data", again.result.ok && again.result.data.some((r) => r.id === id && r.tally.approved === 1), JSON.stringify(again.result));
  stray = readJson(join(home, "api.json")).pid;
} catch (e) {
  failures += 1;
  console.log(`FAIL  the script threw: ${e instanceof Error ? e.stack : e}`);
} finally {
  if (server !== null) await server.stop();
  if (stray !== null) {
    try {
      process.kill(stray);
    } catch {
      // It was already gone.
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  removeQuietly(home);
  removeQuietly(work);
}

if (failures > 0) {
  console.log(`\n${failures} check${failures === 1 ? "" : "s"} failed`);
  process.exit(1);
}
console.log("\nVERIFIED");
