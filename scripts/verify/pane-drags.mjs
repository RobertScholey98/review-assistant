// npm run verify:pane-drags — panes dragged from window to window, and off a window to make a new one, in the real Electron
// app on a temp home, with a real page in the Browser pane. Each drag is a press in one window's page and moves beyond it,
// sent as mouse events through that page's own DevTools session, which is how a captured mouse reaches a page. The windows
// are put in known places first, so every point is worked out from where they stand on the screen. It proves:
//   - each pane by its header, and Review by its grip, between every pair of windows, to the place the line showed
//   - a release outside every window, off a row, and where the pane may not leave; Escape; which of two windows that overlap
//   - the label that follows outside the windows: when it is there, where, what it looks like, and that it always goes
//   - drafts, files, scroll positions and the page's history, form and tabs through it all, and the windows still in step
//   - the same history and form after a Browser pane alone in its window is hidden and shown
//   - a history nobody may take: a wrong token, a used one, another project's, and addresses the pane refuses, listed or
//     inside a page's state; and how little is read of one that a page has filled
//   - every way a drag can end, with no mark, window or page left behind
// REVIEW_SHOTS=<folder> saves screenshots. REVIEW_PACKAGED=<path to the app's executable> runs the same steps against a
// packaged app. It prints VERIFIED, or exits non-zero with what failed.
import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleep } from "../lib/harness.mjs";
import {
  app, drawn, explain, finish, focusGuest, front, frameName, grip, guestUrl, guests, homeOf, inGuest, issues, main, menuOf, names, native, openFour, order, others, page, press, saved, say, seedReview, send,
  shot, shots, spreads, start, until, USUAL,
} from "../lib/paneApp.mjs";

