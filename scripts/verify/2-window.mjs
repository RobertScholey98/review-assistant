// npm run verify:2 — the Electron app, on a temp home, against its real server, a real git repo and the fake T3.
// It seeds the demo review, opens the window, reads an item, opens a screenshot and a diff, starts a thread from an
// item, moves that thread through its phases the way T3 does, and approves. Screenshots go to test-results/verify-2/.
// It prints VERIFIED, or exits non-zero with what failed. Any error or warning the window logs fails it.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { fakeT3 } from "../../test/fake-t3/control.mjs";
import { cliJson, removeQuietly, requireBuilt, root, runEnv } from "../lib/harness.mjs";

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

  await page.locator(`[data-review-card="${seed.review}"] [data-card-open]`).click();
  await page.locator("[data-overview]").first().waitFor();
  await page.locator('[data-section="progress"]').waitFor();
  await shot("2-overview");
  say("the overview shows the review's numbers");

  await openItem("card-own-header");
  await page.locator('[data-thread][data-phase="working"]').waitFor();
  await page.locator("[data-thread-notes] [data-note]").nth(2).waitFor();
  await shot("3-item-working");
  say("an item shows its working thread and the agent's notes");

  await page.locator('[data-section="arch"]').scrollIntoViewIfNeeded();
  await drawn('[data-section="arch"]', "the SVG diagram");
  await shot("4-item-diagram");
  say("an SVG diagram draws through <img>");

  await page.locator('[data-shot-open="0"]').first().click();
  await drawn("[data-viewer='shot']", "the screenshot in the viewer");
  await shot("5-viewer-shot");
  await page.keyboard.press("Escape");
  await page.locator("[data-viewer]").waitFor({ state: "detached" });
  say("a screenshot opens in the viewer and Escape closes it");

  await page.locator("[data-diff-open]").first().click();
  await page.locator("[data-diff-view]").waitFor();
  const diffText = await page.locator("[data-diff-view]").innerText();
  if (!/Card/.test(diffText)) throw new Error("the file's diff shows none of the file");
  await shot("6-viewer-diff");
  await page.keyboard.press("Escape");
  say("a file's diff is read from git into the viewer");

  await openItem("retry-with-backoff");
  await page.locator('[data-thread][data-phase="replied"]').waitFor();
  await page.locator("[data-branch-file]").first().click();
  await page.locator("[data-diff-view]").waitFor();
  await shot("7-viewer-branch");
  await page.keyboard.press("Escape");
  say("a replied thread shows its branch's pending work");

  // The thread Rob starts, moved through its phases the way T3 moves one.
  await openItem("dashboard-loading-and-failure");
  const field = page.locator("[data-composer-field]");
  const draft = await field.inputValue();
  if (!draft.startsWith("The message says retry")) throw new Error(`the composer holds "${draft}", not the saved draft`);
  say("the composer holds the draft saved earlier");

  const before = t3.started().length;
  await page.locator("[data-start-thread]").click();
  await page.locator('[data-thread][data-phase="queued"]').waitFor({ timeout: 15_000 });
  const started = t3.started();
  if (started.length !== before + 1) throw new Error(`T3 started ${started.length - before} threads, not 1`);
  const mine = started.at(-1);
  if (!/^\[review\] review r_\w+ · thread \d+ · item dashboard-loading-and-failure\n/.test(mine.message)) throw new Error(`the thread's first message is ${JSON.stringify(mine.message.slice(0, 120))}`);
  await shot("8-thread-queued");
  say("Start thread starts a T3 thread whose first message names the item");

  t3.startRun(mine.thread);
  await page.locator('[data-thread][data-phase="working"]').waitFor({ timeout: 15_000 });
  const note = cliJson({ ...env, T3CODE_THREAD_ID: mine.thread }, ["note", seed.review, "Adding a Retry button to the failure state"]);
  if (!note.result.ok) throw new Error(`review note failed: ${note.result.error.message}`);
  await page.getByText("Adding a Retry button to the failure state").waitFor({ timeout: 10_000 });
  await shot("9-thread-working");
  say("the item shows the thread working, and a note the agent posts arrives live");

  t3.reply(mine.thread, "The failure state now has a **Retry** button that calls the same loader. One test covers it.");
  t3.endRun(mine.thread, "completed");
  await page.locator('[data-thread][data-phase="replied"]').waitFor({ timeout: 15_000 });
  await page.getByText("that calls the same loader").waitFor();
  await shot("10-thread-replied");
  say("the agent's reply shows when its run ends");

  await page.locator("[data-approve]").click();
  await page.locator('[data-item-tags] [data-status="approved"]').waitFor({ timeout: 10_000 });
  await page.locator('[data-thread][data-phase="replied"]').waitFor({ state: "detached" });
  await shot("11-approved");
  say("Approve marks the item approved and closes the thread that had replied");

  await page.locator('[data-sidebar-tab="files"]').click();
  await page.locator("[data-file-tree]").waitFor();
  await shot("12-files");
  say("the file map lists the diff's files");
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
