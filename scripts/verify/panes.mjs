// npm run verify:panes — moving the review's four panes in the real Electron app, on a temp home, with a real page in the
// Browser pane. The mouse is Playwright's, so the app hears genuine pointer events. In order:
//   - a review nobody has rearranged: the usual order and widths, nothing saved, and no grip on a lone pane
//   - a drag by each header and each grip, with the line in the gap where the pane will land, clear of the window's edge, and none where
//     nothing would change; Escape; a release off the row; presses that are only clicks
//   - the page in the Browser pane, a Chat draft and the Review and Diff scroll positions through every one of those moves
//   - the grip's menu by mouse and keyboard, with the focus left on the grip
//   - widths, gaps, minimums and dividers in several orders, and F6 through the panes as they stand
//   - the window's minimum width: the pager in the new order, a move from the menu, and a drag held at the row's edge
//   - the grips at each text size, and the order found again after a window reload
// REVIEW_SHOTS=<folder> saves screenshots. REVIEW_PACKAGED=<path to the app's executable> runs the same steps against a
// packaged app. It prints VERIFIED, or exits non-zero with what failed.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron } from "playwright";
import { removeQuietly, requireBuilt, root, sleep } from "../lib/harness.mjs";
import { capturePrivate } from "../lib/privateCapture.mjs";

requireBuilt("dist/electron/main.cjs", "dist/renderer/index.html");
const shots = process.env.REVIEW_SHOTS;
const packaged = process.env.REVIEW_PACKAGED;
if (shots) mkdirSync(shots, { recursive: true });
const temp = mkdtempSync(join(tmpdir(), "verify-panes-"));
const home = join(temp, "home");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(T3CODE_|REVIEW_|GIT_|ELECTRON_|CLAUDE|CODEX_|OPENAI_|ANTHROPIC_)/.test(k)));
Object.assign(env, { HOME: temp, PATH: temp + ":" + env.PATH, REVIEW_HOME: home, REVIEW_RUNTIME: "private" });
const fixture = join(root, "scripts/verify/browser-fixture.mjs");
const LEAST = { review: 352, diff: 340, chat: 304, browser: 320 };
const USUAL = ["review", "diff", "chat", "browser"];
const names = { review: "Review", diff: "Diff", chat: "Chat", browser: "Browser" };

