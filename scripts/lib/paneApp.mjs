// The app as the walkthroughs of panes in several windows drive it: the real Electron app on a temp home, each of its windows
// a Playwright page, with what a native menu, the system browser or a crash would do recorded rather than done. One
// script runs one app, so what it needs is here as it stands. REVIEW_PACKAGED=<path to the app's executable> runs it against a
// packaged app.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright";
import { removeQuietly, requireBuilt, root, sleep } from "./harness.mjs";

requireBuilt("dist/electron/main.cjs", "dist/renderer/index.html");
export const shots = process.env.REVIEW_SHOTS;
const packaged = process.env.REVIEW_PACKAGED;
if (shots) mkdirSync(shots, { recursive: true });
export const temp = mkdtempSync(join(tmpdir(), "verify-pane-"));
const home = join(temp, "home");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|REVIEW_|GIT_|ELECTRON_|CLAUDE|CODEX_|OPENAI_|ANTHROPIC_)/.test(k)));
Object.assign(env, { HOME: temp, PATH: temp + ":" + env.PATH, REVIEW_HOME: home, REVIEW_RUNTIME: "private" });
const routes = { "zero-threshold": "/settings/alerts", cooldown: "/reports?team=fleet#totals" };
const fixture = join(root, "scripts/verify/browser-fixture.mjs");
export const USUAL = ["review", "diff", "chat", "browser"];
export const names = { review: "Review", diff: "Diff", chat: "Chat", browser: "Browser" };

let step = "starting";
const began = Date.now();
export const say = (name) => { step = name; console.log("· " + name + " (" + ((Date.now() - began) / 1000).toFixed(1) + " s)"); };
export const issues = [];
export let app, child, page;

export const until = async (read, what, ms = 10000) => {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { last = await read(); if (last) return last; } catch (e) { last = e.message; }
    if (Date.now() > end) throw new Error("timed out waiting for " + what + " (last: " + JSON.stringify(last) + ")");
    await sleep(40);
  }
};
export const main = (fn, arg) => app.evaluate(fn, arg);
/** Starts the app, with what a native menu, the system browser or a crash would do recorded rather than done. */
export async function start() {
  app = await electron.launch({ ...(packaged ? { executablePath: packaged } : { args: [root] }), env, colorScheme: null, timeout: 30000 });
  child = app.process();
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  app.on("window", (window) => { window.setDefaultTimeout(8000); window.on("pageerror", (e) => issues.push("pane window: " + e.message)); });
  page.on("pageerror", (e) => issues.push(e.message));
  page.on("crash", () => issues.push("the app's page crashed"));
  await main(({ app, BrowserWindow, Menu, nativeTheme, shell }) => {
    nativeTheme.themeSource = "light";
    const window = BrowserWindow.getAllWindows()[0];
    window.setIgnoreMouseEvents(true);
    window.setBounds({ x: 40, y: 60, width: 1500, height: 760 });
    app.on("browser-window-created", (_event, made) => made.setIgnoreMouseEvents(true));
    globalThis.opened = [];
    shell.openExternal = async (url) => { globalThis.opened.push(url); };
    globalThis.gone = [];
    app.on("render-process-gone", (_event, contents, details) => { if (details.reason !== "clean-exit") globalThis.gone.push([contents.getType(), details.reason]); });
    globalThis.menus = [];
    const build = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (template) => {
      const menu = build(template);
      return Object.assign(menu, { popup: (options) => { globalThis.menus.push({ template, over: options?.window?.id ?? null }); } });
    };
    globalThis.throttled = null;
    const { webContents } = window;
    const set = webContents.setBackgroundThrottling.bind(webContents);
    webContents.setBackgroundThrottling = (value) => { globalThis.throttled = value; set(value); };
  });
}

// ---- windows ----

