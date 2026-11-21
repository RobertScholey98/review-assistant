// npm run verify:2 — the Electron app, on a temp home, against its real server, a real git repo and the fake T3.
// It seeds the demo review, opens the window, reads an item, opens a screenshot and a diff, starts a thread from an
// item, commits on that thread's branch and merges it the way an agent would, and approves. Screenshots go to
// test-results/verify-2/.
// It prints VERIFIED, or exits non-zero with what failed. Any error or warning the window logs fails it.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { fakeT3 } from "../../test/fake-t3/control.mjs";
import { cliJson, commitOnBranch, git, removeQuietly, requireBuilt, root, runEnv, write } from "../lib/harness.mjs";

requireBuilt("dist/cli/main.js", "dist/server/headless.js", "dist/electron/main.cjs", "dist/renderer/index.html");
const out = join(root, "test-results", "verify-2");
mkdirSync(out, { recursive: true });

const seeded = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(root, "scripts", "seed-demo.mjs"), "--no-open"], { encoding: "utf8" });
const line = /^SEED (.+)$/m.exec(seeded.stdout ?? "");
if (seeded.status !== 0 || line === null) {
  console.error(`the seed failed (exit ${seeded.status}):\n${seeded.stdout}${seeded.stderr}`);
  process.exit(1);
}
const seed = JSON.parse(line[1]);
const env = runEnv(seed.home, seed.state);
const t3 = fakeT3(seed.state);

