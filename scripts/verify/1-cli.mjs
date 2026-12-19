// npm run verify:1 — the built CLI and the headless server against a temp repo and the fake T3, end to end: an agent
// writes a review, the user starts a thread from an item, the agent commits on its branch, the review follows git alone, the user
// dives deeper into an item and an agent answers them, the user talks a comment chain through in a disposable thread, and
// the user settles the review and brings it back. Last, on the demo seed, an item's why, evidence and added sections go
// through validate, commit and pull, and validate is timed. Prints VERIFIED or exits non-zero with what failed.
//
//   --out <dir>     save each item-fields lane's transcript there as <lane>.txt, and the timings as perf.txt
//   --trunk <dir>   a built checkout of the commit before, whose seed, CLI and server the old-item lane and the timing
//                   also run, to compare with this one
import { buildLegacy } from "../lib/legacyBuild.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { initFakeT3 } from "../../test/fake-t3/control.mjs";
import { cli, cliJson, commit, commitOnBranch, git, initRepo, mockPng, oldThread, readJson, removeQuietly, requireBuilt, root, runEnv, startHeadless, tempDir, uiClient, write } from "../lib/harness.mjs";
import { median } from "../lib/reading.mjs";

requireBuilt("dist/cli/main.js", "dist/server/headless.js");
await buildLegacy();
const option = (name) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? null : resolve(process.argv[at + 1] ?? "");
};
const laneOut = option("--out");
const trunk = option("--trunk");

const home = tempDir("review-verify-home-");
const work = tempDir("review-verify-work-");
const statePath = join(work, "t3-state.json");
const repo = initRepo(join(work, "repo"));
const env = runEnv(home, statePath);
const t3 = initFakeT3(statePath, { createBranches: true });
const AGENT = "5a000000-0000-4000-8000-0000000000aa";
/** What a new item must say besides its words: why it is done this way, and why nothing shows it. */
const SAID = { why: "It is the smallest change that does it.", noEvidence: "A repo made for the check has nothing to show." };

let failures = 0;
function check(what, ok, detail = "") {
  if (ok) return console.log(`ok    ${what}`);
  failures += 1;
  console.log(`FAIL  ${what}${detail === "" ? "" : `\n      ${String(detail).split("\n").join("\n      ")}`}`);
}
const said = (out) => `exit ${out.code}\n${out.stdout}${out.stderr}`;