try {
  const seed = seedReview();
  await start();
  const origin = await openFour(seed);
  const click = (selector) => page.locator(selector).first().click();

  // ---- where things are ----

  const bounds = (w) => native(w, (window) => window.getBounds());
  /** Puts a window somewhere, and waits for its page to know. */
  const put = async (w, at) => {
    await native(w, (window, at) => window.setBounds(at), at);
    const now = await bounds(w);
    await until(() => w.evaluate((b) => screenX === b.x && screenY === b.y && innerWidth === b.width && innerHeight === b.height, now), "a window to stand at " + JSON.stringify(now));
    await drawn();
    return now;
  };
  const box = (w, name) => w.evaluate((name) => { const r = document.getElementById("pane-" + name).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }, name);
  const onScreen = async (w, at) => { const b = await bounds(w); return { x: b.x + at.x, y: b.y + at.y }; };
  const over = async (name, part, down = 0.5) => { const w = await homeOf(name), r = await box(w, name); return onScreen(w, { x: r.x + r.width * part, y: r.y + r.height * down }); };
  /** A place in a pane's header, or on its grip, where a press takes hold of the pane. The window has to show it. */
  const hold = async (name, by = "header") => {
    const w = await homeOf(name);
    if (by === "grip" || name === "review") { const b = await w.locator(grip(name)).boundingBox(); return { w, x: b.x + b.width / 2, y: b.y + b.height / 2 }; }
    const at = await w.evaluate((name) => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      if (name === "diff") { const [a, b] = [r("#pane-diff [data-file-layouts]"), r("#pane-diff [data-file-tools]")]; return { x: (a.right + b.left) / 2, y: a.top + a.height / 2 }; }
      if (name === "chat") { const a = r("#pane-chat [data-pane-heading] > [data-slot=truncate]"); return { x: a.left + a.width / 2, y: a.top + a.height / 2 }; }
      // The Browser's header is nearly all controls, and a divider can lie over its edge. What is left is the header's own.
      const chrome = document.querySelector("[data-browser-chrome]"), a = chrome.getBoundingClientRect();
      for (let x = a.left + 1; x < a.right; x++) if (document.elementFromPoint(x, a.top + a.height / 2) === chrome) return { x, y: a.top + a.height / 2 };
      throw new Error("no room in the Browser's header to take hold of");
    }, name);
    return { w, ...at };
  };

  // ---- the mouse ----

  const sessions = new Map();
  const mouse = async (w, type, x, y, buttons) => {
    if (!sessions.has(w)) sessions.set(w, await app.context().newCDPSession(w));
    // A release can close the window it was sent to, and DevTools then never answers.
    const sent = sessions.get(w).send("Input.dispatchMouseEvent", { type, x, y, button: buttons || type === "mouseReleased" ? "left" : "none", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
    const answered = await Promise.race([sent.then(() => true, (e) => { if (!w.isClosed()) throw e; return true; }), sleep(type === "mouseReleased" ? 1500 : 5000).then(() => false)]);
    assert.ok(answered || type === "mouseReleased", "the window took the mouse's " + type);
  };
  let held = null;
  const lift = async ({ w, x, y }) => {
    const at = await bounds(w);
    held = { w, at, x: at.x + x, y: at.y + y };
    await mouse(w, "mouseMoved", x, y, 0);
    await mouse(w, "mousePressed", x, y, 1);
  };
  /** Moves the held mouse to a point of the screen, in steps. The events go to the window it was pressed in, wherever they are. */
  const carry = async (to, steps = 4) => {
    const { w, at, x, y } = held;
    for (let n = 1; n <= steps; n++) await mouse(w, "mouseMoved", x + (to.x - x) * n / steps - at.x, y + (to.y - y) * n / steps - at.y, 1);
    Object.assign(held, to);
    await drawn();
    return look();
  };
  const release = async () => { const { w, at, x, y } = held; held = null; await mouse(w, "mouseReleased", x - at.x, y - at.y, 0); };
  const escape = (w) => w.keyboard.press("Escape");

  // ---- what a drag draws ----

  /** The label outside the windows, as the main process has it. */
  const label = () => main(({ BrowserWindow, webContents }) => {
    const all = BrowserWindow.getAllWindows().filter((window) => window.webContents.getURL().startsWith("data:"));
    if (all.length > 1) return { many: all.length };
    const [window] = all;
    return window ? { bounds: window.getBounds(), visible: window.isVisible(), focusable: window.isFocusable(), focused: window.isFocused(), top: window.isAlwaysOnTop(),
      text: decodeURIComponent(window.webContents.getURL()).replace(/.*<\/style>/s, ""), prefs: (({ javascript, sandbox, contextIsolation, nodeIntegration, preload }) => ({ javascript, sandbox, contextIsolation, nodeIntegration, preload: preload ?? null }))(window.webContents.getLastWebPreferences()) } : null;
  });
  /**
   * Where the label itself is on the screen, from what its window has drawn. The window is only as large as the label when the
   * page inside can say how large that is, which Electron doesn't pass on to an app that Playwright has hold of.
   */
  const inked = () => main(async ({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("data:"));
    const at = window.getBounds(), pixels = (await window.webContents.capturePage()).toBitmap();
    const by = Math.sqrt(pixels.length / 4 / at.width / at.height), across = Math.round(at.width * by);
    let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i] > 250) { const n = (i - 3) / 4, x = n % across, y = Math.floor(n / across); left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = Math.max(bottom, y); }
    return right < 0 ? null : { x: at.x + left / by, y: at.y + top / by, width: (right - left + 1) / by, height: (bottom - top + 1) / by };
  });
  const look = async () => {
    const all = [page, ...others()];
    const seen = await Promise.all(all.map((w) => w.evaluate(() => {
      const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
      const [chip, line] = ["[data-pane-drag-chip]", "[data-pane-drop-line]"].map((s) => document.querySelector(s));
      return { on: document.documentElement.dataset.paneDragging ?? null, chip: chip && { ...rect(chip), text: chip.textContent, refused: chip.hasAttribute("data-refused"), icons: chip.querySelectorAll("svg").length },
        line: line && rect(line), moving: document.querySelectorAll("[data-pane-moving]").length, guests: [...document.querySelectorAll("[data-browser-guest]")].every((el) => getComputedStyle(el).pointerEvents === "none") };
    })));
    return all.map((w, i) => ({ w, ...seen[i] }));
  };
  /** A window by a number, for an assertion to print: a Playwright page is too much to. */
  const called = (w) => (w === page ? "main" : "window " + app.windows().indexOf(w));
  /** The one window that draws a thing, with what it draws. */
  const only = (seen, what) => { const all = seen.filter((s) => s[what]); assert.ok(all.length <= 1, what + " in one window at most: " + all.length); return all[0] ? { at: called(all[0].w), ...all[0][what] } : null; };
  const windows = () => main(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  /** Nothing of a drag is left anywhere, and no window or page but those that hold panes. */
  const clean = async (what, pages = 2) => {
    await drawn();
    for (const { on, chip, line, moving } of await look()) assert.deepEqual([on, chip, line, moving], [null, null, null, 0], what + " leaves no mark");
    await until(async () => (await label()) === null, what + " to take the label away");
    await until(async () => (await windows()) === 1 + others().length, what + " to leave no window over");
    await until(async () => (await guests()) === pages, what + " to leave " + pages + " pages, not " + (await guests()));
    assert.deepEqual([await main(() => globalThis.gone), issues], [[], []], what + ": nothing crashed");
  };
  const close = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, what + ": " + a + " is not " + b);

  /** Drops a pane beside another, in whichever window that is, checking on the way that the line is in the gap it will land in and in no other window. */
  const drop = async (name, beside, side, { by, picture } = {}) => {
    const [from, to] = [await homeOf(name), await homeOf(beside)];
    const before = await order(to);
    const target = await over(beside, side === "before" ? 0.25 : 0.75);
    await lift(await hold(name, by));
    const seen = await carry(target);
    const line = only(seen, "line"), chip = only(seen, "chip");
    assert.equal(line?.at, called(to), "the line is drawn where " + name + " would land: " + side + " " + beside);
    assert.equal(chip?.at, called(to), "and the chip in the window under the pointer");
    assert.deepEqual([chip.text, chip.refused, chip.icons], [names[name], false, 1]);
    const here = await onScreen(to, chip);
    close(here.x, target.x + 14, 1, "the chip stands beside the pointer");
    const row = await Promise.all(before.map((p) => box(to, p)));
    const at = before.indexOf(beside) + (side === "after" ? 1 : 0);
    const want = at === 0 ? row[0].x + 4 : at === row.length ? row.at(-1).x + row.at(-1).width - 4 : (row[at - 1].x + row[at - 1].width + row[at].x) / 2;
    close(line.x + line.width / 2, want, 1, "the line is in the gap " + name + " will land in");
    assert.ok(seen.every(({ on, guests }) => on === "" && guests), "the pages in every window leave the pointer alone");
    assert.equal(await label(), null, "nothing follows the pointer outside while it is over a window");
    if (picture) { await shot(to, picture); await shot(from, picture + "-from"); }
    await release();
    const rest = before.filter((p) => p !== name);
    rest.splice(rest.indexOf(beside) + (side === "after" ? 1 : 0), 0, name);
    await until(async () => JSON.stringify(await order(to)) === JSON.stringify(rest), name + " to land " + side + " " + beside + " in " + rest);
    return to;
  };
  /** Lets a pane go on the desktop, and answers the window that holds it then. */
  const tear = async (name, point, { by, picture } = {}) => {
    const from = await homeOf(name), [{ height }, pane] = [await bounds(from), await box(from, name)];
    const alone = from !== page && (await order(from)).length === 1;
    const [count, at] = [await windows(), await hold(name, by)];
    const grab = { x: at.x - pane.x, y: at.y - pane.y };
    await lift(at);
    const seen = await carry(point);
    assert.deepEqual([only(seen, "line"), only(seen, "chip")], [null, null], "no window draws anything while the pointer is outside them all");
    const follower = await until(async () => { const l = await label(); return l?.visible && l; }, "the label outside the windows");
    assert.deepEqual([follower.focusable, follower.focused, follower.top, / data-refused/.test(follower.text), follower.text.replace(/<.*?>/gs, "")], [false, false, true, false, names[name]], "it takes nothing and says what is dragged");
    assert.deepEqual(follower.prefs, { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false, preload: null });
    if (picture) await shotLabel(picture);
    await release();
    const w = await until(async () => { const w = await homeOf(name); return (alone ? w === from : w !== from) && w; }, name + " to be in a window of its own");
    await until(() => native(w, (window) => window.isVisible()), "its window to show");
    const size = { width: Math.max(380, Math.round(pane.width) + 16), height };
    const want = { x: Math.round(point.x - 8 - grab.x), y: Math.round(point.y - 32 - grab.y), ...size };
    await until(async () => { const b = await bounds(w); return ["x", "y", "width", "height"].every((k) => Math.abs(b[k] - want[k]) <= 1) && b; }, name + "'s window to stand at " + JSON.stringify(want) + ", not " + JSON.stringify(await bounds(w)));
    assert.equal(await w.evaluate(() => document.activeElement?.hasAttribute("data-pane-grip") || !!document.querySelector("[data-slot=tooltip-content]")), false, "no ring or hint on the grip that was just used");
    const under = await hold(name, by);
    if (size.width - 16 >= pane.width) { const s = await onScreen(w, await box(w, name)); close(s.x + grab.x, point.x, 1.5, "what was held is under the pointer"); close(s.y + grab.y, point.y, 1.5, "and level with it"); }
    assert.ok(under, "its header can be taken hold of again");
    await until(async () => (await windows()) === count + (alone ? 0 : 1), alone ? "no window to be made" : "one window to be made");
    return w;
  };
  const shotLabel = async (name) => {
    if (!shots) return;
    for (const theme of ["light", "dark"]) {
      await main(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await sleep(250);
      const png = await main(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("data:")).webContents.capturePage()).toPNG().toString("base64"));
      writeFileSync(join(shots, name + (theme === "dark" ? "-dark" : "") + ".png"), Buffer.from(png, "base64"));
    }
    await main(({ nativeTheme }) => { nativeTheme.themeSource = "light"; });
  };

  // ---- what the panes hold ----

  const scrollers = { review: "[data-page-scroll]", diff: "[data-viewer-body]" };
  const scrollTo = async (name, top) => { const w = await homeOf(name); await w.evaluate(([s, top]) => { document.querySelector(s).scrollTop = top; }, [scrollers[name], top]); await drawn(); };
  const scrolled = async (name) => (await homeOf(name)).evaluate((s) => document.querySelector(s).scrollTop, scrollers[name]);
  const kept = async (what) => {
    for (const name of USUAL) assert.equal(await (await homeOf(name)).evaluate((name) => document.getElementById("pane-" + name).dataset.mark, name), "same", what + ": " + name + " is the element it was");
    assert.equal((await (await homeOf("chat")).locator("[data-chat-editor]").innerText()).trim(), "Half a question", what);
    assert.equal(await (await homeOf("review")).locator("#pane-review [data-comments-new] textarea").inputValue(), "Half a comment", what);
    assert.equal(await (await homeOf("diff")).locator("[data-viewer-tab]").count(), 2, what);
    for (const name of ["review", "diff"]) assert.ok((await scrolled(name)) > 10, what + ": " + name + " is not thrown to the top");
  };
  /** A pane that only looks right ignores what is pressed in it. */
  const works = async (name) => {
    const w = await homeOf(name);
    const toggles = async (selector, attribute) => {
      for (const _ of [1, 2]) { const was = await w.locator(selector).first().getAttribute(attribute); await press(w, selector); await until(async () => (await w.locator(selector).first().getAttribute(attribute)) !== was, selector + " to answer a press"); }
    };
    if (name === "review") await toggles("#pane-review [data-file-toggle]", "aria-expanded");
    else if (name === "diff") await toggles("[data-viewer-wrap]", "aria-pressed");
    else if (name === "browser") await toggles("[data-browser-more]", "aria-expanded");
    else {
      await press(w, "[data-chat-editor]");
      await w.keyboard.press("ControlOrMeta+ArrowDown");
      await w.keyboard.type("?");
      await until(async () => /Half a question\?/.test(await w.locator("[data-chat-editor]").innerText()), "the draft to take a key");
      await w.keyboard.press("Backspace");
    }
  };

  // ---- the page ----

  const page2 = origin + "/reports";
  const type = async (text) => { const w = await homeOf("browser"), address = w.locator("[data-browser-address]"); await address.click(); await sleep(80); await address.fill(text); await address.press("Enter"); };
  const loaded = (url) => until(async () => (await guestUrl()) === url && (await inGuest("document.readyState === 'complete' && !!document.querySelector('#field')")), url + " to load");
  const history = async () => main(({ webContents }, id) => { const h = webContents.fromId(id).navigationHistory; return { urls: h.getAllEntries().map((e) => e.url), at: h.getActiveIndex() }; }, await front());
  const field = () => inGuest("document.querySelector('#field').value");
  let stamp = 0;
  /** Marks the page, so it can be told from one made again. */
  const mark = () => inGuest(`window.stamp = ${++stamp}`);
  const sameHistory = async (want, what) => {
    await until(async () => JSON.stringify(await history()) === JSON.stringify(want), what + " to bring back " + JSON.stringify(want) + ", not " + JSON.stringify(await history()));
  };

  say("windows in known places, and a page with a history, a form and a second tab");
  // Most of the main window is past the screen's left side, so there is desktop beside it on a laptop's screen. Where things are is worked out, not seen.
  const { workArea, bounds: whole } = await main(({ screen }) => { const { workArea, bounds } = screen.getPrimaryDisplay(); return { workArea, bounds }; });
  const edge = workArea.x + workArea.width - 640;
  const home = await put(page, { x: edge - 1800, y: workArea.y + 10, width: 1800, height: 720 });
  const desktop = (x, y) => ({ x: edge + x, y: workArea.y + y });
  for (const name of USUAL) await page.evaluate((name) => { document.getElementById("pane-" + name).dataset.mark = "same"; }, name);
  await scrollTo("review", 160);
  await scrollTo("diff", 40);
  await type(origin + "/settings");
  await loaded(origin + "/settings");
  await type(origin + "/form");
  await loaded(origin + "/form");
  await inGuest("document.querySelector('#send').click()");
  await loaded(origin + "/form/sent");
  assert.equal(await inGuest("document.querySelector('#method').textContent"), "POST");
  await type(page2);
  await loaded(page2);
  await press(page, "[data-browser-back]");
  await loaded(origin + "/form/sent");
  await inGuest("document.querySelector('#field').value = 'typed by the reviewer'; document.body.style.height = '3000px'; 1");
  const first = { urls: ["/settings/alerts", "/settings", "/form", "/form/sent", "/reports"].map((p) => origin + p), at: 3 };
  assert.deepEqual(await history(), first);
  await click("[data-browser-new-tab]");
  await type(origin + "/settings");
  await loaded(origin + "/settings");
  await type(origin + "/inbox/all");
  await until(async () => (await guestUrl()) === origin + "/inbox/all", "the second tab's page");
  await type(page2);
  await loaded(page2);
  await inGuest("document.querySelector('#field').value = 'in the second tab'; 1");
  const second = { urls: ["/settings", "/inbox/all", "/reports"].map((p) => origin + p), at: 2 };
  await until(async () => JSON.stringify(await history()) === JSON.stringify(second), "the second tab's history");
  // Chromium tells the main process what is in a page's form about a second after it changes.
  await sleep(1700);

  say("a release on the desktop makes a window there");
  const chats = await tear("chat", desktop(150, 120), { picture: "label" });
  await shot(chats, "torn-off");
  await spreads([["review", "diff", "browser"], ["chat"]], "Chat torn off");
  await works("chat");
  await kept("Chat torn off");
  await clean("a tear-off");

  say("over a row in another window, and to the place the line showed");
  await put(chats, { ...desktop(20, 30), width: 600, height: 480 });
  await drop("diff", "chat", "after", { picture: "dragging" });
  await spreads([["review", "browser"], ["chat", "diff"]], "the Diff dropped after Chat");
  await works("diff");
  await kept("main window to pane window");
  await clean("a drop in another window");
  await put(chats, { ...desktop(20, 30), width: 800, height: 480 });
  await drop("chat", "browser", "before", { by: "grip" });
  await spreads([["review", "chat", "browser"], ["diff"]], "Chat dropped before the Browser");
  await works("chat");
  await kept("pane window to main window");
  await clean("a drop in the main window");

  say("the page goes along, and comes back with its history and its form");
  const diffs = await homeOf("diff");
  assert.ok(diffs === chats, "the window it was in stays, with the pane that is left");
  await mark();
  await focusGuest(page);
  await drop("browser", "diff", "before");
  await spreads([["review", "chat"], ["browser", "diff"]], "the Browser dropped before the Diff");
  await loaded(page2);
  await sameHistory(second, "the front tab");
  assert.deepEqual([await field(), await inGuest("window.stamp ?? null")], ["in the second tab", null], "the page is another, with the words typed in the last");
  // The address it was made with held a token. That address is the app's business, and the page has no trace of it.
  assert.doesNotMatch(JSON.stringify(await inGuest(`[document.URL, document.referrer, document.baseURI, window.name, history.state, [...location.ancestorOrigins], navigation.entries().map((e) => e.url), navigation.activation?.from?.url,
    performance.getEntries().map((e) => e.name)]`)), /returning|about:/, "the page can't see the token it was brought back with");
  assert.deepEqual(await inGuest("[opener, parent === window]"), [null, true]);
  await until(async () => (await diffs.locator("[data-browser-back]").getAttribute("aria-disabled")) !== "true", "Back to be offered");
  await press(diffs, "[data-browser-back]");
  await until(async () => (await guestUrl()) === origin + "/inbox/all", "Back through the history it came with");
  await press(diffs, "[data-browser-forward]");
  await loaded(page2);
  await diffs.locator("[data-browser-tab]").first().click();
  await loaded(origin + "/form/sent");
  await sameHistory(first, "the other tab");
  assert.equal(await field(), "typed by the reviewer");
  assert.equal(await inGuest("document.querySelector('#method').textContent"), "GET", "a page that came from a form is fetched, and the form not sent again");
  await works("browser");
  await clean("the Browser going to another window");
  // Home and back again before Chromium has noted what stands in the page's form.
  await sleep(1200);
  for (const to of ["main", "Move to the window with Diff"]) {
    await send("browser", to);
    await loaded(origin + "/form/sent");
    assert.equal(await field(), "typed by the reviewer", "the form is kept through moves in quick succession");
  }
  await sameHistory(first, "moves in quick succession");
  // Its lines wrap again at each width, which shifts it by a few pixels. The moves below start from where they always did.
  await diffs.evaluate((s) => { document.querySelector(s).scrollTop = 40; }, scrollers.diff);
  await focusGuest(diffs);
  await sleep(1200);
  await drop("browser", "review", "after", { by: "grip" });
  await spreads([["review", "browser", "chat"], ["diff"]], "the Browser dropped home");
  await loaded(origin + "/form/sent");
  await sameHistory(first, "coming home");
  assert.equal(await field(), "typed by the reviewer");
  await focusGuest(page);
  await sleep(400);
  await kept("the Browser out and home");
  await clean("the Browser coming home");

  say("a Browser pane alone in its window, hidden and shown again");
  let alone = await tear("browser", desktop(330, 560), { by: "grip" });
  await loaded(origin + "/form/sent");
  // A history on its way to a window is held for ten seconds. Here that passes at once, and a hidden pane's has to outlast it.
  await main(() => { const real = globalThis.setTimeout; globalThis.realTimeout = real; globalThis.setTimeout = (then, ms, ...rest) => real(then, ms === 10_000 ? 100 : ms, ...rest); });
  for (const [what, hide] of [["the toggle", () => click("[data-pane-toggle=browser]")], ["its own close button", () => press(alone, "[data-browser-close]")]]) {
    await sleep(1200);
    await mark();
    await hide();
    await until(() => alone.isClosed(), what + " to close the window with its only pane");
    await until(async () => (await guests()) === 0, "its pages to go with it");
    await sleep(400);
    await click("[data-pane-toggle=browser]");
    alone = await until(async () => { const w = await homeOf("browser"); return w !== page && w; }, "the pane to show in a window again");
    await loaded(origin + "/form/sent");
    await sameHistory(first, "the pane hidden by " + what);
    assert.deepEqual([await field(), await inGuest("window.stamp ?? null")], ["typed by the reviewer", null], "with the words typed in the page, after " + what);
    await alone.locator("[data-browser-tab]").nth(1).click();
    await loaded(page2);
    await sameHistory(second, "the tab behind it");
    assert.equal(await field(), "in the second tab");
    await alone.locator("[data-browser-tab]").first().click();
    await loaded(origin + "/form/sent");
    await works("browser");
    await clean("the pane hidden and shown by " + what);
  }
  await main(() => { globalThis.setTimeout = globalThis.realTimeout; });
  await drop("browser", "review", "after", { by: "grip" });
  await loaded(origin + "/form/sent");
  await spreads([["review", "browser", "chat"], ["diff"]], "the Browser dropped home again");
  await kept("the Browser hidden and shown");

  say("from one pane window to another, and Review by its grip");
  await put(diffs, { ...desktop(10, 10), width: 620, height: 400 });
  let pair = await tear("chat", desktop(330, 460));
  await put(pair, { ...desktop(10, 440), width: 620, height: 400 });
  const gone = diffs;
  await drop("diff", "chat", "before");
  await until(() => gone.isClosed(), "the window left empty to close");
  await spreads([["review", "browser"], ["diff", "chat"]], "the Diff from one pane window to another");
  await works("diff");
  await clean("a drop from pane window to pane window");
  // The main window goes further out, for a window wide enough to show three panes at once.
  const far = workArea.x + 340;
  await put(page, { ...home, x: far - 1800 });
  await put(pair, { x: far + 20, y: workArea.y + 10, width: 1130, height: 420 });
  await drop("review", "chat", "after", { by: "grip" });
  await spreads([["browser"], ["diff", "chat", "review"]], "Review dropped by its grip");
  await works("review");
  await kept("Review by its grip");
  await clean("Review in another window");

  say("the main window's last pane stays, and the drag says so");
  const still = async (what, act) => {
    const read = async () => JSON.stringify([await Promise.all([page, ...others()].map(async (w) => [called(w), await order(w), await bounds(w)])), await history(), await inGuest("window.stamp ?? null")]);
    const before = await read();
    await act();
    await drawn();
    await sleep(150);
    assert.equal(await read(), before, what + " changes nothing");
    await clean(what);
  };
  await mark();
  await still("the last pane let go over another window", async () => {
    await lift(await hold("browser"));
    const seen = await carry(await over("chat", 0.25)), chip = only(seen, "chip");
    assert.deepEqual([chip?.at, chip?.text, chip?.refused, chip?.icons, only(seen, "line")], [called(pair), "Browser", true, 2, null], "the chip says it may not, and no line is drawn");
    assert.ok(seen.every(({ on }) => on === "refused"));
    await shot(pair, "refused");
    await release();
  });
  await still("the last pane let go on the desktop", async () => {
    await lift(await hold("browser"));
    const seen = await carry({ x: far + 400, y: workArea.y + 600 });
    assert.ok(seen.every(({ on }) => on === "refused"));
    const follower = await until(async () => { const l = await label(); return l?.visible && l; }, "the label");
    assert.match(follower.text, /^<div data-refused>/, "the label says so too");
    await shotLabel("label-refused");
    await release();
  });

  say("where a release does nothing");
  await drop("chat", "browser", "before");
  await spreads([["chat", "browser"], ["diff", "review"]], "Chat dropped home");
  for (const [what, to] of [["a window's strip", async () => onScreen(pair, { x: 500, y: 12 })], ["the bar above the panes", async () => onScreen(page, { x: 1500, y: 14 })]]) {
    await still("a release over " + what, async () => {
      await lift(await hold("chat"));
      const seen = await carry(await to());
      assert.equal(only(seen, "line"), null, "there is no line off the row");
      assert.ok(only(seen, "chip"), "and the chip still follows");
      await release();
    });
  }
  await still("a pane let go where it was", async () => { await lift(await hold("chat")); await carry({ x: far + 400, y: workArea.y + 600 }); await carry(await over("chat", 0.3)); await release(); });
  for (const w of [page, pair]) {
    await still("Escape pressed in " + called(w) + " with the pointer outside", async () => {
      await lift(await hold("chat"));
      await carry({ x: far + 400, y: workArea.y + 600 });
      await until(async () => (await label())?.visible, "the label");
      await escape(w);
      await until(async () => (await label()) === null, "Escape to take the label away at once");
      await carry({ x: far + 420, y: workArea.y + 610 });
      assert.equal(await label(), null, "and it stays away while the button is still down");
      await release();
    });
  }

  say("the label goes where the pointer goes");
  await lift(await hold("chat"));
  assert.equal(await label(), null, "a press alone makes no label");
  await carry({ x: far + 400, y: workArea.y + 600 });
  for (const to of [{ x: far + 300, y: workArea.y + 560 }, { x: whole.x + whole.width - 3, y: whole.y + whole.height - 3 }]) {
    await carry(to);
    // Its window has 32 points of room for a shadow on each side, and it keeps 8 from the screen's edge.
    let seen;
    await until(async () => {
      const l = seen = await label(), b = l?.bounds;
      return l?.visible && Math.abs(b.x - Math.min(to.x + 14, whole.x + whole.width - 8 - (b.width - 64)) + 32) <= 1 && Math.abs(b.y - Math.min(to.y + 14, whole.y + whole.height - 8 - (b.height - 64)) + 32) <= 1;
    }, "the label beside " + JSON.stringify(to)).catch((e) => { throw new Error(e.message + " at " + JSON.stringify(seen)); });
  }
  const drawnAt = await inked();
  const at = { x: whole.x + whole.width - 3, y: whole.y + whole.height - 3 };
  assert.ok(drawnAt.x + drawnAt.width <= at.x + 3 - 7 && drawnAt.y + drawnAt.height <= at.y + 3 - 7, "in the corner of the screen it is all on the screen: " + JSON.stringify(drawnAt));
  await carry({ x: far + 400, y: workArea.y + 600 });
  const outside = await until(async () => { const i = await inked(); return i && Math.abs(i.x - far - 414) <= 1 && Math.abs(i.y - workArea.y - 614) <= 1 && i; }, "the label to be drawn 14 points from the pointer");
  const inside = only(await carry(await over("diff", 0.3)), "chip");
  close(outside.width, inside.width, 1, "the label is as wide as the chip");
  close(outside.height, inside.height, 1, "and as tall");
  await until(async () => (await label())?.visible !== true, "the label to go as the pointer comes over a window");
  await escape(page);
  await release();
  await clean("the label's drag");

  say("two windows that overlap under the pointer");
  const single = await tear("review", { x: far + 500, y: workArea.y + 480 });
  await spreads([["chat", "browser"], ["diff"], ["review"]], "Review torn off");
  const bothAt = { x: far + 20, y: workArea.y + 20, width: 640, height: 500 };
  await put(pair, bothAt);
  await put(single, { ...bothAt, x: bothAt.x + 60, y: bothAt.y + 40 });
  for (const [last, then] of [[pair, single], [single, pair]]) {
    await last.mouse.click(200, 12);
    await still("two windows under the pointer", async () => {
      await lift(await hold("chat"));
      const seen = await carry({ x: bothAt.x + 320, y: bothAt.y + 250 });
      assert.equal(only(seen, "line")?.at, called(last), "the one worked in last receives the pane, not " + called(then));
      await escape(page);
      await release();
    });
  }
  // The window the drag began in comes before them all, worked in last or not.
  await put(page, { ...home, x: far - 1800 + 400 });
  await single.mouse.click(200, 12);
  await still("a window over the one the drag began in", async () => {
    await lift(await hold("chat"));
    assert.equal(only(await carry({ x: bothAt.x + 250, y: bothAt.y + 250 }), "chip")?.at, "main");
    await escape(page);
    await release();
  });
  await put(page, { ...home, x: far - 1800 });

  say("a window with one pane goes where its pane is let go");
  assert.ok((await tear("review", { x: far + 800, y: workArea.y + 300 })) === single, "it is the window it was");
  await clean("a window moved by its pane");
  await works("review");

  say("a window that shows one pane at a time turns under the pointer");
  await put(pair, { x: far + 20, y: workArea.y + 20, width: 560, height: 420 });
  await put(single, { x: far + 600, y: workArea.y + 20, width: 560, height: 420 });
  await drop("review", "diff", "after");
  const row = () => pair.evaluate(() => { const el = document.querySelector("[data-chat-wrap]"); return el && { left: el.scrollLeft, width: el.clientWidth }; });
  await pair.evaluate(() => { document.querySelector("[data-chat-wrap]").scrollLeft = 0; });
  await until(async () => (await row()).left === 0, "the Diff to show");
  await lift(await hold("chat"));
  const { x: rowX } = await box(pair, "diff"), b = await bounds(pair);
  await carry({ x: b.x + rowX + (await row()).width - 20, y: b.y + 250 });
  await until(async () => { const r = await row(); return Math.abs(r.left - r.width) < 12; }, "the row to turn to Review");
  await until(async () => only(await look(), "line")?.at === called(pair), "the line to be drawn by Review");
  await release();
  await until(async () => JSON.stringify(await order(pair)) === '["diff","review","chat"]', "Chat to land after the pane it turned to");
  await kept("a turned row");
  await clean("a drop on a turned row");

  say("the windows still follow one another");
  // Review's window shows the item, the main window's list turns it, and the Diff and Chat come along from where they are.
  const item = async (id) => {
    for (const label of await page.locator("[data-chapter-label]").all()) {
      if (await page.locator('[data-item-row="' + id + '"]').count()) break;
      if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
    }
    await click('[data-item-row="' + id + '"]');
  };
  const chatTitle = () => pair.locator("#pane-chat [data-pane-heading] > [data-slot=truncate]").innerText();
  const draft = async () => (await (await homeOf("chat")).locator("[data-chat-editor]").innerText()).trim();
  const title = await chatTitle();
  await item("cooldown");
  await until(async () => (await chatTitle()) !== title && (await draft()) === "", "Chat to turn to the item, with a draft of its own");
  await until(async () => /rules\.js/.test(await pair.locator("[data-viewer-tab]").first().innerText()), "and the Diff");
  await item("zero-threshold");
  await until(async () => (await chatTitle()) === title && (await draft()) === "Half a question", "both to turn back");

  say("a note half written over words whose window closes");
  await put(pair, { x: far + 20, y: workArea.y + 20, width: 1130, height: 420 });
  const notes = await tear("review", { x: far + 700, y: workArea.y + 460 }, { by: "grip" });
  await scrollTo("review", 0);
  const p = await notes.locator("#pane-review [data-page-scroll] p").first().boundingBox();
  await notes.mouse.dblclick(p.x + 40, p.y + 10);
  await press(notes, "[data-pill-cite]");
  await notes.locator("[data-chat-citation] textarea").waitFor();
  await notes.keyboard.type("Why is this");
  await native(notes, (window) => window.close());
  await until(async () => (await homeOf("review")) === page, "Review to come home");
  await until(async () => /Half a question\s+Imagine\s*Why is this/.test(await draft()), "the note to join the draft in Chat");
  assert.equal(await page.locator("[data-chat-citation]").count(), 0);
  await clean("a window closed over a note");

  say("every way a drag can end");
  const ends = async (name, what, act, by) => {
    await lift(await hold(name, by));
    await carry({ x: far + 900, y: workArea.y + 700 });
    await until(async () => (await label())?.visible, "the label");
    await act(held.w);
    await until(async () => (await label()) === null, what + " to take the label away");
    if (!held.w.isClosed()) await release(); else held = null;
    await clean(what);
  };
  await put(pair, { x: far + 20, y: workArea.y + 20, width: 560, height: 420 });
  await spreads([["browser", "review"], ["diff", "chat"]], "before the ends");
  // The press that starts a drag doesn't close the grip's own menu, which would go along with the pane.
  await press(pair, grip("diff"));
  await pair.locator("[data-pane-menu=diff]").waitFor();
  await ends("diff", "Escape with the grip's menu open", async (w) => {
    await until(async () => (await pair.locator("[data-pane-menu]").count()) + (await page.locator("[data-pane-menu]").count()) === 0, "the menu to close as the drag starts");
    await escape(w);
  }, "grip");
  // The browser says a capture has gone with the mouse's next event.
  await ends("review", "a capture taken away", async (w) => {
    await w.evaluate(() => { [...document.querySelectorAll("*")].find((el) => el.hasPointerCapture(1)).releasePointerCapture(1); });
    await mouse(w, "mouseMoved", 1500, 600, 1);
  });
  await ends("review", "a move with no button held", (w) => mouse(w, "mouseMoved", 300, 300, 0));
  await spreads([["browser", "review"], ["diff", "chat"]], "drags that came to nothing");
  await ends("review", "another window closing in the middle", () => native(pair, (window) => window.close()));
  await spreads([["browser", "review", "diff", "chat"]], "its panes coming home");
  // The page that would take the label away may not be answering, or may be out of sight with its drag.
  for (const [what, act, undo] of [["the main window ceasing to answer", (window) => window.emit("unresponsive"), () => {}], ["the main window going to the Dock", (window) => window.minimize(), (window) => window.restore()]]) {
    await lift(await hold("review"));
    await carry({ x: far + 900, y: workArea.y + 700 });
    await until(async () => (await label())?.visible, "the label");
    await native(page, act);
    await until(async () => (await label()) === null, what + " to take the label away");
    await native(page, undo);
    await until(() => page.evaluate(() => document.visibilityState === "visible"), "the main window to be back");
    // Minimizing can already have released pointer capture. A second Escape would close Diff.
    if (await page.locator("[data-pane-moving]").count()) await escape(page);
    await release();
    await clean(what);
    await spreads([["browser", "review", "diff", "chat"]], what + " keeps all four panes");
  }
  let lone = await tear("chat", { x: far + 300, y: workArea.y + 200 });
  await ends("chat", "its own window closing in the middle", () => native(lone, (window) => window.close()));
  await spreads([["browser", "review", "diff", "chat"]], "Chat coming home");
  await works("review");

  say("a history nobody may take");
  const partition = await page.evaluate(() => document.querySelector("[data-browser-guest][data-active] webview").getAttribute("partition"));
  const was = await front();
  /** Asks the main process for a page with a token, as the app's page would, and tells what came of it. */
  const ask = (token, partition) => page.evaluate(async ([token, partition]) => {
    const told = [], stop = window.reviewBrowser.onReturned((asked, good) => told.push([asked === token, good]));
    const el = document.createElement("webview");
    el.setAttribute("partition", partition);
    el.setAttribute("src", "about:blank#returning-" + token);
    el.style.cssText = "position: fixed; width: 200px; height: 200px";
    const attached = new Promise((done) => el.addEventListener("did-attach", () => done(true)));
    document.body.append(el);
    const made = await Promise.race([attached, new Promise((done) => setTimeout(() => done(false), 700))]);
    let id = null;
    try { id = el.getWebContentsId(); } catch { /* It has no page. */ }
    stop();
    window.stray = el;
    return { told, made, id };
  }, [token, partition]);
  const putAway = async () => { await page.evaluate(() => window.stray.remove()); await until(async () => (await guests()) === 2, "the stray to go"); };
  const keep = (id) => page.evaluate((id) => window.reviewBrowser.keep([id], false)[0] ?? null, id);
  const refused = { told: [[true, false]], made: false, id: null };
  assert.deepEqual(await ask(crypto.randomUUID(), partition), refused, "a token nobody gave out");
  assert.equal(await guests(), 2, "brings no page");
  await putAway();
  const token = await keep(was);
  assert.match(token, /^[0-9a-f-]{36}$/);
  const good = await ask(token, partition);
  assert.deepEqual([good.told, good.made], [[[true, true]], true], "the token brings a page once");
  await until(async () => (await main(({ webContents }, id) => webContents.fromId(id).getURL(), good.id)) === (await guestUrl()), "with its address");
  await putAway();
  assert.deepEqual(await ask(token, partition), refused, "and not twice");
  await putAway();
  const foreign = await keep(was);
  assert.deepEqual(await ask(foreign, partition.replace(/[0-9a-f](?=[^0-9a-f]*$)/, (c) => (c === "0" ? "1" : "0"))), refused, "nor for another project");
  await putAway();
  assert.deepEqual(await ask(foreign, partition), refused, "and a wrong try spends it");
  await putAway();
  for (const id of [-1, 1e9, "1", null, await main(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /^http/.test(w.webContents.getURL()) && !w.webContents.getURL().endsWith("/pane")).webContents.id)]) assert.equal(await keep(id), null, "there is nothing to keep of " + id);
  assert.deepEqual(await page.evaluate(() => [window.reviewBrowser.keep("all"), window.reviewBrowser.keep({}), window.reviewBrowser.keep([])]), [[], [], []], "nor of anything that is no list of pages");
  // Addresses the pane doesn't load, as a history that came from somewhere else might have them.
  const appOrigin = new URL(page.url()).origin;
  const planted = (entries, index) => main(({ webContents }, [id, entries, index]) => {
    const h = webContents.fromId(id).navigationHistory;
    globalThis.own ??= { getEntryAtIndex: h.getEntryAtIndex, length: h.length, getActiveIndex: h.getActiveIndex };
    Object.assign(h, { getEntryAtIndex: (n) => entries[n], length: () => entries.length, getActiveIndex: () => index });
    if (webContents.fromId(id).navigationHistory.getActiveIndex() !== index) throw new Error("the history was not planted");
  }, [was, entries.map((entry) => ({ title: "", ...(typeof entry === "string" ? { url: entry } : entry) })), index]);
  const real = origin + "/settings";
  await planted([appOrigin + "/", "file:///etc/hosts", "javascript:alert(1)", real, "data:text/html,x", "about:blank"], 3);
  const cleaned = await ask(await keep(was), partition);
  assert.equal(cleaned.made, true);
  await until(async () => JSON.stringify(await main(({ webContents }, id) => { const h = webContents.fromId(id).navigationHistory; return [h.getAllEntries().map((e) => e.url), h.getActiveIndex()]; }, cleaned.id)) === JSON.stringify([[real], 0]), "only the address the pane loads to come back");
  await putAway();
  for (const bad of [appOrigin + "/", "file:///etc/hosts"]) { await planted([real, bad], 1); assert.equal(await keep(was), null, "a page on " + bad + " is not kept at all"); }
  // Chromium goes to the address inside an entry's state, whatever address the entry is listed under. So each of these is listed
  // as a page the pane loads, with the state of one it doesn't.
  const states = await main(async ({ BrowserWindow }, urls) => {
    const all = [];
    for (const url of urls) {
      const w = new BrowserWindow({ show: false });
      await w.loadURL(url).catch(() => {});
      for (let i = 0; i < 40 && !all.at(-1)?.[url]; i++) {
        await new Promise((done) => setTimeout(done, 50));
        const { pageState } = w.webContents.navigationHistory.getEntryAtIndex(0);
        if (pageState) all.push({ [url]: pageState });
      }
      w.destroy();
    }
    return Object.assign({}, ...all);
  }, [appOrigin + "/pane?planted", "file:///etc/hosts", "chrome://version/", origin + "/reports?planted"]);
  assert.deepEqual(Object.values(states).map((state) => state.length > 100), [true, true, true, true], "each has a state to plant");
  await main(({ app, webContents }, [id, port]) => {
    const seen = globalThis.planted = { requests: [], sent: [], served: false, moves: [] };
    // A server in the app's host is in a process nothing here can listen in, so what the pane's session sends is seen as it leaves.
    webContents.fromId(id).session.webRequest.onSendHeaders(({ url }) => { seen.sent.push(url); });
    const server = process._getActiveHandles().find((handle) => { try { return String(handle.address?.()?.port) === port && handle.listenerCount("request") > 0; } catch { return false; } });
    // A server in this process is asked what arrived as well.
    if (server) { seen.served = true; server.prependListener("request", (req) => seen.requests.push(req.url)); }
    app.on("web-contents-created", (_event, contents) => {
      if (contents.getType() !== "webview") return;
      contents.on("did-start-navigation", (event) => seen.moves.push(["start", event.url]));
      contents.on("did-navigate", (_event, url) => seen.moves.push(["commit", url]));
      const { navigationHistory } = contents, restore = navigationHistory.restore.bind(navigationHistory);
      navigationHistory.restore = (history) => restore(globalThis.smuggled ?? history);
    });
  }, [was, new URL(appOrigin).port]);
  await page.evaluate(() => fetch("/pane?seen").then(() => 1));
  const seen = () => main(() => globalThis.planted);
  const { served } = await seen();
  if (served) assert.deepEqual((await seen()).requests.filter((url) => /seen|planted/.test(url)), ["/pane?seen"], "a request that arrives is seen to");
  await inGuest('fetch("/settings?seen").then(() => 1)');
  assert.ok((await seen()).sent.includes(origin + "/settings?seen"), "a request the pane sends is seen to");
  for (const [inside, pageState] of Object.entries(states)) {
    await main(() => { globalThis.planted.moves.length = 0; });
    await planted([{ url: real, pageState }], 0);
    const { id } = await ask(await keep(was), partition);
    await until(() => main(({ webContents }, id) => !webContents.fromId(id).isLoading(), id), "the stray page to load");
    const { moves } = await seen();
    assert.deepEqual([...new Set(moves.map(([, url]) => url))], [real], "the pane goes to the address listed, and never to " + inside);
    await putAway();
  }
  // Were one to come through after all, it is stopped as it starts.
  for (const inside of Object.keys(states).filter((url) => !url.startsWith(origin))) {
    await main((_, [url, pageState]) => { globalThis.planted.moves.length = 0; globalThis.smuggled = { entries: [{ url, title: "", pageState }], index: 0 }; }, [real, states[inside]]);
    await planted([real], 0);
    const { id } = await ask(await keep(was), partition);
    await until(async () => (await seen()).moves.length > 0 && main(({ webContents }, id) => !webContents.fromId(id).isLoading(), id), inside + " to be gone to");
    await sleep(300);
    assert.deepEqual((await seen()).moves.map(([what, url]) => [what, url.slice(0, inside.length)]), [["start", inside]], "nothing comes of " + inside);
    await putAway();
  }
  await main(() => { globalThis.smuggled = null; });
  if (served) assert.deepEqual((await seen()).requests.filter((url) => /planted/.test(url)), [], "and the app's server is asked for nothing");
  assert.deepEqual((await seen()).sent.filter((url) => url.startsWith(appOrigin)), [], "nor does the pane send it anything");
  await page.locator("[data-browser-notice] button").first().click();
  // A page can put a megabyte in every entry it makes. Each is copied while the app waits, so no more than a few are.
  await main(({ webContents }, id) => { Object.assign(webContents.fromId(id).navigationHistory, globalThis.own); }, was);
  await inGuest("(() => { const s = 'x'.repeat(1048576); for (let i = 0; i < 30; i++) history.pushState(s + i, ''); return 1; })()");
  await main(({ webContents }, id) => {
    const h = webContents.fromId(id).navigationHistory, read = h.getEntryAtIndex.bind(h);
    globalThis.read = [];
    h.getEntryAtIndex = (n) => { const entry = read(n); globalThis.read.push(entry.pageState?.length ?? 0); return entry; };
  }, was);
  await until(async () => (await history()).urls.length > 30, "the page to fill its history");
  const full = await ask(await keep(was), partition);
  const read = await main(() => globalThis.read), total = read.reduce((a, b) => a + b, 0);
  assert.ok(read.length > 2 && total - read.at(-1) < 8 * 1048576 && total < 12 * 1048576, "no more than eight megabytes are read, and the entry that goes over: " + JSON.stringify(read));
  await until(async () => (await main(({ webContents }, id) => webContents.fromId(id).getURL(), full.id)) === (await guestUrl()), "the page to come back at its address all the same");
  assert.equal(await main(({ webContents }, id) => webContents.fromId(id).navigationHistory.length(), full.id), read.length, "with as much of its history as was read");
  await putAway();
  await main(({ webContents }, id) => { Object.assign(webContents.fromId(id).navigationHistory, globalThis.own); }, was);
  // A tab whose token turns out to be no good loads its page as it would have without one.
  const address = await guestUrl();
  await main(({ ipcMain }) => { ipcMain.removeAllListeners("browser:keep"); ipcMain.on("browser:keep", (event) => { event.returnValue = Array(8).fill("00000000-0000-4000-8000-000000000000"); }); });
  await mark();
  await tear("browser", { x: far + 400, y: workArea.y + 200 });
  await loaded(address);
  assert.equal(await inGuest("window.stamp ?? null"), null);
  await works("browser");
  await clean("a refused token");

  say("the main window loading again, and going down, in the middle of a drag");
  await lift(await hold("chat"));
  await carry({ x: far + 900, y: workArea.y + 780 });
  await until(async () => (await label())?.visible, "the label");
  await native(page, (window) => window.webContents.reload());
  await until(async () => (await label()) === null, "the label to go with the page");
  held = null;
  const card = '[data-review-card="' + seed.review + '"] [data-card-open]';
  await page.locator("[data-review-panel-head], " + card).first().waitFor();
  if (await page.locator(card).count()) await page.locator(card).click();
  await until(() => others().length === 1, "the Browser's window to be opened again");
  await until(async () => (await windows()) === 2, "no window over");
  assert.deepEqual((await look()).map(({ on, chip, line, moving }) => [on, chip, line, moving]), [[null, null, null, 0], [null, null, null, 0]]);
  await spreads([["review", "diff", "chat"], ["browser"]], "the page loading again");
  sessions.clear();
  await lift(await hold("chat"));
  await carry({ x: far + 900, y: workArea.y + 780 });
  await until(async () => (await label())?.visible, "the label");
  await native(page, (window) => window.webContents.forcefullyCrashRenderer());
  await until(async () => (await label()) === null, "the label to go with a page that went down");
  await until(async () => (await windows()) === 1, "and no window to be left but the one that starts again");
  assert.ok(await main(() => globalThis.gone.length > 0), "it did go down");

  console.log("VERIFIED");
} catch (error) {
  await explain();
  throw error;
} finally {
  await finish();
}
