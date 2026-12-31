// npm run verify:pane-windows — panes in windows of their own, in the real Electron app, on a temp home, with a real page in
// the Browser pane. Each window is a Playwright page driven with genuine input. It proves:
//   - the windows a page is refused, and what the main process decides about the ones it is given
//   - each pane's move out and home by its menu, with its state, its place and its controls; two panes in one window
//   - one review in several windows: items, files, pages and citations followed from one to another, and back
//   - menus, selects, dialogs, marks and the app's keys in the window they are used in; the resize handle and the pager
//   - a page in a pane window as contained as in the main one, its keys and menu in its own window
//   - a window closed, hidden, reloaded, reopened and quit with, and nothing left behind
//   - moves that overtake one another, and the memory of closed windows let go
// REVIEW_SHOTS=<folder> saves screenshots. REVIEW_PACKAGED=<path to the app's executable> runs the same steps against a
// packaged app. It prints VERIFIED, or exits non-zero with what failed.
import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { sleep } from "../lib/harness.mjs";
import {
  app, child, drawn, explain, finish, focusGuest, front, frameName, grip, guestKey, guestUrl, guests, homeOf, inGuest, issues, main, menuOf, names, native, openFour, order, others, page, press, quit, saved, say,
  seedReview, send, shot, spreads, start, temp, until, USUAL, visible,
} from "../lib/paneApp.mjs";