const problems = [];
let step = "starting the app";
const app = await electron.launch({ args: [root], env: { ...env, REVIEW_APP: "" }, cwd: root });
let failed = null;
try {
  const page = await app.firstWindow();
  // The window opens under Rob's own cursor. A real move would shift the page's hover from where the script put it, so
  // the window takes no OS mouse input; the script's input comes through DevTools, not the OS.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
  page.on("console", (m) => (m.type() === "error" || m.type() === "warning") && problems.push(`the window logged: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`the window threw: ${String(e)}`));
  const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });
  const say = (text) => {
    step = text;
    console.log(`ok    ${text}`);
  };
  const openItem = async (id) => {
    const row = page.locator(`[data-item-row="${id}"]`);
    if (!(await row.isVisible().catch(() => false))) {
      for (const label of await page.locator("[data-chapter-label]").all()) {
      // One chapter is open at a time, so each is opened in turn until the row shows.
      if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
      if (await row.isVisible().catch(() => false)) break;
    }
    }
    await row.click();
    await page.locator(`[data-item-page="${id}"]`).waitFor();
  };
  /** Every picture in `scope` has loaded with pixels: the bearer fetch, the object URL and the CSP all held. */
  const drawn = async (scope, what) => {
    await page.waitForFunction(
      (selector) => {
        const images = [...document.querySelectorAll(`${selector} img`)];
        return images.length > 0 && images.every((img) => img.complete && img.naturalWidth > 0);
      },
      scope,
      { timeout: 10_000 },
    ).catch(() => {
      throw new Error(`${what} didn't draw`);
    });
  };

  step = "the home page listing the seeded review";
  await page.locator(`[data-review-card="${seed.review}"]`).waitFor({ timeout: 20_000 });
  await shot("1-home");
  say("home lists the seeded review");

  const card = page.locator(`[data-review-card="${seed.review}"]`);
  await card.locator("[data-card-threads]").waitFor();
  const cardThreads = `${await card.locator("[data-card-failed]").innerText()} · ${await card.locator("[data-card-threads]").innerText()}`;
  if (cardThreads !== "1 couldn't start · 4 threads open") throw new Error(`the card says "${cardThreads}"`);
  say("the card counts the threads that started, and the start that failed apart from them");

  const row = page.locator(`[data-review-row="${seed.review}"]`);
  const rowText = (await row.innerText()).split(/\s*\n\s*/).join(" | ");
  if (!/^Storefront UI refresh \| 1 thread couldn't start \| (now|\d+[mhd])$/.test(rowText)) throw new Error(`the sidebar row reads "${rowText}"`);
  if ((await row.locator('[data-status-mark="failed"]').count()) !== 1) throw new Error("the sidebar row has no mark for the failed start");
  say("the sidebar row shows the review's age, and marks the start that failed");

  await card.locator("[data-card-open]").click();
  await page.locator("[data-overview]").first().waitFor();
  await page.locator('[data-section="progress"]').waitFor();
  await shot("2-overview");
  say("the overview shows the review's numbers");

  const listed = page.locator('[data-overview] [data-section="threads"] [data-thread]');
  await listed.first().waitFor();
  if ((await listed.count()) !== 5) throw new Error(`the overview lists ${await listed.count()} threads, not 5`);
  await page.locator('[data-overview] [data-thread-purpose="generate"]').waitFor();
  const aheadLine = await listed.filter({ has: page.locator('[data-thread-item="retry-with-backoff"]') }).locator("[data-thread-line]").innerText();
  if (!/^owns changes on branch review\/r_\w+\/retry-with-backoff-\d+ · 1 commit ahead of ui\/refresh$/.test(aheadLine)) throw new Error(`the overview's line reads "${aheadLine}"`);
  const writer = listed.filter({ has: page.locator('[data-thread-purpose="generate"]') });
  const writerLine = await writer.locator("[data-thread-line]").innerText();
  if (writerLine !== 'Thread "Write the review: Storefront UI refresh" works on ui/refresh') throw new Error(`the writer's line reads "${writerLine}"`);
  const writerLink = await writer.locator("[data-open-thread]").getAttribute("href");
  if (!/^https:\/\/app\.t3\.codes\/threads\/fake\/[0-9a-f-]+$/.test(writerLink ?? "")) throw new Error(`the writer's Open in T3 goes to ${writerLink}`);
  await page.locator('[data-overview] [data-section="threads"]').scrollIntoViewIfNeeded();
  await shot("3-overview-threads");
  say("the overview lists each open thread under its item or purpose, and the thread an agent attached opens in T3");

  /** The threads block at the foot of the item on the page. */
  const foot = page.locator('[data-item-page] [data-section="threads"]');
  const lineText = (phase) => foot.locator(`[data-thread][data-phase="${phase}"] [data-thread-line]`).first().innerText();

  await openItem("card-own-header");
  await foot.locator('[data-thread][data-phase="started"]').waitFor();
  const owned = await lineText("started");
  if (!/^Thread ".+" owns changes on branch review\/r_\w+\/card-own-header-\d+ · no commits yet$/.test(owned)) throw new Error(`the thread's line reads "${owned}"`);
  const link = await foot.locator("[data-open-thread]").getAttribute("href");
  if (!/^https:\/\/app\.t3\.codes\/threads\/fake\/[0-9a-f-]+$/.test(link ?? "")) throw new Error(`Open in T3 goes to ${link}`);
  await foot.scrollIntoViewIfNeeded();
  await shot("4-item-thread");
  say("an item's open thread is one line at its foot: the branch it owns, what git knows, and the way to T3");

  await page.locator('[data-section="arch"]').scrollIntoViewIfNeeded();
  await drawn('[data-section="arch"]', "the SVG diagram");
  await shot("5-item-diagram");
  say("an SVG diagram draws through <img>");

  await page.locator('[data-shot-open="0"]').first().click();
  await drawn("[data-viewer='shot']", "the screenshot in the viewer");
  await shot("6-viewer-shot");
  await page.keyboard.press("Escape");
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  say("a screenshot opens in the viewer and Escape closes it");

  await page.locator("[data-diff-open]").first().click();
  await page.locator("[data-diff-view]").waitFor();
  const diffText = await page.locator("[data-diff-view]").innerText();
  if (!/Card/.test(diffText)) throw new Error("the file's diff shows none of the file");
  await shot("7-viewer-diff");
  await page.keyboard.press("Escape");
  say("a file's diff is read from git into the viewer");

  await openItem("spinner-busy-state");
  await foot.locator('[data-thread][data-phase="started"]').waitFor();
  const onTip = await lineText("started");
  if (!/^Thread ".+" works on ui\/refresh$/.test(onTip)) throw new Error(`the tip thread's line reads "${onTip}"`);
  say("a thread on the tip branch says so, with no branch of its own");

  await openItem("toast-becomes-notice");
  const behind = await page.locator('[data-item-tags] [data-status="behind"]').innerText();
  if (behind !== "Words behind the code") throw new Error(`the item's tag reads "${behind}"`);
  await page.locator('[data-item-row="toast-becomes-notice"][data-status="behind"]').waitFor();
  say("an item whose code moved after it was written is marked as behind the code");

  await openItem("retry-with-backoff");
  await foot.locator('[data-thread][data-thread-work="ahead"]').waitFor();
  await foot.locator("[data-thread-files]").click();
  const branchFiles = await foot.locator("[data-branch-file]").evaluateAll((rows) => rows.map((r) => r.getAttribute("data-branch-file")));
  if (branchFiles.join() !== "src/http/retry.ts,test/retry.test.ts") throw new Error(`the branch lists ${branchFiles.join()}`);
  await foot.locator('[data-branch-diff="src/http/retry.ts"]').click();
  await page.locator("[data-diff-view]").waitFor();
  if (!/ClientError/.test(await page.locator("[data-diff-view]").innerText())) throw new Error("the branch's diff shows none of its change");
  await shot("8-viewer-branch");
  await page.keyboard.press("Escape");
  say("a branch that is ahead lists its files, and each opens its diff against the tip");

  await openItem("errors-say-what-failed");
  await foot.locator('[data-thread][data-phase="start_failed"]').waitFor();
  const refused = await lineText("start_failed");
  if (!/^Thread ".+" couldn't start: fake t3 failure: the server is not responding$/.test(refused)) throw new Error(`the failed start reads "${refused}"`);
  await foot.scrollIntoViewIfNeeded();
  await shot("9-thread-start-failed");
  await foot.locator("[data-thread-retry]").click();
  await foot.locator('[data-thread][data-phase="started"]').waitFor({ timeout: 15_000 });
  say("a start that failed says why on its line, and Retry starts it");

  // The thread Rob starts, read through git alone: a commit on its branch, the merge, then a commit after the merge.
  await openItem("dashboard-loading-and-failure");
  const field = page.locator("[data-composer-field]");
  const draft = await field.inputValue();
  if (!draft.startsWith("The message says retry")) throw new Error(`the composer holds "${draft}", not the saved draft`);
  say("the composer holds the draft saved earlier");

  const before = t3.started().length;
  // T3 is held back while the line is read, and let go whatever the reading finds, or the app would wait on it for good.
  t3.setHold(["start"]);
  const starting = await (async () => {
    await page.locator("[data-start-thread]").click();
    await foot.locator('[data-thread][data-phase="starting"]').waitFor();
    return lineText("starting");
  })().finally(() => t3.setHold([]));
  if (!/^Thread ".+" is starting in T3$/.test(starting)) throw new Error(`while T3 is starting it the line reads ${JSON.stringify(starting)}`);
  await foot.locator('[data-thread][data-phase="started"]').waitFor({ timeout: 15_000 });
  const started = t3.started();
  if (started.length !== before + 1) throw new Error(`T3 started ${started.length - before} threads, not 1`);
  const mine = started.at(-1);
  if (!/^\[review\] review r_\w+ · thread \d+ · item dashboard-loading-and-failure\n/.test(mine.message)) throw new Error(`the thread's first message is ${JSON.stringify(mine.message.slice(0, 120))}`);
  if (mine.worktree === null) throw new Error("the thread started on the tip branch, not in a worktree");
  const branch = mine.worktree.branch;
  const fresh = await lineText("started");
  if (!fresh.endsWith(`owns changes on branch ${branch} · no commits yet`)) throw new Error(`the new thread's line reads "${fresh}"`);
  await shot("10-thread-started");
  say("Start thread shows the thread starting, then started with its branch");

  commitOnBranch(seed.repo, branch, "Add a Retry button to the failure state", (tree) => write(tree, "src/pages/Dashboard.tsx", "export function Dashboard() {\n  return <button>Retry</button>;\n}\n"));
  await foot.locator('[data-thread][data-thread-work="ahead"]').waitFor({ timeout: 30_000 });
  const ahead = await lineText("started");
  if (!ahead.endsWith(`owns changes on branch ${branch} · 1 commit ahead of ui/refresh`)) throw new Error(`after the commit the line reads "${ahead}"`);
  await foot.locator("[data-thread-files]").click();
  await foot.locator('[data-branch-file="src/pages/Dashboard.tsx"]').waitFor();
  await shot("11-thread-ahead");
  say("a commit on that branch shows as ahead of the tip, with its file, without a refresh");

  git(seed.repo, "merge", "-q", "--ff-only", branch);
  await foot.locator("[data-closed-threads]").waitFor({ timeout: 30_000 });
  if ((await foot.locator('[data-thread][data-phase="started"]').count()) !== 0) throw new Error("the merged thread is still listed as open");
  await foot.locator("[data-closed-threads]").click();
  const merged = await lineText("merged");
  if (!merged.endsWith(`owns changes on branch ${branch} · merged`)) throw new Error(`after the merge the line reads "${merged}"`);
  const mergedLine = foot.locator('[data-thread][data-phase="merged"]');
  await mergedLine.locator("[data-open-thread]").waitFor();
  if ((await mergedLine.locator("[data-thread-reopen], [data-thread-close]").count()) !== 0) throw new Error("the merged thread offers Reopen or Close");
  await shot("12-thread-merged");
  say("merging the branch moves the thread behind the closed fold, reading merged, with Open in T3 and no Reopen or Close");

  const moved = await page.locator('[data-item-tags] [data-status="behind"]').innerText();
  if (moved !== "Words behind the code") throw new Error(`after the merge the item's tag reads "${moved}"`);
  await page.locator('[data-item-row="dashboard-loading-and-failure"][data-status="behind"]').waitFor();
  say("the merge brought in code the item's words don't describe, so the item is marked as behind the code");

  commitOnBranch(seed.repo, branch, "Say what failed beside Retry", (tree) =>
    write(tree, "src/pages/Dashboard.tsx", "export function Dashboard() {\n  return (\n    <>\n      <p>Orders didn't load.</p>\n      <button>Retry</button>\n    </>\n  );\n}\n"),
  );
  await foot.locator('[data-thread][data-phase="started"][data-thread-work="ahead"]').waitFor({ timeout: 30_000 });
  const back = await lineText("started");
  if (!back.endsWith(`owns changes on branch ${branch} · 1 commit ahead of ui/refresh`)) throw new Error(`with a new commit on its branch the line reads "${back}"`);
  if ((await foot.locator("[data-closed-threads]").count()) !== 0) throw new Error("the fold of closed threads is still there with nothing behind it");
  await foot.locator('[data-thread][data-phase="started"] [data-thread-close]').waitFor();
  say("a new commit on the merged branch brings the thread back to the open lines, without a click");

  git(seed.repo, "branch", "-D", branch);
  await foot.locator('[data-thread][data-phase="started"][data-thread-work="missing"]').waitFor({ timeout: 30_000 });
  const gone = await lineText("started");
  if (!gone.endsWith(`owns changes on branch ${branch} · branch gone`)) throw new Error(`with its branch deleted the line reads "${gone}"`);
  say("a thread whose branch was deleted stays open and says the branch is gone");

  await openItem("card-own-header");
  await foot.locator('[data-thread][data-phase="started"]').waitFor();
  await page.locator("[data-approve]").click();
  await page.locator('[data-item-tags] [data-status="approved"]').waitFor({ timeout: 10_000 });
  await foot.locator('[data-thread][data-phase="started"]').waitFor({ state: "detached" });
  await foot.locator("[data-closed-threads]").click();
  await foot.locator('[data-thread][data-phase="closed"] [data-thread-reopen]').waitFor();
  await shot("13-approved");
  say("Approve marks the item approved and closes its open thread, which can be reopened");

  if ((await page.locator("[data-filter-chip]").count()) !== 0) throw new Error("the Review items tab still shows filter chips");
  await page.locator('[data-sidebar-tab="files"]').click();
  await page.locator("[data-file-tree]").waitFor();
  await page.locator('[data-filter-chip="uncovered"]').waitFor();
  await shot("14-files");
  say("the items list has no filter chips, and the file map keeps its own");

  await page.locator("[data-review-panel-head] [data-overview]").click();
  const banner = page.locator('[data-overview] [data-banner="uncovered"]');
  await banner.locator("[data-start-cover]").click();
  await banner.locator("[data-cover-started]").waitFor({ timeout: 10_000 });
  const covering = await banner.locator("[data-cover-started]").innerText();
  if (covering !== "A thread was started to cover them.") throw new Error(`the uncovered files' note reads "${covering}"`);
  if (!(await banner.locator("[data-start-cover]").isEnabled())) throw new Error("the action to cover the files went away once a thread was started");
  await shot("15-cover-started");
  say("a thread started to cover new files is said as that, and the action stays");

  const reviewThreads = page.locator('[data-overview] [data-section="threads"]');
  const coverLine = (phase) => reviewThreads.locator(`[data-thread][data-phase="${phase}"]`).filter({ has: page.locator('[data-thread-purpose="cover"]') });
  await coverLine("started").waitFor({ timeout: 15_000 });
  const closeName = await coverLine("started").locator("[data-thread-close]").getAttribute("aria-label");
  if (closeName !== 'Close thread "Cover new changes: Storefront UI refresh"') throw new Error(`the Close button is named "${closeName}"`);
  await coverLine("started").locator("[data-thread-close]").click();
  await reviewThreads.locator("[data-closed-threads]").click();
  await coverLine("closed").locator("[data-thread-reopen]").waitFor();
  await shot("16-overview-closed");
  await coverLine("closed").locator("[data-thread-reopen]").click();
  await coverLine("started").waitFor();
  say("the overview folds away a closed thread of the review itself, and Reopen brings it back");

  const empty = cliJson(env, ["new", "--title", "Sign-in pages", "--base", "main", "--tip", "ui/refresh", "--thread", "5a000000-0000-4000-8000-0000000000bb", "--project", seed.repo]);
  if (!empty.result.ok) throw new Error(`review new: ${JSON.stringify(empty.result)}`);
  await page.locator("[data-review-panel-head] [data-back]").click();
  await page.locator("[data-home-row]").click();
  const written = page.locator(`[data-review-card="${empty.result.data.review.id}"]`);
  await written.locator("[data-card-writing]").waitFor({ timeout: 10_000 });
  const writing = await written.locator("[data-card-writing]").innerText();
  if (writing !== "A thread was started to write it") throw new Error(`the card of a review with no items reads "${writing}"`);
  await written.locator("[data-card-open]").click();
  await page.locator("[data-overview] [data-review-empty]").waitFor();
  if (!(await page.locator("[data-review-empty] [data-start-generate]").isEnabled())) throw new Error("a review with no items lost its action once a thread was started");
  const heading = await page.locator('[data-overview] [data-section="threads"]').getByRole("heading").first().innerText();
  if (heading !== "A thread was started to write this review") throw new Error(`the threads of a review with no items are headed "${heading}"`);
  await shot("17-no-items");
  say("a review with no items says a thread was started to write it, and still offers to start one");
} catch (e) {
  failed = e instanceof Error ? e.message.split("\n")[0] : String(e);
  const page = app.windows()[0];
  if (page !== undefined) await page.screenshot({ path: join(out, "FAILED.png") }).catch(() => {});
}
await app.close().catch(() => {});

if (failed !== null) problems.unshift(`failed at "${step}": ${failed}`);
if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(`the home is left at ${seed.home}; screenshots are in ${out}`);
  process.exit(1);
}
removeQuietly(seed.home);
console.log(`\nVERIFIED\nscreenshots: ${out}`);