// Playwright counts a guest page as a window too.
export const others = () => app.windows().filter((window) => window !== page && !window.isClosed() && window.url().endsWith("/pane"));
export const drawn = (w = page) => w.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
export const visible = (w, name) => w.evaluate((name) => document.getElementById("pane-" + name)?.checkVisibility({ visibilityProperty: true }) === true, name);
/** The open panes of a window as they stand on screen, left to right. */
export const order = (w) => w.evaluate(() => ["review", "diff", "chat", "browser"].flatMap((name) => {
  const el = document.getElementById("pane-" + name);
  return el?.checkVisibility({ visibilityProperty: true }) ? [{ name, left: el.getBoundingClientRect().left }] : [];
}).sort((a, b) => a.left - b.left).map((p) => p.name));
/** What each window holds, the main one first. */
const spread = async () => [await order(page), ...await Promise.all(others().map(order))];
export const spreads = async (want, what) => {
  const same = async () => { const now = await spread(); return JSON.stringify([now[0], ...now.slice(1).toSorted()]) === JSON.stringify([want[0], ...want.slice(1).toSorted()]); };
  try { await until(same, what + " to give " + JSON.stringify(want)); } catch (e) { throw new Error(e.message + ", not " + JSON.stringify(await spread())); }
};
export const homeOf = async (name) => { for (const w of [page, ...others()]) if (await visible(w, name)) return w; throw new Error(name + " is in no window"); };
export const frameName = (w) => w.evaluate(() => window.name);
/** Runs in the main process on the BrowserWindow a Playwright page shows. */
export const native = async (w, fn, arg) => main(({ BrowserWindow }, [name, fn, arg]) => {
  const window = BrowserWindow.getAllWindows().find((window) => name ? window.webContents.mainFrame.name === name : /^http/.test(window.webContents.getURL()) && !window.webContents.getURL().endsWith("/pane"));
  return new Function("window", "arg", "return (" + fn + ")(window, arg)")(window, arg);
}, [w === page ? "" : await frameName(w), fn.toString(), arg ?? null]);
export const shot = async (w, name) => {
  if (!shots) return;
  for (const theme of ["light", "dark"]) {
    await main(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
    await sleep(350);
    // The window's own pixels: a DevTools screenshot resizes the guest page while it is taken.
    const png = await native(w, async (window) => (await window.webContents.capturePage()).toPNG().toString("base64"));
    writeFileSync(join(shots, name + (theme === "dark" ? "-dark" : "") + ".png"), Buffer.from(png, "base64"));
  }
  await main(({ nativeTheme }) => { nativeTheme.themeSource = "light"; });
};
export const grip = (name) => `[data-pane-grip=${name}]`;
export const menuOf = async (w, name) => {
  await w.locator(grip(name)).click();
  await w.locator(`[data-pane-menu=${name}][data-open]`).waitFor();
  return w.locator("[data-pane-move]").evaluateAll((all) => all.map((b) => ({ id: b.dataset.paneMove, label: b.textContent, off: b.disabled, why: document.getElementById(b.getAttribute("aria-describedby"))?.textContent ?? null })));
};
/** Sends a pane somewhere by its grip's menu, as the reviewer does. */
export const send = async (name, where) => {
  const from = await homeOf(name);
  const moves = await menuOf(from, name);
  const move = moves.find(({ id, label }) => id === where || label === where);
  assert.ok(move && !move.off, name + " can go to " + where + ": " + JSON.stringify(moves));
  await from.locator(`[data-pane-move="${move.id}"]`).click();
  await until(async () => (await homeOf(name)) !== from, name + " to leave for " + where);
  const at = await homeOf(name);
  await drawn();
  return at;
};
/** Presses in the middle of something, checking first that it is what lies under the pointer. */
export const press = async (w, selector, options) => { await w.locator(selector).first().click(options); };

// ---- the page in the Browser pane ----

export const front = async () => {
  for (const w of [page, ...others()]) {
    const id = await w.evaluate(() => { try { return document.querySelector("[data-browser-guest][data-active] webview")?.getWebContentsId() ?? null; } catch { return null; } });
    if (id !== null) return id;
  }
  return null;
};
export const inGuest = async (js) => main(({ webContents }, [id, js]) => Promise.race([webContents.fromId(id).executeJavaScript(js, true), new Promise((_, no) => setTimeout(() => no(new Error("the page did not answer")), 2500))]), [await front(), js]);
export const guestUrl = async () => { const id = await front(); return id === null ? null : main(({ webContents }, id) => webContents.fromId(id)?.getURL() ?? null, id); };
export const guests = () => main(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getType() === "webview" && !w.isDestroyed()).length);
export const guestKey = async (keyCode, modifiers = []) => main(({ webContents }, [id, keyCode, modifiers]) => {
  const guest = webContents.fromId(id);
  guest.sendInputEvent({ type: "keyDown", keyCode, modifiers });
  guest.sendInputEvent({ type: "keyUp", keyCode, modifiers });
}, [await front(), keyCode, modifiers]);
export const focusGuest = async (w) => { await w.evaluate(() => document.querySelector("[data-browser-guest][data-active] webview").focus()); await until(() => inGuest("document.hasFocus()"), "the page to have the keyboard"); };

