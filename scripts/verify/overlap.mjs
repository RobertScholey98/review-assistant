// A05. A local Git repository in an isolated private profile. Only the built browser and review CLI exercise decisions and storage.
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { chromium } from "playwright";
import {
  git,
  write,
  readJson,
  initRepo,
  commit,
  uiClient,
  cliJson,
} from "../lib/harness.mjs";
import { launchRun } from "../lib/launch.mjs";
import { capturePrivate } from "../lib/privateCapture.mjs";
const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const run = launchRun("review-overlap-", { env: { REVIEW_MODEL: "gpt-6.1-terra", REVIEW_EFFORT: "low" } });
const tmp = run.dir;
const env = run.env;
const checks = [],
  files = [],
  errors = [];
function check(name, observed, expected) {
  const result = { name, observed, expected, passed: false };
  checks.push(result);
  assert.deepEqual(observed, expected, name);
  result.passed = true;
  console.log("OK", name);
}
let app, browser, page;
const wait = (s) => page.locator(s).first().waitFor({ state: "visible" });
const click = (s) => page.locator(s).first().click();
const idle = () =>
  page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
async function shot(suffix, label) {
  if (!out) return;
  await idle();
  const file = "overlap-" + suffix + ".png";
  const viewport = page.viewportSize();
  const masked = await capturePrivate(page, { path: join(out, file) });
  files.push({ file, masked, label, ...viewport, viewport, theme: "light", reduced: true });
}
async function eventually(fn) {
  const until = Date.now() + 7_000;
  while (Date.now() < until) {
    if (await fn()) return;
    await new Promise((resolve) => setTimeout(resolve, 65));
  }
  throw Error("The decision didn't propagate.");
}
try {
  const repo = initRepo(join(tmp, "dispatch"));
  const target = "queue.ts";
  const retry = (n) => "export const delaySeconds = " + n + ";";
  const contents = (n, b) =>
    [
      retry(n),
      "",
      "export function nextAttempt(now: number) {",
      "  return now + delaySeconds * 1000;",
      "}",
      "",
      "export const maxAttempts = " + b + ";",
      "",
    ].join("\n");
  write(repo, target, contents(60, 2));
  write(repo, "obsolete.ts", "export const legacy = true;\n");
  write(repo, "old.md", "How to restart a queued job\n");
  write(repo, "check.sh", "echo previous\n");
  git(repo, "config", "core.filemode", "true");
  commit(repo, "Initial queue settings");
  git(repo, "switch", "-qc", "retry-delay");
  git(repo, "mv", "old.md", "queue.md");
  git(repo, "rm", "-q", "obsolete.ts");
  write(repo, target, contents(15, 3));
  write(repo, "worker.ts", "export { nextAttempt } from './queue';\n");
  write(repo, "icon.bin", Buffer.from([0, 1, 22, 255, 0, 3]));
  write(repo, "check.sh", "echo today\n");
  commit(repo, "Retry stalled jobs sooner");
  app = await run.host();
  const client = uiClient(app);
  const call = (...args) => {
    const { result } = cliJson(env, args, { cwd: repo });
    if (!result.ok) throw Error(result.error.message);
    return result.data;
  };
  const id = call("new", "--project", repo, "--title", "Queue retries", "--base", "main", "--tip", "retry-delay").review.id;
  const copy = join(tmp, "copy");
  call("pull", id, "--out", copy);
  const meta = readJson(join(copy, "review.json"));
  const one = { chapter: 1, visible: true, ruling: "not-ruled", partly: false, files: [target] };
  const excerpt = { file: target, before: retry(60), after: retry(15) };
  const items = {
    "stalled-jobs": {
      ...one,
      title: "Retry a stalled job after 15 seconds",
      summary: "The worker waits 15 seconds between attempts, down from one minute.",
      excerpts: [{ ...excerpt, caption: "Resume a stalled job sooner." }],
    },
    "attempt-window": {
      ...one,
      title: "Shorten the gap between notifications",
      open: ["Should notifications use the same delay as the worker?"],
      summary:
        "The next-attempt timestamp uses the same delay. A notification that shows this time will now offer an earlier retry.",
      excerpts: [{ ...excerpt, caption: "Show the earlier retry time." }],
    },
  };
  write(
    copy,
    "review.json",
    JSON.stringify({
      ...meta,
      items: Object.keys(items),
      chapters: [{ n: 1, title: "Retry timing", blurb: "One setting controls two decisions." }],
    }),
  );
  for (const [slug, item] of Object.entries(items)) write(copy, "items/" + slug + "/item.json", JSON.stringify(item));
  call("commit", id, "--from", copy, "--note", "Describe the shared queue delay");
  const view = async () => await client.view(id);
  const approvals = async () => (await view()).items.map((item) => item.approval.state);
  const file = async (name) => (await view()).files.find((f) => f.path === name);
  const coverage = async (name) => (await file(name)).coverage;
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce", colorScheme: "light" });
  page.setDefaultTimeout(7_000);
  page.on("pageerror", (e) => errors.push(e.name));
  const open = async () => {
    await page.goto(app.url);
    await click('[data-review-card="' + id + '"] [data-card-open]');
    await wait("[data-review-panel-head]");
  };
  await open();
  await wait("[data-chapter-label],[data-path-group-label]");
  if (!(await page.locator('[data-item-row="stalled-jobs"]').isVisible()))
    await click("[data-chapter-label],[data-path-group-label]");
  await click('[data-item-row="stalled-jobs"]');
  await wait('[data-item-page="stalled-jobs"] h1');
  const itemCoverage = page.locator('[data-item-page="stalled-jobs"] [data-item-coverage]');
  await itemCoverage.waitFor();
  check("Before deciding, the reader sees exactly which part of the shared file this item covers",
    (await itemCoverage.innerText()).trim(), "This item covers 1 of 2 changes.");
  await page.locator("[data-page-scroll]").focus();
  await page.keyboard.press("a");
  await wait('[data-item-page="attempt-window"] h1');
  await wait("[data-toast-action]");
  check("The keyboard approval names the affected coverage and offers undo",
    [await approvals(), (await coverage(target)).selection, (await page.locator("[data-toast-action]").innerText()),
      await page.getByText("1 of 2 changes approved in the linked file.", { exact: true }).isVisible()],
    [["approved", "none"], [0], "Undo", true]);
  await shot("keyboard", "After advancing, Undo identifies the previous item and the single credited change");
  await click("[data-toast-action]");
  await wait('[data-item-page="stalled-jobs"] h1');
  // Both items are on one page, so the heading was there before the click and says nothing of the undo.
  await eventually(async () => (await approvals())[0] === "none");
  check("Undo returns to the item and withdraws only its new coverage",
    [await approvals(), (await coverage(target)).selection], [["none", "none"], []]);
  await page.locator("[data-guide-pinned]").click({ modifiers: ["Shift"] });
  await click("[data-diff-open]");
  await wait('[data-approve-block="1"]');
  // Open a second window at the exact same revision. Delay only its outbound click,
  // leaving all reads, invalidations and writes on the real server.
  const button = (block, pressed) => '[data-approve-block="' + block + '"][aria-pressed="' + pressed + '"]';
  await click(button(0, false));
  await wait(button(0, true));
  const second = await browser.newPage({ viewport: { width: 1440, height: 920 }, reducedMotion: "reduce", colorScheme: "light" });
  second.setDefaultTimeout(7000);
  second.on("pageerror", e => errors.push(e.name));
  await second.goto(app.url);
  await second.locator('[data-review-card="' + id + '"] [data-card-open]').click();
  await second.locator("[data-review-panel-head]").first().waitFor();
  if (!await second.locator(button(0, true)).isVisible()) {
    await second.locator("[data-sidebar-tab=files]").click();
    await second.locator('[data-tree-file="queue.ts"]').click();
  }
  const workspace = "/v1/ui/reviews/" + id + "/workspace";
  async function concurrent(selector, advance) {
    let started;
    const unlock = Promise.withResolvers();
    const route = async request => {
      const write = request.request();
      if (write.method() === "POST" && write.postDataJSON()?.kind === "file") {
        started = write.postDataJSON();
        await unlock.promise;
      }
      await request.continue();
    };
    await second.route("**" + workspace, route);
    const response = second.waitForResponse(r => new URL(r.url()).pathname === workspace &&
      r.request().method() === "POST" && r.request().postDataJSON()?.kind === "file");
    try {
      await second.locator(selector).first().click();
      await eventually(() => started !== undefined);
      await advance(started);
    } finally {
      unlock.resolve();
    }
    const result = await response;
    await second.unroute("**" + workspace, route);
    return result;
  }
  const undo = await concurrent(button(0, true), async sent => {
    check("An undo names the observed block and prior checks", [sent.block, sent.previous, sent.value], [0, [0], []]);
    await click(button(1, false));
    await wait(button(1, true));
    await eventually(async () => (await coverage(target)).approved);
  });
  check("An independent block change can finish after another window approves the file", undo.ok(), true);
  await second.locator(button(1, true)).waitFor();
  await second.locator(button(0, false)).waitFor();
  await wait(button(0, false));
  check("Undo preserves the other window's decision", (await coverage(target)).selection, [1]);
  await shot("windows", "An undo in a second window left the independently reviewed block approved");
  const staleFile = await concurrent("[data-approve-file][aria-pressed=false]", async sent => {
    check("The file action names its observed selection", [sent.previous, sent.value], [[1], "all"]);
    await click(button(1, true));
    await wait(button(1, false));
    await eventually(async () => !(await coverage(target)).covered);
  });
  const refusal = (await staleFile.json()).error;
  check("An out-of-date whole-file click is refused, and says a decision was made elsewhere", [refusal?.code, refusal?.reason], ["stale", "decided_elsewhere"]);
  await second.locator(button(1, false)).waitFor();
  check("The stale approval changes neither the file nor either behaviour", [(await coverage(target)).selection, await approvals()], [[], ["none", "none"]]);
  await second.close();
  const expand = async () => {
    if (!(await page.locator('[data-block-item="attempt-window"]').isVisible()))
      await click('[data-block="0"] button[aria-expanded=false]');
    await wait('[data-block-item="attempt-window"]');
  };
  await expand();
  check(
    "Both items explain one edited block",
    await page
      .locator('[data-block="0"] [data-block-item]')
      .evaluateAll((els) => els.map((e) => e.dataset.blockItem).sort()),
    ["attempt-window", "stalled-jobs"],
  );
  await shot("first", "Two behaviours share one change, with the other block still unexplained");
  const openQuestion = (await view()).items[1];
  check("A question cannot be silently approved", !!openQuestion.reviewCheck?.questions.length, true);
  await assert.rejects(() => client.act(id, { kind: "approve", item: openQuestion.id, expected: openQuestion.decisionToken }), /: stale: The questions, requests or code to check on this item changed, or were not checked\./);
  await click('[data-approve-item="attempt-window"]');
  await wait("[data-decision-check]");
  check("The open question is shown before approval", (await page.locator("[data-decision-check]").innerText()).includes("Should notifications"), true);
  await shot("question", "Approval from a shared change still brings the writer’s question to the reviewer");
  await page.keyboard.press("Escape");
  await page.locator("[data-decision-check]").waitFor({ state: "hidden" });
  check("Deferring a writer question leaves the file and item alone without a save error",
    [await approvals(), (await coverage(target)).selection, await page.getByText(/save that decision/i).count()],
    [["none", "none"], [], 0]);
  await click('[data-approve-item="attempt-window"]');
  await click("[data-confirm-approval]");
  await eventually(async () => (await approvals())[1] === "approved");
  await wait('[data-approve-block="0"][aria-pressed=true]');
  check("Approval through the annotation leaves its neighbour open", await approvals(), ["none", "approved"]);
  check("Only the shared block is covered", (await coverage(target)).selection, [0]);
  const oneClick = async () => {
    const first = (await view()).items[0];
    const result = await client.act(id, { kind: "approve", item: first.id, expected: first.decisionToken, advance: true });
    assert.equal(result.justApproved?.item, first.id);
    return { kind: "unapprove", ...result.justApproved, restore: true };
  };
  await client.act(id, await oneClick());
  check("Undo keeps coverage credited to the neighbouring item",
    [await approvals(), (await coverage(target)).selection], [["none", "approved"], [0]]);
  const delayed = await oneClick();
  await wait(button(1, false));
  await click(button(1, false));
  await wait(button(1, true));
  await assert.rejects(() => client.act(id, delayed), /invalid_action/);
  check("Quick undo will not overwrite a later decision on the file",
    [await approvals(), (await coverage(target)).approved], [["approved", "approved"], true]);
  const both = await view();
  await client.act(id, { kind: "unapprove", item: both.items[0].id, expected: both.items[0].decisionToken });
  await click(button(1, true));
  await wait(button(1, false));
  await eventually(async () => (await coverage(target)).covered === 1);
  await expand();
  await shot("second", "The second behaviour was approved at the shared change. The first remains open.");
  await click('[data-approve-item="stalled-jobs"]');
  await eventually(async () => (await approvals())[0] === "approved");
  const covered = await coverage(target);
  check(
    "Overlapping ranges count once and leave the uncovered edit open",
    [covered.approved, covered.covered, covered.total, covered.gaps],
    [false, 1, 2, [1]],
  );
  await expand();
  await shot("both", "Both items approved with one uncovered change");
  await click("[data-sidebar-tab=files]");
  for (const [name, kind, binary] of [
    ["worker.ts", "added", false],
    ["obsolete.ts", "deleted", false],
    ["queue.md", "renamed", false],
    ["icon.bin", "added", true],
    ["check.sh", "modified", false],
  ]) {
    const key = binary ? "binary" : kind;
    const before = await file(name);
    check(
      name + " is represented in the comparison",
      [before.status, before.binary, before.coverage.approved],
      [kind, binary, false],
    );
    await click('[data-tree-file="' + name + '"]');
    await wait('[data-viewer-body][aria-label="' + name + '"]');
    await wait("[data-approve-file][aria-pressed=false]");
    await idle();
    const summary = await page.locator("[data-viewer-body]").innerText();
    check(name + " has inspectable code or a reason", summary.trim().length > 0, true);
    if (binary || kind === "renamed") {
      const oid = git(repo, "rev-parse", "HEAD:" + name).trim();
      const after = await page.locator('[data-file-object="after"]').innerText();
      check(name + " shows the exact committed object and size", after.includes(oid) && after.includes(binary ? "6 bytes" : "bytes"), true);
      const from = await page.locator('[data-file-object="before"]').innerText();
      check(name + " shows the right old path or missing side", binary ? from.includes("New file") : from.includes("old.md") && from.includes(oid), true);
    }
    await shot(key, "An explicit file decision is available for " + name + " (" + key + ")");
    await click("[data-approve-file]");
    await wait("[data-approve-file][aria-pressed=true]");
    await eventually(async () => (await coverage(name)).approved);
    check(name + " can be approved independently", await approvals(), ["approved", "approved"]);
  }
  write(repo, target, contents(10, 3));
  chmodSync(join(repo, "check.sh"), 0o755);
  commit(repo, "Move the delay and mark the check as executable");
  await page.goto("about:blank");
  await page.goto(app.url);
  await wait("[data-review-card],[data-review-panel-head]");
  if (await page.locator("[data-review-card]").count()) await click('[data-review-card="' + id + '"] [data-card-open]');
  await wait("[data-review-panel-head]");
  await eventually(async () => String(await approvals()) === "stale,stale");
  check("A direct edit invalidates both overlapping behaviours", await approvals(), ["stale", "stale"]);
  check("The unrelated file decision survives", (await coverage("worker.ts")).approved, true);
  const mode = await coverage("check.sh");
  check("A mode change reopens the file even when the blob is identical", [mode.approved, mode.changed], [false, true]);
  await wait('[data-sidebar-tab="files"]');
  if (!(await page.locator('[data-tree-file="check.sh"]').isVisible())) await click("[data-sidebar-tab=files]");
  if (!(await page.locator('[data-viewer-body][aria-label="check.sh"]').isVisible()))
    await click('[data-tree-file="check.sh"]');
  await wait("[data-approve-file][aria-pressed=false]");
  await shot("mode", "Executable bit changed. The file needs another decision.");
  await click('[data-tree-file="queue.ts"]');
  await wait('[data-viewer-body][aria-label="queue.ts"]');
  await wait('[data-approve-block="0"][aria-pressed=false]');
  const stale = (await view()).items[0];
  const old = await client.call("GET", "/v1/ui/reviews/" + id + "/diff?path=queue.ts&context=file");
  check("Previous links survive but cannot carry a decision", old.annotations.filter((a) => a.historical && !a.approved).length, 2);
  await assert.rejects(() => client.act(id, { kind: "approve", item: stale.id, expected: stale.decisionToken }), /: stale: The questions, requests or code to check on this item changed, or were not checked\./);
  await click("[data-approve-again]");
  await wait("[data-decision-check]");
  await shot("changed", "The previous explanation needs a check against the exact new revision");
  await click('[data-check-file="queue.ts"]');
  check("Inspecting current code is not approval", await approvals(), ["stale", "stale"]);
  await click("[data-approve-again]");
  await click("[data-confirm-approval]");
  await eventually(async () => (await approvals())[0] === "approved");
  check("A fresh decision reopens no other behaviour and credits no obsolete excerpt", [await approvals(), (await coverage(target)).covered], [["approved", "stale"], 0]);
  check("No renderer exceptions", errors, []);
} catch (e) {
  const message = String(e.message)
    .replaceAll(tmp, "<fixture>")
    .replace(/#ui=\S+/g, "[redacted]")
    .slice(0, 660);
  errors.push(message);
  console.error(message);
  process.exitCode = 1;
  if (page) await shot("interrupted", "Last visible state when the exercise stopped").catch(() => {});
} finally {
  if (out)
    writeFileSync(
      join(out, "overlap.json"),
      JSON.stringify(
        {
          checks,
          files,
          errors,
          passed: errors.length === 0 && checks.length > 0 && checks.every((x) => x.passed),
          fixture: "Real Git and decision service. Two items cite the same line. Private profile. No model use.",
        },
        null,
        2,
      ) + "\n",
    );
  await browser?.close();
  // The host outlives this script unless it is stopped, and it keeps the temporary home locked.
  await run.finish();
}
