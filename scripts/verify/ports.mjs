// npm run verify:ports — a project whose usual port another instance of it already holds, in the real Electron app on a
// temp home. It seeds the example review, gives an item a page and points the project at ports-fixture.mjs with a full
// localhost URL. Another process holds that port and serves pages that say they are the wrong copy. Then, in order:
//   - the copy counts up to another port: ready in seconds, the moved message, and links that lead to it
//   - an absolute link to the usual port. Nothing in a review can carry one today (Markdown keeps only a link's words, and
//     a route is a path), so the answer of one check is changed on its way to the Verify dialog to give its page links that
//     address. The clicks, the pane and the pages are the app's own.
//   - the usual address typed by hand: the wrong copy, its strip, and the way over
//   - the usual port free again: the copy runs there, and nothing says that it moved
//   - an API that starts first, a command that reads PORT, and one that insists on the busy port
// Screenshots go to .scratch/project-setup/shots, or to REVIEW_SHOTS. REVIEW_PACKAGED=<path to the app's executable> runs
// the same steps against a packaged app. It prints VERIFIED, or exits non-zero with what failed.
import { strict as assert } from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";
import { removeQuietly, root, sleep } from "../lib/harness.mjs";
import { capturePrivate } from "../lib/privateCapture.mjs";

const shots = process.env.REVIEW_SHOTS ?? join(root, ".scratch/project-setup/shots");
mkdirSync(shots, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), "verify-ports-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|REVIEW_|GIT_|ELECTRON_|CLAUDE|CODEX_|OPENAI_|ANTHROPIC_)/.test(k)));
Object.assign(env, { HOME: temp, PATH: temp + ":" + env.PATH, REVIEW_HOME: join(temp, "home"), REVIEW_RUNTIME: "private" });
const fixture = join(root, "scripts/verify/ports-fixture.mjs");
const ITEM = "zero-threshold";
const ROUTE = "/settings/alerts?team=fleet#totals";

const free = (port) => new Promise((done) => {
  const server = createServer();
  server.once("error", () => done(false)).listen(port, "127.0.0.1", () => server.close(() => done(true)));
});
/** A port with room above it, so the copies have somewhere to go and none of the machine's own servers is in the way. */
async function usualPort() {
  for (let port = 34100; port < 39000; port += 10) if ((await Promise.all([0, 1, 2, 3].map((n) => free(port + n)))).every(Boolean)) return port;
  throw new Error("no run of free ports");
}