let server = null;
let stray = null;
/** The homes, repos and copies of the item-fields lanes, and their servers, which go at the end. */
const fieldDirs = [];
const fieldServers = [];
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
  write(copy, "items/app-constants/item.json", JSON.stringify({ chapter: 1, ...SAID, title: "b is 20, and c arrives", summary: "Two constants changed.", visible: true, files: ["src/app.ts"], shots: [{ label: "Settings", after: "after.png" }] }));
  writeFileSync(join(copy, "items", "app-constants", "after.png"), shot);
  write(copy, "items/added-flag/item.json", JSON.stringify({ chapter: 1, ...SAID, title: "A flag is added", sumary: "typo", files: ["src/added.ts"] }));

  const invalid = cli(env, ["validate", id, "--from", copy]);
  check("review validate reports a misspelt field by file, exit 1", invalid.code === 1 && invalid.stderr.includes("items/added-flag/item.json") && invalid.stderr.includes("invalid_item"), said(invalid));
  write(copy, "items/added-flag/item.json", JSON.stringify({ chapter: 1, ...SAID, title: "A flag is added", summary: "A new file exports a flag.", files: ["src/added.ts"] }));

  const valid = cli(env, ["validate", id, "--from", copy]);
  check("review validate says what a commit would do", valid.code === 0 && valid.stdout.includes("ok: would create added-flag, app-constants"), said(valid));
  check("validate wrote nothing", (await ui.view(id)).items.length === 0);

  const committed = cli(env, ["commit", id, "--from", copy, "--thread", AGENT, "--note", "First chapter"]);
  check("review commit creates the items", committed.code === 0 && committed.stdout.includes("created added-flag, app-constants") && committed.stdout.includes("chapters updated"), said(committed));
  const replay = cli(env, ["commit", id, "--from", copy, "--thread", AGENT]);
  check("committing again changes nothing", replay.code === 0 && replay.stdout.includes("nothing changed; 2 items unchanged"), said(replay));

  // ---- words that run long, or read like a machine, are warned about and taken all the same ----
  const wordy = "A new file exports a flag. It is true. Nothing reads it yet. Tests will leverage it soon.";
  write(copy, "items/added-flag/item.json", JSON.stringify({ chapter: 1, ...SAID, title: "A flag is added", summary: wordy, files: ["src/added.ts"] }));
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

  // ---- a PR description: written last, from the items, and kept by a commit that leaves it out ----
  const describedFile = join(repulled, "review.json");
  const noDescription = cli(env, ["validate", id, "--from", repulled]);
  check(
    "review validate warns that a review with items has no PR description, exit 0",
    noDescription.code === 0 && noDescription.stdout.includes("review.json#/pr: warning no_pr_description: the review has items and no PR description; write review.json's pr last, from what the items say"),
    said(noDescription),
  );
  const PR = { title: "Grow the constants, and flag what was added", body: "The app gains a constant, and a flag marks the added file.\n\nChecked with `npm test`." };
  writeFileSync(describedFile, JSON.stringify({ ...readJson(describedFile), pr: { title: "A title\nover two lines", body: PR.body } }, null, 2));
  const twoLines = cli(env, ["validate", id, "--from", repulled]);
  check("review validate refuses a PR title of two lines, exit 1", twoLines.code === 1 && twoLines.stderr.includes("review.json#/pr/title: error invalid_manifest: the title is one line; put the rest in body"), said(twoLines));
  writeFileSync(describedFile, JSON.stringify({ ...readJson(describedFile), pr: PR }, null, 2));
  const described = cli(env, ["commit", id, "--from", repulled, "--thread", AGENT, "--note", "The PR description"]);
  check(
    "review commit takes the PR description, says so, and stops warning",
    described.code === 0 && described.stdout.includes("PR description updated") && !described.stdout.includes("no_pr_description") && JSON.stringify((await ui.view(id)).pr) === JSON.stringify(PR),
    said(described),
  );
  const { pr: _pr, ...undescribed } = readJson(describedFile);
  writeFileSync(describedFile, JSON.stringify(undescribed, null, 2));
  const keptPr = cli(env, ["commit", id, "--from", repulled, "--thread", AGENT]);
  check(
    "a commit that leaves pr out keeps the PR description",
    keptPr.code === 0 && !keptPr.stdout.includes("no_pr_description") && JSON.stringify((await ui.view(id)).pr) === JSON.stringify(PR),
    said(keptPr),
  );

  const foreign = join(work, "foreign");
  write(foreign, "notes.md", "mine\n");
  const refused = cli(env, ["pull", id, "--out", foreign]);
  check("review pull refuses a directory that holds something else, exit 2", refused.code === 2 && readFileSync(join(foreign, "notes.md"), "utf8") === "mine\n", said(refused));

  // ---- a thread an earlier version started from an item starts again, and the agent works in it ----
  view = await oldThread(home, ui, id, { scope: { kind: "item", item: "app-constants" }, message: "Why is b 20? Make it 42.", mode: "worktree" });
  view = await ui.until(id, (v) => v.threads[0]?.link != null, "T3 to start the thread and say where it is");
  const thread = view.threads[0];
  const started = t3.started().at(-1);
  const branch = `review/${id}/app-constants-2`;
  check("the thread starts in the repo, in a worktree of the tip", started.cwd.toLowerCase() === repo.toLowerCase() && started.worktree?.base === "feature" && started.worktree?.branch === branch, JSON.stringify(started));
  check("its first message is the marker, the user's words and how to begin", started.message.startsWith(`[review] review ${id} · thread 2 · item app-constants\nWhy is b 20? Make it 42.\n\nHandle with the use-review skill: run \`review context ${id}\`.`), started.message);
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
  await oldThread(home, ui, id, { scope: { kind: "item", item: "app-constants" }, message: "And c?", mode: "tip" });
  await oldThread(home, ui, id, { scope: { kind: "item", item: "app-constants" }, message: "And a?", mode: "worktree" });
  view = await ui.until(id, (v) => v.items[0].threads.length === 3 && v.items[0].threads.every((t) => t.phase === "started"), "the two new threads to start");
  check("the item has three threads open", view.items[0].status === "thread" && view.items[0].threads.map((t) => t.n).sort().join() === "2,3,4", JSON.stringify(view.items[0].threads));
  view = await ui.act(id, { kind: "approve", item: "app-constants" });
  check(
    "approving the item closes all three",
    view.items[0].approval.state === "approved" && view.items[0].status === "approved" && view.items[0].threads.length === 0 && view.threads.filter((t) => t.n >= 2).every((t) => t.phase.kind === "closed") && view.tally.approved === 1,
    JSON.stringify([view.items[0], view.tally]),
  );

  // ---- an item is removed while a thread started for it is still at work ----
  await oldThread(home, ui, id, { scope: { kind: "item", item: "added-flag" }, message: "Is the flag still used?", mode: "tip" });
  view = await ui.until(id, (v) => v.threads[0].phase.kind === "started", "the thread on added-flag to start");
  const orphan = view.threads[0];
  const removed = cli(agentEnv, ["remove", id, "added-flag"]);
  check("review remove deletes an item", removed.code === 0 && (await ui.view(id)).items.length === 1, said(removed));
  const orphaned = cli({ ...env, T3CODE_THREAD_ID: orphan.thread }, ["context", id]);
  check(
    "review context tells a thread whose item was removed that there is nothing to rewrite, and gives it no next command",
    orphaned.code === 0 &&
      orphaned.stdout.includes(
        '\nthread 5 · item added-flag · closed\n  user: "Is the flag still used?"\n  The item this thread was started for is no longer in the review, so there is nothing to rewrite.\n  Say so in your reply.\n',
      ) &&
      !orphaned.stdout.includes("next:") &&
      !orphaned.stdout.includes("review commit"),
    said(orphaned),
  );

  // ---- the user dives deeper: a thread with no worktree asks them a question, and lands an answer under the words they selected ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const diveOf = async (n) => (await ui.item(id, "app-constants")).dives.find((d) => d.n === n) ?? null;
  /** A dive as one phrase. A dropped dive is not on the item's page, so it reads as gone. */
  const phaseOf = (dive) => (dive === null ? "gone" : dive.state === "landed" ? "landed" : dive.phase.kind === "working" ? `working, ${dive.phase.step}` : dive.phase.kind);
  /** Reads the item as the window does until `holds` is true of the dive, and answers the dive as last read. */
  const diveUntil = async (n, holds, what, timeoutMs = 30_000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const dive = await diveOf(n);
      if (dive !== null && holds(dive)) return dive;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; the dive reads ${phaseOf(dive)}`);
      await sleep(150);
    }
  };
  /** What T3 was sent for one thread after its first message, once there are `count` of them. */
  const sentTo = async (thread, count) => {
    const deadline = Date.now() + 30_000;
    while (t3.sent(thread).length < count && Date.now() < deadline) await sleep(150);
    return t3.sent(thread).map((m) => m.message);
  };
  /** Starts a dive from the item's summary, and waits for T3 to answer the start. */
  const startDive = async (quote) => {
    const { dive } = await ui.startDive(id, { kind: "section", item: "app-constants", section: "summary", quote });
    await diveUntil(dive, (d) => d.phase.kind !== "starting", `dive ${dive} to start`);
    return { n: dive, start: t3.started().at(-1) };
  };
  const droppedMessage = (n) => `[review] review ${id} · dive ${n} · dropped\nThe user dropped this dive. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.`;
  /** The two commands review context gives an open dive. The file is named for the review and the dive, so no two dives share one. */
  const diveNext = (review, n) => `next:\n  review ask ${review} "<question>" --option "<a>" --option "<b>"\n  review dive ${review} --from <temp folder>/dive-${review}-${n}.json\n`;

  const first = await startDive("b is the answer now.");
  const diveThread = first.start.thread;
  const diveEnv = { ...env, T3CODE_THREAD_ID: diveThread };
  check(
    "a dive starts a T3 thread of its own in the repo, with no worktree, under the dive's title",
    first.n === 1 && first.start.title === "DEEP_DIVE_Core - app-constants" && first.start.worktree === null && first.start.cwd.toLowerCase() === repo.toLowerCase(),
    JSON.stringify(first),
  );
  check(
    "its first line ends with the dive's scope, and the message quotes the user's selection and says how to begin",
    first.start.message.startsWith(
      `[review] review ${id} · dive 1 · dive item app-constants\nThe user selected this under "What it does" and wants to dive deeper:\n\n> b is the answer now.\n\nHandle with the use-review skill: run \`review context ${id}\`.`,
    ) && first.start.message.includes(`Set REVIEW_HOME=${home}`),
    first.start.message,
  );
  view = await ui.view(id);
  check("a dive puts its item in no thread", view.items[0].status === "approved" && view.items[0].threads.length === 0 && view.threads.length === 5, JSON.stringify([view.items[0], view.threads.length]));

  t3.run(diveThread);
  const diveContext = cli(diveEnv, ["context", id]);
  const readIn = /\n {2}Read in (.+), which has feature out\. Change no file\.\n/.exec(diveContext.stdout);
  check(
    "inside the dive's thread, review context prints the dive, where to read the code, and the two commands to run next",
    diveContext.code === 0 &&
      diveContext.stdout.includes("\ndive 1 · item app-constants · under What it does\n  Read in ") &&
      readIn !== null &&
      resolve(readIn[1]).toLowerCase() === repo.toLowerCase() &&
      diveContext.stdout.includes('\n  user selected:\n    > b is the answer now.\n  the section says:\n    - b is the answer now.\n  no question is waiting on the user\nitem app-constants "b is 42, and c arrives" · chapter 1 · ') &&
      diveContext.stdout.endsWith(
        `\n\nAsk the user what they want to know before you read code, then end your turn. Their answer is your next message.\nWhen you can answer, write the dive's file, land it, and settle this T3 thread.\n${diveNext(id, 1)}`,
      ) &&
      !diveContext.stdout.includes("thread:") &&
      !diveContext.stdout.includes("chapters:") &&
      !diveContext.stdout.includes("uncovered files"),
    said(diveContext),
  );

  const question = ["ask", id, "Which constant do you mean?", "--option", "Why b is 42", "--option", "Why c arrived", "--option", "Who reads a"];
  const asked = cli(diveEnv, question);
  check(
    "review ask takes a question with three options, and tells the agent to end its turn",
    asked.code === 0 && asked.stdout === "asked question 1 with 3 options\nThe user sees it in Review Assistant. End your turn now. Their answer is your next message.\n",
    said(asked),
  );
  const askedTwice = cli(diveEnv, question);
  check(
    "the same question asked twice is written once",
    askedTwice.code === 0 && askedTwice.stdout === "question 1 is already waiting on the user\nThe user sees it in Review Assistant. End your turn now. Their answer is your next message.\n",
    said(askedTwice),
  );
  const asking = await diveOf(1);
  check(
    "the window reads the question and its options, and the sidebar marks the item as asking",
    asking?.phase.kind === "asked" &&
      asking.phase.question.text === "Which constant do you mean?" &&
      asking.phase.question.options.join(" | ") === "Why b is 42 | Why c arrived | Who reads a" &&
      asking.turns.length === 1 &&
      (await ui.view(id)).items[0].dive === "asking",
    JSON.stringify(asking),
  );
  const waiting = cli(diveEnv, ["context", id]);
  check(
    "review context prints the question that waits on the user",
    waiting.code === 0 && waiting.stdout.includes('\n  question 1 is waiting on the user: "Which constant do you mean?" (Why b is 42 | Why c arrived | Who reads a)\n'),
    said(waiting),
  );
  check(
    "and while it waits, review context tells the agent to end its turn, and not to ask first",
    waiting.stdout.endsWith(`\n\nQuestion 1 is waiting on the user, so end your turn. Their answer is your next message.\n${diveNext(id, 1)}`) && !waiting.stdout.includes("Ask the user what they want to know"),
    said(waiting),
  );

  await ui.act(id, { kind: "answer_dive", dive: 1, key: "verify-answer-1", text: "Why b is 42", replyTo: asking.phase.question.seq });
  const answered = await sentTo(diveThread, 1);
  check(
    "The user's answer reaches the dive's thread as the answer to question 1",
    answered.length === 1 && answered[0] === `[review] review ${id} · dive 1 · answer 1\nWhy b is 42\n\nHandle with the use-review skill: ask again with \`review ask\`, or land the dive with \`review dive\`.`,
    JSON.stringify(answered),
  );
  const heard = cli(diveEnv, ["context", id]);
  check(
    "once the user has answered, review context says so, and to ask again only if their words leave two readings",
    heard.code === 0 &&
      heard.stdout.includes("\n  no question is waiting on the user\n") &&
      heard.stdout.endsWith(
        `\n\nThe user has answered. Ask again only if their words still leave two readings. Then read the code, write the dive's file, land it, and settle this T3 thread.\n${diveNext(id, 1)}`,
      ) &&
      !heard.stdout.includes("Ask the user what they want to know"),
    said(heard),
  );
  const queued = readJson(statePath).threads[diveThread];
  check("T3 queued a run for the answer behind the run still active", queued.activeRunId === `run:${diveThread}:ordinal:1` && queued.latestRunId === `run:${diveThread}:ordinal:2`, JSON.stringify(queued));
  // Two polls of an idle thread would read stopped. This thread has a run in progress, so the dive reads working through both.
  const read = new Set();
  for (const until = Date.now() + 7500; Date.now() < until; await sleep(250)) read.add(phaseOf(await diveOf(1)));
  check(
    "through two polls the dive reads working, and ends on running, never stopped",
    [...read].every((phase) => ["working, sending", "working, unread", "working, running"].includes(phase)) && phaseOf(await diveOf(1)) === "working, running",
    [...read].join(" · "),
  );

  // An option is drawn from the user's selection, which may be about a flag. So the argument after --option is its text,
  // even one that starts with a dash or is a flag of the command itself.
  const dashed = cli(diveEnv, ["ask", id, "Which flag do you mean?", "--option", "--json output", "--option", "--json", "--option", "-q"]);
  const asksFlags = await diveOf(1);
  check(
    "review ask takes an option that starts with a dash as it is written, and reads none as a flag of its own",
    dashed.code === 0 &&
      dashed.stdout === "asked question 2 with 3 options\nThe user sees it in Review Assistant. End your turn now. Their answer is your next message.\n" &&
      asksFlags?.phase.kind === "asked" &&
      JSON.stringify(asksFlags.phase.question.options) === JSON.stringify(["--json output", "--json", "-q"]),
    `${said(dashed)}\n${JSON.stringify(asksFlags?.phase)}`,
  );

  const diveFile = join(work, `dive-${id}-1.json`);
  const snippet = { file: "src/app.ts", caption: "The constants as the tip has them", code: "  export const b = 42;\n  export const c = 3;" };
  const words = { topic: "Why b is 42", answer: "The user asked for it. The thread's commit changed it. Nothing else reads it.", snippets: [snippet] };
  writeFileSync(diveFile, JSON.stringify(words, null, 2));
  const landed = cli(diveEnv, ["dive", id, "--from", diveFile]);
  check(
    "review dive lands the dive, and warns about an answer over two sentences without refusing it",
    landed.code === 0 &&
      landed.stdout ===
        `dive.json#/answer: warning over_limit: the answer is 3 sentences; a dive's answer is at most 2\nlanded dive 1 "Why b is 42" under What it does of app-constants\nTo clear a warning, fix the dive's file and run this again. Then settle this T3 thread and stop.\n`,
    said(landed),
  );
  const relanded = cli(diveEnv, ["dive", id, "--from", diveFile]);
  check("landing the same words again writes nothing, and says so", relanded.code === 0 && relanded.stdout.includes("\ndive 1 is already landed with these words\n"), said(relanded));
  const madeUpFile = join(work, "dive-made-up.json");
  writeFileSync(madeUpFile, JSON.stringify({ ...words, snippets: [{ ...snippet, code: "export const b = 43;" }] }, null, 2));
  const madeUp = cli(diveEnv, ["dive", id, "--from", madeUpFile]);
  check(
    "review dive refuses a snippet the tip doesn't have, exit 1, with a pointer to its code",
    madeUp.code === 1 &&
      madeUp.stdout === "" &&
      /^dive\.json#\/snippets\/0\/code: error invalid_dive: these lines are not next to each other in src\/app\.ts at the tip \([0-9a-f]{8}\)\. Copy whole lines from the file as it is, with no ellipsis\.$/m.test(madeUp.stderr) &&
      madeUp.stderr.includes("error validation_failed:"),
    said(madeUp),
  );
  const noFile = cli(diveEnv, ["dive", id]);
  check("review dive with no --from is a usage error, exit 2", noFile.code === 2 && noFile.stderr.includes("error usage: review dive needs --from <dive.json>"), said(noFile));
  const landedDive = await diveOf(1);
  check(
    "the item's page has the dive as it landed, with the link to its thread and no turn",
    landedDive?.state === "landed" &&
      landedDive.topic === "Why b is 42" &&
      landedDive.answer === words.answer &&
      landedDive.snippets.length === 1 &&
      landedDive.snippets[0].code === snippet.code &&
      landedDive.stale === false &&
      landedDive.link === `https://app.t3.codes/threads/fake/${diveThread}` &&
      !("turns" in landedDive),
    JSON.stringify(landedDive),
  );

  const two = await startDive("the answer");
  const twoEnv = { ...env, T3CODE_THREAD_ID: two.start.thread };
  check("the item's second dive carries its number in the thread's title", two.n === 2 && two.start.title === "DEEP_DIVE_Core - app-constants 2", JSON.stringify(two.start));
  await ui.act(id, { kind: "drop_dive", dive: 2 });
  const dropped = await sentTo(two.start.thread, 1);
  check("discarding a dive tells its thread that the user dropped it, and takes it off the page", dropped.length === 1 && dropped[0] === droppedMessage(2) && (await diveOf(2)) === null, JSON.stringify(dropped));
  const askDropped = cli(twoEnv, ["ask", id, "Still there?"]);
  check(
    "review ask from a dropped dive's thread is refused, exit 1",
    askDropped.code === 1 && askDropped.stdout === "" && askDropped.stderr.includes("error invalid_action: The user dropped this dive. Settle this T3 thread and stop."),
    said(askDropped),
  );
  const droppedContext = cli(twoEnv, ["context", id]);
  check(
    "review context gives a dropped dive's thread one line, and no next command",
    droppedContext.code === 0 && droppedContext.stdout.endsWith("\ndive 2 · dropped. Settle this T3 thread and stop.\n") && !droppedContext.stdout.includes("next:"),
    said(droppedContext),
  );

  const three = await startDive("b is");
  t3.finish(three.start.thread, "failed");
  const failedRun = await diveUntil(3, (d) => d.phase.kind === "run_failed", "the failed run to show");
  check("a run that failed with no question and no dive reads so after two polls, and the sidebar marks the item", failedRun.phase.kind === "run_failed" && (await ui.view(id)).items[0].dive === "trouble", JSON.stringify(failedRun.phase));

  const outside = cli(env, ["ask", id, "Anything?"]);
  check(
    "review ask outside a thread is a usage error, exit 2",
    outside.code === 2 && outside.stderr.includes("error usage: review ask runs inside a dive's T3 thread. $T3CODE_THREAD_ID is not set, so pass --thread <id>"),
    said(outside),
  );

  const four = await startDive("answer now");
  await diveUntil(4, (d) => phaseOf(d) === "working, preparing", "dive 4 to read as preparing");
  t3.setFail(["show"]);
  try {
    const cut = await diveUntil(4, (d) => phaseOf(d) === "working, unreachable", "dive 4 to read as unreachable");
    check("while T3 answers no status call, a working dive reads unreachable", phaseOf(cut) === "working, unreachable", JSON.stringify(cut.phase));
    check("and a landed dive still reads landed", phaseOf(await diveOf(1)) === "landed");
  } finally {
    t3.setFail(false);
  }
  const back = await diveUntil(4, (d) => phaseOf(d) === "working, preparing", "dive 4 to read as preparing again");
  check("once T3 answers again, the dive reads as it did", phaseOf(back) === "working, preparing", JSON.stringify(back.phase));

  // T3 runs a dive's thread in the project folder, whatever branch that has out. With no checkout on the tip, the agent reads through git.
  const tipSha = git(repo, "rev-parse", "feature");
  git(repo, "checkout", "-q", "main");
  try {
    const away = cli({ ...env, T3CODE_THREAD_ID: four.start.thread }, ["context", id]);
    check(
      "with no checkout on the tip, review context tells a dive's agent to read the tip's files through git, by its full sha",
      away.code === 0 && away.stdout.includes(`\n  No checkout has feature out. Read files as the tip has them with \`git show ${tipSha}:<path>\` and \`git grep <pattern> ${tipSha}\`. Change no file.\n`),
      said(away),
    );
  } finally {
    git(repo, "checkout", "-q", "feature");
  }

  // ---- the user comments on an item: a chain beside its words, which starts nothing in T3 ----
  const startsBefore = t3.started().length;
  const commentOn = { kind: "section", item: "app-constants", section: "summary", quote: "the answer now" };
  const { chain: comment } = await ui.startChain(id, { about: commentOn, text: "Say why b changed." });
  const chainOf = async (n) => (await ui.item(id, "app-constants")).chains.find((c) => c.n === n) ?? null;
  const commented = await chainOf(comment);
  check(
    "a comment on a selection starts an open chain on its item, with the user's words as a request in the open round",
    commented?.state === "open" &&
      JSON.stringify(commented.anchor) === JSON.stringify(commentOn) &&
      JSON.stringify(commented.entries.map((e) => [e.seq, e.kind, e.text, e.round])) === JSON.stringify([[1, "request", "Say why b changed.", null]]),
    JSON.stringify(commented),
  );
  check("and starts nothing in T3", t3.started().length === startsBefore, JSON.stringify(t3.started().slice(startsBefore)));
  await ui.act(id, { kind: "approve_chain", chain: comment });
  check("approving the chain resolves it", (await chainOf(comment))?.state === "approved", JSON.stringify(await chainOf(comment)));

  // ---- the user sends a round: their requests go to the review's author as one message ----
  await ui.act(id, { kind: "withdraw_chain", chain: comment });
  const { chain: onItem } = await ui.startChain(id, { about: { kind: "item", item: "app-constants" }, text: "Name the limit b must fit." });
  await ui.startChain(id, { about: { kind: "review" }, text: "Say in the summary why b changed." });
  view = await ui.view(id);
  check(
    "taking a chain out of the open round leaves its words as a comment, and the open round lists the two chains left",
    JSON.stringify(view.rounds.open.map((r) => [r.chain, r.item?.id ?? null, r.words, r.state])) ===
      JSON.stringify([
        [onItem, "app-constants", "Name the limit b must fit.", "open"],
        [onItem + 1, null, "Say in the summary why b changed.", "open"],
      ]) && (await chainOf(comment))?.entries[0]?.kind === "comment",
    JSON.stringify([view.rounds, await chainOf(comment)]),
  );
  const threadsBefore = view.threads.length;
  const roundMessage = (n, chains) => `[review] review ${id} · round ${n}\nThe user asks for changes in ${chains}.\n\nHandle with the use-review skill: run \`review context ${id}\`.`;
  await ui.act(id, { kind: "send_round" });
  view = await ui.until(id, (v) => v.threads.length === threadsBefore + 1 && v.rounds.underway[0]?.status.kind === "working", "the round's author to start", 30_000);
  const author = view.threads[0];
  const startedRound = t3.started().at(-1);
  // T3 never started the review's own thread, so the send finds it gone and starts an author with the round.
  check(
    "the send starts an author when T3 lost the review's own thread, with the round as its first message and no worktree",
    author.scope.kind === "review" &&
      author.scope.purpose === "rounds" &&
      startedRound.thread === author.thread &&
      startedRound.worktree === null &&
      // T3 is given the title with its colon out.
      startedRound.title === "Make the requested changes Feature work" &&
      startedRound.message.startsWith(roundMessage(1, "2 comment chains")),
    JSON.stringify([author, startedRound]),
  );
  const authorContext = cli({ ...env, T3CODE_THREAD_ID: author.thread }, ["context", id]);
  check(
    "review context tells an author the app started where the tip is checked out",
    authorContext.code === 0 && /On the tip branch: work in .+, which has feature out\. Commit there\./.test(authorContext.stdout),
    said(authorContext),
  );
  check("the chains the round took read working", (await chainOf(onItem))?.state === "working", JSON.stringify(await chainOf(onItem)));
  t3.finish(author.thread);
  view = await ui.until(id, (v) => v.rounds.underway[0]?.status.kind === "stopped", "the round to read stopped", 30_000);
  check(
    "once the author's run ends with requests unanswered, the round reads stopped and its chains open again",
    view.rounds.underway.length === 1 && (await chainOf(onItem))?.state === "open" && (await chainOf(onItem))?.round?.status.kind === "stopped",
    JSON.stringify([view.rounds, await chainOf(onItem)]),
  );
  await ui.act(id, { kind: "retry_round", round: 1 });
  const resent = await sentTo(author.thread, 1);
  check("Retry sends the round to the author again", resent.length === 1 && resent[0].startsWith(roundMessage(1, "2 comment chains")), JSON.stringify(resent));
  await ui.until(id, (v) => v.rounds.underway[0]?.status.kind === "working", "the round to read working again", 30_000);
  t3.forget(author.thread);
  await ui.act(id, { kind: "request_chain", chain: onItem, text: "And name it in the error." });
  await ui.act(id, { kind: "send_round" });
  view = await ui.until(id, (v) => v.threads.length === threadsBefore + 2 && v.rounds.underway.some((r) => r.n === 2 && r.status.kind === "working"), "a new author for round 2", 30_000);
  const nextAuthor = view.threads[0];
  check(
    "once T3 forgets the author, the next send starts a new one with that round",
    nextAuthor.scope.kind === "review" &&
      nextAuthor.scope.purpose === "rounds" &&
      nextAuthor.thread !== author.thread &&
      t3.started().at(-1).thread === nextAuthor.thread &&
      t3.started().at(-1).message.startsWith(roundMessage(2, "1 comment chain")) &&
      t3.sent(author.thread).length === 1,
    JSON.stringify([nextAuthor, t3.started().at(-1)]),
  );

