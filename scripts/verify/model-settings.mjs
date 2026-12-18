/** Settings with changing provider capabilities. Uses only local simulated catalogues. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright";
import { removeQuietly, tempDir } from "../lib/harness.mjs";
import { diagnostics, privateFixture } from "../lib/privateFixture.mjs";

const astra = "gpt-6.3-astra";
const fable = "claude-fable-5-2";
const fixed = "gpt-6.1-luna";

function model(id, levels, defaultLevel) {
  return {
    id, title: id, aliases: [], legacy: false, isDefault: id !== fixed,
    efforts: levels.map(level => ({
      id: level,
      label: level === "xhigh" ? "Extra High" : level[0].toUpperCase() + level.slice(1),
      isDefault: level === defaultLevel,
    })),
  };
}

async function verify(browser, width, height, theme, textSize) {
  const home = tempDir("model-settings-");
  const page = await browser.newPage({
    viewport: { width, height }, colorScheme: theme, reducedMotion: textSize === "large" ? "reduce" : "no-preference",
  });
  page.setDefaultTimeout(5_000);
  const { errors, check, report, wait, click, find, shot } = diagnostics(page, process.argv[2], "model-settings-" + width);
  const press = key => page.keyboard.press(key);
  const picker = find("[data-model-picker]");
  const reads = [], overflow = [];
  let app;
  try {
    app = await privateFixture(home, bridge => {
      bridge.models = async ({ start } = {}) => {
        reads.push(start ? "refresh" : "saved");
        const levels = ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"];
        // The refreshed list no longer offers the saved effort, but still has the same model.
        if (start) levels.splice(levels.indexOf("xhigh"), 1);
        return {
          problem: null,
          providers: [
            { provider: "codex", models: [model(astra, levels, "medium"), model(fixed, [])] },
            { provider: "claudeAgent", models: [model(fable, ["low", "high", "xhigh", "max"], "high")] },
          ].map(row => ({ ...row, source: start ? "live" : "saved", checkedAt: null, complete: true, problem: null })),
        };
      };
    });
    await page.route("**/*", route => {
      if (new URL(route.request().url()).origin === app.origin) return route.continue();
      errors.push("Unexpected external request");
      return route.abort();
    });
    const saved = () => app.server.service.prefs().data.settings.textProvider;
    const show = async () => {
      await page.goto(app.server.url);
      await wait("[data-home-empty]");
      await press("ControlOrMeta+Comma");
      await click('[data-settings-page="agent"]');
      await click("[data-text-model]");
      await wait("[data-model-search]:focus");
    };
    const bounds = async name => {
      await shot(name, "Settings with " + name);
      const [dialog, menu] = await Promise.all([find("[data-settings]").boundingBox(), picker.boundingBox()]);
      const inside = dialog && menu && menu.x >= dialog.x - 1 && menu.y >= dialog.y - 1
        && menu.x + menu.width <= dialog.x + dialog.width + 1 && menu.y + menu.height <= dialog.y + dialog.height + 1;
      if (!inside) overflow.push({ name, dialog, menu });
    };
    const options = () => page.locator("[data-effort-level]").evaluateAll(rows => rows.map(row => row.dataset.effortLevel));
    const choose = async (id, effort) => {
      const written = page.waitForResponse(response => response.url() === app.origin + "/v1/ui/prefs"
        && response.request().method() === "POST" && response.request().postDataJSON().settings?.textProvider?.effort === effort);
      await click('[data-effort-level="' + effort + '"]');
      const response = await written;
      check("Explicitly chose " + id + " at " + effort, response.ok() && saved().model === id && saved().effort === effort, saved());
    };
    assert(app.server.service.setPrefs({ settings: { theme, textSize, textProvider: "review" } }).ok);
    await show();
    await click('[data-text-provider="claudeAgent"]');
    await wait('[data-model-option="' + fable + '"]');
    await bounds("provider");
    await find("[data-model-search]").fill("Astra");
    await press("ArrowDown");
    await wait('[data-model-option="' + astra + '"]:focus');
    await press("Escape");
    await picker.waitFor({ state: "hidden" });
    await wait("[data-text-model]:focus");
    check("Browsing a provider and highlighting a result preserves Follow review", saved() === "review", saved());

    await click("[data-text-model]");
    await find("[data-model-search]").fill("fable");
    await press("Enter");
    await wait("[data-effort-level]:focus");
    assert.deepEqual(await options(), ["low", "high", "xhigh", "max"]);
    await choose(fable, "max");
    await bounds("Claude");
    await click('[data-text-provider="codex"]');
    await click('[data-model-option="' + astra + '"]');
    await wait('[data-effort-level="persistent"]');
    assert.deepEqual(await options(), ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"]);
    await choose(astra, "xhigh");
    await bounds("Codex");
    await page.goto("about:blank");
    app = await app.restart();
    await show();
    await wait('[data-effort-level="xhigh"][aria-checked="true"]');
    check("Reopened with Extra High selected and Medium separately identified as the default",
      (await find('[data-effort-level="medium"]').innerText()).includes("Default") && !reads.includes("refresh"), reads.slice());
    await click("[data-check-models]");
    await find("[data-model-picker-effort]").getByText(/unavailable/i).waitFor();
    check("Refreshing cannot quietly replace a retired level", saved().effort === "xhigh"
      && await page.locator('[data-effort-level][aria-checked="true"]').count() === 0, saved());
    await bounds("retired effort");
    await click('[data-model-option="' + fixed + '"]');
    await picker.waitFor({ state: "hidden" });
    await click('[data-text-model="' + fixed + '"]');
    await wait("[data-model-search]:focus");
    check("A fixed model has no reasoning choices", (await options()).length === 0, await options());
    await press("Tab");
    check("Tab reaches Follow review without changing the model",
      await find("[data-follow-review]").evaluate(el => el === document.activeElement) && saved().model === fixed, saved());
    const followed = page.waitForResponse(response => response.url() === app.origin + "/v1/ui/prefs"
      && response.request().method() === "POST" && response.request().postDataJSON().settings?.textProvider === "review");
    await press("Enter");
    await picker.waitFor({ state: "hidden" });
    await wait("[data-text-model]:focus");
    check("Enter resumes Follow review and returns focus", (await followed).ok() && saved() === "review", saved());
    check("Only the explicit refresh requests a check", reads.filter(r => r === "refresh").length === 1, reads);
    check("No starts, sends, renderer errors or external calls",
      app.bridge.started.length === 0 && app.bridge.sent.length === 0 && errors.length === 0, errors);
    check("Picker stays within Settings for each provider and after refresh", overflow.length === 0, overflow);
  } finally {
    report({ reads });
    await page.close();
    await app?.server.close();
    removeQuietly(home);
  }
}

const browser = await chromium.launch();
try {
  await verify(browser, 1440, 920, "light", "standard");
  await verify(browser, 1100, 720, "dark", "large");
  await verify(browser, 1080, 680, "dark", "standard");
} finally {
  await browser.close();
}