try {
  const seed = seedReview();
  await start();
  const f = (selector) => page.locator(selector);
  const click = (selector) => f(selector).first().click();

  const { width: wide, height: high } = await main(({ screen }) => screen.getPrimaryDisplay().workArea);

  say("the windows a page may not have");
  // What the main window's own page asks for with window.open, as a script in it that had gone wrong would.
  const place = "popup,left=100,top=100,width=600,height=500";
  const asks = (url, name, features = place) => page.evaluate(([url, name, features]) => { const made = window.open(url, name, features); return made === null; }, [url, name, features]);
  const uuid = "0f0e0d0c-0b0a-4908-8706-050403020100";
  const appOrigin = new URL(page.url()).origin;
  for (const [url, name] of [["/", "review-pane-" + uuid], ["/pane?x=1", "review-pane-" + uuid], ["/pane#x", "review-pane-" + uuid], ["/pane/", "review-pane-" + uuid], ["about:blank", "review-pane-" + uuid],
    [appOrigin.replace("127.0.0.1", "localhost") + "/pane", "review-pane-" + uuid], ["/pane", "review-pane-1"], ["/pane", "_blank"], ["/pane", "review-pane-" + uuid + "x"], ["/pane", ""],
    ["javascript:1", "review-pane-" + uuid], ["file:///etc/hosts", "review-pane-" + uuid], ["blob:" + appOrigin + "/x", "review-pane-" + uuid]]) assert.equal(await asks(url, name), true, "refuses " + url + " as " + JSON.stringify(name));
  // Electron makes a window option of every feature it knows, so a window that could cover other apps unseen is only a word away.
  for (const more of ["alwaysOnTop=yes", "opacity=0", "closable=no", "focusable=no", "movable=no", "hasShadow=no", "maxWidth=700", "javascript=no", "kiosk=yes", "transparent=yes", "frame=no", "show=yes", "nodeIntegration=yes",
    "contextIsolation=no", "sandbox=no", "webSecurity=no", "preload=/tmp/x.js", "noopener"]) assert.equal(await asks("/pane", "review-pane-" + uuid, place + "," + more), true, "refuses a window with " + more);
  for (const other of ["", "popup", "popup=yes", "width=600,height=500"]) assert.equal(await asks("/pane", "review-pane-" + uuid, other), true, "refuses a window asked for with " + JSON.stringify(other));
  await page.evaluate(([action, target]) => {
    const form = Object.assign(document.createElement("form"), { method: "post", action, target });
    document.body.append(form); form.submit(); form.remove();
  }, ["/pane", "review-pane-" + uuid]);
  await sleep(300);
  assert.equal(await main(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1, "no window was opened");
  assert.equal(await main(() => globalThis.throttled), null, "the main window is throttled as usual while it is alone");
  {
    const answer = await page.evaluate(async () => { const r = await fetch("/pane"); return { body: await r.text(), policy: r.headers.get("content-security-policy"), type: r.headers.get("content-type") }; });
    assert.equal(answer.policy, await page.evaluate(async () => (await fetch("/")).headers.get("content-security-policy")), "the empty page has the app's own policy");
    assert.doesNotMatch(answer.body, /<script|ui=/, "and no script or token");
  }

  say("four panes with something to lose in each");
  const origin = await openFour(seed);
  for (const name of USUAL) await page.evaluate((name) => { document.getElementById("pane-" + name).dataset.mark = "same"; }, name);
  const scrollers = { review: "[data-page-scroll]", diff: "[data-viewer-body]" };
  const scrollTo = async (name, top) => {
    const w = await homeOf(name);
    await w.evaluate(([s, top]) => { document.querySelector(s).scrollTop = top; }, [scrollers[name], top]);
    await drawn(w);
  };
  /** Marks what a pane shows near its top, or answers how far that has shifted since. A pane that changes width wraps its words again, so pixels alone say nothing. */
  const reading = async (name, mark) => (await homeOf(name)).evaluate(([s, mark]) => {
    const scroller = document.querySelector(s), box = scroller.getBoundingClientRect();
    if (mark) window.top.document.querySelectorAll("[data-read]").forEach((el) => el.removeAttribute("data-read"));
    const el = mark ? document.elementFromPoint(box.left + box.width / 2, box.top + 48) : scroller.querySelector("[data-read]");
    const top = el.getBoundingClientRect().top - box.top;
    if (mark) el.dataset.read = top;
    return Math.abs(top - Number(el.dataset.read));
  }, [scrollers[name], mark]);
  let written = "Half a question";
  const draft = async () => (await (await homeOf("chat")).locator("[data-chat-editor]").innerText()).trim();
  /** What a pane held before it moved is still in it. The page in the Browser pane alone has loaded again, at its address. */
  const kept = async (name, what) => {
    const w = await homeOf(name);
    assert.equal(await w.evaluate((name) => document.getElementById("pane-" + name).dataset.mark, name), "same", what + ": " + name + " is the element it was");
    if (name === "chat") assert.equal(await draft(), written, what);
    if (name === "review") assert.equal(await w.locator("#pane-review [data-comments-new] textarea").inputValue(), "Half a comment", what);
    if (name === "diff") assert.equal(await w.locator("[data-viewer-tab]").count(), 2, what);
    if (name === "browser") await until(async () => (await guestUrl()) === origin + "/settings/alerts", what + ": the page at its address");
  };
  const toggles = async (w, selector, attribute) => {
    const was = await w.locator(selector).first().getAttribute(attribute);
    await press(w, selector);
    await until(async () => (await w.locator(selector).first().getAttribute(attribute)) !== was, selector + " to answer a press");
    await press(w, selector);
    await until(async () => (await w.locator(selector).first().getAttribute(attribute)) === was, selector + " to answer again");
  };
  /** A pane that only looks right ignores what is pressed in it, so each is pressed. */
  const works = async (name) => {
    const w = await homeOf(name);
    if (name === "review") {
      await toggles(w, "#pane-review [data-file-toggle]", "aria-expanded");
      await press(w, "#pane-review [data-comments-new] textarea");
      await w.keyboard.press("End");
      await w.keyboard.type("!");
      await until(async () => (await w.locator("#pane-review [data-comments-new] textarea").inputValue()) === "Half a comment!", "the comment to take a key");
      await w.keyboard.press("Backspace");
    } else if (name === "diff") {
      await toggles(w, "[data-viewer-wrap]", "aria-pressed");
      const tabs = w.locator("[data-viewer-tab]");
      for (const n of [1, 0]) { await tabs.nth(n).click(); await until(async () => (await tabs.nth(n).getAttribute("aria-selected")) === "true", "tab " + n); }
    } else if (name === "chat") {
      await press(w, "[data-chat-editor]");
      await w.keyboard.press("ControlOrMeta+ArrowDown");
      await w.keyboard.type("?");
      await until(async () => (await draft()) === written + "?", "the draft to take a key");
      await w.keyboard.press("Backspace");
      await until(async () => (await draft()) === written, "and lose it");
    } else {
      const address = w.locator("[data-browser-address]");
      const was = await until(async () => { const url = await guestUrl(); return url?.startsWith(origin) && url; }, "a page");
      await address.click();
      await sleep(80);
      await address.fill(origin + "/settings");
      await address.press("Enter");
      await until(async () => (await guestUrl()) === origin + "/settings", "the address bar");
      await until(async () => (await w.locator("[data-browser-back]").getAttribute("aria-disabled")) !== "true", "a page to go back to");
      await press(w, "[data-browser-back]");
      await until(async () => (await guestUrl()) === was, "Back");
    }
  };
  const at = () => Promise.all([page, ...others()].map((w) => w.evaluate(() => document.activeElement?.dataset?.paneGrip ?? document.activeElement?.tagName)));

  say("each pane to a window of its own and back, by its menu");
  assert.deepEqual((await menuOf(page, "chat")).map(({ label, off }) => [label, off]), [["Move left", false], ["Move right", false], ["Move to new window", false]]);
  await shot(page, "menu");
  await page.keyboard.press("Escape");
  for (const name of USUAL) {
    const before = await page.evaluate((name) => { const r = document.getElementById("pane-" + name).getBoundingClientRect(); return { left: r.left, width: r.width }; }, name);
    const top = { review: 220, diff: 34 }[name];
    if (top) { await scrollTo(name, top); await reading(name, true); }
    // The page has the keyboard as its pane leaves: the case that once brought the app down.
    if (name === "browser") await focusGuest(page);
    const w = await send(name, "out");
    await spreads([USUAL.filter((p) => p !== name), [name]], "moving " + name + " out");
    await kept(name, name + " in a window of its own");
    if (top) assert.ok((await reading(name)) < 2, name + " keeps its place, not " + (await reading(name)) + " px off");
    const [box, state] = [await native(w, (window) => window.getBounds()), await native(w, (window) => ({ visible: window.isVisible(), focused: window.webContents.mainFrame.name, title: window.getTitle() }))];
    assert.ok(Math.abs(box.width - Math.max(480, Math.round(before.width) + 16)) <= 1, name + "'s window is as wide as it was: " + JSON.stringify([box, before]));
    assert.ok(box.x >= 0 && box.x + box.width <= wide + 1 && box.y >= 0 && box.height <= high + 40, "the window is on the screen: " + JSON.stringify(box));
    assert.deepEqual([state.visible, state.title], [true, "Alert rules: checks at load and a cooldown · " + names[name]]);
    assert.equal(await w.locator("[data-pane-strip-title]").innerText(), "Alert rules: checks at load and a cooldown");
    await until(async () => (await w.evaluate(() => document.activeElement?.dataset?.paneGrip ?? document.activeElement?.tagName)) === name, "the keyboard to be at the grip, not " + JSON.stringify(await at()));
    await works(name);
    await shot(w, name + "-window");
    assert.deepEqual((await menuOf(w, name)).map(({ label, off }) => [label, off]), [["Move to main window", false]], "a pane alone in its window has one way to go");
    await w.keyboard.press("Escape");
    await w.locator("[data-pane-menu]").waitFor({ state: "detached" });
    const again = { review: 180, diff: 26 }[name];
    if (again) { await scrollTo(name, again); await reading(name, true); }
    if (name === "browser") await focusGuest(w);
    await send(name, "main");
    await until(() => others().length === 0, "the empty window to close");
    await spreads([[...USUAL.filter((p) => p !== name), name]], "moving " + name + " back");
    await kept(name, name + " home again");
    if (again) assert.ok((await reading(name)) < 2, name + " keeps its place coming home, not " + (await reading(name)) + " px off");
    await works(name);
    // Put back where it stood, for the next one.
    for (let n = USUAL.length - 1 - USUAL.indexOf(name); n > 0; n--) { await menuOf(page, name); await click("[data-pane-move=left]"); await page.locator("[data-pane-menu]").waitFor({ state: "detached" }); }
    await spreads([USUAL], name + " back in its place");
  }

  say("four windows that follow one another");
  for (const name of ["diff", "chat", "browser"]) await send(name, "out");
  await spreads([["review"], ["diff"], ["chat"], ["browser"]], "a window for each");
  const tabs = async () => (await homeOf("diff")).locator("[data-viewer-tab]").evaluateAll((all) => all.map((t) => (t.getAttribute("aria-selected") === "true" ? "*" : "") + t.textContent.trim()));
  const chatTitle = async () => (await homeOf("chat")).locator("#pane-chat [data-pane-heading]").innerText();
  const item = async (id) => {
    for (const label of await f("[data-chapter-label]").all()) {
      if (await f('[data-item-row="' + id + '"]').count()) break;
      if ((await label.getAttribute("aria-expanded")) !== "true") await label.click();
    }
    await click('[data-item-row="' + id + '"]');
  };
  const [diffs, chats] = [await homeOf("diff"), await homeOf("chat")];
  const first = { tabs: await tabs(), title: await chatTitle() };
  assert.deepEqual(first.tabs, ["*validate.js", "alerts.example.json"]);
  // Review leads, and the others follow.
  await item("cooldown");
  await until(async () => JSON.stringify(await tabs()) === '["*rules.js","rules.test.js"]', "the Diff to turn to the item");
  assert.match(await chatTitle(), /A rule that fires stays quiet/, "Chat turns to the item");
  assert.equal(await draft(), "", "each item has a draft of its own");
  await click("#pane-review [data-service-link]");
  await until(async () => (await guestUrl()) === origin + "/reports?team=fleet#totals", "a page link to open in the Browser pane's window");
  await item("zero-threshold");
  await until(async () => JSON.stringify(await tabs()) === JSON.stringify(first.tabs), "the Diff to turn back");
  assert.deepEqual([await chatTitle(), await draft()], [first.title, "Half a question"], "and Chat with its draft");
  await click('#pane-review [data-excerpt-location][aria-label*="alerts.example"], #pane-review [data-excerpt-location]:has-text("alerts.example")');
  await until(async () => (await tabs())[1] === "*alerts.example.json", "a file link to open in the Diff's window");
  await click("#pane-review [data-service-link]");
  await until(async () => (await guestUrl()) === origin + "/settings/alerts", "the item's own page");
  // Words cited from Review are written about over Review, and land in Chat.
  await scrollTo("review", 0);
  const word = async (w, selector) => { const b = await w.locator(selector).first().boundingBox(); await w.mouse.dblclick(b.x + 40, b.y + 10); return w.evaluate(() => getSelection().toString()); };
  assert.equal(await word(page, "#pane-review [data-page-scroll] p"), "Imagine");
  await click("[data-pill-cite]");
  await f("[data-chat-citation] textarea").waitFor();
  assert.equal(await chats.locator("[data-chat-citation]").count(), 0, "the note is written where the words are");
  await page.keyboard.type("Why so?");
  await page.keyboard.press("Enter");
  await until(async () => /Half a question\s+Imagine\s*Why so\?/.test(await draft()), "the citation to join the draft in Chat's window");
  await until(() => chats.evaluate(() => document.activeElement?.matches("[data-chat-editor]")), "the keyboard to go to Chat");
  await shot(chats, "cited");
  // And from the others back to Review.
  await chats.locator("[aria-label='Send to private chat']").click();
  written = "";
  await until(async () => (await draft()) === written, "the message to leave the editor");
  await scrollTo("review", 1200);
  await chats.locator("[data-chat-user] button").filter({ hasText: "Imagine" }).click();
  await until(() => page.evaluate(() => document.querySelector("#pane-review [data-page-scroll]").scrollTop < 400), "a citation pressed in Chat to show its words in Review");
  const approval = f("#pane-review [data-file-aside]").filter({ has: page.locator('[data-diff-open="config/alerts.example.json"]') });
  assert.doesNotMatch(await approval.innerText(), /File inspected/);
  await diffs.locator("[data-approve-file]").click();
  await until(async () => /File inspected/.test(await approval.innerText()), "a file approved in the Diff's window to show it in Review");
  await diffs.keyboard.press("j");
  await until(async () => (await f("[data-item-row][aria-current]").getAttribute("data-item-row")) !== "zero-threshold", "J in the Diff's window to turn the page");
  assert.doesNotMatch(await chatTitle(), new RegExp(first.title.split("\n")[0]), "in every window");
  await diffs.keyboard.press("k");
  await until(async () => (await f("[data-item-row][aria-current]").getAttribute("data-item-row")) === "zero-threshold", "and K to turn it back");
  // The toggles in the main window work a pane wherever it lives. The Browser's page comes back too: verify:pane-drags looks at what it brings.
  for (const name of ["diff", "chat", "browser"]) {
    const has = others().length;
    await click(`[data-pane-toggle=${name}]`);
    await until(() => others().length === has - 1, name + "'s window to close with its only pane");
    assert.equal(await f(`[data-pane-toggle=${name}]`).getAttribute("aria-pressed"), "false");
    await click(`[data-pane-toggle=${name}]`);
    await until(async () => others().length === has && (await homeOf(name)) !== page, name + " to open in a window again");
  }
  await spreads([["review"], ["diff"], ["chat"], ["browser"]], "the toggles");

  say("two panes in one window, side by side and by turns");
  // Chat alone in a window, and the Diff sent in after it.
  {
    const labels = (await menuOf(await homeOf("diff"), "diff")).map(({ label }) => label);
    assert.deepEqual(labels.toSorted(), ["Move to main window", "Move to the window with Browser", "Move to the window with Chat"], "every other window is named by what it holds");
    await (await homeOf("diff")).keyboard.press("Escape");
  }
  const pair = await homeOf("chat");
  assert.equal(await send("diff", "Move to the window with Chat"), pair);
  await spreads([["review"], ["browser"], ["chat", "diff"]], "the Diff joining Chat");
  await native(pair, (window) => window.setContentSize(1000, 640));
  const widths = () => pair.evaluate(() => ["chat", "diff"].map((name) => Math.round(document.getElementById("pane-" + name).getBoundingClientRect().width)));
  await until(async () => (await widths()).reduce((a, b) => a + b) > 900, "the panes to fill the window");
  assert.deepEqual((await menuOf(pair, "diff")).map(({ label, off }) => [label, off]), [["Move left", false], ["Move right", true], ["Move to new window", false], ["Move to main window", false], ["Move to the window with Browser", false]]);
  await shot(pair, "pair-menu");
  await pair.locator("[data-pane-move=left]").click();
  await spreads([["review"], ["browser"], ["diff", "chat"]], "Move left in a pane window");
  await works("diff");
  await works("chat");
  await shot(pair, "pair");
  await shot(page, "main-beside");
  const handle = pair.locator("[role=separator][aria-label='Chat width']");
  const [before, grab] = [await widths(), await handle.boundingBox()];
  await pair.mouse.move(grab.x + grab.width / 2, grab.y + 200);
  await pair.mouse.down();
  await pair.mouse.move(grab.x + grab.width / 2 - 60, grab.y + 200, { steps: 5 });
  await pair.mouse.up();
  await until(async () => (await widths())[0] === before[0] + 60, "the resize handle to follow the pointer by 60 px from " + JSON.stringify([before, await widths()]));
  assert.equal((await widths())[1], before[1] - 60, "the leftmost pane gives what the other takes");
  await native(pair, (window) => window.setContentSize(420, 640));
  const pager = pair.locator("[data-pane-strip] [data-pane-pager]");
  await pager.waitFor();
  const seen = () => pair.evaluate(() => ["diff", "chat"].filter((name) => { const r = document.getElementById("pane-" + name).getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; }));
  const turned = (name, at) => until(async () => JSON.stringify(await seen()) === JSON.stringify([name]) && (await pager.innerText()) === at, "a narrow window to show " + name + " alone");
  await turned("chat", "2 / 2");
  await shot(pair, "pager");
  await pager.locator("[aria-label='Previous pane']").click();
  await turned("diff", "1 / 2");
  await pager.locator("[aria-label='Next pane']").click();
  await turned("chat", "2 / 2");
  const least = await native(pair, (window) => { window.setContentSize(100, 100); return window.getSize(); });
  assert.deepEqual(least, [380, 400], "a window can only be made so small");
  await native(pair, (window) => window.setContentSize(1000, 640));
  await pager.waitFor({ state: "detached" });

  say("keys, menus and dialogs in a pane window");
  // Review has the most to open, so it takes a window, and the Browser pane keeps the main one company.
  await send("browser", "main");
  const desk = await send("review", "out");
  await native(desk, (window) => window.setContentSize(900, 700));
  await spreads([["browser"], ["review"], ["diff", "chat"]], "Review in a window of its own");
  const only = async (selector, what, at = desk) => {
    await at.locator(selector).first().waitFor();
    for (const w of [page, ...others()]) if (w !== at) assert.equal(await w.locator(selector).count(), 0, what + " opens in its pane's window alone");
  };
  // A tooltip.
  await desk.locator("[data-item-outline]").hover();
  await only("[data-slot=tooltip-content]", "a tooltip");
  await desk.mouse.move(450, 400);
  await desk.locator("[data-slot=tooltip-content]").waitFor({ state: "detached" });
  // A popover, closed by Escape and by a press outside it.
  for (const close of [() => desk.keyboard.press("Escape"), () => desk.mouse.click(700, 12)]) {
    await desk.locator(grip("review")).click();
    await only("[data-pane-menu=review]", "a menu");
    await close();
    await desk.locator("[data-pane-menu]").waitFor({ state: "detached" });
  }
  // A select, in the window that has the Diff.
  const picker = pair.locator("[data-tab-picker]"), options = pair.locator("[data-slot=select-content]");
  for (const close of [() => pair.keyboard.press("Escape"), () => pair.mouse.click(500, 12)]) {
    await picker.click();
    await options.waitFor();
    for (const w of [page, desk]) assert.equal(await w.locator("[data-slot=select-content][data-open]").count(), 0, "a select opens in its pane's window alone");
    await close();
    await options.waitFor({ state: "hidden" });
  }
  await picker.click();
  await shot(pair, "select");
  await options.locator("[role=option]").nth(1).click();
  await until(async () => (await tabs())[1].startsWith("*"), "a choice in the select to be taken");
  // Dialogs: the private note's and a file's history, each over the window it was asked for in.
  const note = desk.locator("[data-private-note]");
  const closes = [() => desk.keyboard.press("Escape"), () => desk.mouse.click(8, 400)];
  for (const close of closes) {
    await desk.locator("[data-item-note]").click();
    await only("[data-private-note]", "a dialog");
    if (close === closes[0]) await shot(desk, "dialog");
    await close();
    await note.waitFor({ state: "detached" });
  }
  await pair.locator("[data-file-history]").click();
  await only("[data-history]", "a file's history", pair);
  await shot(pair, "history");
  await pair.keyboard.press("Escape");
  await pair.locator("[data-history]").waitFor({ state: "detached" });
  // What belongs to the whole app opens in the main window, which comes forward with it.
  await native(page, (window) => { globalThis.forward = 0; const focus = window.focus.bind(window); window.focus = () => { globalThis.forward++; focus(); }; });
  await desk.locator("[data-item-run]").first().click();
  await f("[data-verify]").waitFor();
  assert.equal(await desk.locator("[data-verify]").count(), 0);
  await until(() => main(() => globalThis.forward > 0), "the main window to come forward with its dialog");
  await page.keyboard.press("Escape");
  await f("[data-verify]").waitFor({ state: "detached" });
  // The app's own keys.
  const current = () => f("[data-item-row][aria-current]").getAttribute("data-item-row");
  await desk.locator("#pane-review [data-page-scroll]").focus();
  await desk.keyboard.press("j");
  await until(async () => (await current()) !== "zero-threshold", "J");
  await desk.keyboard.press("k");
  await until(async () => (await current()) === "zero-threshold", "K");
  const sidebar = () => f("[data-slot=sidebar]").getAttribute("data-state").catch(() => "gone");
  const was = await sidebar();
  await desk.keyboard.press("ControlOrMeta+b");
  await until(async () => (await sidebar()) !== was, "Cmd+B to reach the main window's sidebar");
  await desk.keyboard.press("ControlOrMeta+b");
  await until(async () => (await sidebar()) === was, "and again");
  const stop = (w) => w.evaluate(() => { const el = document.activeElement; return el?.closest("[data-pane-window-footer]") ? "footer" : el?.closest("[id^=pane-]")?.id.slice(5) + (el?.closest("[data-verdict-bar]") ? " bar" : ""); });
  await desk.locator("#pane-review [data-page-scroll]").focus();
  const walk = [];
  for (let n = 0; n < 4; n++) { walk.push(await stop(desk)); await desk.keyboard.press("F6"); }
  assert.deepEqual(walk, ["review", "review bar", "footer", "review"], "F6 goes round this window and stays in it");
  await pair.locator("[data-viewer-body]").focus();
  await pair.keyboard.press("F6");
  assert.equal(await stop(pair), "chat", "F6 goes to the next pane in the same window");
  await pair.keyboard.press("F6");
  assert.equal(await stop(pair), "diff");
  // Text selected here is marked here.
  await scrollTo("review", 0);
  assert.equal(await word(desk, "#pane-review [data-page-scroll] p"), "Imagine");
  await desk.locator("[data-dive-pill]").waitFor();
  await desk.locator("[data-pill-comment]").click();
  const marks = (w) => w.evaluate(() => [...CSS.highlights.keys()]);
  await until(async () => (await marks(desk)).includes("comment"), "the words commented on to be marked in the window they are in");
  assert.deepEqual(await marks(page), [], "and not in the main one");
  await shot(desk, "marked");
  await desk.keyboard.press("Escape");

  say("the main window keeps a pane");
  {
    const moves = await menuOf(page, "browser");
    const to = moves.filter(({ id }) => !/^(left|right)$/.test(id));
    assert.ok(to.length >= 2 && to.every(({ off, why }) => off && why === "Keep one pane in the main window"), "the last pane in the main window can't leave, and says why: " + JSON.stringify(moves));
    await shot(page, "last-pane");
    await page.keyboard.press("Escape");
    assert.equal(await f("[data-pane-toggle=browser]").getAttribute("aria-disabled"), "true", "nor be closed");
  }

  say("a page in a pane window is contained");
  const hosts = () => main(({ webContents, BrowserWindow }) => webContents.getAllWebContents().filter((w) => w.getType() === "webview").map((w) => BrowserWindow.fromWebContents(w.hostWebContents)?.webContents.mainFrame.name ?? null));
  const prefsOf = (id) => main(({ webContents }, id) => {
    const guest = webContents.fromId(id), p = guest.getLastWebPreferences();
    return { preload: p.preload ?? null, node: p.nodeIntegration, sub: p.nodeIntegrationInSubFrames, isolated: p.contextIsolation, sandbox: p.sandbox, security: p.webSecurity, webview: p.webviewTag,
      partition: guest.session.storagePath?.includes("review-browser") ?? false, own: guest.session !== guest.hostWebContents.session };
  }, id);
  const CONTAINED = { preload: null, node: false, sub: false, isolated: true, sandbox: true, security: true, webview: false, partition: true, own: true };
  await send("review", "main");
  const web = await send("browser", "out");
  const webName = await frameName(web);
  // The other item's page came along as a tab. Both are in the window, and one is enough for the rest.
  await until(async () => JSON.stringify(await hosts()) === JSON.stringify([webName, webName]), "its window to hold both pages");
  await web.locator("[data-browser-tab]").filter({ hasText: "Reports" }).click();
  await web.keyboard.press("Delete");
  await until(async () => (await guests()) === 1 && (await guestUrl()) === origin + "/settings/alerts", "the one page left");
  assert.deepEqual(await prefsOf(await front()), CONTAINED);
  assert.deepEqual(await inGuest("[typeof require, typeof process, typeof window.reviewBrowser, typeof window.reviewVoice, typeof window.electron, typeof window.opener?.document, document.referrer]"),
    ["undefined", "undefined", "undefined", "undefined", "undefined", "undefined", ""]);
  const appPort = new URL(appOrigin).port;
  await main(({ webContents }, [id, port]) => {
    const guest = webContents.fromId(id);
    const seen = globalThis.seen = { errors: {}, frames: [], sent: [], served: false, requests: [], answered: 0 };
    guest.session.webRequest.onErrorOccurred(({ url, error }) => { seen.errors[url] = error; });
    // A server in the app's host is in a process nothing here can listen in, so what the pane's session sends is seen as it leaves.
    guest.session.webRequest.onSendHeaders(({ url }) => { seen.sent.push(url); });
    guest.on("will-frame-navigate", (event) => { if (!event.isMainFrame) seen.frames.push([event.url, event.defaultPrevented]); });
    const server = process._getActiveHandles().find((handle) => { try { return String(handle.address?.()?.port) === port && handle.listenerCount("request") > 0; } catch { return false; } });
    // A server in this process is asked what arrived as well.
    if (!server) return;
    seen.served = true;
    server.prependListener("request", (req) => seen.requests.push(req.url));
    server.prependListener("upgrade", (_req, socket) => { socket.on("close", () => { seen.answered += socket.bytesWritten; }); });
  }, [await front(), appPort]);
  const sees = () => main(() => globalThis.seen);
  const { served } = await sees();
  await web.evaluate(() => fetch("/pane?from=window"));
  if (served) assert.deepEqual((await sees()).requests.filter((url) => /from=/.test(url)), ["/pane?from=window"], "a request that arrives is seen to");
  await inGuest('fetch("/settings?from=pane").then(() => 1)');
  assert.ok((await sees()).sent.includes(origin + "/settings?from=pane"), "a request the pane sends is seen to");
  const fetched = [`http://127.0.0.1:${appPort}/pane?from=page`, `http://localhost:${appPort}/v1/ui/reviews?from=page`, `http://[::1]:${appPort}/?from=page`];
  const sockets = [`ws://127.0.0.1:${appPort}/?from=page`, `ws://localhost:${appPort}/?from=page`];
  await inGuest(`Promise.all(${JSON.stringify(fetched)}.map((url) => fetch(url, { mode: "no-cors" }).catch(() => 0)).concat(${JSON.stringify(sockets)}.map((url) => new Promise((done) => { new WebSocket(url).onclose = done; })))).then(() => 1)`);
  for (const url of [...fetched, ...sockets]) assert.equal((await sees()).errors[url], "net::ERR_BLOCKED_BY_CLIENT", "the pane cancelled " + url);
  const framed = `http://127.0.0.1:${appPort}/pane?from=frame`;
  await inGuest(`void document.body.append(Object.assign(document.createElement("iframe"), { id: "stray", src: ${JSON.stringify(framed)} }))`);
  assert.deepEqual(await until(async () => (await sees()).frames.find(([url]) => url === framed), "the frame to ask"), [framed, true], "a frame of the app is refused");
  await inGuest("document.querySelector('#stray').remove()");
  const urls = [`ws://127.0.0.1:${appPort}/?from=shared`];
  assert.deepEqual(await inGuest(`new Promise((done) => { const { port } = new SharedWorker("/worker.js"); port.onmessage = ({ data }) => done(data); port.postMessage(${JSON.stringify(urls)}); })`), ["closed"], "no socket from a worker opens");
  if (served) assert.equal((await sees()).answered, 0, "a worker's handshake gets no byte from the app");
  const noticed = async (what) => {
    await until(async () => /doesn't load/.test(await web.locator("[data-browser-notice]").innerText().catch(() => "")), what);
    await web.locator("[data-browser-notice] button").first().click();
  };
  const windows = () => main(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const count = await windows();
  await inGuest(`void (location.href = "http://127.0.0.1:${appPort}/pane?from=page")`);
  await noticed("the app by navigation to be refused");
  // The page knows the address of a pane window and the shape of its name. Neither gets it one.
  await inGuest(`void window.open("http://127.0.0.1:${appPort}/pane", "review-pane-${uuid}", "${place}")`);
  await noticed("a pane window asked for by a page to be refused");
  assert.deepEqual([await windows(), await guestUrl()], [count, origin + "/settings/alerts"], "no page opens a window");
  if (served) assert.deepEqual((await sees()).requests.filter((url) => /from=/.test(url)), ["/pane?from=window"], "nothing the page did reached the app");
  assert.deepEqual((await sees()).sent.filter((url) => new URL(url).port === appPort), [], "and the pane sent nothing to the app's port");
  assert.deepEqual(await inGuest(`Promise.all([navigator.permissions.query({ name: "geolocation" }).then(s => s.state), Notification.requestPermission(),
    navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "granted", () => "denied"), navigator.clipboard.readText().then(() => "read", (e) => e.name)])`), ["denied", "denied", "denied", "NotAllowedError"]);
  assert.deepEqual(await inGuest("[isSecureContext, typeof showOpenFilePicker, typeof showSaveFilePicker, typeof showDirectoryPicker]"), [true, "undefined", "undefined", "undefined"]);
  const type = async (text) => { const address = web.locator("[data-browser-address]"); await address.focus(); await sleep(80); await address.fill(text); await address.press("Enter"); };
  await type(appOrigin + "/pane");
  await until(async () => /revdoc itself/.test(await web.locator("[data-browser-notice][role=alert]").innerText()), "the address bar to refuse the app");
  await web.locator("[data-browser-address]").press("Escape");
  // A tag the pane did not make, put in this window's document, gets no more than it would in the main one.
  const partition = await web.locator("[data-browser-guest][data-active] webview").getAttribute("partition");
  writeFileSync(join(temp, "preload.js"), "addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.preloaded = 'yes'; });");
  const asksFor = [["persist:other", origin + "/settings"], ["", origin + "/settings"], [partition + "0", origin + "/settings"], [partition, appOrigin + "/pane"], [partition, "file:///etc/hosts"], [partition, origin + "/reports?stray"]];
  await native(web, (window) => {
    globalThis.strays = { asked: [], attached: [] };
    window.webContents.on("will-attach-webview", (event, _preferences, params) => { globalThis.strays.asked.push([params.partition ?? "", params.src, event.defaultPrevented]); });
    window.webContents.on("did-attach-webview", (_event, guest) => { globalThis.strays.attached.push(guest.id); });
  });
  await web.evaluate(([all, preload]) => {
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
  assert.deepEqual(strays.asked.map((a) => JSON.stringify(a)).sort(), asksFor.map(([partition, src], i) => JSON.stringify([partition, src, i < asksFor.length - 1])).sort(), "only the pane's partition on a page it may show attaches");
  assert.deepEqual([strays.attached.length, await guests()], [1, 2], "the refused tags have no page at all");
  await until(() => main(({ webContents }, id) => webContents.fromId(id).getURL().endsWith("/reports?stray") && !webContents.fromId(id).isLoading(), strays.attached[0]), "the stray page to load");
  assert.deepEqual(await prefsOf(strays.attached[0]), CONTAINED, "nothing the tag asked for is granted");
  assert.deepEqual(await main(({ webContents }, id) => webContents.fromId(id).executeJavaScript("[document.documentElement.dataset.preloaded ?? null, typeof require]"), strays.attached[0]), [null, "undefined"]);
  await web.evaluate(() => document.querySelectorAll("[data-stray]").forEach((view) => view.remove()));
  await until(async () => (await guests()) === 1, "the stray page to go");

  say("the page's own keys and menu act in its window");
  const mod = process.platform === "darwin" ? "meta" : "control";
  const strip = () => web.locator("[data-browser-tab]").count();
  const addressed = (w) => w.evaluate(() => document.activeElement?.matches("[data-browser-address]") === true);
  await focusGuest(web);
  await guestKey("l", [mod]);
  await until(() => addressed(web), "Cmd+L to reach this window's address bar");
  assert.equal(await addressed(page), false);
  await focusGuest(web);
  await guestKey("b", [mod]);
  await until(async () => (await sidebar()) !== was, "Cmd+B from a page in a pane window");
  await guestKey("b", [mod]);
  await until(async () => (await sidebar()) === was, "and again");
  await focusGuest(web);
  await guestKey("t", [mod]);
  await until(async () => (await strip()) === 2, "Cmd+T to open a tab here");
  await until(() => addressed(web), "the new tab to wait for an address");
  await type(origin + "/reports");
  await until(async () => (await guestUrl()) === origin + "/reports", "a page in the new tab");
  await shot(web, "browser-tabs");
  const popup = async (selector) => {
    const spot = await inGuest(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [Math.round(box.x + 6), Math.round(box.y + box.height / 2)]; })()`);
    await main(({ webContents }, [id, [x, y]]) => { globalThis.menus = []; for (const type of ["mouseDown", "mouseUp"]) webContents.fromId(id).sendInputEvent({ type, x, y, button: "right", clickCount: 1 }); }, [await front(), spot]);
    return until(() => main(() => globalThis.menus[0]), "a menu on " + selector);
  };
  assert.equal((await popup("#alerts")).over, await native(web, (window) => window.id), "the page's menu opens over its own window");
  // The tabs go where their pane goes, and come back with it.
  await send("browser", "main");
  assert.equal(await f("[data-browser-tab]").count(), 2, "both tabs come to the main window");
  await until(async () => (await guestUrl()) === origin + "/reports", "the page in front");
  assert.deepEqual(await hosts(), ["", ""].slice(0, (await hosts()).length), "and the main window holds them");
  const back = await send("browser", "out");
  assert.equal(await back.locator("[data-browser-tab]").count(), 2);
  await until(async () => (await guestUrl()) === origin + "/reports", "the page in front");
  await back.locator("[data-browser-tab]").first().click();
  await until(async () => (await guestUrl()) === origin + "/settings/alerts", "the other tab's page");
  await focusGuest(back);
  await guestKey("w", [mod]);
  await until(async () => (await back.locator("[data-browser-tab]").count()) === 0, "Cmd+W to close a tab and not the window");
  assert.equal(back.isClosed(), false);
  // F6 from inside the page goes to the pane beside it.
  assert.equal(await send("diff", "Move to the window with Browser"), back);
  await focusGuest(back);
  await guestKey("F6");
  await until(async () => (await stop(back)) === "diff", "F6 to leave the page for the Diff beside it");
  await back.keyboard.press("F6");
  await until(() => inGuest("document.hasFocus()"), "and to come back to the page");

  say("closing a window brings its panes home");
  await spreads([["review"], ["browser", "diff"], ["chat"]], "before the window closes");
  await focusGuest(back);
  for (const name of USUAL) { const w = await homeOf(name); await w.evaluate((name) => { document.getElementById("pane-" + name).dataset.mark = "same"; }, name); }
  await native(back, (window) => window.close());
  await spreads([["review", "browser", "diff"], ["chat"]], "closing a window by its button");
  for (const name of ["browser", "diff", "review"]) {
    assert.equal(await page.evaluate((name) => document.getElementById("pane-" + name).dataset.mark, name), "same", name + " is the element it was");
    await works(name);
  }
  assert.deepEqual([await main(() => globalThis.gone), issues], [[], []], "nothing crashed");

  say("what a pane window may be and do");
  const lone = await homeOf("chat");
  assert.deepEqual(await native(lone, (window) => {
    const p = window.webContents.getLastWebPreferences();
    return { preload: p.preload ?? null, node: p.nodeIntegration, sub: p.nodeIntegrationInSubFrames, worker: p.nodeIntegrationInWorker, isolated: p.contextIsolation, sandbox: p.sandbox, security: p.webSecurity,
      insecure: p.allowRunningInsecureContent ?? false, webview: p.webviewTag, min: window.getMinimumSize(),
      over: window.isAlwaysOnTop(), opacity: window.getOpacity(), can: [window.isClosable(), window.isFocusable(), window.isMovable(), window.hasShadow()] };
  }), { preload: null, node: false, sub: false, worker: false, isolated: true, sandbox: true, security: true, insecure: false, webview: true, min: [380, 400], over: false, opacity: 1, can: [true, true, true, true] });
  assert.equal(await main(({ BrowserWindow, session }, name) => BrowserWindow.getAllWindows().find((w) => w.webContents.mainFrame.name === name).webContents.session === session.defaultSession, await frameName(lone)), true, "it is in the app's own session");
  assert.deepEqual(await lone.evaluate(() => [typeof require, typeof process, typeof window.reviewBrowser, typeof window.reviewVoice, typeof window.reviewPanes, document.scripts.length, document.compatMode]),
    ["undefined", "undefined", "undefined", "undefined", "undefined", 0, "CSS1Compat"], "it has no way to the main process and no script of its own");
  assert.equal(await main(() => globalThis.throttled), false, "the main window draws at full speed while another is open");
  await main(() => { globalThis.opened = []; });
  await lone.evaluate(([origin, name, place]) => {
    const link = Object.assign(document.createElement("a"), { href: "https://example.com/docs", target: "_blank", textContent: "x" });
    document.body.append(link); link.click(); link.remove();
    window.open(origin + "/pane", name, place);
    window.open(origin + "/", "_blank");
    window.open("file:///etc/hosts");
    location.href = "https://example.com/away";
  }, [appOrigin, "review-pane-" + uuid, place]);
  await until(() => main(() => globalThis.opened.length > 0), "a link to reach the system browser");
  await sleep(300);
  assert.deepEqual(await main(() => globalThis.opened), ["https://example.com/docs"], "a link from a pane window goes where one from the main window does");
  assert.deepEqual([await windows(), lone.url()], [2, appOrigin + "/pane"], "and it opens no window and goes nowhere");
  await lone.evaluate(() => { window.still = true; });
  for (const to of ["/", "/pane?again", "reload"]) {
    await lone.evaluate((to) => { if (to === "reload") location.reload(); else location.href = to; }, to);
    await sleep(200);
    assert.deepEqual([lone.url(), await lone.evaluate(() => window.still)], [appOrigin + "/pane", true], "not to " + to);
  }
  // Playwright holds its locators back after a refused navigation, so the window itself is asked whether it still has its pane.
  assert.equal(await lone.evaluate(() => document.querySelector("#pane-chat [data-chat-editor]").checkVisibility()), true);
  // Were something other than its page to load it again, what the app drew in it would be gone, so the window closes and its pane comes home.
  await native(lone, (window) => window.webContents.reload());
  await spreads([["review", "browser", "diff", "chat"]], "a pane window loading again");
  await works("chat");
  await until(() => main(() => globalThis.throttled === true), "the main window to be throttled as usual once it is alone");

  say("hidden with the workspace, and back with the review");
  const chatWindow = await send("chat", "out");
  await native(chatWindow, (window) => window.setBounds({ x: 120, y: 140, width: 560, height: 520 }));
  await until(() => saved(seed.review).paneWindows?.[1]?.bounds?.width === 560, "where the window was put to be saved");
  const put = saved(seed.review).paneWindows;
  const shows = (w) => native(w, (window) => window.isVisible());
  await click("[data-activity-open]");
  await click("[data-all-comments]");
  await until(async () => !(await shows(chatWindow)), "the window to hide with the workspace");
  await item("zero-threshold");
  await until(() => shows(chatWindow), "and to show with it");
  await works("chat");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Home", exact: true }).first().click();
  await until(() => others().length === 0, "leaving the review to close its window");
  const card = '[data-review-card="' + seed.review + '"] [data-card-open]';
  await click(card);
  /** A page that starts again opens on the review it left, or on Home with the review there to choose. */
  const reopen = async () => {
    await page.locator("[data-review-panel-head], " + card).first().waitFor();
    if (await page.locator(card).count()) await page.locator(card).click();
  };
  // Choosing an item from All comments closed the Diff, as it always has.
  await spreads([["review", "browser"], ["chat"]], "opening the review again");
  await click("[data-pane-toggle=diff]");
  await spreads([["review", "browser", "diff"], ["chat"]], "the Diff opening where it was");
  const restored = await native(await homeOf("chat"), (window) => ({ ...window.getBounds(), visible: window.isVisible() }));
  assert.deepEqual(restored, { x: 120, y: 140, width: 560, height: 520, visible: true }, "the window stands where it was left");
  await works("chat");

  say("a main window that loads again leaves nothing behind");
  await send("browser", "Move to the window with Chat");
  await until(() => guestUrl(), "a page in the pane window");
  await main(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().endsWith("/pane")); window.webContents.reload(); });
  await until(() => others().length === 0, "the window drawn by the page that went to go with it");
  await reopen();
  await spreads([["review", "diff"], ["chat", "browser"]], "the main window loading again");
  await until(async () => (await windows()) === 2 && (await guests()) === 1, "no window and no page left over");
  await works("chat");

  say("quitting with a pane window open");
  // The last words typed are in a pane window, and are asked for before the app goes.
  await send("review", "Move to the window with Chat and Browser");
  const last = await homeOf("review");
  await last.locator("#pane-review [data-comments-new] textarea").click();
  await last.keyboard.press("End");
  await last.keyboard.type(", and more");
  const ended = new Promise((done) => child.once("exit", (code, signal) => done([code, signal])));
  await quit();
  assert.deepEqual(await ended, [0, null], "the app ends cleanly");
  // A server in the app's host outlives this quit, with the application it ran, and the app that starts here attaches to it.
  await start();
  await reopen();
  await spreads([["diff"], ["chat", "browser", "review"]], "starting the app again");
  assert.equal(await (await homeOf("review")).locator("#pane-review [data-comments-new] textarea").inputValue(), "Half a comment, and more", "nothing typed was lost");

  say("moves that overtake one another");
  for (const name of ["chat", "browser", "review"]) await send(name, "main");
  const pages = () => until(async () => (await windows()) === 1 + others().length && (await Promise.all(others().map(order))).every((panes) => panes.length), "no window without a pane");
  /** Takes a move from a pane's menu as fast as the menu is drawn, with no wait for the window it asks for. */
  const quick = (w, name, times = 1, to = "out") => w.evaluate(async ([name, times, to]) => {
    for (let n = 0; n < times; n++) {
      const grip = document.querySelector("[data-pane-grip=" + name + "]");
      if (!grip) return;
      grip.click();
      let move;
      for (let i = 0; i < 50 && !(move = document.querySelector("[data-pane-menu=" + name + "] [data-pane-move=" + to + "]")); i++) await new Promise((done) => setTimeout(done, 4));
      // With the other gone first, a pane alone in its window has no such move, and its menu is put away again.
      (move ?? grip).click();
    }
  }, [name, times, to]);
  await quick(page, "chat", 2);
  await until(async () => (await homeOf("chat")) !== page, "Chat in its window");
  await sleep(500);
  assert.equal(await windows(), 2, "a pane sent out twice has one window");
  const both = await send("diff", "Move to the window with Chat");
  await quick(both, "chat");
  await quick(both, "diff");
  await until(async () => (await homeOf("chat")) !== (await homeOf("diff")), "the two to part");
  await sleep(500);
  await pages();
  assert.equal(await windows(), 3, "two panes sent out of one window at once leave no empty one");
  // A window closed in the instant another is asked for is gone before its page can say so.
  for (const name of ["chat", "diff"]) if ((await homeOf(name)) !== page) await send(name, "main");
  const under = await send("chat", "out");
  await send("diff", "Move to the window with Chat");
  await Promise.all([quick(under, "diff").catch(() => {}), native(under, (window) => window.close())]);
  await until(async () => (await Promise.all(USUAL.map((name) => homeOf(name).catch(() => null)))).every(Boolean), "every pane to be in a window again");
  await pages();
  for (const name of USUAL) if ((await homeOf(name)) !== page) await send(name, "main");

  say("a closed window is let go");
  {
    const session = await app.context().newCDPSession(page);
    await session.send("HeapProfiler.enable");
    await session.send("Performance.enable");
    const documents = async () => {
      for (let n = 0; n < 2; n++) { await session.send("HeapProfiler.collectGarbage"); await sleep(120); }
      return (await session.send("Performance.getMetrics")).metrics.find((m) => m.name === "Documents").value;
    };
    const before = await documents();
    // Pressed by the page itself: a click of Playwright's keeps the document it was made in.
    for (let n = 0; n < 8; n++) {
      await quick(page, "chat");
      await until(async () => (await homeOf("chat")) !== page, "Chat in its window");
      await quick(await homeOf("chat"), "chat", 1, "main").catch(() => {});
      await until(() => others().length === 0, "Chat at home");
    }
    // A window's own timers hold it for some seconds after it closes.
    let now;
    await until(async () => (now = await documents()) <= before + 3, "the documents of eight closed windows to go", 20000).catch((error) => { throw new Error(error.message + ": " + before + " before, " + now + " after"); });
    await session.detach();
  }

  say("the keyboard stays in Chat when a question is sent");
  {
    const w = await send("chat", "out");
    const box = w.locator("#pane-chat [data-chat-editor]");
    await box.click();
    await w.keyboard.type(" and then?");
    await w.keyboard.press("Enter");
    await until(async () => (await box.innerText()).trim() === "", "the question to be sent");
    await until(() => w.evaluate(() => !!document.activeElement?.closest("[data-chat-editor]")), "the message box to have the keyboard again");
  }
  assert.deepEqual([await main(() => globalThis.gone), issues], [[], []], "nothing crashed");
  console.log("VERIFIED");
} catch (error) {
  await explain();
  throw error;
} finally {
  await finish();
}