// ---- the author answers a round: it reads the chains in review context and replies on each ----
  await ui.act(id, { kind: "approve_chain", chain: onItem });
  await ui.act(id, { kind: "approve_chain", chain: onItem + 1 });
  const onWords = { kind: "section", item: "app-constants", section: "summary", quote: "the answer now" };
  const onDiff = { kind: "diff", item: "app-constants", diff: { file: "src/app.ts", lines: { side: "after", from: 2, to: 2 } }, quote: "export const b = 42;" };
  const { chain: aboutWords } = await ui.startChain(id, { about: onWords, text: "Say why b changed." });
  const { chain: aboutLine } = await ui.startChain(id, { about: onDiff, text: "Name the limit b must fit." });
  await ui.act(id, { kind: "send_round" });
  const round3 = await sentTo(nextAuthor.thread, 1);
  check("the round goes to the author as one message", round3.length === 1 && round3[0].startsWith(roundMessage(3, "2 comment chains")), JSON.stringify(round3));
  const { title } = (await ui.item(id, "app-constants")).content;
  const asAuthor = { ...env, T3CODE_THREAD_ID: nextAuthor.thread };
  const toAnswer = cli(asAuthor, ["context", id]);
  check(
    "review context gives the author both chains, what each is about and the trailer each commit carries",
    toAnswer.code === 0 &&
      toAnswer.stdout.includes(
        [
          "round 3 asks about 2 comment chains:",
          `chain ${aboutWords} · item app-constants "${title}" · under What it does · owes a reply`,
          "  user selected:",
          "    > the answer now",
          '  user requested in round 3: "Say why b changed."',
          `  trailer: Review-Comment: ${id}/${aboutWords}`,
          `chain ${aboutLine} · item app-constants "${title}" · in the diff of \`src/app.ts\`, line 2 as the tip has it · owes a reply`,
          "  user selected:",
          "    > export const b = 42;",
          '  user requested in round 3: "Name the limit b must fit."',
          `  trailer: Review-Comment: ${id}/${aboutLine}`,
        ].join("\n"),
      ) &&
      toAnswer.stdout.includes(`\nstill owed a reply: chain ${aboutWords}, chain ${aboutLine}\n`) &&
      toAnswer.stdout.includes(`\n  review reply ${id} ${aboutWords} -- "<what changed and why>"\n  review reply ${id} ${aboutLine} -- "<what changed and why>"\n`),
    said(toAnswer),
  );
  const firstReply = cli(asAuthor, ["reply", id, String(aboutWords), "--", "I've said why in the summary, so b reads as a choice."]);
  check(
    "review reply answers one chain and names the other still owed",
    firstReply.code === 0 && firstReply.stdout === `replied on chain ${aboutWords}\nstill owed a reply: chain ${aboutLine}\nnext:\n  review reply ${id} ${aboutLine} -- "<what changed and why>"\n`,
    said(firstReply),
  );
  const stillOwed = cli(asAuthor, ["context", id]);
  check(
    "review context then reads the first chain replied and the second still owed",
    stillOwed.code === 0 && stillOwed.stdout.includes(`\nchain ${aboutWords} · item app-constants "${title}" · under What it does · replied\n`) && stillOwed.stdout.includes(`\nstill owed a reply: chain ${aboutLine}\n`),
    said(stillOwed),
  );
  const noThread = cli(env, ["reply", id, String(aboutLine), "--", "Done."]);
  check("review reply outside a thread is a usage error, exit 2", noThread.code === 2 && noThread.stderr.includes("error usage: review reply runs inside the review's author thread."), said(noThread));
  // A reply often opens with a list. Without `--` the parser reads its first line as an option.
  const listReply = "- Not changed. The limit is named in the error already.\n- The test covers it.";
  const asOption = cli(asAuthor, ["reply", id, String(aboutLine), listReply]);
  check(
    "review reply refuses a reply that starts with a dash before --, and says to put -- first, exit 2",
    asOption.code === 2 &&
      asOption.stderr.startsWith("error usage: review reply reads a reply that starts with a dash as an option. Put -- before the reply: review reply <review> <chain> [--thread <id>] -- <text>\n"),
    said(asOption),
  );
  const lastReply = cli(asAuthor, ["reply", id, String(aboutLine), "--", listReply]);
  const lastChain = await chainOf(aboutLine);
  check(
    "review reply takes the same reply after --, and on the last chain says the round is finished",
    lastReply.code === 0 &&
      lastReply.stdout === `replied on chain ${aboutLine}\nThe round is finished: every chain has a reply and no item reads behind the code.\n` &&
      lastChain?.entries.at(-1)?.text === listReply,
    [said(lastReply), JSON.stringify(lastChain)].join("\n"),
  );
  view = await ui.view(id);
  check(
    "the user's view shows both chains waiting on them, and the round no longer underway",
    (await chainOf(aboutWords))?.state === "waiting" && (await chainOf(aboutLine))?.state === "waiting" && !view.rounds.underway.some((r) => r.n === 3),
    JSON.stringify([view.rounds, await chainOf(aboutWords), await chainOf(aboutLine)]),
  );

  // ---- the author's change for one chain touches a file another item lists, and git says so ----
  const helperCopy = join(work, "helper-copy");
  cli(env, ["pull", id, "--out", helperCopy]);
  writeFileSync(join(helperCopy, "review.json"), JSON.stringify({ ...readJson(join(helperCopy, "review.json")), items: ["app-constants", "helper"] }, null, 2));
  write(helperCopy, "items/helper/item.json", JSON.stringify({ chapter: 1, ...SAID, title: "The helper says help", summary: "A helper returns its word.", files: ["src/helper.ts"] }));
  const helperAdded = cli(env, ["commit", id, "--from", helperCopy]);
  check("an item that lists the helper joins the review", helperAdded.code === 0 && helperAdded.stdout.includes("created helper"), said(helperAdded));
  write(repo, "src/helper.ts", "export const help = (limit: number) => `help up to ${limit}`;\n");
  commit(repo, `Name the limit b must fit\n\nThe helper now takes the limit.\n\nReview-Comment: ${id}/${aboutLine}`);
  await ui.act(id, { kind: "check" });
  const helperItem = await ui.item(id, "helper");
  const touchedChain = await chainOf(aboutLine);
  check(
    "the user's view of the other item names the chain's item, and the chain lists the other item, from git alone",
    JSON.stringify(helperItem.changedFor) === JSON.stringify([{ chain: aboutLine, item: { id: "app-constants", title } }]) &&
      JSON.stringify(touchedChain?.alsoChanged) === JSON.stringify([{ id: "helper", title: "The helper says help" }]) &&
      JSON.stringify((await ui.item(id, "app-constants")).changedFor) === "[]",
    JSON.stringify([helperItem.changedFor, touchedChain?.alsoChanged]),
  );

  // ---- the user asks in a chain: the chain's own T3 thread answers it there, and every later Ask goes to that thread ----
  const askMessage = (n, question) =>
    `[review] review ${id} · chain ${n} · ask\nThe user selected this under "What it does" in item app-constants:\n\n> the answer now\n\nThey ask:\n\n> ${question}\n\nHandle with the use-review skill: run \`review context ${id}\`.`;
  const askUntil = async (n, kind, what) => {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const chain = await chainOf(n);
      if (chain?.ask?.status.kind === kind) return chain;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}; chain ${n} reads ${JSON.stringify(chain?.ask)}`);
      await sleep(150);
    }
  };
  const startsBeforeAsk = t3.started().length;
  const { chain: askChain } = await ui.startAsk(id, { about: onWords, text: "Why is b 42 and not 20?" });
  const working = await askUntil(askChain, "working", "the Ask's thread to start");
  const askStart = t3.started().at(-1);
  check(
    "the user's first Ask starts the chain's own thread, titled COMM and the question, with the Ask as its first message and no worktree",
    t3.started().length === startsBeforeAsk + 1 &&
      askStart.title === "COMM - Why is b 42 and not 20?" &&
      askStart.worktree === null &&
      askStart.message.startsWith(askMessage(askChain, "Why is b 42 and not 20?")) &&
      working.state === "working",
    JSON.stringify([askStart, working]),
  );
  const asAsk = { ...env, T3CODE_THREAD_ID: askStart.thread };
  const askContext = cli(asAsk, ["context", id]);
  const { title: askTitleNow } = (await ui.item(id, "app-constants")).content;
  // The project folder has the tip out, so the thread reads there. The app names it in its own form of the path.
  const projectFolder = askContext.stdout.split("\n")[1]?.replace(/^repo: /, "");
  check(
    "review context gives the Ask's thread its chain, the question, where to read the code, and the exact reply command",
    askContext.code === 0 &&
      askContext.stdout.startsWith(`review ${id} "Feature work"`) &&
      askContext.stdout.includes(
        [
          `chain ${askChain} · ask · item app-constants "${askTitleNow}" · under What it does`,
          `  Read in ${projectFolder}, which has feature out. Change no file.`,
          "  user selected:",
          "    > the answer now",
          '  user asked: "Why is b 42 and not 20?"',
          '  question to answer: "Why is b 42 and not 20?"',
        ].join("\n"),
      ) &&
      askContext.stdout.endsWith(
        [
          "",
          "Answer the question from the code, outright, in a few sentences, with Markdown where it helps. Change no code and no item.",
          "next:",
          `  review reply ${id} ${askChain} -- "<your answer>"`,
          "Then settle this T3 thread with T3's thread-organize tool, and reply in one line.",
          "",
        ].join("\n"),
      ) &&
      !askContext.stdout.includes("chapters:"),
    said(askContext),
  );
  const askCommit = cli(asAsk, ["commit", id, "--from", copy]);
  check(
    "review commit from an Ask's thread is refused, exit 1",
    askCommit.code === 1 && askCommit.stderr.includes("An Ask's thread answers a question in its chain with review reply. It changes no code and writes no item."),
    said(askCommit),
  );
  const askAnswer = cli(asAsk, ["reply", id, String(askChain), "--", "b is 42 because the **API's page size** is 42."]);
  check(
    "review reply from the Ask's thread answers its chain, and says to settle the thread",
    askAnswer.code === 0 &&
      askAnswer.stdout === `replied on chain ${askChain}\nEvery Ask in this chain is answered. Settle this T3 thread now with T3's thread-organize tool, then reply in one line.\n`,
    said(askAnswer),
  );
  const answeredChain = await chainOf(askChain);
  check(
    "the user's view then shows the chain waiting on them, with the answer from an agent",
    answeredChain?.state === "waiting" && answeredChain.ask?.status.kind === "answered" && answeredChain.entries.at(-1)?.kind === "reply" && answeredChain.entries.at(-1)?.by?.kind === "ask",
    JSON.stringify(answeredChain),
  );
  await ui.act(id, { kind: "ask_chain", chain: askChain, text: "Is 42 checked anywhere?" });
  const nextAsk = await sentTo(askStart.thread, 1);
  check(
    "a second Ask in the chain reaches the same thread as its next turn, and starts no other",
    nextAsk.length === 1 && nextAsk[0].startsWith(askMessage(askChain, "Is 42 checked anywhere?")) && t3.started().length === startsBeforeAsk + 1,
    JSON.stringify(nextAsk),
  );
  const secondAnswer = cli(asAsk, ["reply", id, String(askChain), "--", "Not yet. Nothing checks it."]);
  check("the thread answers the second Ask the same way", secondAnswer.code === 0 && (await chainOf(askChain))?.state === "waiting", said(secondAnswer));

  const { chain: quietChain } = await ui.startAsk(id, { about: onWords, text: "Why is c 3?" });
  await askUntil(quietChain, "working", "the second chain's thread to start");
  const quietThread = t3.started().at(-1).thread;
  t3.finish(quietThread);
  const stopped = await askUntil(quietChain, "stopped", "the Ask to read stopped");
  check("an Ask whose thread's run ends with no reply reads stopped, and its chain open", stopped.state === "open", JSON.stringify(stopped));
  await ui.act(id, { kind: "retry_ask", chain: quietChain });
  const resentAsk = await sentTo(quietThread, 1);
  check("Retry sends the Ask to the same thread again", resentAsk.length === 1 && resentAsk[0].startsWith(askMessage(quietChain, "Why is c 3?")), JSON.stringify(resentAsk));
  await askUntil(quietChain, "working", "the retried Ask to read working");
  cli({ ...env, T3CODE_THREAD_ID: quietThread }, ["reply", id, String(quietChain), "--", "c is 3 so the list has three entries."]);

  // ---- the user discusses a chain: a disposable T3 thread talks it through, and writes nothing to the review ----
  const talkOnly = "This thread is for talk, so it writes nothing to the review: the user asks for a change by writing a request in Review Assistant.";
  const discussRules = [
    "This thread is for talk. Change no code, and write nothing to the review.",
    "What the user decides reaches the code through a request they write in Review Assistant.",
    "The user settles this thread themselves, so leave it open.",
    `\`review context ${id}\` reads the chain again.`,
  ].join("\n");
  const startsBeforeDiscuss = t3.started().length;
  const { chain: discussChain } = await ui.startDiscuss(id, { about: onWords, text: "Is 42 the right answer?" });
  const discussedChain = await (async () => {
    const deadline = Date.now() + 30_000;
    for (;;) {
      const chain = await chainOf(discussChain);
      if (chain?.discuss.kind === "started" && chain.discuss.link !== null) return chain;
      if (Date.now() > deadline) throw new Error(`timed out waiting for the disposable thread to start; chain ${discussChain} reads ${JSON.stringify(chain?.discuss)}`);
      await sleep(150);
    }
  })();
  const discussStart = t3.started().at(-1);
  check(
    "Discuss in T3 starts a chain with the words as a comment, and a thread titled DISP with no worktree whose first message carries the chain and its rules",
    t3.started().length === startsBeforeDiscuss + 1 &&
      discussStart.title === "DISP - Is 42 the right answer?" &&
      discussStart.worktree === null &&
      discussStart.message.startsWith(
        [
          `[review] review ${id} · chain ${discussChain} · discuss`,
          "The user wants to talk this chain through with you before they decide what to ask for.",
          "",
          `The chain is about item app-constants, "${askTitleNow}".`,
          'The user selected this under "What it does" in item app-constants:',
          "",
          "> the answer now",
          "",
          "The chain so far, oldest first:",
          "",
          "The user commented:",
          "",
          "> Is 42 the right answer?",
          "",
          `Read in ${projectFolder}, which has feature out. Change no file.`,
          "",
          discussRules,
          "",
          "Handle with the use-review skill: talk with the user in this thread.",
        ].join("\n"),
      ) &&
      discussedChain.state === "open" &&
      discussedChain.entries.map((e) => e.kind).join() === "comment" &&
      discussedChain.discuss.link === `https://app.t3.codes/threads/fake/${discussStart.thread}`,
    JSON.stringify([discussStart, discussedChain]),
  );
  const asDiscuss = { ...env, T3CODE_THREAD_ID: discussStart.thread };
  const discussContext = cli(asDiscuss, ["context", id]);
  check(
    "review context gives the disposable thread its chain, where to read the code and its rules, and says to answer the user in the thread",
    discussContext.code === 0 &&
      discussContext.stdout.startsWith(`review ${id} "Feature work"`) &&
      discussContext.stdout.includes(
        [
          `chain ${discussChain} · discuss · item app-constants "${askTitleNow}" · under What it does`,
          `  Read in ${projectFolder}, which has feature out. Change no file.`,
          "  user selected:",
          "    > the answer now",
          '  user commented: "Is 42 the right answer?"',
          `item app-constants "${askTitleNow}"`,
        ].join("\n"),
      ) &&
      discussContext.stdout.endsWith(["", discussRules, "next:", "  Answer the user in this T3 thread.", ""].join("\n")) &&
      !discussContext.stdout.includes("chapters:"),
    said(discussContext),
  );
  const discussPull = cli(asDiscuss, ["pull", id, "--out", join(work, "discuss-copy")]);
  check("review pull serves the disposable thread as any thread", discussPull.code === 0 && existsSync(join(work, "discuss-copy", "review.json")), said(discussPull));
  const discussReply = cli(asDiscuss, ["reply", id, String(discussChain), "--", "Yes, 42 is right."]);
  const discussCommit = cli(asDiscuss, ["commit", id, "--from", copy]);
  check(
    "review reply and review commit from the disposable thread are refused, exit 1, with the sentence that says how a change is asked for",
    [discussReply, discussCommit].every((out) => out.code === 1 && out.stdout === "" && out.stderr.includes(`error invalid_action: ${talkOnly}`)) &&
      (await chainOf(discussChain))?.entries.map((e) => e.kind).join() === "comment",
    `${said(discussReply)}\n${said(discussCommit)}`,
  );

  // ---- the user sends a sync: the author brings the review up to the tip's code, and the round is over once it rests ----
  /** Ends every run the author has, so it is at rest. */
  const rest = (thread) => {
    for (let i = 0; i < 5; i += 1) t3.finish(thread);
  };
  const choreClose = `\n\nHandle with the use-review skill: run \`review context ${id}\`.`;
  rest(nextAuthor.thread);
  write(repo, "src/helper.ts", "export const help = (limit: number) => `help, up to ${limit}`;\n");
  commit(repo, "The helper says help, with a comma");
  view = await ui.act(id, { kind: "check" });
  const threadsBeforeSync = view.threads.length;
  check("Sync counts the item the tip's code moved under and the files no item lists", JSON.stringify(view.sync) === JSON.stringify({ behind: 1, uncovered: 2, round: null }), JSON.stringify(view.sync));
  const sentBeforeSync = t3.sent(nextAuthor.thread).length;
  await ui.act(id, { kind: "send_sync" });
  const synced = await sentTo(nextAuthor.thread, sentBeforeSync + 1);
  view = await ui.view(id);
  check(
    "Sync sends the author one message, with the counts, and starts no thread",
    synced.length === sentBeforeSync + 1 &&
      synced.at(-1).startsWith(
        `[review] review ${id} · round 4 · sync\nThe tip's code moved since the review last matched it. 1 item reads behind the code, and 2 changed files have no item.\nBring each item up to date with the code, and cover each file with an item. Change no code.${choreClose}`,
      ) &&
      view.threads.length === threadsBeforeSync &&
      view.sync.round?.n === 4,
    JSON.stringify([synced.at(-1), view.threads.length, view.sync]),
  );
  // The author's run is at work, so readings past the two that end a run leave the round underway.
  await sleep(8_000);
  view = await ui.view(id);
  check("the sync round stays underway while the author works", view.sync.round?.n === 4 && view.sync.round?.status.kind === "working", JSON.stringify(view.sync));
  const toSync = cli(asAuthor, ["context", id]);
  check(
    "review context gives the author the sync, with the item behind the code and the files no item lists",
    toSync.code === 0 &&
      toSync.stdout.includes(["round 4 · sync · bring the review up to the code:", "  items behind the code: helper", "  changed files with no item: 2, listed under uncovered files above"].join("\n")) &&
      toSync.stdout.includes("\nuncovered files: 2\n  legacy.txt\n  src/added.ts\n") &&
      toSync.stdout.includes("Work on feature. One item at a time: pull it with review pull --item,") &&
      toSync.stdout.includes("To cover a changed file with an item the review has, pull that item alone,") &&
      toSync.stdout.includes(`There is no reply to write. review commit says what is left after each commit, and the round is over once you stop.\nnext:\n  review pull ${id} --item helper\n  review pull ${id}\n  review commit ${id} --note "<what changed>"\n`) &&
      !toSync.stdout.includes("review reply"),
    said(toSync),
  );
  // The author pulls the item behind the code alone, finds its words still hold, and commits it unchanged.
  const syncHelper = join(work, "sync-helper");
  cli(asAuthor, ["pull", id, "--item", "helper", "--out", syncHelper]);
  const helperCommit = cli(asAuthor, ["commit", id, "--from", syncHelper, "--note", "The helper's words still hold"]);
  view = await ui.view(id);
  check(
    "a commit of the item alone, unchanged, says its words match the code, and review commit says what the sync still asks for",
    helperCommit.code === 0 && helperCommit.stdout.endsWith("2 changed files have no item.\n") && view.sync.behind === 0 && view.sync.uncovered === 2,
    [said(helperCommit), JSON.stringify(view.sync)].join("\n"),
  );
  // The author stops with the files still uncovered. The round is over, the window still counts what is left, and the user can send another.
  rest(nextAuthor.thread);
  view = await ui.until(id, (v) => v.sync.round === null, "the sync round to be over", 30_000);
  check("an author that rests with work left ends the round, and the window still counts the work", JSON.stringify(view.sync) === JSON.stringify({ behind: 0, uncovered: 2, round: null }), JSON.stringify(view.sync));
  const sentBeforeResync = t3.sent(nextAuthor.thread).length;
  await ui.act(id, { kind: "send_sync" });
  const resynced = await sentTo(nextAuthor.thread, sentBeforeResync + 1);
  view = await ui.view(id);
  check(
    "a new sync is taken for what is left",
    resynced.at(-1).startsWith(`[review] review ${id} · round 5 · sync\nThe tip's code moved since the review last matched it. No item reads behind the code, and 2 changed files have no item.`) && view.sync.round?.n === 5,
    JSON.stringify([resynced.at(-1), view.sync]),
  );
  const syncCopy = join(work, "sync-copy");
  cli(asAuthor, ["pull", id, "--out", syncCopy]);
  write(syncCopy, "items/helper/item.json", JSON.stringify({ chapter: 1, ...SAID, title: "The helper says help", summary: "A helper returns its word, up to a limit.", files: ["src/helper.ts", "legacy.txt", "src/added.ts"] }));
  const syncCommit = cli(asAuthor, ["commit", id, "--from", syncCopy, "--note", "Synced the helper"]);
  check(
    "review commit from the author says the review is up to date once the sync's work is done",
    syncCommit.code === 0 && syncCommit.stdout.includes("rewrote helper") && syncCommit.stdout.endsWith("The review is up to date: no item reads behind the code, and every changed file has an item.\n"),
    said(syncCommit),
  );
  rest(nextAuthor.thread);
  view = await ui.until(id, (v) => v.sync.round === null, "the sync round to be over", 30_000);
  const syncedContext = cli(asAuthor, ["context", id]);
  check(
    "once the author rests the sync round is over: the window shows nothing to sync, and the author is owed nothing",
    JSON.stringify(view.sync) === JSON.stringify({ behind: 0, uncovered: 0, round: null }) &&
      syncedContext.code === 0 &&
      !syncedContext.stdout.includes("· sync ·") &&
      syncedContext.stdout.endsWith("\nNo round is waiting on this thread. The user sends the next one from Review Assistant, and it arrives as a message in this thread.\nnext: none\n"),
    [JSON.stringify(view.sync), said(syncedContext)].join("\n"),
  );

  // ---- the user sends a tighten: the author rewrites the words that draw a warning, and the round is over once it rests ----
  write(syncCopy, "items/helper/item.json", JSON.stringify({ chapter: 1, ...SAID, title: "The helper says help", summary: "A helper returns its word, up to a limit, so callers leverage it.", files: ["src/helper.ts", "legacy.txt", "src/added.ts"] }));
  const wordyHelper = cli(env, ["commit", id, "--from", syncCopy]);
  view = await ui.view(id);
  check("an item with a banned word asks for tightening", wordyHelper.code === 0 && view.needsTightening === 1 && view.path !== null && view.tighten === null, [said(wordyHelper), view.needsTightening].join("\n"));
  const sentBeforeTighten = t3.sent(nextAuthor.thread).length;
  await ui.act(id, { kind: "send_tighten" });
  const tightened = await sentTo(nextAuthor.thread, sentBeforeTighten + 1);
  view = await ui.view(id);
  check(
    "Tighten sends the author one message saying what is wrong and what to do, and starts no thread",
    tightened.at(-1).startsWith(
      `[review] review ${id} · round 6 · tighten\n1 item needs tightening.\nTighten this review: rewrite each item that review validate warns about, leaving its files as they are. Keep the reading order, and place any item it leaves out. Change no code.${choreClose}`,
    ) &&
      view.threads.length === threadsBeforeSync &&
      view.tighten?.n === 6,
    JSON.stringify([tightened.at(-1), view.threads.length, view.tighten]),
  );
  const toTightenRound = cli(asAuthor, ["context", id]);
  check(
    "review context gives the author the tighten, with the item that draws a warning, and validate in next",
    toTightenRound.code === 0 &&
      toTightenRound.stdout.includes(["round 6 · tighten · 1 item needs tightening:", "  items that draw a warning: helper", "  reading order: keep it, and place each item it leaves out"].join("\n")) &&
      toTightenRound.stdout.includes(`\nnext:\n  review pull ${id}\n  review validate ${id}\n  review commit ${id} --note "<what changed>"\n`),
    said(toTightenRound),
  );
  write(syncCopy, "items/helper/item.json", JSON.stringify({ chapter: 1, ...SAID, title: "The helper says help", summary: "A helper returns its word, up to a limit.", files: ["src/helper.ts", "legacy.txt", "src/added.ts"] }));
  const tightCommit = cli(asAuthor, ["commit", id, "--from", syncCopy, "--note", "Tightened the helper"]);
  check("review commit from the author during a tighten says nothing of a sync", tightCommit.code === 0 && tightCommit.stdout.endsWith("\nrewrote helper · 1 item unchanged\n"), said(tightCommit));
  rest(nextAuthor.thread);
  view = await ui.until(id, (v) => v.tighten === null, "the tighten round to be over", 30_000);
  check("once the author rests the tighten round is over, and nothing needs tightening", view.needsTightening === 0 && view.tighten === null, JSON.stringify([view.needsTightening, view.tighten]));

  // ---- the user settles the review: its threads close, the T3 thread that was open is told, and git is left alone ----
  await oldThread(home, ui, id, { scope: { kind: "review", purpose: "tighten" }, message: "Anything left to tighten?", mode: "tip" });
  view = await ui.until(id, (v) => v.threads[0].phase.kind === "started", "the last thread to start");
  const last = view.threads[0];
  const toTighten = cli({ ...env, T3CODE_THREAD_ID: last.thread }, ["context", id]);
  check(
    "review context tells an old thread started to tighten the review what to rewrite, and to change no code",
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
    view.review.settledAt !== null && view.threads.length === 8 && view.threads.every((t) => t.phase.kind === "closed") && view.git.kind === "unavailable" && view.git.reason === "settled",
    JSON.stringify([view.review, view.threads.map((t) => t.phase.kind), view.git]),
  );
  const commentRefused = await ui.startChain(id, { about: commentOn, text: "One more thing." }).then(
    () => "taken",
    (e) => e.message,
  );
  check(
    "a settled review takes no new comment, and still shows its chains",
    commentRefused === `POST /v1/ui/reviews/${id}/chains: invalid_action: This review is settled. Bring it back first.` && (await chainOf(comment))?.state === "approved",
    commentRefused,
  );
  check(
    "a settled review reads no git, so no item names a chain whose commits changed it",
    JSON.stringify((await ui.item(id, "helper")).changedFor) === "[]" && JSON.stringify((await chainOf(aboutLine))?.alsoChanged) === "[]",
    JSON.stringify((await ui.item(id, "helper")).changedFor),
  );
  // Four threads were open. The fake T3 never started the agent's own, and forgot the first author, so those two messages
  // fail and are dropped, and the settle stands all the same.
  /** What T3 was sent whose first line ends with `scope`, once there are `count` of them. A dive's messages are sent the same way. */
  const told = async (scope, count) => {
    const ends = (m) => m.message.split("\n")[0].endsWith(` · ${scope}`);
    const deadline = Date.now() + 30_000;
    while (t3.sent().filter(ends).length < count && Date.now() < deadline) await sleep(250);
    return t3.sent().filter(ends);
  };
  const settledMessage = (n) => `[review] review ${id} · thread ${n} · settled\nThe user settled this review. Nothing more is needed in this thread.\n\nHandle with the use-review skill: settle this T3 thread, then stop.`;
  const sent = await told("settled", 2);
  check(
    "each T3 thread that was open and T3 still has is sent the settled message, once",
    sent.length === 2 &&
      sent.some((m) => m.thread === nextAuthor.thread && m.message === settledMessage(7)) &&
      sent.some((m) => m.thread === last.thread && m.message === settledMessage(8)),
    JSON.stringify(sent),
  );
  // A settled review asks nothing more. Dives 3 and 4 were still in progress, so each is dropped and its thread told so.
  const droppedBySettle = (await told("dropped", 3)).filter((m) => m.thread !== two.start.thread);
  check(
    "settling drops each dive still in progress, and tells its thread so, once",
    droppedBySettle.length === 2 &&
      droppedBySettle.some((m) => m.thread === three.start.thread && m.message === droppedMessage(3)) &&
      droppedBySettle.some((m) => m.thread === four.start.thread && m.message === droppedMessage(4)) &&
      (await ui.item(id, "app-constants")).dives.map((d) => `${d.n} ${d.state}`).join() === "1 landed",
    JSON.stringify(droppedBySettle),
  );

  const settledDiscuss = cli(asDiscuss, ["context", id]);
  check(
    "settling sends the disposable thread nothing, and its review context says to keep talking with the user and leave the thread open",
    t3.sent(discussStart.thread).length === 0 &&
      (await chainOf(discussChain))?.discuss.link === `https://app.t3.codes/threads/fake/${discussStart.thread}` &&
      settledDiscuss.code === 0 &&
      settledDiscuss.stdout.endsWith(`\nchain ${discussChain} · discuss · item app-constants "${askTitleNow}" · under What it does\n\nThe user settled this review. The app reads no git for it, and it takes no commit until the user brings it back.\nThis thread is for talk, and the user settles it themselves. Answer them here, and change nothing.\n`),
    `${JSON.stringify(t3.sent(discussStart.thread))}\n${said(settledDiscuss)}`,
  );
  const settledDiscussReply = cli(asDiscuss, ["reply", id, String(discussChain), "--", "Still yes."]);
  check("review reply from the disposable thread is refused on the settled review with the same sentence", settledDiscussReply.code === 1 && settledDiscussReply.stderr.includes(`error invalid_action: ${talkOnly}`), said(settledDiscussReply));

  const settledList = cli(env, ["list", "--project", repo]);
  check(
    "review list marks the review as settled, with no open threads",
    settledList.code === 0 && settledList.stdout.includes(`${id}  "Feature work"  feature against main  1 of 2 items approved  (settled)`),
    said(settledList),
  );
  // The agent of thread 2 is still at work. It finds the review settled when it asks, and when it commits.
  const settledContext = cli(agentEnv, ["context", id]);
  check(
    "review context says the review is settled, and to settle the T3 thread and stop",
    settledContext.code === 0 &&
      settledContext.stdout.startsWith(`review ${id} "Feature work" · base main · tip feature · settled\n`) &&
      settledContext.stdout.includes("\nthread 2 · item app-constants · closed\n") &&
      settledContext.stdout.endsWith("\nThe user settled this review. The app reads no git for it, and it takes no commit until the user brings it back.\nThere is nothing to do but settle this T3 thread and stop.\n") &&
      !settledContext.stdout.includes("next:"),
    said(settledContext),
  );
  // A caller the review has no thread for, such as the user's own thread, is told to leave its thread as it is.
  const stranger = cli(env, ["context", id]);
  check(
    "review context tells a thread the review doesn't know to tell the user, and not to settle its T3 thread",
    stranger.code === 0 &&
      stranger.stdout.includes("\nthread: this thread is not one the review knows\n") &&
      stranger.stdout.endsWith(
        "\nThe user settled this review. The app reads no git for it, and it takes no commit until the user brings it back.\nThere is nothing to do in it. Tell the user it is settled, and stop. Don't settle this T3 thread, which is not the review's to settle.\n",
      ),
    said(stranger),
  );
  writeFileSync(itemFile, JSON.stringify({ ...readJson(itemFile), summary: "Written after the settle." }, null, 2));
  const settledCommit = cli(agentEnv, ["commit", id, "--from", mine, "--note", "After the settle"]);
  check(
    "review commit is refused on a settled review, exit 1, and says the user brings it back first",
    settledCommit.code === 1 && settledCommit.stdout === "" && settledCommit.stderr.includes("error invalid_action: This review is settled. The user brings it back before anything more is committed to it."),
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
  // A dive's agent finds the review settled too, whatever state its dive is in. Its landed dive keeps the words it has.
  const twoSentences = { ...words, answer: "The user asked for it. The thread's commit changed it." };
  writeFileSync(diveFile, JSON.stringify(twoSentences, null, 2));
  const settledDive = cli(diveEnv, ["dive", id, "--from", diveFile]);
  check(
    "review dive is refused on a settled review, exit 1, and says to settle the T3 thread",
    settledDive.code === 1 && settledDive.stdout === "" && settledDive.stderr.includes("error invalid_action: This review is settled, so its dives take nothing more. Settle this T3 thread and stop."),
    said(settledDive),
  );
  const keptDive = await diveOf(1);
  check("the refused landing left the dive's three sentences as they were", keptDive?.state === "landed" && keptDive.answer === words.answer, JSON.stringify(keptDive));
  const settledAsk = cli({ ...env, T3CODE_THREAD_ID: four.start.thread }, ["ask", id, "Still there?"]);
  check(
    "review ask is refused the same way from the thread of a dive the settle dropped",
    settledAsk.code === 1 && settledAsk.stderr.includes("error invalid_action: This review is settled, so its dives take nothing more. Settle this T3 thread and stop."),
    said(settledAsk),
  );
  const settledDiveContext = cli(diveEnv, ["context", id]);
  check(
    "review context gives a landed dive's thread its one line, and tells it to settle the T3 thread and stop",
    settledDiveContext.code === 0 &&
      settledDiveContext.stdout.startsWith(`review ${id} "Feature work" · base main · tip feature · settled\n`) &&
      settledDiveContext.stdout.endsWith(
        '\ndive 1 · landed as "Why b is 42". Settle this T3 thread and stop.\n\nThe user settled this review. The app reads no git for it, and it takes no commit until the user brings it back.\nThere is nothing to do but settle this T3 thread and stop.\n',
      ) &&
      !settledDiveContext.stdout.includes("next:") &&
      !settledDiveContext.stdout.includes("Read in") &&
      !settledDiveContext.stdout.includes("thread:"),
    said(settledDiveContext),
  );
  const sentWhileSettled = t3.sent().length;

  view = await ui.act(id, { kind: "settle", settled: false });
  check(
    "bringing it back reads git again and reopens no thread",
    view.review.settledAt === null && view.git.kind === "ok" && view.threads.every((t) => t.phase.kind === "closed") && view.items[0].approval.state === "approved",
    JSON.stringify([view.review, view.git, view.threads.map((t) => t.phase.kind), view.items[0].approval]),
  );
  const broughtBack = cli(env, ["list", "--project", repo]);
  check("review list no longer marks it, and nothing more was sent to T3", broughtBack.code === 0 && !broughtBack.stdout.includes("(settled)") && t3.sent().length === sentWhileSettled, `${said(broughtBack)}\n${JSON.stringify(t3.sent())}`);
  check("bringing it back sends the disposable thread nothing either, and leaves its chain's line", t3.sent(discussStart.thread).length === 0 && (await chainOf(discussChain))?.discuss.kind === "started", JSON.stringify((await chainOf(discussChain))?.discuss));
  const replaced = cli(diveEnv, ["dive", id, "--from", diveFile]);
  check(
    "once the review is back, the corrected file replaces the dive and leaves no warning",
    replaced.code === 0 && replaced.stdout === 'replaced dive 1 "Why b is 42"\nSettle this T3 thread now, then stop.\n' && (await diveOf(1))?.answer === twoSentences.answer,
    said(replaced),
  );
  const closedContext = cli(agentEnv, ["context", id]);
  check(
    "review context names the settle among the reasons a thread is closed, once the review is back",
    closedContext.code === 0 &&
      closedContext.stdout.includes(
        "\nthread 2 · item app-constants · closed\n  user: \"Why is b 20? Make it 42.\"\n  This thread is closed. The user closed it, or its item was approved or removed, or its review was settled. An item you commit from its branch reads as behind the code. That is expected, and committing again changes nothing.\n  Finish what you were asked, and say in your reply that the thread was closed.\n",
      ) &&
      closedContext.stdout.includes("\nnext:\n"),
    said(closedContext),
  );

  // ---- a dive nested in a landed dive, a dive asked again, and a dive whose item was removed ----
  // These run on a review of their own, since removing its one item ends its dives and would end the ones above.
  /** A step the checks below stand on. Each is checked above for the first review, so here it has only to work. */
  const done = (out, what) => {
    if (out.code !== 0) throw new Error(`${what} failed: ${said(out)}`);
    return out;
  };
  const aside = cliJson(env, ["new", "--title", "One flag", "--base", "main", "--tip", "feature", "--project", repo]).result.data.review.id;
  const asideCopy = join(work, "aside");
  done(cli(env, ["pull", aside, "--out", asideCopy]), "pulling the second review");
  writeFileSync(join(asideCopy, "review.json"), JSON.stringify({ ...readJson(join(asideCopy, "review.json")), chapters: [{ n: 1, title: "Flags", blurb: "One flag." }], items: ["added-flag"] }, null, 2));
  write(asideCopy, "items/added-flag/item.json", JSON.stringify({ chapter: 1, ...SAID, title: "A flag is added", summary: "A new file exports a flag.", files: ["src/added.ts"] }));
  done(cli(env, ["commit", aside, "--from", asideCopy]), "committing the second review's item");
  /** Starts a dive of the second review, waits for T3 to answer the start, and answers the dive's number and the environment of its thread. */
  const asideDive = async (from) => {
    const { dive } = await ui.startDive(aside, from);
    for (const deadline = Date.now() + 30_000; ; await sleep(150)) {
      const now = (await ui.item(aside, "added-flag")).dives.find((d) => d.n === dive);
      if (now?.state === "open" && now.phase.kind !== "starting") break;
      if (Date.now() > deadline) throw new Error(`timed out waiting for dive ${dive} of the second review to start`);
    }
    return { n: dive, env: { ...env, T3CODE_THREAD_ID: t3.started().at(-1).thread } };
  };
  /** Lands a dive of the second review from a file with the name review context gives it. */
  const asideLand = (dive, content) => {
    const file = join(work, `dive-${aside}-${dive.n}.json`);
    writeFileSync(file, JSON.stringify(content, null, 2));
    done(cli(dive.env, ["dive", aside, "--from", file]), `landing dive ${dive.n} of the second review`);
  };
  const flag = { topic: "What the flag is", answer: "It is a constant that is true. Nothing reads it yet." };
  const readers = { topic: "Who reads the flag", answer: "No file of the tip reads it." };

  const outer = await asideDive({ kind: "section", item: "added-flag", section: "summary", quote: "exports a flag" });
  asideLand(outer, flag);
  const inner = await asideDive({ kind: "dive", parent: outer.n, quote: "Nothing reads it yet." });
  asideLand(inner, readers);
  const innermost = await asideDive({ kind: "dive", parent: inner.n, quote: "of the tip" });
  const nestedContext = cli(innermost.env, ["context", aside]);
  check(
    "review context gives a dive nested in two landed dives the topic and the answer of each, the outer one first",
    nestedContext.code === 0 &&
      nestedContext.stdout.includes("\ndive 3 · item added-flag · under What it does\n") &&
      nestedContext.stdout.includes(
        `\n  user selected:\n    > of the tip\n  nested in:\n    dive 1 "${flag.topic}": ${flag.answer}\n    dive 2 "${readers.topic}": ${readers.answer}\n  the section says:\n    - A new file exports a flag.\n  no question is waiting on the user\n`,
      ) &&
      !nestedContext.stdout.includes("asked before") &&
      nestedContext.stdout.endsWith(`\nWhen you can answer, write the dive's file, land it, and settle this T3 thread.\n${diveNext(aside, 3)}`),
    said(nestedContext),
  );

  const askedAgain = await asideDive({ kind: "again", dive: outer.n });
  const againContext = cli(askedAgain.env, ["context", aside]);
  check(
    "review context gives a dive that asks a landed dive again the earlier answer, and tells it to ask nothing first",
    againContext.code === 0 &&
      againContext.stdout.includes("\ndive 4 · item added-flag · under What it does\n") &&
      againContext.stdout.includes(
        `\n  user selected:\n    > exports a flag\n  asked before as dive 1 "${flag.topic}": ${flag.answer}\n  the section says:\n    - A new file exports a flag.\n  no question is waiting on the user\n`,
      ) &&
      !againContext.stdout.includes("nested in:") &&
      againContext.stdout.endsWith(`\n\nThe user asked for this dive again, so ask nothing first. Read the code, write the dive's file, land it, and settle this T3 thread.\n${diveNext(aside, 4)}`) &&
      !againContext.stdout.includes("Ask the user what they want to know"),
    said(againContext),
  );

  // Removing the item drops the two dives in progress and takes the two landed ones with it.
  done(cli(env, ["remove", aside, "added-flag"]), "removing the second review's item");
  const itemGone = "  This dive's item was removed from the review, so there is nothing to write.\n  Say so in your reply.\n";
  const goneDropped = cli(innermost.env, ["context", aside]);
  const goneLanded = cli(outer.env, ["context", aside]);
  check(
    "review context tells a dive whose item was removed that there is nothing to write, dropped or landed, and gives it no next command",
    goneDropped.code === 0 &&
      goneDropped.stdout.endsWith(`\ndive 3 · dropped. Settle this T3 thread and stop.\n${itemGone}`) &&
      goneLanded.code === 0 &&
      goneLanded.stdout.endsWith(`\ndive 1 · landed as "${flag.topic}". Settle this T3 thread and stop.\n${itemGone}`) &&
      [goneDropped, goneLanded].every((out) => !out.stdout.includes("next:") && !out.stdout.includes("review dive") && !out.stdout.includes("item added-flag")),
    `${said(goneDropped)}\n${said(goneLanded)}`,
  );

  // ---- a published guide comes in as a new review ----
  const guide = join(root, "test", "fixtures", "guide.html");
  if (existsSync(guide)) {
    const strict = cli(env, ["import", guide, "--project", repo]);
    check("review import refuses a guide whose images aren't beside it, exit 2", strict.code === 2 && strict.stderr.includes("not beside it"), said(strict));
    const imported = cliJson(env, ["import", guide, "--project", repo, "--base", "main", "--tip", "feature", "--allow-missing-images"]);
    check("review import makes a new review from the guide", imported.result.ok && imported.result.data.items > 0 && imported.result.data.review.id !== id, JSON.stringify(imported.result));

    // The guide's saved verdicts: a Needs change note comes in as a request about its whole item, in the open round, and
    // the note on an approved item as a plain comment about it.
    const [noted, approved] = (await ui.view(imported.result.data.review.id)).items.map((i) => i.id);
    const verdictsDir = tempDir("review-verdicts-");
    try {
      const verdicts = join(verdictsDir, "verdicts.json");
      const note = "Say why it tries three times.";
      const kept = "Three is right.";
      writeFileSync(verdicts, JSON.stringify({ [noted]: { state: "changes", note }, [approved]: { state: "approved", note: ` ${kept}\n` } }));
      const withNotes = cli(env, ["import", guide, "--project", repo, "--base", "main", "--tip", "feature", "--allow-missing-images", "--verdicts", verdicts]);
      const notedId = withNotes.stdout.split("\n").find((line) => /^r_\w+$/.test(line));
      const open = notedId === undefined ? null : (await ui.view(notedId)).rounds.open.map((row) => [row.chain, row.item?.id, row.words]);
      const chain = notedId === undefined ? null : (await ui.item(notedId, noted)).chains.map((c) => [c.anchor, c.state, c.entries.map((e) => [e.kind, e.text, e.round])]);
      const comment = notedId === undefined ? null : (await ui.item(notedId, approved)).chains.map((c) => [c.anchor, c.state, c.entries.map((e) => [e.kind, e.text])]);
      check(
        "review import brings a Needs change note in as a request about the whole item, in the open round, keeps an approved item's note as a comment, and says how many of each",
        withNotes.code === 0 &&
          withNotes.stdout.includes(", 1 approved, 1 request in the open round, 1 comment kept\n") &&
          JSON.stringify(open) === JSON.stringify([[1, noted, note]]) &&
          JSON.stringify(chain) === JSON.stringify([[{ kind: "item", item: noted }, "open", [["request", note, null]]]]) &&
          JSON.stringify(comment) === JSON.stringify([[{ kind: "item", item: approved }, "open", [["comment", kept]]]]),
        `${said(withNotes)}\n${JSON.stringify({ open, chain, comment })}`,
      );
      writeFileSync(verdicts, JSON.stringify({ [noted]: { state: "changes", note: "x".repeat(4001) } }));
      const tooLong = cli(env, ["import", guide, "--project", repo, "--base", "main", "--tip", "feature", "--allow-missing-images", "--verdicts", verdicts]);
      check(
        "review import refuses a Needs change note longer than a request, naming its item, exit 2",
        tooLong.code === 2 && tooLong.stderr.includes(`the Needs change note on item ${noted} is 4,001 characters, and a request is at most 4,000`),
        said(tooLong),
      );
      writeFileSync(verdicts, JSON.stringify({ [approved]: { state: "none", note: "y".repeat(4001) } }));
      const tooLongComment = cli(env, ["import", guide, "--project", repo, "--base", "main", "--tip", "feature", "--allow-missing-images", "--verdicts", verdicts]);
      check(
        "review import refuses any other note longer than a comment, naming its item, exit 2",
        tooLongComment.code === 2 && tooLongComment.stderr.includes(`the note on item ${approved} is 4,001 characters, and a comment is at most 4,000`),
        said(tooLongComment),
      );
    } finally {
      removeQuietly(verdictsDir);
    }
  } else console.log("skip  review import (test/fixtures/guide.html is not there)");

  // ---- an item's why, evidence and added sections, on the demo seed ----
  const lanes = new Map();
  const note = (lane, text) => lanes.set(lane, [...(lanes.get(lane) ?? []), text]);
  const laneCheck = (lane, what, ok, detail = "") => {
    note(lane, `${ok ? "ok  " : "FAIL"}  ${what}`);
    check(`${lane}: ${what}`, ok, detail);
  };
  /** Runs this checkout's CLI, or `app`'s, and keeps the command and what it printed in the lane's transcript. */
  const runIn = (lane, at, args, app) => {
    const out = cli(at, args, app === undefined ? {} : { app });
    note(lane, [`$ review ${args.join(" ")}${app === undefined ? "" : `    (the CLI of ${app})`}`, `exit ${out.code}`, out.stdout.trimEnd(), out.stderr.trimEnd()].filter((l) => l !== "").join("\n"));
    return out;
  };
  const scratch = (prefix) => {
    const dir = tempDir(prefix);
    fieldDirs.push(dir);
    return dir;
  };
  /** The demo review, seeded in a new home by `app`'s own seed. */
  const seedAt = (app) => {
    const out = spawnSync(process.execPath, [join(app, "scripts", app === root ? "legacy-seed.mjs" : "seed-demo.mjs"), "--no-open", scratch("review-fields-home-")], { encoding: "utf8" });
    const line = out.stdout.split("\n").find((l) => l.startsWith("SEED "));
    if (out.status !== 0 || line === undefined) throw new Error(`the seed of ${app} failed: ${out.stdout}${out.stderr}`);
    const seeded = JSON.parse(line.slice("SEED ".length));
    fieldDirs.push(dirname(seeded.repo));
    return { ...seeded, env: runEnv(seeded.home, seeded.state) };
  };
  const serve = async (at, app) => {
    const started = await startHeadless(at, app);
    fieldServers.push(started);
    return { server: started, ui: uiClient(started) };
  };
  /** Stops a server the lanes started, which then is no longer theirs to stop at the end. */
  const halt = async (served) => {
    fieldServers.splice(fieldServers.indexOf(served.server), 1);
    await served.server.stop();
  };

  const head = seedAt(root);
  const headUi = (await serve(head.env)).ui;
  const old = trunk === null ? null : seedAt(trunk);
  const oldServed = old === null ? null : await serve(old.env, trunk);

  // validate of the whole demo review, timed ten runs at a time, at trunk and at head in turn
  const sides = [...(old === null ? [] : [{ name: "trunk", seed: old, app: trunk }]), { name: "head", seed: head, app: undefined }].map((side) => {
    const copyDir = scratch("review-fields-perf-");
    runIn("perf", side.seed.env, ["pull", side.seed.review, "--out", copyDir], side.app);
    return { ...side, copyDir, ms: [] };
  });
  for (let round = 1; round <= 3; round += 1) {
    for (const side of sides) {
      const runs = [];
      for (let i = 0; i < 10; i += 1) {
        const started = performance.now();
        const out = cli(side.seed.env, ["validate", side.seed.review, "--from", side.copyDir], side.app === undefined ? {} : { app: side.app });
        runs.push(performance.now() - started);
        if (out.code !== 0) throw new Error(`validate at ${side.name} failed: ${said(out)}`);
      }
      side.ms.push(...runs);
      note("perf", `${side.name} round ${round}: median ${median(runs).toFixed(0)} ms over ${runs.map((ms) => ms.toFixed(0)).join(", ")}`);
    }
  }
  const medians = Object.fromEntries(sides.map((side) => [side.name, median(side.ms)]));
  note("perf", sides.map((side) => `${side.name} median of ${side.ms.length} runs: ${medians[side.name].toFixed(0)} ms`).join("\n"));
  if (medians.trunk === undefined) console.log("skip  timing against trunk (no --trunk)");
  else laneCheck("perf", "validate at head is under 1.25 times trunk's median, or under 50 ms above it", medians.head < medians.trunk * 1.25 || medians.head < medians.trunk + 50, JSON.stringify(medians));

  const OLD = "toast-becomes-notice";
  /** Pulls the old-shape item and commits it untouched, and answers what the pull wrote. */
  const untouched = async (at, ui, id, app, where) => {
    const lane = "old-item-unchanged";
    const before = (await ui.item(id, OLD)).revision.n;
    const dir = scratch("review-fields-old-");
    runIn(lane, at, ["pull", id, "--item", OLD, "--out", dir], app);
    const out = runIn(lane, at, ["commit", id, "--from", dir], app);
    const after = (await ui.item(id, OLD)).revision.n;
    note(lane, `${where}: revision ${before} before the commit, ${after} after`);
    laneCheck(lane, `${where}: committing the old-shape item untouched changes nothing and keeps its revision`, out.code === 0 && out.stdout.includes("nothing changed") && before === after, said(out));
    const warned = out.stdout.split("\n").filter((line) => line.startsWith(`items/${OLD}/item.json#`) && line.includes(": warning "));
    laneCheck(lane, `${where}: the untouched item draws no warning line`, warned.length === 0, said(out));
    return readJson(join(dir, "items", OLD, "item.json"));
  };
  const empties = (item) => JSON.stringify([item.why, item.steps, item.evidenceLead, item.noEvidence, item.fileNotes, item.sections]) === JSON.stringify([null, null, null, null, {}, []]);
  if (old === null || oldServed === null) console.log("skip  the old-shape item at trunk (no --trunk)");
  else {
    await untouched(old.env, oldServed.ui, old.review, trunk, "trunk");
    await halt(oldServed);
    // The rows trunk wrote, read by this build: the words of a real old item, hashed as trunk hashed them.
    const onOld = await serve(old.env);
    const pulled = await untouched(old.env, onOld.ui, old.review, undefined, "head on the rows trunk wrote");
    laneCheck("old-item-unchanged", "head on the rows trunk wrote: the pull writes each new key, empty", empties(pulled), JSON.stringify(pulled));
    await halt(onOld);
  }
  laneCheck("old-item-unchanged", "head: the pull writes each new key, empty", empties(await untouched(head.env, headUi, head.review, undefined, "head")));

  /** A pull of one clean item, to add an item to. */
  const fresh = (lane) => {
    const dir = scratch("review-fields-copy-");
    runIn(lane, head.env, ["pull", head.review, "--item", "card-own-header", "--out", dir]);
    return dir;
  };
  const SIGN_IN = {
    chapter: 3,
    title: "The sign-in button says Sign in",
    summary: "The sign-in button read Log in on main. It reads Sign in now.",
    why: "The menu and the help pages already say sign in, so the button now matches them.",
    excerpts: [{ file: "src/pages/SignIn.tsx", caption: "The label.", before: "<button>Log in</button>", after: "<button>Sign in</button>" }],
    files: ["src/pages/SignIn.tsx"],
  };
  const commitItem = (lane, dir, item, fields) => {
    write(dir, `items/${item}/item.json`, JSON.stringify({ ...SIGN_IN, ...fields }, null, 2));
    return runIn(lane, head.env, ["commit", head.review, "--from", dir]);
  };

  let lane = "missing-why";
  let out = commitItem(lane, fresh(lane), "sign-in-no-why", { why: null });
  laneCheck(lane, "a simple new item with no separate rationale commits without a missing_why warning", out.code === 0 && !out.stdout.includes("missing_why") && !out.stderr.includes("missing_why"), said(out));

  lane = "round-trip";
  const full = {
    chapter: 3,
    title: "The sign-in button says Sign in",
    visible: true,
    ruling: "not-ruled",
    partly: false,
    summary: "The sign-in button read Log in on main. It reads Sign in now.",
    why: "The menu and the help pages already say sign in, so the button now matches them.",
    history: null,
    quotes: [],
    notRuled: ["The wording Sign in."],
    pros: ["One name for one action."],
    cons: ["Screenshots in the help pages still show Log in."],
    open: [],
    excerpts: [{ file: "src/pages/SignIn.tsx", caption: "The label.", before: "<button>Log in</button>", after: "<button>Sign in</button>" }],
    tests: [],
    arch: null,
    shots: [],
    noShots: "The check has no screen to take a picture of.",
    steps: { setup: "npm run dev", do: ["Open the sign-in page."], see: "The button reads Sign in." },
    evidenceLead: "steps",
    noEvidence: null,
    files: ["src/pages/SignIn.tsx"],
    fileNotes: { "src/pages/SignIn.tsx": "The button's label." },
    sections: [
      { type: "BeforeAfter", key: "change", title: "The button", before: "Log in", after: "Sign in" },
      { type: "Costs", key: "costs", cons: null },
      { type: "Note", key: "help", title: "Help pages", text: "The help pages get their new screenshots in a branch of their own." },
    ],
  };
  const written = `${JSON.stringify(full, null, 2)}\n`;
  const fullDir = fresh(lane);
  write(fullDir, "items/sign-in-full/item.json", written);
  out = runIn(lane, head.env, ["commit", head.review, "--from", fullDir]);
  laneCheck(lane, "a new item with every new field commits", out.code === 0 && out.stdout.includes("created sign-in-full"), said(out));
  const backDir = scratch("review-fields-back-");
  runIn(lane, head.env, ["pull", head.review, "--item", "sign-in-full", "--out", backDir]);
  const pulledBack = readFileSync(join(backDir, "items", "sign-in-full", "item.json"), "utf8");
  note(lane, `pulled item.json:\n${pulledBack.trimEnd()}`);
  laneCheck(lane, "the item.json a fresh pull writes is the one committed, byte for byte", pulledBack === written, pulledBack);

  lane = "four-sections";
  out = commitItem(lane, fresh(lane), "sign-in-four", { sections: [...full.sections, { type: "Points", key: "more", title: "More", points: ["One more point."] }] });
  laneCheck(lane, "an item with four sections is refused at /sections", out.code === 1 && out.stderr.includes("items/sign-in-four/item.json#/sections: error invalid_item:"), said(out));

  lane = "unknown-section";
  out = commitItem(lane, fresh(lane), "sign-in-chart", { sections: [{ type: "Chart", key: "bars" }] });
  laneCheck(lane, "a section of a type the catalog lacks is refused at /sections/0/type", out.code === 1 && out.stderr.includes("items/sign-in-chart/item.json#/sections/0/type: error invalid_item:"), said(out));

  lane = "no-evidence";
  const bareDir = fresh(lane);
  out = commitItem(lane, bareDir, "sign-in-bare", { excerpts: [] });
  laneCheck(lane, "a new item that nothing shows, with no noEvidence, is refused with no_evidence", out.code === 1 && out.stderr.includes("items/sign-in-bare/item.json#/noEvidence: error no_evidence:"), said(out));
  out = commitItem(lane, bareDir, "sign-in-bare", { excerpts: [], noEvidence: "A label is one word, and the check has no screen to show it on." });
  laneCheck(lane, "the same item with a noEvidence commits", out.code === 0 && out.stdout.includes("created sign-in-bare"), said(out));

  lane = "no-steps";
  out = commitItem(lane, fresh(lane), "sign-in-no-steps", { visible: true });
  laneCheck(lane, "a visible item with no steps commits with a no_steps warning", out.code === 0 && out.stdout.includes("items/sign-in-no-steps/item.json#/steps: warning no_steps:"), said(out));

  lane = "file-without-evidence";
  out = commitItem(lane, fresh(lane), "sign-in-two-files", { files: ["src/pages/SignIn.tsx", "src/http/errors.ts"] });
  laneCheck(lane, "a file no excerpt and no test names draws a warning that names it", out.code === 0 && out.stdout.includes("items/sign-in-two-files/item.json#/files: warning file_without_evidence: no excerpt or test names src/http/errors.ts;"), said(out));

  lane = "old-item-warning";
  let tightenBefore = (await headUi.view(head.review)).needsTightening;
  runIn(lane, head.env, ["context", head.review]);
  const oldDir = scratch("review-fields-retitle-");
  runIn(lane, head.env, ["pull", head.review, "--item", OLD, "--out", oldDir]);
  const oldFile = join(oldDir, "items", OLD, "item.json");
  writeFileSync(oldFile, JSON.stringify({ ...readJson(oldFile), title: "`Toast` is now `Notice`, and nothing else about it changes" }, null, 2));
  out = runIn(lane, head.env, ["commit", head.review, "--from", oldDir]);
  runIn(lane, head.env, ["context", head.review]);
  let tightenAfter = (await headUi.view(head.review)).needsTightening;
  note(lane, `items to tighten: ${tightenBefore} before, ${tightenAfter} after`);
  laneCheck(lane, "retitling an older item keeps its optional rationale empty", out.code === 0 && !out.stdout.includes("missing_why") && out.stdout.includes(`rewrote ${OLD}`), said(out));
  laneCheck(lane, "the concise rewrite adds nothing to Tighten's count", tightenAfter === tightenBefore, `${tightenBefore} then ${tightenAfter}`);

  lane = "repeated";
  tightenBefore = tightenAfter;
  out = commitItem(lane, fresh(lane), "sign-in-repeat", { why: "It reads Sign in now. The menu already says sign in." });
  runIn(lane, head.env, ["context", head.review]);
  tightenAfter = (await headUi.view(head.review)).needsTightening;
  note(lane, `items to tighten: ${tightenBefore} before, ${tightenAfter} after`);
  laneCheck(lane, "a why that repeats a sentence of the summary draws a style warning", out.code === 0 && out.stdout.includes("items/sign-in-repeat/item.json#/why: warning style: \"It reads Sign in now.\" says again what the summary says"), said(out));
  laneCheck(lane, "Tighten counts one more item", tightenAfter === tightenBefore + 1, `${tightenBefore} then ${tightenAfter}`);

  if (laneOut !== null) {
    mkdirSync(laneOut, { recursive: true });
    for (const [name, text] of lanes) writeFileSync(join(laneOut, `${name}.txt`), `${text.join("\n\n")}\n`);
    console.log(`lanes: ${[...lanes.keys()].map((name) => join(laneOut, `${name}.txt`)).join(", ")}`);
  }

  // ---- with no server running, the CLI starts one ----
  await server.stop();
  server = null;
  const noElectron = { ...env, NODE_OPTIONS: `--require ${JSON.stringify(join(root, "scripts", "lib", "no-electron.cjs"))}` };
  const again = cliJson(noElectron, ["list", "--project", repo]);
  check("the CLI starts the app when none is running, on the same data, without loading electron", again.result.ok && again.result.data.some((r) => r.id === id && r.tally.approved === 1), JSON.stringify(again.result));
  stray = readJson(join(home, "api.json")).pid;
} catch (e) {
  failures += 1;
  console.log(`FAIL  the script threw: ${e instanceof Error ? e.stack : e}`);
} finally {
  if (server !== null) await server.stop();
  for (const started of fieldServers) await started.stop();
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
  for (const dir of fieldDirs) removeQuietly(dir);
}

if (failures > 0) {
  console.log(`\n${failures} check${failures === 1 ? "" : "s"} failed`);
  process.exit(1);
}
console.log("\nVERIFIED");
