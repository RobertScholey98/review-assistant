// npm run verify:browser — the Browser pane in the real Electron app, on a temp home, with a real application to test.
// It seeds the example review and a second project, gives four items a page, points the project at browser-fixture.mjs
// and runs it from Verify → Application. Then, in order:
//   - the page from the service link: the guest, address bar, title, and the ways out to the system browser (recorded,
//     so no browser opens)
//   - containment: web preferences; the app's server by fetch, socket, worker, frame, navigation, window and address bar,
//     each shown to be stopped and by what; files, permissions, file pickers, stray webview tags, a certificate nobody
//     signed and a server that wants a password
//   - history, reload, links, downloads, "leave this page?" and the app's shortcuts pressed inside the page
//   - an item's page link and the pages list; the application stopped, unreachable, then back on another port; a crash
//   - four panes wide, in the dark, with a divider moved, at 320 px, at the window's minimum width, at each text size
//     and beside the overlay sidebar with its swipe; Chat and Browser alone; a device viewport, DevTools, a screenshot
//   - the awkward pages: printing, a flooded console, a submitted form, answers that are no page, windows that show nothing, close
//     themselves or come without end, redirected links, windows from behind and past the eighth tab, the tab row by
//     keyboard, the right-click menu
//   - the project's site data cleared, the other project's pages kept apart, and the tabs found again after the comments
//     page, another review and a window reload
// REVIEW_SHOTS=<folder> saves screenshots. REVIEW_PACKAGED=<path to the app's executable> runs the same steps against a
// packaged app. It prints VERIFIED, or exits non-zero with what failed.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer as createSecureServer } from "node:https";
import { connect, createServer } from "node:net";
import { delimiter, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { removeQuietly, root } from "../lib/harness.mjs";
import { launchRun } from "../lib/launch.mjs";
import { capturePrivate } from "../lib/privateCapture.mjs";
import { reviewFiles } from "../reading-fixture/review.mjs";

const shots = process.env.REVIEW_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
// The app starts the host with its own environment, so the provider stubs on PATH reach the server there too.
const run = launchRun("verify-browser-", { env: ({ dir }) => ({ HOME: dir, PATH: dir + delimiter + process.env.PATH }) });
const { dir: temp, home, env } = run;
const routes = { "zero-threshold": "/settings/alerts", cooldown: "/reports?team=fleet#totals", "config-channel": "/account", "alert-wording": "/inbox" };
const fixture = join(root, "scripts/verify/browser-fixture.mjs");

/** A review of the same branch in a clone of the checkout, which the app takes for another project. */
async function seedSecondProject({ checkout, tip }) {
  const repo = join(home, "example-checkouts", "second-project");
  const git = (...args) => execFileSync("git", args, { env, encoding: "utf8" }).trim();
  git("clone", "-q", "-b", "alert-rules", checkout, repo);
  git("-C", repo, "branch", "main", "origin/main");
  const { manifest, items } = reviewFiles({ commits: { validate: git("-C", repo, "rev-parse", "HEAD~1"), evaluate: tip } });
  // Beside the fixture, as seed-reading.mjs does, so the service's modules resolve this checkout's packages.
  const scratch = mkdtempSync(join(root, "scripts/reading-fixture/.build-"));
  let service;
  try {
    const outfile = join(scratch, "service.mjs");
    await build({ entryPoints: [join(root, "scripts/reading-fixture/service.ts")], outfile, bundle: true, platform: "node", format: "esm", packages: "external", target: "node22", logLevel: "error" });
    service = (await import(pathToFileURL(outfile).href)).openService(home);
  } finally {
    removeQuietly(scratch);
  }
  try {
    const files = { "review.json": { text: JSON.stringify({ ...manifest, review: "r_import" }) } };
    for (const [id, body] of Object.entries(items)) files["items/" + id + "/item.json"] = { text: JSON.stringify(body) };
    const made = await service.importReview({ path: repo, title: "The second project", base: "main", tip: "alert-rules", describedAt: tip, files, verdicts: [] });
    assert.ok(made.ok, JSON.stringify(made.error));
    return made.data.review.id;
  } finally {
    await service.close();
  }
}

/** Serves a page on a free port with a certificate made for this run, which nothing trusts. */
async function serveSelfSigned() {
  const [key, cert] = [join(temp, "key.pem"), join(temp, "cert.pem")];
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { env, stdio: "ignore" });
  const server = createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_req, res) => { server.answered++; res.end("<title>Never shown</title>"); });
  server.answered = 0;
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return server;
}

/**
 * Asks the server on `port` for a WebSocket, as a page's worker does, and answers how many bytes came back before the
 * server hung up.
 */
