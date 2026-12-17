// Exercise the built renderer and Git-backed server with a private demo home and fake agents.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium } from "playwright";
import { removeQuietly, root, runEnv, startHeadless } from "../lib/harness.mjs";

const log = execFileSync(process.execPath, [join(root, "scripts/seed-demo.mjs"), "--no-open"], { encoding: "utf8" });
const seed = JSON.parse(/^SEED (.+)$/m.exec(log)[1]);
const server = await startHeadless(runEnv(seed.home, seed.state));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, colorScheme: "light" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const find = (s) => page.locator(s).first();
const click = (s) => find(s).click();
const shot = async (name) => {
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations === 1).map((a) => a.finished.catch(() => {}))));
  if (process.env.REVIEW_SHOTS) await page.screenshot({ path: join(process.env.REVIEW_SHOTS, name + ".png") });
};
page.setDefaultTimeout(5000);
async function open() {
  await page.goto(server.url);
  const card = find(`[data-review-card="${seed.review}"] [data-card-open]`);
  await card.or(find("[data-review-panel-head]")).first().waitFor();
  if (await card.isVisible()) await card.click();
  await find("[data-review-panel-head]").waitFor();
  await find("[data-chapter-label]").waitFor();
  for (const label of await page.locator("[data-chapter-label]").all()) {
    if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
    if (await find('[data-item-row="colour-tokens"]').count()) break;
  }
  await click('[data-item-row="colour-tokens"]');
  await find('[data-item-page="colour-tokens"] h1').waitFor();
}
try {
  await open();
  await shot("reading");
  await click('[aria-label="Park for later"]');
  await find('[aria-label="Unpark"]').waitFor();
  await click('button[aria-label="Private note"]');
  await find('textarea[aria-label="Note"]').fill("Check the fallback colour");
  await page.getByRole("button", {name: "Save note"}).click();
  await click("[data-status-open]");
  await find("[data-review-status]").waitFor();
  assert.match(await find("[data-review-status]").innerText(), /Check the fallback colour/);
  await page.keyboard.press("Escape");
  await click("[data-diff-open]");
  await find("[data-full-file] [data-row]").waitFor();
  await find('[data-sidebar-state="collapsed"]').waitFor();
  // Escape dismisses an overlay first, leaving the open file and its decisions alone.
  for (const [button, panel] of [["[data-notifications]", "[data-notification-list]"], ["[data-status-open]", "[data-review-status]"]]) {
    await click(button);
    await find(panel).waitFor();
    await page.keyboard.press("Escape");
    await find(panel).waitFor({state: "hidden"});
    assert.ok(await find("[data-full-file]").isVisible());
  }
  assert.match(await find("[data-block-purpose]").innerText(), /Light: five tokens/);
  await shot("split");
  await click("[data-approve-block]");
  await find('[data-approve-block][aria-pressed="true"]').waitFor();
  await click("[data-viewer-pin]");
  const file = await find("[data-dive-file]").getAttribute("data-dive-file");
  await click("[data-next]");
  await page.waitForSelector('[data-item-page]:not([data-item-page="colour-tokens"])');
  assert.equal(await find("[data-dive-file]").getAttribute("data-dive-file"), file);
  await click("[data-previous]");
  await find('[data-item-page="colour-tokens"]').waitFor();
  await page.keyboard.press("Escape");
  await find('[data-sidebar-state="expanded"]').waitFor();
  await click("[data-guide-pin]");
  await click("[data-diff-open]");
  await find('[data-approve-block][aria-pressed="true"]').waitFor();
  await find('[data-guide-pin][aria-pressed="true"]').waitFor();
  await find('[data-sidebar-state="expanded"]').waitFor();
  await shot("pinned");
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.emulateMedia({colorScheme:"dark"});
  await shot("narrow");
  await click('[data-viewer-layout="unified"]');
  await find('[data-diff="unified"]').waitFor();
  await click('[data-viewer-layout="file"]');
  await find('[data-full-file]').waitFor();
  await click("[data-guide-pin]");
  await find('[data-sidebar-state="collapsed"]').waitFor();
  const toggle = find("[data-topbar] [data-sidebar=trigger]");
  assert.ok(await toggle.evaluate((node) => document.activeElement === node));
  await toggle.hover();
  await find("[data-topbar] [data-sidebar=trigger][data-popup-open]").waitFor();
  await page.keyboard.press("Escape");
  await find('[data-sidebar-state="expanded"]').waitFor();
  assert.equal(await find("[data-viewer]").count(), 0);
  await open();
  await find('[aria-label="Unpark"]').waitFor();
  await click('button[aria-label="Private note"]');
  assert.equal(await find('textarea[aria-label="Note"]').inputValue(), "Check the fallback colour");
  await page.keyboard.press("Escape");
  await click("[data-diff-open]");
  await find('[data-approve-block][aria-pressed="true"]').waitFor();
  await click("[data-approve-file]");
  await find('[data-approve-file][aria-pressed="true"]').waitFor();
  const accepted = await page.locator('[data-approve-block][aria-pressed="true"]').count();
  assert.ok(accepted > 0);
  await page.keyboard.press("Escape");
  await click('[data-item-row="spinner-busy-state"]');
  await find('[data-item-page="spinner-busy-state"]').waitFor();
  await click("[data-next]");
  await find("[data-review-status]").waitFor();
  await shot("checkpoint");
  await page.getByRole("button", {name: "Begin chapter"}).click();
  await find('[data-item-page]:not([data-item-page="spinner-busy-state"])').waitFor();
  // A new commit to the previously approved file should be visible from any item.
  const git = (...args) => execFileSync("git", args, { cwd: seed.repo, encoding: "utf8" }).trim();
  assert.equal(git("branch", "--show-current"), "ui/refresh");
  assert.equal(file, "src/theme/colors.css");
  appendFileSync(join(seed.repo, file), "\n:root { --extra: #abc; }\n");
  git("commit", "-qm", "Change the approved palette", "--", file);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await click("[data-status-open]");
  await page.getByRole("button", { name: file, exact: true }).click();
  await find('[data-approve-file][aria-pressed="false"]').waitFor();
  await page.getByText("This file changed. Review it again.", { exact: true }).waitFor();
  assert.equal(await page.locator('[data-approve-block][aria-pressed="true"]').count(), accepted);
  assert.equal(await page.locator('[data-approve-block][aria-pressed="false"]').count(), 1);
  assert.deepEqual(errors, []);
  console.log("Review workspace passed");
} catch (e) {
  console.error(errors);
  await shot("failure");
  throw e;
} finally {
  await browser.close();
  await server.stop();
  removeQuietly(seed.home);
  removeQuietly(dirname(seed.repo));
}
