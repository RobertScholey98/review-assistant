// Historical walkthroughs build the fixture launcher before seeding this disposable profile.
import { setupStorefront, BASE, TIP, ITEMS, chapters, order, path, pr, writeItems } from "./lib/storefront.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { initFakeT3 } from "../test/fake-t3/control.mjs";
import { cli, cliJson, commit, commitOnBranch, initRepo, oldThread, readJson, requireBuilt, runEnv, startHeadless, tempDir, uiClient, write } from "./lib/harness.mjs";

const [mode, folder, ...extra] = process.argv.slice(2);
if (mode !== "--no-open" || extra.length) throw new Error("usage: node scripts/legacy-seed.mjs --no-open [<home>]");
requireBuilt("dist/legacy/cli/main.js", "dist/legacy/server/headless.js");

const home = folder === undefined ? tempDir("review-demo-home-") : resolve(folder);
mkdirSync(home, { recursive: true });
const work = tempDir("review-demo-");
const statePath = join(work, "t3-state.json");
const repo = initRepo(join(work, "storefront"));
setupStorefront(repo);
const env = runEnv(home, statePath);
/** The T3 thread the agent that writes the review runs in. The fake knows it, so the app can ask where it is. */
const WRITER = "5a000000-0000-4000-8000-0000000000aa";
const t3 = initFakeT3(statePath, { createBranches: true, threads: { [WRITER]: { title: "Write the review: Storefront UI refresh" } } });

const must = (out, what) => {
  if (!out.result.ok) throw new Error(`${what}: ${out.result.error.code}: ${out.result.error.message}${out.result.error.issues ? `\n${out.result.error.issues.map((i) => `${i.file}: ${i.message}`).join("\n")}` : ""}`);
  return out.result.data;
};

// ---- an agent writes the review, a chapter at a time ----

const server = await startHeadless(env);
const ui = uiClient(server);
const { review } = must(cliJson(env, ["new", "--title", "Storefront UI refresh", "--base", "main", "--tip", "ui/refresh", "--thread", WRITER, "--project", repo]), "review new");
const id = review.id;
const copy = join(work, "copy");
must(cliJson(env, ["pull", id, "--out", copy]), "review pull");
writeFileSync(join(copy, "review.json"), JSON.stringify({ ...readJson(join(copy, "review.json")), chapters, items: order }, null, 2));
writeItems(copy, order.filter((item) => ITEMS[item].chapter === 1));
must(cliJson(env, ["commit", id, "--from", copy, "--thread", WRITER, "--note", "Chapter 1"]), "the first commit");
writeItems(copy, order.filter((item) => ITEMS[item].chapter === 2));
must(cliJson(env, ["commit", id, "--from", copy, "--thread", WRITER, "--note", "Chapter 2"]), "the second commit");
// An item in the shape a build from before items said why left it: the same words with no why, and nothing else new.
const oldShape = join(copy, "items", "toast-becomes-notice", "item.json");
const { why: _why, ...unsaid } = readJson(oldShape);
writeFileSync(oldShape, JSON.stringify(unsaid, null, 2));
must(cliJson(env, ["commit", id, "--from", copy, "--thread", WRITER, "--note", "Written before items said why"]), "the old-shape item");
writeFileSync(join(copy, "review.json"), JSON.stringify({ ...readJson(join(copy, "review.json")), path, pr }, null, 2));
must(cliJson(env, ["commit", id, "--from", copy, "--thread", WRITER, "--note", "The reading order"]), "the reading order");

// ---- the user reviews: approvals, and a thread in each state the window shows ----
// Each thread is one an earlier version started from an item. Nothing in the window starts one now, and it still shows them.

const start = async (item, message, mode = "worktree") => {
  await oldThread(home, ui, id, { scope: { kind: "item", item }, message, mode });
  const view = await ui.until(id, (v) => v.threads[0].phase.kind !== "starting", `the thread on ${item} to start`);
  return view.threads[0];
};
const asAgent = (thread) => ({ ...env, T3CODE_THREAD_ID: thread });

// Approved, which closed the thread the user had asked a question in.
await start("colour-tokens", "Is the lighter indigo on the chart bars one of our colours, or new for the dark theme?", "tip");
await ui.act(id, { kind: "approve", item: "colour-tokens" });

// Approved, then the code moved: stale.
await ui.act(id, { kind: "approve", item: "button-two-sizes" });
write(repo, "src/components/Button.tsx", TIP["src/components/Button.tsx"].replace("lg: 44", "lg: 48"));
commit(repo, "Large buttons are 48px, for touch");

// Written, then the code moved and nobody has rewritten it: its words are behind.
write(repo, "src/components/Notice.tsx", BASE["src/components/Toast.tsx"].replace("export function Toast(", "export function Notice(").replace("info: 'info'", "info: 'note'"));
commit(repo, "The info notice gets its own icon");

