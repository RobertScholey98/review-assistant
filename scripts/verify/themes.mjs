// Exercise the real CSS parser, colour scheme changes and storage with a temporary profile.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright";
import { removeQuietly, tempDir } from "../lib/harness.mjs";
import { privateFixture } from "../lib/privateFixture.mjs";

const home = tempDir("verify-themes-");
const browser = await chromium.launch();
let app;
try {
  app = await privateFixture(home);
  const page = await browser.newPage({ viewport: { width: 1100, height: 720 }, colorScheme: "dark", reducedMotion: "reduce" });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(5000);
  const find = selector => page.locator(selector);
  const button = name => page.getByRole("button", { name, exact: true }).click();
  const press = key => page.keyboard.press(key);
  const css = name => page.evaluate(name => getComputedStyle(document.documentElement).getPropertyValue(name).trim(), name);
  const load = text => find("[data-theme-file]").setInputFiles({ name: "night.json", mimeType: "application/json", buffer: Buffer.from(text) });
  const open = async () => {
    await page.goto(app.server.url);
    await find("[data-settings-open]").first().waitFor();
    await press("Control+,");
    await find("[data-settings-page=appearance]").click();
  };
  const dismiss = async () => {
    await press("Escape");
    await find("[data-settings]").waitFor({ state: "hidden" });
  };

  await open();
  assert.equal(await css("--app"), "#121315");
  await button("Use Blueprint in dark mode");
  assert.equal(await css("--app"), "#101927");
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(() => !document.documentElement.classList.contains("dark"));
  assert.equal(await css("--app"), "#f3f4f5");
  await find("[data-palette=blueprint]").click();
  assert.equal(await css("--app"), "#e9eff8");
  await button("Reset colours");
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => document.documentElement.classList.contains("dark"));
  assert.equal(await css("--app"), "#121315");
  await button("Use Grove in light mode");
  await button("Use Iris in dark mode");
  await button("Create theme");
  await page.getByLabel("Theme name").fill("Plum");
  await page.getByLabel("Canvas hex").fill("#221633");
  await find("[data-editor-panel=css]").click();
  const rules = ':root { --plum: yes; background-image: url(https://example.invalid/a) }';
  await find("[data-theme-css]").fill(rules);
  await button("Save theme");
  assert.equal(await css("--canvas"), "#221633");
  assert.equal(await css("--plum"), "yes");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundImage), "none");

  await button("Plum options");
  const downloading = page.waitForEvent("download");
  await button("Export JSON");
  const data = await readFile(await (await downloading).path(), "utf8");
  assert.equal(JSON.parse(data).css, rules);
  await load(data);
  await button("Colours only");
  await find('[data-theme-card="saved:plum-2"]').waitFor();
  assert.equal(await css("--plum"), "");

  await load('{// VS Code\n"name":"snow-night","colors":{"editor.background":"#172536",}}');
  await find('[data-theme-card="saved:snow-night"]').waitFor();
  assert.equal(await css("--canvas"), "#172536");
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(() => !document.documentElement.classList.contains("dark"));
  assert.equal(await find('[data-theme-card="saved:plum-2"] [data-theme-mode=light]').getAttribute("aria-pressed"), "true");

  await find('[data-palette="saved:plum"]').click();
  await dismiss();
  await press("Control+Alt+a");
  await find("[data-theme-library]").waitFor();
  assert.equal(await css("--plum"), "");
  await dismiss();
  assert.equal(await css("--plum"), "yes");
  await press("Control+Alt+Shift+a");
  await page.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === "light");

  await page.goto("about:blank");
  app = await app.restart();
  await open();
  assert.equal(await css("--plum"), "yes");
  await button("Plum options");
  await button("Edit");
  await page.getByLabel("Theme name").fill("Lavender");
  await button("Save theme");
  await button("Lavender options");
  await button("Delete");
  await button("Delete theme");
  assert.equal(await css("--plum"), "");
  assert.deepEqual(errors, []);
  console.log("Verified theme pairing, CSS filtering and recovery, file exchange, restart, editing and deletion.");
} finally {
  await browser.close();
  await app?.server.close();
  removeQuietly(home);
}
