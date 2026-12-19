// Exercise the built renderer and Git-backed server with a private demo home and fake agents.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium } from "playwright";
import { privateFixture } from "../lib/privateFixture.mjs";
import { removeQuietly, root, selectInSummary } from "../lib/harness.mjs";

const log = execFileSync(process.execPath, [join(root, "scripts/seed-demo.mjs"), "--no-open"], { encoding: "utf8" });
const seed = JSON.parse(/^SEED (.+)$/m.exec(log)[1]);
const { server, ui } = await privateFixture(seed.home, bridge => {
  bridge.models = async () => ({ providers: [], problem: null });
  bridge.activity = async () => ({ ok: true, data: {
    thread: { status: "completed", model: "gpt-6.1-terra", providerInstanceId: "codex", pendingRequestCount: 0 },
    messages: [], error: null,
  } });
});
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 920 }, colorScheme: "light" });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const find = (s) => page.locator(s).first();
const click = (s) => find(s).click();
const status = async () => {
  await click("[data-activity-open]");
  await click('[data-progress-tab="status"]');
};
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
// Exercise the title-bar actions without an update feed, download or real restart.
async function checkUpdateButton() {
  const version = "2.0.0";
  const responses = {
    update: { kind: "idle", checkedAt: null },
    check: { kind: "available", version },
    download: { kind: "ready", version },
    install: { kind: "installing", version },
  };
  const actions = [];
  const home = await browser.newPage();
  home.setDefaultTimeout(5000);
  await home.route("**/v1/ui/update**", (route) => {
    const request = route.request();
    const step = new URL(request.url()).pathname.split("/").at(-1);
    if (request.method() === "POST") actions.push(step);
    return route.fulfill({ json: { ok: true, data: responses[step] } });
  });
  await home.goto(server.url);
  const update = home.locator("[data-global-actions] [data-title-settings] + [data-update-button]");
  for (const name of ["Check for updates", "Download update", "Restart to update"]) {
    await update.and(home.getByRole("button", { name, exact: true })).click();
  }
  await update.locator("[data-slot=spinner]").waitFor();
  assert.equal(await update.isDisabled(), true);
  assert.deepEqual(actions, ["check", "download", "install"]);
  await home.close();
}
async function checkSidebar() {
  const mode = async (value) => {
    await click("[data-settings-open]");
    await click("[data-settings-page=appearance]");
    await click(`[data-settings] [data-sidebar-mode=${value}]`);
    await page.keyboard.press("Escape");
    await find("[data-settings]").waitFor({ state: "hidden" });
  };
  const pull = find("[data-sidebar-pull]");
  const drawer = find("[data-sidebar-drawer]");
  const pane = find("[data-slot=sidebar-inset]");
  const dismissed = () => drawer.waitFor({ state: "detached" });
  await mode("overlay");
  await pull.waitFor();
  const before = await pane.boundingBox();
  await pull.press("Enter");
  await drawer.waitFor();
  await click("[data-sidebar-tab=files]");
  await click("[data-sidebar-tab=items]");
  assert.deepEqual(await pane.boundingBox(), before);
  await page.keyboard.press("Escape");
  await dismissed();
  assert.ok(await pull.evaluate(node => node === document.activeElement));
  await pane.dispatchEvent("wheel", { deltaX: -90 });
  await drawer.waitFor();
  await drawer.dispatchEvent("wheel", { deltaX: 120, deltaY: 130 });
  assert.ok(await drawer.isVisible());
  await click("[data-overview-entry]");
  await dismissed();
  await find("[data-review-page=overview]").waitFor();
  await page.keyboard.press("Control+b");
  await drawer.waitFor();
  await click('[data-item-row="colour-tokens"]');
  await dismissed();
  await find('[data-item-page="colour-tokens"] h1').waitFor();
  await mode("docked");
  await find('[data-sidebar-state=expanded]').waitFor();
  assert.equal(await pull.count(), 0);
}
try {
  await checkUpdateButton();
  await open();
  await click("[data-update-button=off]");
  await find('[data-settings-page=updates][aria-current=page]').waitFor();
  await page.keyboard.press("Escape");
  await find("[data-settings]").waitFor({ state: "hidden" });
  await click("[data-settings-open]");
  await click("[data-settings-page=agent]");
  await find("[data-setting=defaultProvider]").waitFor();
  assert.equal(await page.locator('[data-setting^="skill"], [data-skill-install]').count(), 0);
  await click("[data-settings-page=files]");
  assert.equal(await find("[data-open-folder=home]").getAttribute("href"), "/open-folder/home");
  await page.keyboard.press("Escape");
  await find("[data-settings]").waitFor({ state: "hidden" });
  await checkSidebar();
  await shot("reading");
  await click('[aria-label="Park for later"]');
  await find('[aria-label="Unpark"]').waitFor();
  await click('button[aria-label="Private note"]');
  await find('textarea[aria-label="Note"]').fill("Check the fallback colour");
  await page.getByRole("button", {name: "Save note"}).click();
  await status();
  await find("[data-review-status]").waitFor();
  assert.match(await find("[data-review-status]").innerText(), /Check the fallback colour/);
  await page.keyboard.press("Escape");
  await click("[data-diff-open]");
  await find("[data-full-file] [data-row]").waitFor();
  await find('[data-sidebar-state="expanded"]').waitFor();
  // Escape dismisses an overlay first, leaving the open file and its decisions alone.
  for (const [button, panel] of [["[data-notifications]", "[data-notification-list]"], ["[data-activity-open]", "[data-review-status]"]]) {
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
  await page.locator("[data-guide-pinned]").click({ modifiers: ["Shift"] });
  await click("[data-diff-open]");
  await find('[data-approve-block][aria-pressed="true"]').waitFor();
  await find('[data-guide-pinned=true]').waitFor();
  await find('[data-sidebar-state="expanded"]').waitFor();
  await shot("pinned");
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.emulateMedia({colorScheme:"dark"});
  await shot("narrow");
  await click('[data-viewer-layout="unified"]');
  await find('[data-diff="unified"]').waitFor();
  await click('[data-viewer-layout="file"]');
  await find('[data-full-file]').waitFor();
  await page.locator("[data-guide-pinned]").click({ modifiers: ["Shift"] });
  await find('[data-guide-pinned=false]').waitFor();
  await click("[data-guide-pinned]");
  const toggle = find("[data-topbar] [data-sidebar=trigger]");
  await find('[data-sidebar-state="collapsed"]').waitFor();
  assert.ok(await toggle.evaluate((node) => document.activeElement === node));
  await toggle.hover();
  await find("[data-topbar] [data-sidebar=trigger][data-popup-open]").waitFor();
  await page.keyboard.press("Escape");
  await find("[data-viewer]").waitFor({state: "hidden"});
  await toggle.click();
  await find('[data-sidebar-state="expanded"]').waitFor();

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
  await click("[data-viewer-close]");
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
  await ui.act(seed.review, { kind: "check" });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await status();
  await page.getByRole("button", { name: file, exact: true }).click();
  await find('[data-approve-file][aria-pressed="false"]').waitFor();
  await page.getByText("This file changed. Review it again.", { exact: true }).waitFor();
  assert.equal(await page.locator('[data-approve-block][aria-pressed="true"]').count(), accepted);
  assert.equal(await page.locator('[data-approve-block][aria-pressed="false"]').count(), 1);
  await open();
  const selection = "five tokens";
  await selectInSummary(page, selection);
  await click("[data-pill-cite]");
  const note = find("[data-chat-citation] textarea");
  await note.fill("Check the dark theme");
  await note.press("Enter");
  const citation = JSON.parse(await find("[data-chat-editor] [data-chat-quote]").getAttribute("data-chat-quote"));
  assert.equal(citation.source, "review");
  assert.equal(citation.quote, selection);
  assert.equal(citation.note, "Check the dark theme");
  assert.deepEqual(errors, []);
  console.log("Review workspace passed");
} catch (e) {
  console.error(errors);
  await shot("failure");
  throw e;
} finally {
  await browser.close();
  await server.close();
  removeQuietly(seed.home);
  removeQuietly(dirname(seed.repo));
}