let step = "starting";
const say = (name) => { step = name; console.log("· " + name); };
let app, child, page;
try {
  // No real agent is reachable: the providers on PATH are stubs that fail.
  for (const bin of ["codex", "claude"]) writeFileSync(join(temp, bin), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const seeded = execFileSync(process.execPath, [join(root, "scripts/seed-reading.mjs")], { env: { ...env, REVIEW_SEED_ROUTES: JSON.stringify({ "zero-threshold": "/settings/alerts" }) }, encoding: "utf8" });
  const seed = JSON.parse(/^SEED (.+)$/m.exec(seeded)[1]);
  app = await electron.launch({ ...(packaged ? { executablePath: packaged } : { args: [root] }), env, colorScheme: null, timeout: 30000 });
  child = app.process();
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const issues = [];
  page.on("pageerror", (e) => issues.push(e.message));
  const main = (fn, arg) => app.evaluate(fn, arg);
  await main(({ BrowserWindow, nativeTheme }) => {
    nativeTheme.themeSource = "light";
    const window = BrowserWindow.getAllWindows()[0];
    window.setIgnoreMouseEvents(true);
    window.setSize(1900, 720);
  });
  const f = (selector) => page.locator(selector);
  const click = (selector) => f(selector).first().click();
  const key = (k) => page.keyboard.press(k);
  const until = async (read, what, ms = 10000) => {
    const end = Date.now() + ms;
    let last;
    for (;;) {
      try { last = await read(); if (last) return last; } catch (e) { last = e.message; }
      if (Date.now() > end) throw new Error("timed out waiting for " + what + " (last: " + JSON.stringify(last) + ")");
      await sleep(50);
    }
  };
  // Two frames: whatever a press or a move was going to draw has been drawn.
  const drawn = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  const resize = (w, h = 720) => main(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
  const shot = async (name) => {
    if (!shots) return;
    for (const theme of ["light", "dark"]) {
      await main(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme);
      await page.waitForTimeout(350);
      // The window's own pixels: a DevTools screenshot resizes the guest page while it is taken.
      const png = await main(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString("base64"));
      writeFileSync(join(shots, name + (theme === "dark" ? "-dark" : "") + ".png"), Buffer.from(png, "base64"));
    }
    await main(({ nativeTheme }) => { nativeTheme.themeSource = "light"; });
  };

  /** The open panes as they stand on screen, left to right, whatever the document says. */
  const layout = () => page.evaluate(() => {
    const row = document.querySelector("[data-zones]");
    const box = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, top: r.top, height: r.height }; };
    const panes = ["review", "diff", "chat", "browser"].flatMap((name) => {
      const el = document.getElementById("pane-" + name);
      return el?.checkVisibility({ visibilityProperty: true }) ? [{ name, ...box(el) }] : [];
    }).sort((a, b) => a.left - b.left);
    return { panes, order: panes.map((p) => p.name), row: box(row), wrap: row.hasAttribute("data-chat-wrap"), overflow: row.scrollWidth - row.clientWidth,
      handles: [...row.querySelectorAll("[data-pane-slot] > [data-slot=resize-handle]")].filter((h) => h.checkVisibility()).map((h) => ({ label: h.getAttribute("aria-label"), ...box(h) })).sort((a, b) => a.left - b.left) };
  });
  const order = async () => (await layout()).order;
  const ordered = async (want, what) => {
    try { await until(async () => JSON.stringify(await order()) === JSON.stringify(want), what + " to give " + want.join(", ")); } catch (e) { throw new Error(e.message + ", not " + (await order()).join(", ")); }
  };
  const width = async (name) => (await layout()).panes.find((p) => p.name === name).width;
  /** Side by side: no gap but the 12 px dividers, each with one handle, nothing under its minimum, and the row full. */
  const tidy = async (what) => {
    const l = await layout();
    assert.equal(l.wrap, false, what);
    for (const [i, p] of l.panes.entries()) {
      assert.ok(l.panes.length === 1 || p.width >= LEAST[p.name], what + ": " + p.name + " is " + p.width);
      if (i) assert.ok(Math.abs(p.left - l.panes[i - 1].right - 12) < 0.01, what + ": the gap before " + p.name);
    }
    assert.ok(Math.abs(l.panes[0].left - l.row.left) < 0.01 && Math.abs(l.panes.at(-1).right - l.row.right) < 0.01 && l.overflow === 0, what + ": the panes fill the row: " + JSON.stringify(l));
    assert.deepEqual(l.handles.map((h) => h.label), l.order.slice(1).map((name) => ({ review: "Review width", diff: "Panel width", chat: "Chat width", browser: "Browser width" })[name]), what + ": the handles");
    for (const [i, h] of l.handles.entries()) assert.ok(Math.abs(h.left - l.panes[i].right) < 0.01 && Math.abs(h.width - 12) < 0.01, what + ": " + h.label + " fills its gap");
    return l;
  };
  const saved = () => {
    const db = new DatabaseSync(join(home, "review.db"), { readOnly: true });
    try { return Object.fromEntries(db.prepare("SELECT field, value_json FROM review_navigation WHERE review_id = ?").all(seed.review).map((r) => [r.field, JSON.parse(r.value_json)])); } finally { db.close(); }
  };

  const grip = (name) => `[data-pane-grip=${name}]`;
  const middle = async (selector) => { const b = await f(selector).first().boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
  /** A place in each header that is no control: Diff's room between its tools, Chat's title, the Browser row's inset. */
  const header = {
    diff: () => page.evaluate(() => {
      const [a, b] = ["[data-file-layouts]", "[data-file-tools]"].map((s) => document.querySelector("#pane-diff " + s).getBoundingClientRect());
      return { x: (a.right + b.left) / 2, y: a.top + a.height / 2 };
    }),
    chat: () => middle("#pane-chat [data-pane-heading] > [data-slot=truncate]"),
    browser: () => page.evaluate(() => { const r = document.querySelector("[data-browser-chrome]").getBoundingClientRect(); return { x: r.left + 2, y: r.top + r.height / 2 }; }),
  };
  const over = async (name, part) => { const p = (await layout()).panes.find((p) => p.name === name); return { x: p.left + p.width * part, y: p.top + p.height / 2 }; };
  const dragging = () => page.evaluate(() => {
    const line = document.querySelector("[data-pane-drop-line]")?.getBoundingClientRect();
    const chip = document.querySelector("[data-pane-drag-chip]");
    const c = chip?.getBoundingClientRect();
    return { on: document.documentElement.hasAttribute("data-pane-dragging"), line: line ? { x: line.left + line.width / 2, width: line.width, top: line.top, height: line.height } : null,
      chip: chip ? { text: chip.textContent, icon: !!chip.querySelector("svg"), x: c.left, y: c.top } : null, cursor: getComputedStyle(document.body).cursor };
  });
  const lift = async (from) => { await page.mouse.move(from.x, from.y); await page.mouse.down(); };
  const carry = async (to) => { await page.mouse.move(to.x, to.y, { steps: 6 }); await drawn(); return dragging(); };
  /** Drops a pane on one side of another, checking the line against the gap between the panes it should land between. */
  const drop = async (from, pane, beside, side) => {
    const before = await layout();
    await lift(from);
    const to = await over(beside, side === "before" ? 0.25 : 0.75);
    const seen = await carry(to);
    const at = before.order.indexOf(beside) + (side === "after" ? 1 : 0);
    const [left, right] = [before.panes[at - 1], before.panes[at]];
    const want = !left ? before.row.left + 4 : !right ? before.row.right - 4 : (left.right + right.left) / 2;
    assert.ok(seen.line, `a line shows ${pane} landing ${side} ${beside}`);
    assert.ok(Math.abs(seen.line.x - want) <= 1 && seen.line.width === 3 && Math.abs(seen.line.height - before.panes[0].height) < 1, "the line fills the gap at " + want + ": " + JSON.stringify(seen.line));
    assert.deepEqual([seen.on, seen.cursor, seen.chip.text, seen.chip.icon], [true, "grabbing", names[pane], true]);
    assert.ok(seen.chip.x > to.x && seen.chip.x - to.x < 30 && Math.abs(seen.chip.y - to.y) < 30, "the chip follows the pointer");
    await page.mouse.up();
    const rest = before.order.filter((p) => p !== pane);
    rest.splice(rest.indexOf(beside) + (side === "after" ? 1 : 0), 0, pane);
    await ordered(rest, `dropping ${pane} ${side} ${beside}`);
    await drawn();
    const after = await dragging();
    assert.deepEqual([after.on, after.line, after.chip], [false, null, null], "the drag leaves nothing behind");
    assert.equal(await f("[data-pane-menu]").count(), 0, "the release is not a click on the grip");
    return tidy(rest.join(", "));
  };
  const opens = (name) => until(() => f(`[data-pane-menu=${name}][data-open]`).count(), name + "'s menu");
  const focused = () => page.evaluate(() => document.activeElement?.dataset?.paneGrip ?? document.activeElement?.tagName ?? null);

  say("a page, a draft and two scroll positions to look after");
  await click("[data-projects-open]");
  await f("[data-project-entry]").filter({ hasText: /uptime-alerts/ }).first().click();
  await click("[data-edit-project]");
  await f("[data-project-command]").fill('node "' + fixture + '"');
  await f("[data-project-preview]").fill("/settings");
  await click("[data-project-save]");
  await click('[data-project-review="' + seed.review + '"]');
  // It opens on the application's tests. The service is started from there and left running.
  await click("[data-run-service]");
  await f("[data-service-state=ready]").waitFor({ timeout: 20000 });
  await key("Escape");
  await f("[data-verify]").waitFor({ state: "hidden" });
  await f("[data-pane-toggle=browser]").waitFor();
  // The overview is the review's only open pane.
  assert.deepEqual(await order(), ["review"]);
  assert.equal(await f("[data-pane-grip]").count(), 0, "a lone pane has nowhere to go, so it has no grip");
  for (const label of await f("[data-chapter-label]").all()) {
    if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
    if (await f('[data-item-row="zero-threshold"]').count()) break;
  }
  await click('[data-item-row="zero-threshold"]');
  await f("[data-pane-toggle=diff]").click();
  await f("[data-viewer-body] [data-full-file]").waitFor();
  await click("#pane-review [data-service-link]");
  await click("[data-pane-toggle=chat]");
  const frontId = () => page.evaluate(() => { try { return document.querySelector("[data-browser-guest][data-active] webview")?.getWebContentsId() ?? null; } catch { return null; } });
  const guestId = await until(frontId, "the page");
  const inGuest = (js) => main(({ webContents }, [id, js]) => webContents.fromId(id).executeJavaScript(js, true), [guestId, js]);
  await until(async () => (await inGuest("document.title")) === "Alerts · Fixture", "the page's title");
  await inGuest("window.stamp = 'alive'; document.querySelector('#field').value = 'typed by the reviewer'; 1");
  await main(({ webContents }, id) => { globalThis.navigations = 0; webContents.fromId(id).on("did-start-navigation", () => globalThis.navigations++); }, guestId);
  await ordered(USUAL, "opening all four");
  await f("[data-chat-editor]").click();
  await page.keyboard.type("Half a question");
  const scrolled = () => page.evaluate(() => ["[data-page-scroll]", "[data-viewer-body]"].map((s) => Math.round(document.querySelector(s).scrollTop)));
  await page.evaluate(() => { document.querySelector("[data-page-scroll]").scrollTop = 160; document.querySelector("[data-viewer-body]").scrollTop = 90; });
  await drawn();
  assert.deepEqual(await scrolled(), [160, 90]);
  const kept = async (what) => {
    assert.deepEqual([await frontId(), await main(() => globalThis.navigations), await inGuest("[window.stamp, document.querySelector('#field').value]")],
      [guestId, 0, ["alive", "typed by the reviewer"]], "the page is untouched by " + what);
    assert.equal(await f("[data-chat-editor]").innerText(), "Half a question", "the draft, after " + what);
  };
  await page.evaluate(() => { document.querySelector("[data-chat-editor]").dataset.mark = "same"; });

  say("a review nobody has rearranged");
  const usual = await tidy("the usual order");
  {
    // The shares the panes had before they could move.
    const room = Math.round(usual.row.width) - 36;
    assert.deepEqual(usual.panes.slice(1).map((p) => p.width), [0.26, 0.22, 0.27].map((share) => Math.round(room * share)));
    await sleep(400);
    assert.deepEqual(Object.keys(saved()).filter((k) => /^pane/.test(k)), [], "nothing about panes is saved until one moves");
  }
  for (const name of USUAL) {
    assert.equal(await f(grip(name)).getAttribute("aria-label"), "Move the " + names[name] + " pane");
    const [g, p] = [await f(grip(name)).boundingBox(), usual.panes.find((p) => p.name === name)];
    assert.ok(g.x >= p.left && g.x - p.left < 16 && g.y - p.top < 16, name + "'s grip is at its top left");
  }
  {
    const inset = async (name) => { const [g, p] = [await f(grip(name)).boundingBox(), usual.panes.find((p) => p.name === name)]; return [Math.round(g.x - p.left), Math.round(g.y - p.top)]; };
    assert.deepEqual(await inset("review"), await inset("diff"), "Review's grip stands in its pane where the Diff's does");
    assert.deepEqual(await inset("review"), await inset("chat"), "and where Chat's does");
    const text = await f("[data-item-page] h1").first().boundingBox();
    const g = await f(grip("review")).boundingBox();
    assert.ok(g.x + g.width <= text.x, "Review's grip stays in the gutter beside the text");
    assert.equal(await f("#pane-review > [data-pane-heading]").count(), 0, "and brings no header with it");
  }
  await shot("usual-order");

  say("drags that change nothing");
  for (const [beside, part] of [["diff", 0.75], ["chat", 0.25], ["chat", 0.75], ["browser", 0.25]]) {
    await lift(await header.chat());
    const seen = await carry(await over(beside, part));
    assert.deepEqual([seen.on, seen.line, seen.chip.text], [true, null, "Chat"], `no line for Chat over ${beside} at ${part}`);
    await page.mouse.up();
    await drawn();
    assert.deepEqual(await order(), USUAL);
  }
  // Off the row: the footer, the sidebar and the title bar. Nothing is dropped there.
  for (const selector of ["[data-panel-footer]", "[data-overview-entry]", "[data-topbar]"]) {
    await lift(await middle(grip("browser")));
    await carry(await over("review", 0.2));
    assert.equal((await carry(await middle(selector))).line, null, "no line over " + selector);
    await page.mouse.up();
    await drawn();
    assert.deepEqual([await order(), (await dragging()).on], [USUAL, false]);
  }
  // Escape puts everything back, and is nobody else's: it would have closed the Chat pane.
  for (const from of [header.chat, () => middle(grip("chat"))]) {
    await lift(await from());
    assert.ok((await carry(await over("review", 0.2))).line);
    await key("Escape");
    await drawn();
    const after = await dragging();
    assert.deepEqual([after.on, after.line, after.chip, await order()], [false, null, null, USUAL]);
    await page.mouse.move(400, 400);
    await page.mouse.up();
    await drawn();
    assert.deepEqual([await order(), await f("[data-pane-menu]").count()], [USUAL, 0], "the release after Escape does nothing");
  }
  await kept("drags that came to nothing");
  assert.deepEqual(await scrolled(), [160, 90]);

  say("a press is still a click, and a control is never a handle");
  await lift(await header.chat());
  await page.mouse.move((await header.chat()).x + 4, (await header.chat()).y + 3);
  assert.equal((await dragging()).on, false, "5 px is not a drag");
  await page.mouse.up();
  const wrapped = await f("[data-viewer-wrap]").getAttribute("aria-pressed");
  await click("[data-viewer-wrap]");
  await until(async () => (await f("[data-viewer-wrap]").getAttribute("aria-pressed")) !== wrapped, "a header button to work");
  await click("[data-viewer-wrap]");
  for (const selector of ["[data-viewer-pin]", "#pane-chat [aria-label='Close chat']", "[data-browser-address]", "[data-viewer-layout=file]", "#pane-diff [role=tab]"]) {
    await lift(await middle(selector));
    assert.equal((await carry(await over("review", 0.2))).on, false, selector + " is no handle");
    await page.mouse.up();
  }
  await drawn();
  assert.deepEqual(await order(), USUAL);
  await page.evaluate(() => { document.querySelector("[data-page-scroll]").scrollTop = 160; document.querySelector("[data-viewer-body]").scrollTop = 90; });

  say("each header and each grip moves its pane, and nothing in the panes notices");
  {
    await lift(await header.chat());
    await carry(await over("review", 0.25));
    await shot("dragging");
    await key("Escape");
    await page.mouse.up();
  }
  const guestFocus = () => page.evaluate(() => document.querySelector("[data-browser-guest][data-active] webview").focus());
  // Between them these put every pane first and last, and take each other pane past the page both ways.
  const moves = [
    [header.chat, "chat", "review", "before"], [header.diff, "diff", "browser", "after"], [header.browser, "browser", "chat", "before"],
    [() => middle(grip("review")), "review", "diff", "after"], [() => middle(grip("diff")), "diff", "browser", "before"],
    [() => middle(grip("chat")), "chat", "review", "after"], [() => middle(grip("browser")), "browser", "chat", "after"],
    [() => middle(grip("review")), "review", "diff", "before"], [() => middle(grip("browser")), "browser", "review", "before"],
  ];
  for (const [from, pane, beside, side] of moves) {
    // With the page holding the keyboard, as it does when the reviewer has just been typing in it.
    await guestFocus();
    await drop(await from(), pane, beside, side);
    await kept(`moving ${pane} ${side} ${beside}`);
    const [review, diff] = await scrolled();
    // A narrower column is longer. The place is kept to the pixel in a pane as wide as it was, and never thrown to the top.
    assert.ok(review > 60 && diff > 40, "the scroll positions after moving " + pane + ": " + [review, diff]);
    if (pane === "browser" && side === "before" && beside === "review") await shot("reordered");
  }
  assert.equal(await f("[data-chat-editor][data-mark=same]").count(), 1, "Chat was never drawn afresh");
  await ordered(["browser", "review", "diff", "chat"], "nine moves");

  say("widths and dividers with the Browser first and with the Review last");
  const divide = async (label, pane, before) => {
    const was = await tidy("before the " + label);
    const size = (l, name) => l.panes.find((p) => p.name === name).width;
    const handle = f(`[data-zones] [data-slot=resize-handle][aria-label='${label}']`);
    const box = await handle.boundingBox();
    const grows = size(was, before) - LEAST[before] >= 30 ? 30 : -30;
    await lift({ x: box.x + 6, y: box.y + box.height / 2 });
    await page.mouse.move(box.x + 6 - grows, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    await until(async () => Math.abs(await width(pane) - size(was, pane) - grows) < 1.01, label + " to follow the pointer");
    const now = await tidy("after the " + label);
    assert.ok(Math.abs(size(now, before) - size(was, before) + grows) < 1.01, label + " trades with " + before);
    for (const p of was.panes) if (p.name !== pane && p.name !== before) assert.ok(Math.abs(size(now, p.name) - p.width) < 0.01, label + " leaves " + p.name + " alone");
    await handle.focus();
    await key("Home");
    await until(async () => Math.abs(await width(pane) - LEAST[pane]) < 0.01, pane + " at its least");
    await key("End");
    await until(async () => Math.abs(await width(before) - LEAST[before]) < 0.01, before + " at its least");
    await tidy(label + " at its ends");
    await handle.dblclick();
    await drawn();
    await tidy(label + " reset");
  };
  await divide("Review width", "review", "browser");
  await divide("Diff width".replace("Diff", "Panel"), "diff", "review");
  await divide("Chat width", "chat", "diff");
  {
    // Moving a pane among the fixed ones changes no width, and making another pane flexible keeps them all as they look.
    const sizes = async () => Object.fromEntries((await layout()).panes.map((p) => [p.name, Math.round(p.width)]));
    const chosen = await sizes();
    await drop(await middle(grip("chat")), "chat", "review", "after");
    assert.deepEqual(await sizes(), chosen);
    await drop(await middle(grip("chat")), "chat", "browser", "before");
    assert.deepEqual(await sizes(), chosen);
    await drop(await middle(grip("review")), "review", "diff", "after");
    assert.deepEqual([await sizes(), await order()], [chosen, ["chat", "browser", "diff", "review"]]);
    await until(() => saved()["panels/review-diff-chat-browser@chat"], "widths of their own for Chat first");
    await until(() => JSON.stringify(saved().paneWindows) === JSON.stringify([{ id: "main", panes: ["chat", "browser", "diff", "review"] }]), "the order to be saved");
    assert.equal(saved()["panels/review-diff-chat-browser"], undefined, "the usual order's widths are not touched");
  }
  await divide("Review width", "review", "diff");
  await divide("Browser width", "browser", "chat");
  {
    // Hiding the sidebar changes the room on every frame. The flexible pane takes it up at once, whichever pane it is.
    const spills = await page.evaluate(async () => {
      const row = document.querySelector("[data-zones]"), toggle = document.querySelector("[data-sidebar=trigger]"), from = row.clientWidth;
      let worst = 0;
      const watch = async () => { for (const end = performance.now() + 400; performance.now() < end;) { await new Promise(requestAnimationFrame); worst = Math.max(worst, row.scrollWidth - row.clientWidth); } };
      toggle.click(); await watch();
      const changed = row.clientWidth !== from;
      toggle.click(); await watch();
      return { worst, changed };
    });
    assert.deepEqual(spills, { worst: 0, changed: true }, "the row never runs over while the sidebar slides");
    await tidy("the sidebar back again");
  }
  // A closed pane leaves the others in order, and comes back to its place.
  await click("[data-pane-toggle=chat]");
  await ordered(["browser", "diff", "review"], "closing Chat");
  await tidy("three panes");
  await click("[data-pane-toggle=browser]");
  await ordered(["diff", "review"], "closing the Browser");
  await tidy("two panes");
  await click("[data-pane-toggle=review]");
  await ordered(["diff"], "closing Review");
  assert.equal(await f("[data-pane-grip]:visible").count(), 0);
  for (const name of ["review", "browser", "chat"]) await click("[data-pane-toggle=" + name + "]");
  await ordered(["chat", "browser", "diff", "review"], "opening them again");
  assert.deepEqual(await f("[data-pane-toggle]").evaluateAll((all) => all.map((b) => b.dataset.paneToggle)), USUAL, "the toggles keep their order");
  await kept("closing and opening");

  say("F6 walks the panes as they stand");
  for (const [press, modifiers, want] of [["F6", [], ["chat", "browser", "diff", "review"]], ["Shift+F6", ["shift"], ["review", "diff", "browser", "chat"]]]) {
    const at = () => page.evaluate(() => document.activeElement?.closest("[data-pane-slot]")?.dataset.paneSlot ?? null);
    await f("[data-topbar] button:enabled").first().focus();
    const walked = [];
    for (let i = 0; i < 12 && walked.length < 4; i++) {
      // Inside the page the key is the page's first, and comes back by way of the app's main process.
      if ((await at()) === "browser") await main(({ webContents }, [id, modifiers]) => { webContents.fromId(id).sendInputEvent({ type: "keyDown", keyCode: "F6", modifiers }); }, [guestId, modifiers]);
      else await key(press);
      await sleep(120);
      const now = await at();
      if (now && walked.at(-1) !== now) walked.push(now);
    }
    assert.deepEqual(walked, want, press);
  }

  say("the grip's menu, by mouse and by keyboard");
  await click(grip("chat"));
  await opens("chat");
  const OUT = ["Move to new window", false];
  const entries = () => f("[data-pane-menu] [data-pane-move]").evaluateAll((all) => all.map((b) => [b.textContent, b.disabled]));
  assert.deepEqual(await entries(), [["Move left", true], ["Move right", false], OUT], "Chat is first");
  await shot("grip-menu");
  await click("[data-pane-move=right]");
  await ordered(["browser", "chat", "diff", "review"], "Move right");
  await until(async () => (await focused()) === "chat", "the focus to stay on the grip");
  assert.match(await f("[data-pane-moved]").innerText(), /^Chat is pane 2 of 4$/);
  await key("Enter");
  await opens("chat");
  assert.deepEqual(await entries(), [["Move left", false], ["Move right", false], OUT]);
  await key("Escape");
  await until(async () => !(await f("[data-pane-menu]").count()), "Escape to close the menu");
  assert.deepEqual([await focused(), await f("#pane-chat").isVisible()], ["chat", true], "and nothing else");
  await key("Space");
  await opens("chat");
  await until(() => page.evaluate(() => document.activeElement?.dataset.paneMove === "left"), "the first move to have the focus");
  await key("Tab");
  await key("Enter");
  await ordered(["browser", "diff", "chat", "review"], "Move right by keyboard");
  await until(async () => (await focused()) === "chat", "the focus to stay on the grip");
  await f(grip("review")).focus();
  await key("Enter");
  await opens("review");
  assert.deepEqual(await entries(), [["Move left", false], ["Move right", true], OUT], "Review is last");
  await key("Enter");
  await ordered(["browser", "diff", "review", "chat"], "Move left by keyboard");
  await until(async () => (await focused()) === "review", "the focus to stay on Review's grip");
  await shot("review-grip");
  await kept("moves from the menu");

  say("the window's minimum width");
  await resize(1100);
  const narrow = await until(async () => { const l = await layout(); return l.wrap && l; }, "the panes to wrap");
  assert.deepEqual(narrow.order, ["browser", "diff", "review", "chat"]);
  assert.deepEqual(narrow.handles, []);
  for (const p of narrow.panes) assert.ok(Math.abs(p.width - narrow.row.width) < 1, p.name + " takes the whole row");
  const pager = f("[data-panel-footer] nav[aria-label='Go to open pane']");
  const showing = async () => { const l = await layout(); return l.panes.find((p) => Math.abs(p.left - l.row.left) < 2)?.name; };
  const turned = (name, n) => until(async () => (await showing()) === name && (await pager.innerText()).includes(`${n} / 4`), name + " as pane " + n);
  while (await pager.locator("[aria-label='Previous pane'][aria-disabled=false], [aria-label='Previous pane']:not([aria-disabled=true])").count()) { await pager.locator("[aria-label='Previous pane']").click(); await drawn(); }
  for (const [i, name] of narrow.order.entries()) {
    await turned(name, i + 1);
    if (i < 3) await pager.locator("[aria-label='Next pane']").click();
  }
  await click("[data-pane-toggle=diff]");
  await click("[data-pane-toggle=diff]");
  await turned("diff", 2);
  await click(grip("diff"));
  await click("[data-pane-move=left]");
  await ordered(["diff", "browser", "review", "chat"], "Move left in a row of one");
  await turned("diff", 1);
  // Only one pane is in sight, so a drag held at the row's edge turns to the next.
  await lift(await header.diff());
  const row = (await layout()).row;
  assert.equal((await carry({ x: row.left + row.width / 2, y: 300 })).line, null, "over itself there is nothing to do");
  await carry({ x: row.right - 20, y: 300 });
  await until(async () => (await showing()) === "browser", "the row to turn under the drag");
  const turnedLine = (await carry({ x: row.left + row.width * 0.75, y: 300 })).line;
  assert.ok(turnedLine && turnedLine.x > row.right - 12 && turnedLine.x < row.right, "the line is inside the row's edge: " + JSON.stringify(turnedLine));
  await shot("narrow-dragging");
  await page.mouse.up();
  await ordered(["browser", "diff", "review", "chat"], "a drop in a row of one");
  await turned("diff", 2);
  await kept("wrapping");
  await resize(1900);
  await until(async () => !(await layout()).wrap, "the panes side by side again");
  await tidy("wide again");

  say("the grips at each text size");
  for (const size of ["standard", "medium", "large"]) {
    await page.evaluate((size) => { document.documentElement.dataset.textSize = size; }, size);
    await drawn();
    const rows = await page.evaluate(() => ({
      over: ["[data-viewer-head]", "[data-item-chat] > [data-pane-heading]", "[data-browser-chrome]"].map((s) => { const el = document.querySelector(s); return el.scrollWidth - el.clientWidth; }),
      browser: document.querySelector("[data-browser-chrome]").getBoundingClientRect().height,
      level: ["diff", "chat", "browser"].map((name) => {
        const grip = document.querySelector(`[data-pane-grip=${name}]`).getBoundingClientRect();
        const header = document.querySelector({ diff: "[data-viewer-head] [data-pane-heading]", chat: "[data-item-chat] > [data-pane-heading]", browser: "[data-browser-chrome]" }[name]).getBoundingClientRect();
        return Math.abs(grip.top + grip.height / 2 - header.top - header.height / 2) <= 1;
      }),
    }));
    assert.deepEqual(rows, { over: [0, 0, 0], browser: 32, level: [true, true, true] }, "text size " + size);
    await shot("text-" + size);
  }
  await page.evaluate(() => { document.documentElement.dataset.textSize = "standard"; });

  say("the order is found again, and can be put back");
  const left = await layout();
  await page.reload();
  await f("[data-review-card], [data-review-panel-head]").first().waitFor();
  if (await f('[data-review-card="' + seed.review + '"] [data-card-open]').count()) await click('[data-review-card="' + seed.review + '"] [data-card-open]');
  await ordered(left.order, "a window reload");
  await until(async () => { const now = await layout(); return now.panes.every((p, i) => Math.abs(p.width - left.panes[i].width) < 0.01); }, "the widths as they were left");
  await until(() => page.evaluate(() => !document.getAnimations().some((a) => a instanceof CSSTransition && a.playState === "running")), "the sidebar to stand still");
  await tidy("after a reload");
  assert.equal(await f("[data-chat-editor]").innerText(), "Half a question");
  // The saved comments route stays accessible via Activity in both layouts.
  assert.equal(await page.getByRole("button", {name:/^Messages/}).count(),0);
  await click("[data-activity-open]");
  await click("[data-all-comments]");
  await f("[data-review-page=comments]").waitFor();
  assert.equal(await f("[data-pane-grip]").count(), 0);
  await click('[data-item-row="zero-threshold"]');
  // Choosing an item closes the Diff, as it always has.
  await click("[data-pane-toggle=diff]");
  await ordered(left.order, "returning from All comments");
  await drop(await middle(grip("browser")), "browser", "chat", "after");
  await drop(await middle(grip("review")), "review", "diff", "before");
  assert.deepEqual((await layout()).panes.map((p) => Math.round(p.width)), usual.panes.map((p) => Math.round(p.width)), "the usual order has its own widths still");

  assert.deepEqual(issues, []);
  console.log("VERIFIED");
} catch (error) {
  console.error("FAILED at: " + step);
  if (page && shots) await capturePrivate(page, { path: join(shots, "fail.png"), scale: "css" }).catch(() => {});
  throw error;
} finally {
  await Promise.race([app?.close().catch(() => {}), sleep(8000)]);
  if (child && child.exitCode === null) child.kill("SIGKILL");
  removeQuietly(temp);
}