// In a thread that owns a branch with no commits yet.
await start("card-own-header", "A card with no title still gets an empty header's height. Drop the header when there is no title.");

// In a thread that works on the tip branch itself.
await start("spinner-busy-state", "Give it a reduced-motion variant.", "tip");

// In a thread whose branch is ahead of the tip, with the item rewritten to match it.
const retry = await start("retry-with-backoff", "A 404 will never succeed. Skip the retries for any 4xx.");
commitOnBranch(repo, retry.branch, "Don't retry a 4xx", (tree) => {
  write(tree, "src/http/retry.ts", TIP["src/http/retry.ts"].replace("      last = e;\n", "      last = e;\n      if (e instanceof ClientError) throw e;\n").replace("const DELAYS", "export class ClientError extends Error {}\n\nconst DELAYS"));
  write(tree, "test/retry.test.ts", TIP["test/retry.test.ts"] + "it('gives up at once on a 4xx', () => expect(1).toBe(1));\n");
});
const mine = join(work, "retry");
must(cliJson(asAgent(retry.thread), ["pull", id, "--item", "retry-with-backoff", "--out", mine]), "the retry pull");
const retryFile = join(mine, "items", "retry-with-backoff", "item.json");
const retryItem = readJson(retryFile);
writeFileSync(
  retryFile,
  JSON.stringify(
    {
      ...retryItem,
      title: "A failed request is retried three times, unless the failure is the caller's",
      summary: `${retryItem.summary} A 4xx is the exception: it is thrown at once, since asking again can't change it.`,
      cons: ["Worst case, a failure takes 4.2 s longer to show."],
      open: [],
      tests: [...retryItem.tests, { file: "test/retry.test.ts", name: "gives up at once on a 4xx", kind: "unit", proves: "A 404 is tried once.", mutation: "Remove the ClientError check: the test fails." }],
    },
    null,
    2,
  ),
);
must(cliJson(asAgent(retry.thread), ["commit", id, "--from", mine, "--note", "A 4xx is no longer retried"]), "the retry rewrite");

// A start T3 refused.
t3.setFail(["start"]);
await start("errors-say-what-failed", "Give 403 and 429 their own sentences.");
t3.setFail(false);

// In a thread that owns a branch cut from the tip as it now is, which verify:2 commits to and merges.
await start("dashboard-loading-and-failure", "The message says retry and there's nothing to press. Add the button.");

// A dive that landed. The user selected the cost under What it costs, and the agent answered from the code at the tip, in the dive's
// own thread.
const cost = "Worst case, a failure takes 4.2 s longer to show.";
const { dive } = await ui.startDive(id, { kind: "section", item: "retry-with-backoff", section: "risk", quote: cost });
for (const deadline = Date.now() + 20_000; ; await new Promise((r) => setTimeout(r, 150))) {
  const found = (await ui.item(id, "retry-with-backoff")).dives.find((d) => d.n === dive);
  if (found !== undefined && found.phase.kind !== "starting") break;
  if (Date.now() > deadline) throw new Error("timed out waiting for the dive's thread to start");
}
const diveThread = t3.started().at(-1).thread;
const diveFile = join(work, "dive.json");
writeFileSync(
  diveFile,
  JSON.stringify(
    {
      topic: "Where the 4.2 s comes from",
      answer: "The three waits add up to 4.2 s. A request that fails all four tries shows its failure that much later than it did on `main`.",
      detail: ["Each wait is four times the one before it:", "", "- 200 ms before the second try", "- 800 ms before the third", "- 3.2 s before the fourth", "", "The first try has no wait, so a request that works is no slower."].join("\n"),
      snippets: [{ file: "src/http/retry.ts", caption: "The waits, in the order `withRetry` takes them.", code: "const DELAYS = [200, 800, 3200];" }],
    },
    null,
    2,
  ),
);
const landed = cli(asAgent(diveThread), ["dive", id, "--from", diveFile]);
if (landed.code !== 0) throw new Error(`review dive failed: ${landed.stdout}${landed.stderr}`);
// The agent's turn is over once the dive has landed.
t3.finish(diveThread);

const view = await ui.until(id, (v) => v.threads.find((t) => t.n === retry.n)?.work?.state === "ahead", "the retry branch's commits to show");
console.log(`seeded ${id} "${view.review.title}": ${view.items.length} items, ${view.threads.length} threads, 1 dive, ${view.files.filter((f) => f.items.length === 0).length} uncovered files`);
for (const item of view.items) console.log(`  ${item.status.padEnd(9)} ${item.freshness.padEnd(8)} ${item.id}`);

const seed = { home, repo, state: statePath, review: id };
await server.stop();
console.log(`SEED ${JSON.stringify(seed)}`);