const handshake = (port) => new Promise((done, failed) => {
  let bytes = 0, asked = false;
  const socket = connect(port, "127.0.0.1", () => {
    asked = true;
    socket.write(`GET /?from=script HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
  });
  socket.on("data", (chunk) => { bytes += chunk.length; });
  // A server may hang up with a reset, which is no byte either. A server that can't be reached has not hung up.
  socket.on("error", (error) => { if (!asked) failed(error); });
  socket.on("close", () => done(bytes));
  socket.setTimeout(5000, () => { failed(new Error("the server kept the handshake open")); socket.destroy(); });
});

let step = "starting";
const say = (name) => { step = name; console.log("· " + name); };
let app, page, secure;
try {
  // No real agent is reachable: the providers on PATH are stubs that fail.
  for (const bin of ["codex", "claude"]) writeFileSync(join(temp, bin), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const seeded = execFileSync(process.execPath, [join(root, "scripts/seed-reading.mjs")], { env: { ...env, REVIEW_SEED_ROUTES: JSON.stringify(routes) }, encoding: "utf8" });
  const seed = JSON.parse(/^SEED (.+)$/m.exec(seeded)[1]);
  const second = await seedSecondProject(seed);
  secure = await serveSelfSigned();
  app = await run.app({ colorScheme: null, timeout: 30000 });
  page = await app.firstWindow();
  // The window's address is the host's, which the app has only once it has found a host or started one.
  await page.waitForURL(/^http:/, { timeout: 30000 });
  page.setDefaultTimeout(10000);
  const issues = [];
  page.on("pageerror", (e) => issues.push(e.message));
  await app.evaluate(({ BrowserWindow, Menu, nativeTheme, shell }) => {
    // Playwright would hold every page at light. The theme is the app's to set, and starts from a known one.
    nativeTheme.themeSource = "light";
    const window = BrowserWindow.getAllWindows()[0];
    window.setIgnoreMouseEvents(true);
    window.setSize(1500, 920);
    // The way out to the system browser is recorded, never taken.
    globalThis.opened = [];
    shell.openExternal = async (url) => { globalThis.opened.push(url); };
    // A native menu can't be clicked from here, so each one is kept and never drawn.
    globalThis.menus = [];
    const build = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (template) => {
      globalThis.menus.push(template);
      return Object.assign(build(template), { popup: () => {} });
    };
  });
  const f = (selector) => page.locator(selector);
  const click = (selector) => f(selector).first().click();
  const key = (k) => page.keyboard.press(k);
  // Saving a setting puts the system's own theme back, so each picture says which it is taken in. The app hears of a
  // save from the host a moment after it, so the theme is set again until it has stayed for the wait.
  const shot = async (name, theme = "light") => {
    if (!shots) return;
    do {
      await main(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await page.waitForTimeout(350);
    } while ((await main(({ nativeTheme }) => nativeTheme.themeSource)) !== theme);
    // The window's own pixels: a DevTools screenshot resizes the guest page while it is taken.
    const png = await main(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
    writeFileSync(join(shots, name + ".png"), Buffer.from(png, "base64"));
  };
  const until = async (read, what, ms = 10000) => {
    const end = Date.now() + ms;
    let last;
    for (;;) {
      try { last = await read(); if (last) return last; } catch (e) { last = e.message; }
      if (Date.now() > end) throw new Error("timed out waiting for " + what + " (last: " + JSON.stringify(last) + ")");
      await new Promise((r) => setTimeout(r, 100));
    }
  };
  const main = (fn, arg) => app.evaluate(fn, arg);
  // The guest of the tab in front, by the id its element reports once the page is ready.
  const frontId = () => page.evaluate(() => { try { return document.querySelector("[data-browser-guest][data-active] webview")?.getWebContentsId() ?? null; } catch { return null; } });
  const front = async () => { const id = await frontId(); if (id === null) throw new Error("no page in front"); return id; };
  const guests = () => main(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getType() === "webview" && !w.isDestroyed()).length);
  const guestUrl = async () => { const id = await frontId(); return id === null ? null : main(({ webContents }, id) => webContents.fromId(id)?.getURL() ?? null, id); };
  // A crashed page never answers, so every question to it has a time limit.
  const inGuest = async (js) => main(({ webContents }, [id, js]) => Promise.race([webContents.fromId(id).executeJavaScript(js, true),
    new Promise((_, no) => setTimeout(() => no(new Error("the page did not answer")), 2500))]), [await front(), js]);
  const tabs = () => f("[data-browser-tab]").count();
  const guestKey = async (keyCode, modifiers = []) => main(({ webContents }, [id, keyCode, modifiers]) => {
    const guest = webContents.fromId(id);
    guest.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    if (keyCode.length === 1 && !modifiers.length) guest.sendInputEvent({ type: "char", keyCode });
    guest.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  }, [await front(), keyCode, modifiers]);
  const at = (url, what = url) => until(async () => (await guestUrl()) === url, "the guest at " + what);
  const address = f("[data-browser-address]");
  // Focus swaps the short address for the whole one and selects it, as a click does, before anything is typed.
  const enter = async (text) => {
    await address.focus();
    await page.waitForTimeout(80);
    await address.fill(text);
    await address.press("Enter");
  };
  const pane = f("[data-browser-pane]:not([data-parked])");
  const notice = () => f("[data-browser-notice]").innerText().catch(() => "");
  /**
   * Waits in the main process, whose timers fire in order, and then for the window to draw. Whatever the app had due
   * within `ms` has happened by then, however busy the machine is, so a check that nothing came of it means something.
   */
  const passed = async (ms) => {
    await main((_, ms) => new Promise((done) => setTimeout(done, ms)), ms);
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  // A page gets one window and one print notice a second, so the next one has to wait its turn.
  const gap = () => passed(1050);
  const noticed = async (words, what) => {
    await until(async () => words.test(await notice()), what);
    await click("[data-browser-notice] button");
  };
  // In a narrow pane the page tools are in More, and in a wide one they are in the row.
  const tool = async (selector) => {
    if (!(await f("[data-browser-chrome] " + selector).count())) await click("[data-browser-more]");
    await click(selector);
  };
  const size = async (name) => {
    if (await f("[data-browser-chrome] [data-browser-viewport]").count()) await click("[data-browser-viewport]");
    else await click("[data-browser-more]");
    await click('[data-browser-viewport-option="' + name + '"]');
  };
  // A tab behind shows its close button under the pointer.
  const closeAt = async (n) => {
    await f("[data-browser-tab]").nth(n).hover();
    await f("[data-browser-tabs] [data-tab-close]").nth(n).click();
  };
  // A real press in the page, which its own script can't make.
  const press = async (selector, button = "left") => {
    const spot = await inGuest(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [Math.round(box.x + 6), Math.round(box.y + box.height / 2)]; })()`);
    await main(({ webContents }, [id, [x, y], button]) => {
      for (const type of ["mouseDown", "mouseUp"]) webContents.fromId(id).sendInputEvent({ type, x, y, button, clickCount: 1 });
    }, [await front(), spot, button]);
  };
  const focusPage = () => page.evaluate(() => document.querySelector("[data-browser-guest][data-active] webview").focus());
  // Electron can come down when DevTools is closed before its window has loaded, so its title is waited for first.
  const inspected = async (what) => {
    await until(async () => main(({ webContents }, id) => { const guest = webContents.fromId(id); return guest.isDevToolsOpened() && guest.devToolsWebContents?.getTitle() === "DevTools"; }, await front()), what);
  };
  const uninspect = async () => {
    await main(({ webContents }, id) => webContents.fromId(id).closeDevTools(), await front());
    await until(async () => main(({ webContents }, id) => !webContents.fromId(id).isDevToolsOpened(), await front()), "DevTools to close");
  };
  const pageTabs = () => f("[data-browser-tab]").evaluateAll((all) => all.map((tab) => ({ title: tab.textContent, front: tab.getAttribute("aria-selected") === "true" })));
  const appOrigin = new URL(page.url()).origin;
  const appPort = new URL(appOrigin).port;

  say("point the project at the fixture and run it");
  await click("[data-projects-open]");
  await f("[data-project-entry]").filter({ hasText: /uptime-alerts/ }).first().click();
  await click("[data-edit-project]");
  await f("[data-project-command]").fill('node "' + fixture + '"');
  await f("[data-project-preview]").fill("/settings?tab=general#top");
  await click("[data-project-save]");
  await click('[data-project-review="' + seed.review + '"]');
  await click("[data-run-service]");
  await f("[data-service-state=ready]").waitFor({ timeout: 20000 });
  const link = f("[data-verify] [data-service-link]").first();
  const first = await link.getAttribute("href");
  assert.match(first, /^http:\/\/127\.0\.0\.1:\d+\/settings\?tab=general#top$/);
  assert.equal(await link.getAttribute("data-opens"), "pane");
  const origin = new URL(first).origin;
  assert.equal(await f("[data-browser-pane]").count(), 1, "the pane is mounted and parked until a link asks for it");
  assert.equal(await pane.count(), 0);

  say("a modifier click, a middle click and the visible control go to the system browser");
  await link.click({ modifiers: ["ControlOrMeta"] });
  await until(() => main(() => globalThis.opened.length === 1), "the modifier click to leave the app");
  await click("[data-verify] [data-route] [data-system-link]");
  await until(() => main(() => globalThis.opened.length === 2), "the system browser button");
  await link.click({ button: "middle" });
  await until(() => main(() => globalThis.opened.length === 3), "a middle click to leave the app");
  assert.deepEqual(await main(() => globalThis.opened), [first, first, first]);
  assert.equal(await pane.count(), 0, "none of them opened the pane");

  say("the service link opens the pane at the route, query and fragment intact");
  await link.click();
  await f("[data-verify]").waitFor({ state: "hidden" });
  await pane.waitFor();
  await at(first);
  assert.equal(await f("[data-pane-toggle=browser]").getAttribute("aria-pressed"), "true");
  await until(async () => (await address.inputValue()) === first.slice("http://".length), "the address bar");
  await until(async () => (await f("[data-browser-title]").innerText().catch(() => "")) === "Settings · Fixture", "the page title");
  assert.equal(await inGuest("document.querySelector('#where').textContent"), "/settings?tab=general#top");
  await shot("pane-open");

  say("the guest is contained");
  const prefs = await main(({ webContents }, id) => {
    const guest = webContents.fromId(id);
    const p = guest.getLastWebPreferences();
    return { preload: p.preload ?? null, node: p.nodeIntegration, sub: p.nodeIntegrationInSubFrames, isolated: p.contextIsolation, sandbox: p.sandbox, security: p.webSecurity,
      webview: p.webviewTag, partition: guest.session.storagePath?.includes("review-browser") ?? false, own: guest.session !== guest.hostWebContents.session };
  }, await front());
  assert.deepEqual(prefs, { preload: null, node: false, sub: false, isolated: true, sandbox: true, security: true, webview: false, partition: true, own: true });
  assert.deepEqual(await inGuest("[typeof require, typeof process, typeof window.reviewBrowser, typeof window.reviewVoice, typeof window.electron]"),
    ["undefined", "undefined", "undefined", "undefined", "undefined"]);
  assert.equal(await inGuest("document.referrer"), "", "the page learns nothing of where it was opened from");
  // The app's own server, by fetch, by socket, by frame, by worker, by navigation and by a new window. A request that
  // fails proves nothing by itself, so what the pane did with each is watched without a hand in it, and so is the server.
  await main(({ webContents }, [id, port]) => {
    const guest = webContents.fromId(id);
    const seen = globalThis.seen = { errors: {}, frames: [], requests: [], sockets: [], answered: 0, server: false };
    guest.session.webRequest.onErrorOccurred(({ url, error }) => { seen.errors[url] = error; });
    guest.on("will-frame-navigate", (event) => { if (!event.isMainFrame) seen.frames.push([event.url, event.defaultPrevented]); });
    // A host's server is in another process, where nothing here can listen. Only an app that serves from its own
    // process has one to watch.
    const server = process._getActiveHandles().find((handle) => { try { return String(handle.address?.()?.port) === port && handle.listenerCount("request") > 0; } catch { return false; } });
    if (!server) return;
    seen.server = true;
    server.prependListener("request", (req) => seen.requests.push(req.url));
    server.prependListener("upgrade", (req, socket) => { seen.sockets.push(req.url); socket.on("close", () => { seen.answered += socket.bytesWritten; }); });
  }, [await front(), appPort]);
  const seen = () => main(() => globalThis.seen);
  const watched = (await seen()).server;
  if (!watched) console.log("  the server runs in a host, so the requests that reach it are not watched");
  await page.evaluate(() => fetch("/?from=window"));
  if (watched) assert.deepEqual((await seen()).requests.filter((url) => /from=/.test(url)), ["/?from=window"], "a request that arrives is seen to");
  const fetched = [`http://127.0.0.1:${appPort}/?from=page`, `http://localhost:${appPort}/v1/ui/reviews?from=page`, `http://[::1]:${appPort}/?from=page`, `https://127.0.0.1:${appPort}/?from=page`];
  const sockets = [`ws://127.0.0.1:${appPort}/?from=page`, `ws://localhost:${appPort}/?from=page`, `wss://127.0.0.1:${appPort}/?from=page`];
  await inGuest(`Promise.all(${JSON.stringify(fetched)}.map((url) => fetch(url, { mode: "no-cors" }).catch(() => 0)).concat(${JSON.stringify(sockets)}.map((url) => new Promise((done) => { new WebSocket(url).onclose = done; })))).then(() => 1)`);
  for (const url of [...fetched, ...sockets]) assert.equal((await seen()).errors[url], "net::ERR_BLOCKED_BY_CLIENT", "the pane cancelled " + url);
  const framed = `http://127.0.0.1:${appPort}/?from=frame`;
  await inGuest(`void document.body.append(Object.assign(document.createElement("iframe"), { id: "stray", src: ${JSON.stringify(framed)} }))`);
  assert.deepEqual(await until(async () => (await seen()).frames.find(([url]) => url === framed), "the frame to ask"), [framed, true], "a frame of the app is refused");
  await inGuest("document.querySelector('#stray').remove()");
  // A worker's socket passes no rule of the session, so the server itself hangs up on the handshake and answers nothing.
  // Over TLS it is no request the server can read, and it gets a bare 400.
  for (const [kind, ask] of [["shared", `new Promise((done) => { const { port } = new SharedWorker("/worker.js"); port.onmessage = ({ data }) => done(data); port.postMessage(urls); })`],
    ["service", `navigator.serviceWorker.register("/worker.js").then(() => navigator.serviceWorker.ready).then(({ active }) => new Promise((done) => { navigator.serviceWorker.onmessage = ({ data }) => done(data); active.postMessage(urls); }))`]]) {
    const urls = [`ws://127.0.0.1:${appPort}/?from=${kind}`, `wss://127.0.0.1:${appPort}/?from=${kind}`];
    assert.deepEqual(await inGuest(`(() => { const urls = ${JSON.stringify(urls)}; return ${ask}; })()`), ["closed", "closed"], "no socket from a " + kind + " worker opens");
  }
  await inGuest("navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((one) => one.unregister()))).then(() => 1)");
  // The same handshake from here, whose answer can be read. It is all there is to go by when the server is a host's.
  assert.equal(await handshake(appPort), 0, "a handshake gets no byte from the server");
  if (watched) assert.equal((await seen()).answered, 0, "a worker's handshake gets no byte from the app");
  await inGuest(`void (location.href = "http://127.0.0.1:${appPort}/?from=page")`);
  await noticed(/doesn't load/, "the app by navigation to be refused");
  await inGuest(`void window.open("http://localhost:${appPort}/?from=window-open")`);
  await noticed(/doesn't load/, "a window on the app to be refused");
  // A web page's way to a file is closed by Chromium itself, before the pane is asked.
  await inGuest('void window.open("file:///etc/hosts")');
  await inGuest('void (location.href = "file:///etc/hosts")');
  await passed(300);
  assert.equal(await guestUrl(), first);
  assert.deepEqual([await guests(), await tabs()], [1, 0], "no refused window opens a tab");
  assert.equal(await main(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, "no page opens a window");
  if (watched) assert.deepEqual((await seen()).requests.filter((url) => /from=/.test(url)), ["/?from=window"], "nothing the page did reached the app");
  assert.deepEqual(await inGuest(`Promise.all([navigator.permissions.query({ name: "geolocation" }).then(s => s.state), Notification.requestPermission(),
    navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "granted", () => "denied"), navigator.clipboard.readText().then(() => "read", (e) => e.name)])`), ["denied", "denied", "denied", "NotAllowedError"]);
  // Writing is the one thing granted, for a page's Copy button. It is asked about, not done: the clipboard is the user's.
  assert.equal(await inGuest('navigator.permissions.query({ name: "clipboard-write" }).then((s) => s.state)'), "granted");
  const pickers = "[isSecureContext, typeof showOpenFilePicker, typeof showSaveFilePicker, typeof showDirectoryPicker]";
  assert.deepEqual([await inGuest(pickers), await page.evaluate(pickers)], [[true, "undefined", "undefined", "undefined"], [true, "function", "function", "function"]], "the page has no native file pickers, which Electron otherwise gives it");
  // The address bar refuses the app by any of this machine's names, and whatever is no plain web address.
  for (const [typed, why] of [[appOrigin, /revdoc itself/], ["localhost:" + appPort + "/#ui=x", /revdoc itself/], ["file:///etc/hosts", /http or https/], ["javascript:alert(1)", /http or https/],
    ["data:text/html,x", /http or https/], ["user:secret@" + new URL(origin).host + "/settings", /http or https|user name and password/], ["http://user:secret@" + new URL(origin).host + "/settings", /user name and password/]]) {
    await enter(typed);
    await until(async () => why.test(await f("[data-browser-notice][role=alert]").innerText()), typed + " to be refused");
    assert.equal(await guestUrl(), first, typed);
  }
  await address.press("Escape");
  await until(async () => (await address.inputValue()) === first.slice("http://".length), "Escape to put the address back");
  // The window itself: a webview the page did not get from the pane attaches only in a project's partition and on a page
  // the pane may show, and then with nothing it asked for.
  const partition = await f("[data-browser-guest][data-active] webview").getAttribute("partition");
  assert.match(partition, /^persist:review-browser-p_[0-9a-f]{12}$/, "the pages live in the project's own session");
  writeFileSync(join(temp, "preload.js"), "addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.preloaded = 'yes'; });");
  const asksFor = [["persist:other", first], ["", first], ["persist:review-browser", first], [partition + "0", first], [partition, appOrigin + "/"], [partition, "file:///etc/hosts"], [partition, origin + "/reports?stray"]];
  await main(({ BrowserWindow }) => {
    const host = BrowserWindow.getAllWindows()[0].webContents;
    globalThis.strays = { asked: [], attached: [] };
    host.on("will-attach-webview", (event, _preferences, params) => { globalThis.strays.asked.push([params.partition ?? "", params.src, event.defaultPrevented]); });
    host.on("did-attach-webview", (_event, guest) => { globalThis.strays.attached.push(guest.id); });
  });
  await page.evaluate(([all, preload]) => {
    for (const [partition, src] of all) {
      const view = document.createElement("webview");
      const asks = { src, preload, nodeintegration: "", nodeintegrationinsubframes: "", disablewebsecurity: "", allowpopups: "", plugins: "", enableblinkfeatures: "FileSystemAccessLocal",
        webpreferences: "contextIsolation=false,sandbox=false,nodeIntegration=true,webviewTag=true,allowRunningInsecureContent=true", ...(partition ? { partition } : {}) };
      for (const [name, value] of Object.entries(asks)) view.setAttribute(name, value);
      view.setAttribute("data-stray", "");
      view.style.cssText = "position:fixed;left:0;top:0;width:10px;height:10px";
      document.body.append(view);
    }
  }, [asksFor, pathToFileURL(join(temp, "preload.js")).href]);
  const strays = await until(async () => { const all = await main(() => globalThis.strays); return all.asked.length === asksFor.length && all.attached.length > 0 && all; }, "every stray tag to be answered");
  assert.deepEqual(strays.asked.map(([partition, src, refused]) => JSON.stringify([partition, src, refused])).sort(),
    asksFor.map(([partition, src], i) => JSON.stringify([partition, src, i < asksFor.length - 1])).sort(), "only the pane's partition on a page it may show attaches");
  assert.deepEqual([strays.attached.length, await guests()], [1, 2], "the refused tags have no page at all");
  const stray = strays.attached[0];
  await until(() => main(({ webContents }, id) => webContents.fromId(id).getURL().endsWith("/reports?stray") && !webContents.fromId(id).isLoading(), stray), "the stray page to load");
  assert.deepEqual(await main(async ({ webContents, session }, [id, partition]) => {
    const p = webContents.fromId(id).getLastWebPreferences();
    const page = await webContents.fromId(id).executeJavaScript("[document.documentElement.dataset.preloaded ?? null, typeof require, typeof showOpenFilePicker]");
    return { preload: p.preload ?? null, node: p.nodeIntegration, sub: p.nodeIntegrationInSubFrames, isolated: p.contextIsolation, sandbox: p.sandbox, security: p.webSecurity, insecure: p.allowRunningInsecureContent,
      webview: p.webviewTag, own: webContents.fromId(id).session === session.fromPartition(partition), page };
  }, [stray, partition]), { preload: null, node: false, sub: false, isolated: true, sandbox: true, security: true, insecure: false, webview: false, own: true, page: [null, "undefined", "undefined"] }, "nothing the tag asked for is granted");
  assert.equal(await tabs(), 0, "one tab shows no strip");
  await page.evaluate(() => document.querySelectorAll("[data-stray]").forEach((view) => view.remove()));
  await until(async () => (await guests()) === 1, "the stray guest to go");

  say("a certificate nobody signed, and a server that wants a password");
  const signed = "https://127.0.0.1:" + secure.address().port + "/";
  await enter(signed);
  await f("[data-browser-unreachable]").waitFor();
  assert.match(await f("[data-browser-unreachable]").innerText(), /certificate isn't trusted[\s\S]*doesn't bypass certificate errors[\s\S]*ERR_CERT_/);
  assert.equal(secure.answered, 0, "nothing was asked of the server");
  await enter(origin + "/auth");
  await at(origin + "/auth");
  await f("[data-browser-unreachable]").waitFor({ state: "hidden" });
  await until(async () => (await inGuest("document.querySelector('h1').textContent")) === "Sign in first", "the body of the 401");
  assert.deepEqual(await main(({ BrowserWindow, webContents }) => [BrowserWindow.getAllWindows().length, webContents.getAllWebContents().length]), [1, 2], "no prompt for a password");
  await enter(first);
  await at(first);
  assert.equal(await main(() => globalThis.opened.length), 3, "nothing the page did left the app");

  say("navigation, the address bar and history");
  await enter("127.0.0.1:" + new URL(origin).port + "/settings/alerts");
  await at(origin + "/settings/alerts");
  await until(async () => (await f("[data-browser-title]").innerText().catch(() => "")) === "Alerts · Fixture", "the new title");
  await press("#reports");
  await at(origin + "/reports?team=fleet#totals");
  await until(async () => (await address.inputValue()) === new URL(origin).host + "/reports?team=fleet#totals", "the address after a link in the page");
  await click("[data-browser-back]");
  await at(origin + "/settings/alerts");
  await click("[data-browser-forward]");
  await at(origin + "/reports?team=fleet#totals");
  await until(async () => (await f("[data-browser-forward]").getAttribute("aria-disabled")) === "true" && (await f("[data-browser-back]").getAttribute("aria-disabled")) !== "true", "forward to run out and back to remain");
  await inGuest("document.querySelector('#field').value = 'draft'; void 0");
  await click("[data-browser-reload]");
  await until(async () => (await inGuest("document.querySelector('#field').value")) === "", "reload to start the page again");
  // A page that asks "leave this page?" after it was used holds none of the reviewer's controls.
  const leave = origin + "/leave", arm = async () => {
    await at(leave);
    await press("h1");
    assert.equal(await inGuest("window.same = navigator.userActivation.hasBeenActive"), true);
    await main(({ webContents }, id) => { globalThis.held = 0; webContents.fromId(id).once("will-prevent-unload", () => { globalThis.held++; }); }, await front());
  };
  const held = (what) => until(() => main(() => globalThis.held === 1), "the page to have asked to stay: " + what);
  await enter(leave);
  await arm();
  await click("[data-browser-reload]");
  await until(async () => (await inGuest("typeof window.same")) === "undefined", "Reload to win");
  await held("Reload");
  await arm();
  await enter(origin + "/reports?team=fleet#totals");
  await at(origin + "/reports?team=fleet#totals");
  await held("the address bar");
  await enter(leave);
  await arm();
  await click("[data-browser-back]");
  await at(origin + "/reports?team=fleet#totals", "Back to win");
  await held("Back");
  // A new window the page asks for opens as a tab, and the tab behind keeps what was typed in it.
  await inGuest("document.querySelector('#field').value = 'kept'; void 0");
  await inGuest("document.querySelector('#popup').click()");
  await until(async () => (await tabs()) === 2, "the page's new window to open a tab");
  await at(origin + "/settings/alerts?from=popup");
  assert.equal(await main(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
  await until(async () => /Alerts · Fixture/.test(await f("[data-browser-tab][aria-selected=true]").innerText()), "the tab's title");
  assert.match(await f("[data-browser-tab]").first().innerText(), /Reports · Fixture/);
  await shot("tabs");
  await f("[data-browser-tab]").first().click();
  await at(origin + "/reports?team=fleet#totals");
  assert.equal(await inGuest("document.querySelector('#field').value"), "kept", "the tab behind kept its page");
  await until(async () => (await address.inputValue()) === new URL(origin).host + "/reports?team=fleet#totals", "the address bar to follow the tab");
  await f("[data-browser-tab]").nth(1).click();
  await enter(leave);
  await arm();
  await closeAt(1);
  await until(async () => (await tabs()) === 0 && (await guests()) === 1, "the closed tab's page to go, which is not asked");
  // A download is refused and said so.
  await inGuest("document.querySelector('#save').click()");
  await until(async () => /Downloads are off/.test(await f("[data-browser-notice]").innerText().catch(() => "")), "the download notice");
  await click("[data-browser-notice] button");

  say("the app keeps its shortcuts while the page has focus");
  const sidebar = () => f("[data-slot=sidebar]").first().getAttribute("data-state");
  const wasOpen = await sidebar();
  await focusPage();
  await inGuest("document.querySelector('#field').value = ''; document.querySelector('#field').focus()");
  for (const letter of ["b", "l", "r", "j", "k"]) await guestKey(letter);
  await until(async () => (await inGuest("document.querySelector('#field').value")) === "blrjk", "plain letters to reach the page");
  assert.equal(await sidebar(), wasOpen, "typing b in the page leaves the sidebar alone");
  const mod = process.platform === "darwin" ? "meta" : "control";
  await guestKey("b", [mod]);
  await until(async () => (await sidebar()) !== wasOpen, "the sidebar shortcut from inside the page");
  await guestKey("b", [mod]);
  await until(async () => (await sidebar()) === wasOpen, "the sidebar shortcut again");
  assert.equal(await inGuest("document.querySelector('#field').value"), "blrjk", "the shortcut typed nothing into the page");
  await guestKey("l", [mod]);
  await until(() => page.evaluate(() => document.activeElement?.matches("[data-browser-address]")), "the address shortcut");
  // A new tab from inside the page, and closing it from the address bar.
  await focusPage();
  await guestKey("t", [mod]);
  await until(async () => (await tabs()) === 2, "the new tab shortcut from inside the page");
  await f("[data-browser-tab][aria-selected=true]").getByText("New tab").waitFor();
  await f("[data-browser-empty]").last().waitFor();
  await until(() => page.evaluate(() => document.activeElement?.matches("[data-browser-address]")), "the new tab to wait for an address");
  await key("ControlOrMeta+w");
  await until(async () => (await tabs()) === 0, "the close tab shortcut");
  // The same from inside a page, on a tab that has one.
  await gap();
  await inGuest("document.querySelector('#popup').click()");
  await until(async () => (await tabs()) === 2, "a second tab with a page");
  await at(origin + "/settings/alerts?from=popup");
  await focusPage();
  await guestKey("w", [mod]);
  await until(async () => (await tabs()) === 0 && (await guests()) === 1, "the close tab shortcut from inside the page");
  await at(origin + "/reports?team=fleet#totals");
  assert.equal(await main(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, "closing a tab never closes the window");
  // Reload asks the server again, and with Shift past every cache on the way.
  for (const [modifiers, cache] of [[[mod], /^(?!no-cache)/], [[mod, "shift"], /^no-cache$/]]) {
    await inGuest("document.querySelector('#field').value = 'draft'; 1");
    await focusPage();
    await guestKey("r", modifiers);
    await until(async () => (await inGuest("document.querySelector('#field').value")) === "", modifiers.join("+") + "+r from inside the page");
    assert.match(await inGuest("document.querySelector('#cache').textContent"), cache);
  }
  // A shortcut the app doesn't own stays with the page, as does what it would have done.
  await inGuest("window.pressed = []; addEventListener('keydown', (e) => pressed.push([e.key, e.metaKey || e.ctrlKey])); 1");
  await focusPage();
  const itemBefore = await f("[data-review-page]").getAttribute("data-review-page");
  for (const letter of ["k", "j", "b"]) await guestKey(letter, [mod]);
  await until(async () => (await sidebar()) !== wasOpen, "the sidebar shortcut, pressed last");
  assert.deepEqual(await inGuest("pressed.filter(([key]) => key.length === 1)"), [["k", true], ["j", true]], "the page is told of every key but the app's");
  assert.deepEqual([await f("[data-review-page]").getAttribute("data-review-page"), await page.evaluate(() => document.activeElement?.matches("webview"))], [itemBefore, true]);
  await guestKey("b", [mod]);
  await until(async () => (await sidebar()) === wasOpen, "the sidebar shortcut once more");
  // F6 and Shift+F6 leave the page for the pane after it and the one before it, and come round to the pane again.
  const within = () => page.evaluate(() => document.activeElement?.closest("[data-browser-pane]") ? "browser" : document.activeElement === document.body ? null : document.activeElement?.closest("[id], [data-slot]")?.outerHTML.slice(0, 80) ?? null);
  for (const modifiers of [[], ["shift"]]) {
    await focusPage();
    await guestKey("F6", modifiers);
    await until(async () => { const now = await within(); return now !== null && now !== "browser"; }, ["F6", ...modifiers].join("+") + " to leave the page for another pane");
    let stops = 0;
    while ((await within()) !== "browser") { assert.ok(++stops < 12, "F6 comes round to the Browser pane"); await key(modifiers.length ? "Shift+F6" : "F6"); }
  }

  say("the item's page link and the pages list");
  for (const label of await f("[data-chapter-label]").all()) {
    if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
    if (await f('[data-item-row="zero-threshold"]').count()) break;
  }
  await click('[data-item-row="zero-threshold"]');
  await f('[data-item-page="zero-threshold"]').first().waitFor();
  const itemLink = f("[data-review-page] [data-service-link]").first();
  assert.equal(await itemLink.getAttribute("href"), origin + "/settings/alerts");
  await itemLink.click();
  await at(origin + "/settings/alerts");
  assert.equal(await tabs(), 2, "a page that is not open yet gets its own tab");
  await until(async () => (await inGuest("document.querySelector('#field').value = 'alerts'")) === "alerts", "a mark in the tab");
  await f("[data-browser-tab]").first().click();
  await at(origin + "/reports?team=fleet#totals");
  await itemLink.click();
  await at(origin + "/settings/alerts");
  assert.equal(await tabs(), 2, "the same link comes back to its tab");
  assert.equal(await inGuest("document.querySelector('#field').value"), "alerts", "as it was left, not loaded again");
  await f("[data-browser-tab]").first().click();
  await at(origin + "/reports?team=fleet#totals");
  await inGuest("document.querySelector('#field').value = 'reports'");
  await f("[data-browser-tab]").nth(1).click();
  await click("[data-verification]");
  await click('[data-verify-tab="application"]');
  await click("[data-project-routes] summary");
  const rows = f("[data-project-routes] [data-project-route]");
  assert.equal(await rows.count(), Object.keys(routes).length);
  const reports = rows.filter({ has: page.locator('[href$="/reports?team=fleet#totals"]') });
  await reports.locator("[data-system-link]").click();
  await until(() => main(() => globalThis.opened.length === 4), "the row's system browser button");
  assert.equal(await main(() => globalThis.opened[3]), origin + "/reports?team=fleet#totals");
  await reports.locator("a[data-opens=pane]").click();
  await f("[data-verify]").waitFor({ state: "hidden" });
  await at(origin + "/reports?team=fleet#totals");
  assert.equal(await tabs(), 2, "a page already open comes forward in its own tab");
  assert.equal(await inGuest("document.querySelector('#field').value"), "reports", "as it was left, too");

  say("the application stops, and comes back on another port");
  await click("[data-verification]");
  await click('[data-verify-tab="application"]');
  await click("[data-stop-service]");
  await f("[data-run-service=start]").waitFor();
  await key("Escape");
  await f("[data-verify]").waitFor({ state: "hidden" });
  await click("[data-browser-reload]");
  await f("[data-browser-unreachable]").waitFor();
  assert.match(await f("[data-browser-unreachable]").innerText(), /Can't reach 127\.0\.0\.1:\d+[\s\S]*may have stopped[\s\S]*ERR_CONNECTION_REFUSED/);
  await shot("unreachable");
  await main(({ webContents }, id) => { globalThis.failures = 0; webContents.fromId(id).on("did-fail-load", () => { globalThis.failures++; }); }, await front());
  await click("[data-browser-retry]");
  await until(() => main(() => globalThis.failures > 0), "Try again to ask for the page again");
  await f("[data-browser-unreachable]").waitFor();
  // Something else has the old port by now, so the application has to come back on another.
  const squatter = createServer().listen(Number(new URL(origin).port), "127.0.0.1");
  try {
    await new Promise((done, no) => { squatter.once("listening", done); squatter.once("error", no); });
    await click("[data-browser-run]");
    await click("[data-run-service]");
    await f("[data-service-state=ready]").waitFor({ timeout: 20000 });
  } finally {
    squatter.close();
  }
  const next = new URL(await f("[data-verify] [data-service-link]").first().getAttribute("href")).origin;
  await key("Escape");
  await f("[data-verify]").waitFor({ state: "hidden" });
  await at(next + "/reports?team=fleet#totals", "the same page on the application's current origin");
  await f("[data-browser-unreachable]").waitFor({ state: "hidden" });
  assert.notEqual(next, origin, "the application came back on another port");
  const itemHref = await f("[data-review-page] [data-service-link]").first().getAttribute("href");
  assert.equal(itemHref, next + "/settings/alerts", "the item's link follows the current origin");
  await f("[data-browser-tab]").nth(1).click();
  await at(next + "/settings/alerts", "the tab behind on the current origin too");
  await f("[data-browser-tab]").first().click();
  await at(next + "/reports?team=fleet#totals");

  say("a crashed page recovers");
  const crash = async () => main(({ webContents }, id) => webContents.fromId(id).forcefullyCrashRenderer(), await front());
  // A page that answers is a new one only when the mark left in the old one is gone.
  const mark = () => inGuest("window.mark = 1");
  const fresh = (what) => until(() => inGuest("document.querySelector('h1')?.textContent === 'Reports' && typeof window.mark === 'undefined'").catch(() => false), what, 15000);
  await mark();
  await crash();
  await fresh("the page to reload itself after one crash");
  await mark();
  await crash();
  await f("[data-browser-unreachable]").waitFor();
  assert.match(await f("[data-browser-unreachable]").innerText(), /stopped working/);
  await click("[data-browser-retry]");
  await fresh("Reload page to bring it back");
  await f("[data-browser-unreachable]").waitFor({ state: "hidden" });

  say("four panes, wide and at the window's minimum width");
  const resize = (w, h = 920) => main(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
  await resize(1900);
  if ((await f("[data-pane-toggle=diff]").getAttribute("aria-pressed")) !== "true") await click("[data-pane-toggle=diff]");
  if ((await f("[data-pane-toggle=chat]").getAttribute("aria-pressed")) !== "true") await click("[data-pane-toggle=chat]");
  await f("[data-item-chat]:not([hidden])").waitFor();
  await f("[data-viewer]").waitFor();
  const layout = () => page.evaluate(() => {
    const row = document.querySelector("[data-zones]");
    const boxes = [...row.querySelectorAll(":scope > [data-pane-slot] > :is([data-review-page]:not([hidden]), [data-viewer], [data-item-chat]:not([hidden]), [data-browser-pane]:not([data-parked]))")]
      .map((el) => { const r = el.getBoundingClientRect(); return { id: el.id, left: Math.round(r.left), width: Math.round(r.width), right: Math.round(r.right) }; });
    return { wrap: row.hasAttribute("data-chat-wrap"), room: row.clientWidth, scroll: row.scrollWidth, boxes, handles: row.querySelectorAll(":scope > [data-pane-slot] > [data-slot=resize-handle]").length,
      overflow: document.documentElement.scrollWidth > innerWidth, pressed: [...document.querySelectorAll("[data-pane-toggle][aria-pressed=true]")].map((b) => b.dataset.paneToggle) };
  });
  const wide = await until(async () => { const l = await layout(); return l.boxes.length === 4 && !l.wrap && l; }, "four panes side by side");
  assert.deepEqual(wide.boxes.map((b) => b.id), ["pane-review", "pane-diff", "pane-chat", "pane-browser"]);
  assert.deepEqual(wide.pressed, ["review", "diff", "chat", "browser"]);
  assert.equal(wide.handles, 3);
  for (const [i, least] of [352, 340, 304, 320].entries()) assert.ok(wide.boxes[i].width >= least, wide.boxes[i].id + " " + wide.boxes[i].width);
  for (let i = 1; i < 4; i++) assert.equal(wide.boxes[i].left - wide.boxes[i - 1].right, 12, "a 12 px divider between panes");
  assert.ok(wide.boxes[3].right <= wide.room + wide.boxes[0].left && !wide.overflow);
  await until(async () => (await inGuest("innerWidth")) === wide.boxes[3].width, "the page to be laid out at the pane's width");
  await shot("four-panes");
  // The browser's divider moves the chat beside it and leaves the reading column alone.
  const handle = f("[data-zones] [data-slot=resize-handle][aria-label='Browser width']");
  await handle.focus();
  await key("ArrowLeft");
  const dragged = await until(async () => { const l = await layout(); return l.boxes[3].width === wide.boxes[3].width + 16 && l; }, "the browser divider");
  assert.equal(dragged.boxes[0].width, wide.boxes[0].width);
  assert.equal(dragged.boxes[1].width, wide.boxes[1].width);
  assert.equal(dragged.boxes[2].width, wide.boxes[2].width - 16);
  // At its narrowest the pane is 320 px: one row that fits at every text size, with the page tools in More.
  await key("Home");
  await until(async () => (await layout()).boxes[3].width === 320, "the pane at its minimum");
  for (const size of ["standard", "medium", "large"]) {
    await page.evaluate((size) => { document.documentElement.dataset.textSize = size; }, size);
    const row = await f("[data-browser-chrome]").evaluate((el) => ({ over: el.scrollWidth - el.clientWidth, height: el.getBoundingClientRect().height, tools: el.querySelectorAll("[data-browser-viewport], [data-browser-shot], [data-browser-devtools]").length }));
    assert.deepEqual(row, { over: 0, height: 32, tools: 0 }, "the controls at 320 px, text size " + size);
  }
  await click("[data-browser-more]");
  for (const item of ["fresh-reload", "shot", "devtools", "clear"]) assert.equal(await f("[data-browser-more-menu] [data-browser-" + item + "]").isEnabled(), true, item + " is in More");
  assert.equal(await f("[data-browser-more-menu] [data-browser-viewport-option]").count(), 5);
  await shot("more-narrow");
  await click('[data-browser-viewport-option="iPhone SE"]');
  await until(async () => (await inGuest("innerWidth + 'x' + innerHeight")) === "375x667", "a device size chosen from More");
  await size("fit");
  await page.evaluate(() => { document.documentElement.dataset.textSize = "standard"; });
  await handle.focus();
  // It stops where the chat reaches its minimum, and End takes it there.
  await key("End");
  const most = await until(async () => { const l = await layout(); return l.boxes[2].width === 304 && l; }, "the divider to stop at the chat's minimum");
  assert.equal(most.boxes[0].width, wide.boxes[0].width);
  const dark = () => inGuest("matchMedia('(prefers-color-scheme: dark)').matches");
  await main(({ nativeTheme }) => { nativeTheme.themeSource = "dark"; });
  await until(dark, "the page to follow the dark theme");
  await shot("four-panes-dark", "dark");
  await main(({ nativeTheme }) => { nativeTheme.themeSource = "light"; });
  await until(async () => !(await dark()), "the page to follow the light theme");
  await resize(1100, 720);
  const narrow = await until(async () => { const l = await layout(); return l.wrap && l; }, "the panes to wrap at 1100 px");
  assert.equal(narrow.boxes.length, 4);
  for (const box of narrow.boxes) assert.equal(box.width, narrow.room, box.id + " takes the whole row");
  assert.ok(!narrow.overflow, "the window itself never scrolls sideways");
  assert.match(await f("[data-panel-footer] nav[aria-label='Go to open pane']").innerText(), /\/ 4/);
  await f("[data-pane-toggle=browser]").waitFor();
  for (let i = 0; i < 3; i++) await click("[data-panel-footer] [aria-label='Next pane']");
  await until(async () => { const l = await layout(); return Math.abs(l.boxes[3].left - l.boxes[0].left - 3 * l.room) < 2 && l.boxes[3].left < 400; }, "the pager to reach the Browser pane");
  await until(async () => (await inGuest("innerWidth")) === narrow.room, "the page to be laid out at the row's width");
  await shot("narrow");
  for (const size of ["medium", "large"]) {
    await click("[data-settings-open]");
    await click("[data-settings-page=appearance]");
    await click(`[data-settings] [data-textsize=${size}]`);
    await key("Escape");
    await f("[data-settings]").waitFor({ state: "hidden" });
    const sized = await layout();
    assert.ok(!sized.overflow && sized.boxes.length === 4, "text size " + size);
    if (size === "large") await shot("narrow-large-text");
  }
  await click("[data-settings-open]");
  await click("[data-settings-page=appearance]");
  await click("[data-settings] [data-textsize=standard]");
  await click("[data-settings] [data-sidebar-mode=overlay]");
  await key("Escape");
  await f("[data-settings]").waitFor({ state: "hidden" });
  await resize(1500);
  const overlay = await until(async () => { const l = await layout(); return l.boxes.length === 4 && l; }, "four panes with the sidebar in overlay mode");
  assert.ok(!overlay.overflow);
  await shot("four-panes-overlay");
  if (process.platform === "darwin") {
    // Only the overlay sidebar answers a swipe. The three-finger swipe is the window's own event, so it is raised on
    // the window here, not made by a trackpad, with the pointer and the keyboard both in the page.
    const pulled = () => f("[data-sidebar-pull]").getAttribute("aria-expanded");
    const swipe = (direction) => main(({ BrowserWindow }, direction) => BrowserWindow.getAllWindows()[0].emit("swipe", {}, direction), direction);
    assert.equal(await pulled(), "false");
    await f("[data-browser-guest][data-active] webview").hover();
    await focusPage();
    await swipe("right");
    await until(async () => (await pulled()) === "true", "a swipe over the page to open the sidebar");
    await swipe("left");
    await until(async () => (await pulled()) === "false", "a swipe back to close the sidebar");
  }
  assert.equal((await f("[data-browser-chrome]").evaluate((el) => el.getBoundingClientRect().height)), 32, "the controls are one 32 px row");
  await click("[data-settings-open]");
  await click("[data-settings-page=appearance]");
  await click("[data-settings] [data-sidebar-mode=docked]");
  await key("Escape");
  await f("[data-settings]").waitFor({ state: "hidden" });

  say("Chat and Browser alone");
  for (const other of ["diff", "review"]) await click("[data-pane-toggle=" + other + "]");
  for (const width of [1280, 1500]) {
    await resize(width);
    const full = async () => { const l = await layout(); return l.boxes.length === 2 && !l.wrap && l.boxes[1].right === l.boxes[0].left + l.room && l; };
    await until(full, "Chat and Browser to fill the row at " + width);
    // A resized row is full for a moment before its room is shared out again, so the row and the page are read together:
    // the widths below are the ones the page itself has been laid out at.
    const pair = await until(async () => { const l = await full(); return l && (await inGuest("innerWidth")) === l.boxes[1].width && l; }, "the page at the pane's width");
    assert.deepEqual([pair.boxes.map((b) => b.id), pair.handles, pair.boxes[1].left - pair.boxes[0].right, pair.scroll - pair.room, pair.overflow], [["pane-chat", "pane-browser"], 1, 12, 0, false], "one divider, between the two");
    assert.equal(await page.evaluate(() => document.querySelector("[data-zones]").getBoundingClientRect().left), pair.boxes[0].left, "nothing stands before Chat");
  }
  await shot("chat-and-browser");
  for (const other of ["review", "diff"]) await click("[data-pane-toggle=" + other + "]");

  say("a device viewport, DevTools and a screenshot for the chat");
  await size("iPhone SE");
  await until(async () => (await inGuest("innerWidth + 'x' + innerHeight")) === "375x667", "the page at the device's size");
  await shot("device");
  await size("fit");
  await until(async () => (await inGuest("innerWidth")) !== 375, "the page back at the pane's size");
  await tool("[data-browser-shot]");
  // A picture is drawn as its thumbnail, so its name is read from the control that removes it.
  const attached = await f("[data-item-chat] [data-chat-files] [aria-label^=\"Remove page-127.0.0.1\"]").first().getAttribute("aria-label", { timeout: 8000 });
  assert.match(attached, /page-127\.0\.0\.1.*\.png/, "the screenshot is attached to the chat message");
  await tool("[data-browser-devtools]");
  await inspected("DevTools for the guest");
  await uninspect();

  // The awkward pages, in a wide pane with nothing beside it but the review.
  for (const other of ["diff", "chat"]) if ((await f("[data-pane-toggle=" + other + "]").getAttribute("aria-pressed")) === "true") await click("[data-pane-toggle=" + other + "]");
  await f("[data-browser-chrome] [data-browser-viewport]").waitFor();
  const local = (path) => next + path;
  const go = async (path) => { await enter(local(path)); await at(local(path)); };
  const bar = async (url, what) => until(async () => (await address.inputValue()) === url.replace("http://", ""), what);
  const method = () => inGuest("document.querySelector('#method').textContent");
  const openRoute = async (path) => {
    await click("[data-verification]");
    await click('[data-verify-tab="application"]');
    const row = f('[data-project-routes] [data-project-route] a[data-opens=pane][href="' + local(path) + '"]');
    if (!(await row.isVisible())) await click("[data-project-routes] summary");
    await row.click();
    await f("[data-verify]").waitFor({ state: "hidden" });
  };
  assert.equal(await tabs(), 2);

  say("printing is off");
  const native = "/native code/.test(Function.prototype.toString.call(window.print))";
  const printed = (what) => noticed(/Printing is off in the browser pane/, "the print notice: " + what);
  await go("/print");
  await printed("the page's first script");
  assert.ok((await inGuest("window.waited")) < 100, "the page was not held by a dialog");
  assert.deepEqual(await inGuest(`[${native}, ${native.replace("window.print", "frames[0].print")}, typeof reviewPrintAsked]`), [false, false, "undefined"], "no native print and no binding is left to the page");
  for (const [what, js] of [["a button", "document.querySelector('#print').click()"], ["a frame of the same site", "frames[0].print()"], ["the older command", "document.execCommand('print')"]]) {
    await gap();
    await inGuest(js + "; 1");
    await printed(what);
  }
  for (const time of ["opened", "reopened"]) {
    await gap();
    await tool("[data-browser-devtools]");
    await inspected("DevTools " + time);
    await go("/settings");
    assert.equal(await inGuest(native), false, "printing stays off with DevTools " + time);
    await uninspect();
    await go("/print");
    await printed("after DevTools " + time);
  }
  await gap();
  // The earlier crashes are long enough ago to be forgotten or the page waits for Reload; either way the guest is new.
  const renewed = async (old) => {
    await until(async () => (await f("[data-browser-unreachable]").count()) > 0 || ((await frontId()) !== null && (await frontId()) !== old), "the crash to be noticed", 15000);
    if (await f("[data-browser-unreachable]").count()) await click("[data-browser-retry]");
    await until(async () => (await frontId()) !== null && (await frontId()) !== old, "a new guest", 15000);
  };
  const old = await front();
  await crash();
  await renewed(old);
  await printed("after a crash");
  assert.equal(await inGuest(native), false);

  say("a page that floods its console is stopped");
  await go("/reports");
  // A noisy page is left alone: this is half of what a page may log in a second.
  await inGuest("for (let n = 0; n < 5000; n++) console.log('line ' + n); window.mark = 1");
  await passed(1100);
  assert.deepEqual([await inGuest("window.mark"), await notice()], [1, ""], "five thousand lines are no flood");
  const flooding = await front();
  // How late a timer fires in the main process, and how long the app's own server takes to answer, while the page logs
  // for three seconds. Without the limit both wait for longer than that.
  await page.evaluate(() => { const worst = globalThis.worst = { ms: 0 }; void (async () => { while (globalThis.worst) { const t = performance.now(); await (await fetch("/", { cache: "no-store" })).text(); worst.ms = Math.max(worst.ms, performance.now() - t); } })(); });
  const late = await main(({ webContents }, id) => new Promise((done) => {
    let due = performance.now() + 10, worst = 0;
    const end = due + 3500;
    const tick = () => { const now = performance.now(); worst = Math.max(worst, now - due); due = now + 10; if (now > end) done(worst); else setTimeout(tick, 10); };
    setTimeout(tick, 10);
    webContents.fromId(id).executeJavaScript(`const turn = new MessageChannel(), over = performance.now() + 3000; let n = 0;
      turn.port1.onmessage = () => { for (const end = performance.now() + 50; performance.now() < end;) console.log("line " + n++); if (performance.now() < over) turn.port2.postMessage(0); };
      turn.port2.postMessage(0);`).catch(() => {});
  }), flooding);
  const fetchedIn = await page.evaluate(() => { const { ms } = globalThis.worst; globalThis.worst = null; return ms; });
  assert.ok(late < 2500 && fetchedIn < 2500, `the app goes on while a page floods: the main process ${Math.round(late)} ms late, its server ${Math.round(fetchedIn)} ms`);
  await noticed(/flooded its console/, "the flood's notice");
  await renewed(flooding);
  await until(async () => (await inGuest("document.querySelector('h1')?.textContent")) === "Reports", "the page to load again", 15000);

  say("a page that came from a form reloads without it");
  for (const [what, reload, path] of [["the button", () => click("[data-browser-reload]"), ""], ["the shortcut in the page", async () => { await focusPage(); await guestKey("r", [mod]); }, ""],
    ["the fresh reload in the page", async () => { await focusPage(); await guestKey("r", [mod, "shift"]); }, ""], ["the button, at a fragment", () => click("[data-browser-reload]"), "#part"]]) {
    await go("/form");
    await inGuest("document.querySelector('#send').click()");
    await at(local("/form/sent"));
    assert.equal(await method(), "POST");
    if (path) await inGuest("void (location.hash = " + JSON.stringify(path) + ")");
    await reload();
    await until(async () => (await method()) === "GET", "the form's page to load again by " + what);
    await noticed(/came from a submitted form/, "the form notice by " + what);
  }
  await inGuest("document.querySelector('#field').value = 'draft'; 1");
  await click("[data-browser-reload]");
  await until(async () => (await inGuest("document.querySelector('#field').value")) === "", "an ordinary page to reload");
  await passed(600);
  assert.equal(await notice(), "", "an ordinary reload says nothing");

  say("the pane's own controls answer Reload and the address shortcut");
  const modKey = mod === "meta" ? "Meta" : "Control";
  await inGuest("document.querySelector('#field').value = 'draft'; 1");
  await f("[data-browser-more]").focus();
  await key(modKey + "+r");
  await until(async () => (await inGuest("document.querySelector('#field').value")) === "", "the reload shortcut on the controls");
  await f("[data-browser-more]").focus();
  await key(modKey + "+l");
  await until(() => page.evaluate(() => document.activeElement?.matches("[data-browser-address]")), "the address shortcut on the controls");
  await key("Escape");

  say("an answer that is no page puts back what was there");
  await go("/settings");
  await enter(local("/empty"));
  await bar(local("/settings"), "the address of the page still showing after a 204");
  assert.equal(await guestUrl(), local("/settings"));
  await enter(local("/hold"));
  await f("[data-browser-reload=stop]").waitFor();
  await bar(local("/hold"), "the address asked for while it loads");
  await click("[data-browser-reload]");
  await bar(local("/settings"), "the address of the page still showing after Stop");
  await enter("127.0.0.1:1/nothing");
  await f("[data-browser-unreachable]").waitFor();
  for (const [path, stop] of [["/empty", false], ["/hold", true]]) {
    await enter(local(path));
    if (stop) { await f("[data-browser-reload=stop]").waitFor(); await click("[data-browser-reload]"); }
    await bar("127.0.0.1:1/nothing", "the failed address again after " + path);
    await f("[data-browser-unreachable]").waitFor();
    assert.match(await f("[data-browser-unreachable]").innerText(), /Can't reach 127\.0\.0\.1:1[\s\S]*Try again/);
  }

  say("a window that never shows a page closes itself");
  await go("/windows");
  const before2 = await guests();
  await inGuest("document.querySelector('#file').click()");
  await until(async () => (await tabs()) === 3, "the window to open as a tab");
  await until(async () => (await tabs()) === 2 && (await guests()) === before2, "the download's tab to go");
  await at(local("/windows"), "the page that opened it in front again");
  await until(() => page.evaluate(() => document.activeElement?.matches("[data-browser-tab-panel][data-active] webview")), "the focus back in the page");
  await noticed(/Downloads are off/, "the download notice to stay");
  await gap();
  await inGuest(`void open("/to-app?port=${appPort}")`);
  await noticed(/doesn't load/, "the blocked notice");
  await until(async () => (await tabs()) === 2, "the blocked window's tab to go");
  await gap();
  await inGuest('void open("http://127.0.0.1:1/")');
  await f("[data-browser-unreachable]").waitFor();
  assert.equal(await tabs(), 3, "a window that failed stays to say so");
  await closeAt(2);
  await at(local("/windows"), "the page that opened the closed tab");
  await click("[data-browser-new-tab]");
  await enter(local("/empty"));
  await until(async () => (await address.inputValue()) === "", "the empty answer to leave the tab empty");
  await f("[data-browser-empty]").waitFor();
  assert.equal(await tabs(), 3, "a tab the reviewer opened is left alone");
  // Elsewhere in the app the focus stays put while a page's tab comes and goes.
  await f("[data-browser-tab]").nth(await pageTabs().then((all) => all.findIndex((tab) => /^Windows/.test(tab.title)))).click();
  await at(local("/windows"));
  await gap();
  await inGuest('void setTimeout(() => open("/download"), 400)');
  await f("[data-verification]").focus();
  await until(async () => /Downloads are off/.test(await notice()), "the download from a timer");
  await until(async () => (await tabs()) === 3, "its tab to go");
  assert.equal(await page.evaluate(() => document.activeElement?.matches("[data-verification]")), true, "a closing tab leaves the focus alone");
  await click("[data-browser-notice] button");
  await f("[data-browser-tab]").getByText("New tab").click({ button: "middle" });
  await until(async () => (await tabs()) === 2, "a middle click to close a tab");

  say("a window that closes itself, and windows without end");
  await gap();
  await inGuest('void open("/settings/alerts?from=self")');
  await at(local("/settings/alerts?from=self"));
  await inGuest("void setTimeout(() => window.close(), 50)");
  await until(async () => (await tabs()) === 2, "the window's tab to close with it");
  await at(local("/windows"));
  await gap();
  const began = Date.now();
  const spammer = await front();
  await inGuest("window.asked = 0; window.spam = setInterval(() => { asked++; open('/settings?from=spam'); }, 20); 1");
  await until(async () => (await tabs()) >= 4, "a second window a second later");
  await main(({ webContents }, id) => webContents.fromId(id).executeJavaScript("clearInterval(spam)"), spammer);
  const asked = await main(({ webContents }, id) => webContents.fromId(id).executeJavaScript("asked"), spammer);
  await passed(300);
  const opens = (await tabs()) - 2, most1 = 1 + Math.floor((Date.now() - began) / 1000);
  assert.ok(asked > 10 && opens <= most1, `at most one window a second: ${opens} of ${asked} in ${Date.now() - began} ms`);
  await noticed(/faster than one a second/, "the refused windows' notice");
  while ((await tabs()) > 2) { const had = await tabs(); await f("[data-browser-tab]").last().click(); await key("Delete"); await until(async () => (await tabs()) < had, "a spammed tab to close"); }
  await f("[data-browser-tab]").nth(await pageTabs().then((all) => all.findIndex((tab) => /^Windows/.test(tab.title)))).click();

  say("a redirected link comes back to its tab");
  for (const [path, settled] of [["/account", "/login"], ["/inbox", "/inbox/all"]]) {
    const had = await tabs();
    await openRoute(path);
    await at(local(settled));
    await until(async () => (await tabs()) === had + 1, path + " to open its tab");
    await f("[data-browser-tab]").first().click();
    await openRoute(path);
    await at(local(settled), path + " brought forward");
    assert.equal(await tabs(), had + 1, path + " opens no second tab");
  }
  // Within the moment a page has to redirect itself, but it is the reviewer who moves it on.
  await enter(local("/inbox"));
  await at(local("/inbox/all"));
  await press("#alerts");
  await bar(local("/settings/alerts"), "the pane to have followed");
  await openRoute("/inbox");
  await at(local("/inbox/all"));
  assert.equal(await tabs(), 5, "a tab the reviewer moved on is left where it is");

  say("the tab row by keyboard, and windows asked for from behind");
  const chosen = async () => (await pageTabs()).findIndex((tab) => tab.front);
  await f("[data-browser-tab][aria-selected=true]").focus();
  await key("Home");
  await until(async () => (await chosen()) === 0, "Home");
  await key("ArrowRight");
  await until(async () => (await chosen()) === 1, "the right arrow");
  await key("End");
  await until(async () => (await chosen()) === 4, "End");
  await key("Delete");
  await until(async () => (await tabs()) === 4, "Delete to close the tab");
  assert.equal(await page.evaluate(() => document.activeElement?.matches("[data-browser-tab][aria-selected=true]")), true, "the focus stays in the row");
  await go("/windows");
  await inGuest("document.title = '<img src=x onerror=alert(1)><b>bold</b>'; 1");
  await until(async () => (await pageTabs()).some((tab) => tab.title === "<img src=x onerror=alert(1)><b>bold</b>"), "a title that is markup, as text");
  assert.equal(await f("[data-browser-tabs] :is(img, b)").count(), 0);
  await inGuest('void setTimeout(() => open("/settings/alerts?from=timer"), 900)');
  await f("[data-browser-tab]").first().click();
  const ahead = await guestUrl();
  await until(async () => (await tabs()) === 5, "the window asked for from behind");
  await until(async () => (await pageTabs()).at(-1).title === "Alerts · Fixture", "it loads behind");
  assert.equal(await chosen(), 0, "the page the reviewer is on stays in front");
  assert.equal(await guestUrl(), ahead);
  while ((await tabs()) < 8) { const had = await tabs(); await click("[data-browser-new-tab]"); await until(async () => (await tabs()) === had + 1, "another tab"); }
  await shot("eight-tabs");
  await f("[data-browser-tab]").first().click();
  await at(ahead);
  await inGuest('void open("/settings?from=ninth")');
  await noticed(/^Eight tabs are open\. Close one to open another\./, "the full strip's notice");
  assert.equal(await tabs(), 8);
  assert.equal(await guestUrl(), ahead, "the front tab keeps its page");
  // The reviewer's own link still loads, in the front tab. The tab /account left open has to go elsewhere first.
  const signIn = (await pageTabs()).findIndex((tab) => /^Sign in/.test(tab.title));
  await f("[data-browser-tab]").nth(signIn).click();
  await go("/settings?elsewhere");
  await f("[data-browser-tab]").first().click();
  await openRoute("/account");
  await at(local("/login"));
  assert.equal(await chosen(), 0);
  assert.equal(await tabs(), 8);
  for (let n = 8; n > 2; n--) { await f("[data-browser-tab]").last().click(); await key("Delete"); await until(async () => (await tabs()) === n - 1, "a tab to close"); }
  await f("[data-browser-tab]").first().click();

  say("the page's right-click menu");
  await go("/windows");
  const menuOn = async (selector) => {
    const spot = await inGuest(`(() => { getSelection().removeAllRanges(); const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [Math.round(box.x + 6), Math.round(box.y + box.height / 2)]; })()`);
    await main(({ webContents }, [id, [x, y]]) => {
      globalThis.menus = [];
      for (const type of ["mouseDown", "mouseUp"]) webContents.fromId(id).sendInputEvent({ type, x, y, button: "right", clickCount: 1 });
    }, [await front(), spot]);
    return until(() => main(() => globalThis.menus[0]?.filter((item) => item.type !== "separator").map((item) => item.id)), "a menu on " + selector);
  };
  const choose = (id) => main((_, id) => globalThis.menus[0].find((item) => item.id === id).click(), id);
  const editing = ["cut", "copy", "paste", "select-all"];
  assert.deepEqual((await menuOn("#dot")).filter((id) => !editing.includes(id)), ["back", "reload", "copy-image", "copy-image-address", "inspect"]);
  assert.deepEqual(await menuOn("#field"), ["back", "reload", ...editing, "inspect"]);
  assert.deepEqual((await menuOn("#plain")).filter((id) => !editing.includes(id)), ["back", "reload", "open-link", "open-link-outside", "copy-link", "inspect"]);
  const outside = await main(() => globalThis.opened.length);
  await choose("open-link-outside");
  assert.deepEqual((await main(() => globalThis.opened)).slice(outside), [local("/settings/alerts?from=menu")]);
  await choose("open-link");
  await until(async () => (await tabs()) === 3, "Open link in new tab");
  assert.equal(await guestUrl(), local("/windows"), "the new tab opens behind");
  await until(async () => (await pageTabs()).at(-1).title === "Alerts · Fixture", "it loads behind");
  await closeAt(2);
  await until(async () => (await tabs()) === 2, "the tab to close");
  await gap();
  await press("#plain", "middle");
  await until(async () => (await tabs()) === 3, "a middle click on a link in the page");
  assert.equal(await guestUrl(), local("/windows"), "its tab opens behind");
  await closeAt(2);
  await until(async () => (await tabs()) === 2, "the tab to close");
  await menuOn("#field");
  await inGuest("document.querySelector('#field').value = 'draft'; 1");
  await choose("reload");
  await until(async () => (await inGuest("document.querySelector('#field').value")) === "", "Reload from the menu");
  await menuOn("h1");
  await choose("inspect");
  await inspected("Inspect element");
  await uninspect();

  say("the project's cookies and site data");
  const keeps = () => inGuest("(async () => [document.cookie, localStorage.length, sessionStorage.length, (await navigator.serviceWorker.getRegistrations()).length, (await caches.keys()).length])()");
  await go("/store");
  assert.equal(await inGuest("window.stored"), "ready");
  await go("/login");
  assert.deepEqual(await keeps(), ["kept=yes", 1, 1, 1, 1]);
  const other = "persist:review-browser-p_" + "0".repeat(12);
  await main(({ session }, other) => session.fromPartition(other).cookies.set({ url: "http://127.0.0.1/", name: "other", value: "project" }), other);
  assert.deepEqual(await page.evaluate(() => Promise.all(["persist:other", "persist:review-browser", "", null].map((name) => window.reviewBrowser.clear(name)))), [false, false, false, false]);
  await inGuest("document.querySelector('#field').value = 'draft'; 1");
  await click("[data-browser-more]");
  await shot("more-wide");
  await click("[data-browser-clear]");
  await until(async () => (await inGuest("document.querySelector('#field').value")) === "", "the open tab to load again");
  await noticed(/^Cookies and site data cleared for this project\./, "the cleared notice");
  assert.deepEqual(await keeps(), ["", 0, 0, 0, 0]);
  assert.equal((await main(({ session }, other) => session.fromPartition(other).cookies.get({}).then((all) => all.length), other)), 1, "another project keeps its own");

  say("the comments page and back: a link is answered once");
  await openRoute("/inbox");
  await at(local("/inbox/all"));
  await enter(local("/settings?moved"));
  await at(local("/settings?moved"));
  const strip = async () => ({ tabs: await tabs(), front: await chosen(), url: await guestUrl() });
  const asLeft = await strip();
  const away = async () => { await page.getByRole("button", { name: /Messages/ }).first().click(); await until(async () => (await f("[data-browser-pane]").count()) === 0, "the pane to go"); };
  await away();
  await key("Alt+ArrowLeft");
  await pane.waitFor();
  await at(asLeft.url);
  await passed(300);
  assert.deepEqual(await strip(), asLeft, "the remembered tabs come back, and the old link's page does not");

  say("another project's pages are kept apart");
  await go("/store");
  assert.equal(await inGuest("window.stored"), "ready");
  const review = async (id) => {
    await page.getByRole("button", { name: "Home", exact: true }).first().click();
    await click('[data-review-card="' + id + '"] [data-card-open]');
    await f("[data-pane-toggle=browser]").waitFor();
  };
  const owner = () => f("[data-browser-guest][data-active] webview").getAttribute("partition");
  const keptHere = await keeps();
  assert.deepEqual(keptHere.slice(0, 2), ["kept=yes", 1]);
  await page.evaluate(() => { document.querySelector("[data-browser-pane]").dataset.mark = "first"; });
  await review(second);
  assert.equal(await f("[data-browser-pane][data-mark]").count(), 0, "the pane is a new one");
  await until(async () => (await guests()) === 0, "every page of the first project to go");
  await click("[data-pane-toggle=browser]");
  await pane.waitFor();
  await go("/login");
  assert.match(await owner(), /^persist:review-browser-p_[0-9a-f]{12}$/);
  assert.notEqual(await owner(), partition);
  assert.deepEqual(await keeps(), ["", 0, 0, 0, 0], "nothing the first project's page left is here");
  await inGuest("document.cookie = 'kept=second; path=/'; 1");
  await review(seed.review);
  await pane.waitFor();
  await at(local("/store"));
  assert.equal(await owner(), partition);
  assert.deepEqual((await keeps())[0], "kept=yes", "nor the other way round");

  say("the pane is remembered");
  while ((await tabs()) > 2) { const had = await tabs(); await f("[data-browser-tab]").last().click(); await key("Delete"); await until(async () => (await tabs()) !== had, "a tab to close"); }
  const kept = await until(guestUrl, "the page in front");
  // The last save goes out as the page is left.
  await page.reload();
  await f("[data-review-card], [data-review-panel-head]").first().waitFor();
  if (await f('[data-review-card="' + seed.review + '"] [data-card-open]').count()) await click('[data-review-card="' + seed.review + '"] [data-card-open]');
  await pane.waitFor();
  await at(kept, "the page it was left on");
  assert.equal(await tabs(), 2, "both tabs are remembered");
  await passed(300);
  assert.equal(await guests(), 1, "a remembered tab behind loads only when it is shown");
  assert.equal(await f("[data-pane-toggle=browser]").getAttribute("aria-pressed"), "true");
  await click("[data-browser-close]");
  await until(async () => (await pane.count()) === 0, "the pane to close");
  assert.equal(await f("[data-pane-toggle=browser]").getAttribute("aria-pressed"), "false");
  assert.equal(await guestUrl(), kept, "a closed pane keeps its page");
  await click("[data-pane-toggle=browser]");
  await pane.waitFor();

  assert.deepEqual(issues, []);
  assert.equal(await main(() => globalThis.opened.length), 5);
  console.log("VERIFIED");
} catch (error) {
  console.error("FAILED at: " + step);
  if (page && shots) await capturePrivate(page, { path: join(shots, "fail.png"), scale: "css" }).catch(() => {});
  throw error;
} finally {
  secure?.close();
  // The fixture the review started runs in the host, which outlives the window. Stopping the host ends it.
  await run.finish();
}