export const saved = (review) => {
  const db = new DatabaseSync(join(home, "review.db"), { readOnly: true });
  try { return Object.fromEntries(db.prepare("SELECT field, value_json FROM review_navigation WHERE review_id = ?").all(review).map((r) => [r.field, JSON.parse(r.value_json)])); } finally { db.close(); }
};

/** A review with four panes to fill, and an application to run whose pages the Browser pane shows. */
export function seedReview() {
  // No real agent is reachable: the providers on PATH are stubs that fail.
  for (const bin of ["codex", "claude"]) writeFileSync(join(temp, bin), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const seeded = execFileSync(process.execPath, [join(root, "scripts/seed-reading.mjs")], { env: { ...env, REVIEW_SEED_ROUTES: JSON.stringify(routes) }, encoding: "utf8" });
  return JSON.parse(/^SEED (.+)$/m.exec(seeded)[1]);
}

/** Runs the application and opens all four panes on the first item, with words half written in two of them. Answers the application's address. */
export async function openFour(seed) {
  const f = (selector) => page.locator(selector);
  const click = (selector) => f(selector).first().click();
  await click("[data-projects-open]");
  await f("[data-project-entry]").filter({ hasText: /uptime-alerts/ }).first().click();
  await click("[data-edit-project]");
  await f("[data-project-command]").fill('node "' + fixture + '"');
  await f("[data-project-preview]").fill("/settings");
  await click("[data-project-save]");
  await click('[data-project-review="' + seed.review + '"]');
  await click("[data-run-service]");
  await f("[data-service-state=ready]").waitFor({ timeout: 20000 });
  const origin = new URL(await f("[data-verify] [data-service-link]").first().getAttribute("href")).origin;
  await page.keyboard.press("Escape");
  await f("[data-verify]").waitFor({ state: "hidden" });
  for (const label of await f("[data-chapter-label]").all()) {
    if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
    if (await f('[data-item-row="zero-threshold"]').count()) break;
  }
  await click('[data-item-row="zero-threshold"]');
  await click("[data-pane-toggle=diff]");
  await f("[data-viewer-body] [data-full-file]").waitFor();
  await until(async () => (await f("[data-viewer-tab]").count()) === 2, "two files in the Diff");
  await click("#pane-review [data-service-link]");
  await click("[data-pane-toggle=chat]");
  await until(async () => (await guestUrl()) === origin + "/settings/alerts", "the page");
  await spreads([USUAL], "opening all four");
  await f("[data-chat-editor]").click();
  await page.keyboard.type("Half a question");
  await f("#pane-review [data-comments-new] textarea").click();
  await page.keyboard.type("Half a comment");
  return origin;
}

/** Says where it stopped, and what each window showed then. */
export async function explain() {
  console.error("FAILED at: " + step);
  if (issues.length) console.error("page errors: " + JSON.stringify(issues.slice(0, 5)));
  if (shots && app) for (const [i, w] of [page, ...others()].entries()) {
    const png = await native(w, async (window) => (await window.webContents.capturePage()).toPNG().toString("base64")).catch(() => null);
    if (png) writeFileSync(join(shots, "fail-" + i + ".png"), Buffer.from(png, "base64"));
  }
}

export async function finish() {
  await Promise.race([app?.close().catch(() => {}), sleep(8000)]);
  if (child && child.exitCode === null) child.kill("SIGKILL");
  removeQuietly(temp);
}