const packaged = process.env.REVIEW_PACKAGED;
let step = "starting";
const say = (name) => { step = name; console.log("· " + name); };
let app, child, page, other;
try {
  for (const bin of ["codex", "claude"]) writeFileSync(join(temp, bin), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const seeded = execFileSync(process.execPath, [join(root, "scripts/seed-reading.mjs")], { env: { ...env, REVIEW_SEED_ROUTES: JSON.stringify({ [ITEM]: ROUTE }) }, encoding: "utf8" });
  const seed = JSON.parse(/^SEED (.+)$/m.exec(seeded)[1]);
  const usual = await usualPort();
  const holdPort = async () => {
    other = spawn(process.execPath, [fixture, "other", String(usual)], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((done, failed) => { other.stdout.once("data", done); other.once("exit", () => failed(new Error("the other copy didn't start"))); });
  };
  const releasePort = () => new Promise((done) => { other.once("exit", done); other.kill(); });
  await holdPort();

  app = await electron.launch({ ...(packaged ? { executablePath: packaged } : { args: [root] }), env, colorScheme: null, timeout: 30000 });
  child = app.process();
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const issues = [];
  page.on("pageerror", (e) => issues.push(e.message));
  const main = (fn, arg) => app.evaluate(fn, arg);
  await main(({ BrowserWindow, nativeTheme, shell }) => {
    nativeTheme.themeSource = "light";
    const window = BrowserWindow.getAllWindows()[0];
    window.setIgnoreMouseEvents(true);
    window.setSize(1500, 920);
    // The way out to the system browser is recorded, never taken.
    globalThis.opened = [];
    shell.openExternal = async (url) => { globalThis.opened.push(url); };
  });
  const f = (selector) => page.locator(selector);
  const click = (selector) => f(selector).first().click();
  const until = async (read, what, ms = 10000) => {
    const end = Date.now() + ms;
    let last;
    for (;;) {
      try { last = await read(); if (last) return last; } catch (e) { last = e.message; }
      if (Date.now() > end) throw new Error("timed out waiting for " + what + " (last: " + JSON.stringify(last) + ")");
      await sleep(50);
    }
  };
  const shot = async (name, theme = "light") => {
    await main(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
    await page.waitForTimeout(350);
    const png = await main(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
    writeFileSync(join(shots, name + ".png"), Buffer.from(png, "base64"));
  };
  const guest = async () => {
    const id = await page.evaluate(() => { try { return document.querySelector("[data-browser-guest][data-active] webview")?.getWebContentsId() ?? null; } catch { return null; } });
    return id === null ? null : main(async ({ webContents }, id) => {
      const page = webContents.fromId(id);
      return { url: page.getURL(), title: await page.executeJavaScript("document.querySelector('h1').textContent"), where: await page.executeJavaScript("document.querySelector('#where').textContent") };
    }, id);
  };
  const shows = (url, title) => until(async () => { const at = await guest(); return at?.url === url && at.title === title; }, title + " at " + url);
  const OURS = "The review's copy";
  const WRONG = "The wrong copy";
  const strip = f("[data-browser-other-copy]");
  const address = f("[data-browser-address]");
  const enter = async (text) => { await address.focus(); await page.waitForTimeout(80); await address.fill(text); await address.press("Enter"); };
  const verify = async () => { await click("[data-verification]"); await click('[data-verify-tab="application"]'); await f("[data-project-settings]").waitFor(); };
  const service = () => f("[data-service-state]").getAttribute("data-service-state");
  const stop = async () => { await click("[data-stop-service]"); await f("[data-run-service=start]").waitFor(); };
  const setup = async (how) => {
    await click("[data-project-settings]");
    await f("[data-project-command]").fill(`node "${fixture}" ${how} ${usual}`);
    await f("[data-project-preview]").fill(`http://localhost:${usual}/settings?tab=general#top`);
    if (how === "api") await shot("project-hint");
    await click("[data-project-save]");
    await f("[data-project-editor]").waitFor({ state: "hidden" });
    await f("[data-verify]").getByText(`${how} ${usual}`, { exact: false }).first().waitFor();
  };
  /** Starts the application and answers its origin, as the dialog gives it, with how long it took. */
  const start = async (ends = "ready", ms = 12000) => {
    const from = Date.now();
    await f("[data-run-service=start]:enabled").click();
    await until(async () => (await service()) === ends, "the service to be " + ends, ms);
    const took = Date.now() - from;
    console.log(`  ${ends} after ${(took / 1000).toFixed(1)} s`);
    return { took, origin: ends === "ready" ? new URL(await f("[data-verify] [data-route] [data-service-link]").first().getAttribute("href")).origin : null };
  };
  const moved = f("[data-service-moved]");
  const portOf = (origin) => Number(new URL(origin).port);

  say("a project that names port " + usual + ", which another copy holds");
  await click('[data-review-card="' + seed.review + '"] [data-card-open]');
  await verify();
  await setup("count");
  await click("[data-verify] details:has-text('Folder and environment') summary");
  await f("[data-verify]").getByText(`PORT=${usual}, or a free port if ${usual} is taken`, { exact: false }).waitFor();
  const first = await start();
  assert.equal(portOf(first.origin), usual + 1, "the copy counted up");
  assert.ok(first.took < 5000, "ready in a few seconds, not after " + first.took + " ms");
  assert.equal(await moved.innerText(), `Port ${usual} is in use by another program, so this review's copy runs on port ${usual + 1}. Links in this review open this copy.`);
  assert.match(await f("[data-verify]").textContent(), new RegExp(`\\[Review Assistant\\] Port ${usual} is in use by another program, so PORT is \\d+ for this run\\.`));
  await shot("verify-moved");
  await shot("verify-moved-dark", "dark");

  say("a page link that names the usual port opens the review's copy (one answer changed on its way to the dialog)");
  const foreign = "http://localhost:" + usual;
  await page.route("**/verify", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const running = (body.data ?? body).verification?.service?.state;
    if (running?.kind === "ready") running.origin = foreign;
    await route.fulfill({ response, json: body });
  });
  await click("[data-refresh-checks]");
  await until(async () => (await f("[data-service-state]").innerText()).includes(foreign), "the dialog to hold the changed answer");
  await click("[data-project-routes] summary");
  const listed = f("[data-project-routes] [data-project-route] a").first();
  assert.equal(await listed.getAttribute("href"), first.origin + ROUTE, "the link was made for " + foreign);
  await listed.click({ modifiers: ["ControlOrMeta"] });
  await click("[data-project-routes] [data-system-link]");
  await until(() => main(() => globalThis.opened.length === 2), "both ways out to the system browser");
  assert.deepEqual(await main(() => globalThis.opened), [first.origin + ROUTE, first.origin + ROUTE]);
  await listed.click();
  await page.unroute("**/verify");
  await f("[data-verify]").waitFor({ state: "hidden" });
  await shows(first.origin + ROUTE, OURS);
  assert.equal((await guest()).where, ROUTE, "path, query and fragment are kept");
  assert.equal(await strip.count(), 0, "the review's own copy needs no strip");

  say("an item's page link, untouched");
  if (!(await f('[data-item-row="' + ITEM + '"]').count())) {
    const labels = f("[data-chapter-label]");
    for (let i = 0; i < await labels.count(); i++) {
      if ((await labels.nth(i).getAttribute("aria-expanded")) !== "true") await labels.nth(i).click();
      if (await f('[data-item-row="' + ITEM + '"]').count()) break;
    }
  }
  await click('[data-item-row="' + ITEM + '"]');
  const link = f('[data-item-page="' + ITEM + '"] [data-service-link]').first();
  assert.equal(await link.getAttribute("href"), first.origin + ROUTE);
  await enter("127.0.0.1:" + portOf(first.origin) + "/elsewhere");
  await shows(first.origin + "/elsewhere", OURS);
  await link.click();
  await shows(first.origin + ROUTE, OURS);

  say("the usual address typed by hand is left alone, and the strip leads over");
  await enter("localhost:" + usual + "/reports?team=fleet#totals");
  await shows(foreign + "/reports?team=fleet#totals", WRONG);
  await strip.waitFor();
  assert.match(await strip.innerText(), new RegExp(`^This is another copy of the project\\. This review's copy is on 127\\.0\\.0\\.1:${usual + 1}\\.\\s+Open this page there$`));
  await shot("strip");
  await shot("strip-dark", "dark");
  await click("[data-browser-own-copy]");
  await shows(first.origin + "/reports?team=fleet#totals", OURS);
  await strip.waitFor({ state: "detached" });
  await shot("strip-followed");

  say("with the usual port free the copy runs there, and nothing says that it moved");
  await verify();
  await stop();
  await releasePort();
  const second = await start();
  assert.equal(portOf(second.origin), usual);
  assert.equal(await moved.count(), 0);
  assert.doesNotMatch(await f("[data-verify]").textContent(), /in use by another program/);
  await shot("verify-usual");
  await page.keyboard.press("Escape");
  await f("[data-verify]").waitFor({ state: "hidden" });
  await shows(second.origin + "/reports?team=fleet#totals", OURS);
  await enter("localhost:" + usual + "/reports");
  await shows(foreign + "/reports", OURS);
  assert.equal(await strip.count(), 0);

  say("an API that starts first, just above the usual port, is not taken for the page");
  await verify();
  await stop();
  await holdPort();
  await setup("api");
  const third = await start();
  assert.equal(portOf(third.origin), usual + 2, "the API has " + (usual + 1));
  assert.match(await moved.innerText(), new RegExp(`runs on port ${usual + 2}\\.`));

  say("a command that reads PORT gets the free one it was offered");
  await stop();
  await setup("env");
  const fourth = await start();
  assert.ok(portOf(fourth.origin) !== usual);
  assert.match(await f("[data-verify]").textContent(), new RegExp(`so PORT is ${portOf(fourth.origin)} for this run`));

  say("a command that insists on the busy port fails with the reason");
  await stop();
  await setup("strict");
  const failed = await start("failed");
  assert.ok(failed.took < 6000);
  assert.equal(await f('[data-service-problem="failed"]').innerText(), `Port ${usual} is in use by another program, and the start command did not move to another port. Make the command read PORT, or stop the other program.`);
  await shot("strict-failed");
  assert.equal((await fetch(foreign)).status, 200, "the other copy was left running");

  assert.deepEqual(issues, []);
  console.log("VERIFIED");
} catch (error) {
  console.error("FAILED at: " + step);
  if (page) await capturePrivate(page, { path: join(shots, "fail.png"), scale: "css" }).catch(() => {});
  throw error;
} finally {
  await Promise.race([app?.close().catch(() => {}), sleep(8000)]);
  if (child && child.exitCode === null) child.kill("SIGKILL");
  other?.kill();
  removeQuietly(temp);
}
