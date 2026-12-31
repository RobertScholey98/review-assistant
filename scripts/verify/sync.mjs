/** Two clients on one review: the built renderer, and a second one that writes through the service as a paired device
 * would. A proxy stands between the page and the server, so a check can cut the event stream and see what the page asks
 * for when it comes back. All stores and commits are disposable. The two parts share nothing, so they run at the same
 * time, each in a process of its own. SYNC_PART=marks or SYNC_PART=places runs one. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";
import { commit, git, initRepo, removeQuietly, tempDir, write } from "../lib/harness.mjs";
import { diagnostics, privateFixture } from "../lib/privateFixture.mjs";

const part = process.env.SYNC_PART;
if (!part) {
  const ends = await Promise.all(["marks", "places"].map((name) => new Promise((done) =>
    spawn(process.execPath, process.argv.slice(1), { stdio: "inherit", env: { ...process.env, SYNC_PART: name } }).on("exit", (code) => done(code ?? 1)))));
  process.exit(Math.max(...ends));
}
assert.ok(part === "marks" || part === "places", "SYNC_PART is marks or places");

const temp = tempDir("verify-sync-");
for (const key of Object.keys(process.env)) if (key.startsWith("GIT_")) delete process.env[key];
process.env.GIT_CONFIG_GLOBAL = join(temp, "gitconfig");
process.env.GIT_CONFIG_NOSYSTEM = "1";
const app = await privateFixture(join(temp, "home"));
const service = app.server.service;

const EVENTS = "/v1/ui/events";
/** Every request the page made, with the ID its event streams offered. */
let asked = [];
/** Whether the event stream can be reached, and an ID to offer in place of the page's own. */
let reachable = true;
let forged = null;
/** What becomes of a read of a file's diff: how long it is held, and whether it fails. */
let diffHeld = 0;
let diffFails = false;
/** What a read of the marks waits for, what the answer to a mark waits for, and whether that answer is lost. */
let marksGate = null;
let answerGate = null;
let answersLost = false;
const streams = new Set();
const proxy = createServer((req, res) => {
  const stream = req.url === EVENTS;
  const diff = req.url.includes("/diff?");
  const marks = req.url.endsWith("/workspace");
  if ((stream && !reachable) || (diff && diffFails)) return void res.destroy();
  asked.push({ method: req.method, path: req.url, from: req.headers["last-event-id"] ?? null });
  const headers = { ...req.headers, host: new URL(app.origin).host };
  if (headers.origin) headers.origin = app.origin;
  if (stream && forged !== null) headers["last-event-id"] = forged;
  const forward = () => {
    if (res.destroyed) return;
    const onward = request(app.origin + req.url, { method: req.method, headers }, (answer) => {
      if (marks && req.method === "POST" && answersLost) return void answer.resume().on("end", () => res.destroy());
      const give = () => {
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      };
      if (marks && req.method === "POST" && answerGate) void answerGate.promise.then(give);
      else give();
    });
    onward.on("error", () => res.destroy());
    res.on("close", () => onward.destroy());
    req.pipe(onward);
  };
  res.on("close", () => streams.delete(res));
  if (stream) streams.add(res);
  if (diff && diffHeld) setTimeout(forward, diffHeld);
  else if (marks && req.method === "GET" && marksGate) void marksGate.promise.then(forward);
  else forward();
});
await new Promise((done) => proxy.listen(0, "127.0.0.1", done));
const cut = () => { reachable = false; for (const res of streams) res.destroy(); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1480, height: 920 }, reducedMotion: "reduce" });
page.setDefaultTimeout(10_000);
const { wait, click, find, check, errors, report, shot } = diagnostics(page, process.argv[2], "sync-" + part);
const same = (label, observed, expected) => check(label, isDeepStrictEqual(observed, expected), observed);
const gone = (selector) => find(selector).waitFor({ state: "detached" });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const until = async (what, test) => {
  for (let i = 0; i < 100; i++) {
    if (await test()) return;
    await pause(100);
  }
  throw new Error("Timed out waiting for " + what);
};
/** Compares once what `read` answers has come to `expected`, or after five seconds whatever it answers then. */
const comes = async (label, read, expected) => {
  let observed = await read();
  for (let i = 0; i < 50 && !isDeepStrictEqual(observed, expected); i++) {
    await pause(100);
    observed = await read();
  }
  same(label, observed, expected);
};
try {
  const repo = initRepo(join(temp, "app"));
  const long = (changed) => Array.from({ length: 400 }, (_, i) => "export const v" + (i + 1) + " = " + (changed.includes(i + 1) ? 2 : 1) + ";").join("\n") + "\n";
  write(repo, "src/long.ts", long([]));
  write(repo, "src/other.ts", "export const other = 1;\n");
  const old = (first, gone) => ["export const first = " + first + ";", ...gone, "export const last = 1;"].join("\n") + "\n";
  write(repo, "src/old.ts", old(1, Array.from({ length: 160 }, (_, i) => "export const gone" + i + " = 1;")));
  commit(repo, "Start");
  git(repo, "checkout", "-qb", "feature");
  write(repo, "src/long.ts", long([5, 350]));
  write(repo, "src/other.ts", "export const other = 2;\n");
  write(repo, "src/old.ts", old(2, []));
  commit(repo, "Change");
  const author = await app.create(repo, "Two devices");
  const { id } = author;
  await app.publish(author, [{ n: 1, title: "Values", blurb: "Three files." }], {
    alpha: { chapter: 1, title: "Raise v350", summary: "The long file.", files: ["src/long.ts"],
      excerpts: [{ file: "src/long.ts", caption: "The last change", before: "export const v350 = 1;", after: "export const v350 = 2;" }] },
    beta: { chapter: 1, title: "Raise the other", summary: "The other file.", files: ["src/other.ts"],
      excerpts: [{ file: "src/other.ts", caption: "The only change", before: "export const other = 1;", after: "export const other = 2;" }] },
    gamma: { chapter: 1, title: "Drop the old values", summary: "The old file.", files: ["src/old.ts"],
      excerpts: [{ file: "src/old.ts", caption: "The first line", before: "export const first = 1;", after: "export const first = 2;" }] },
  });
  const done = (result) => { assert.equal(result.ok, true, JSON.stringify(result)); return result.data; };
  const mark = async (value) => done(await service.mark(id, value));
  const phone = (place) => done(service.savePosition(id, "phone", place));
  const positions = () => app.ui.call("GET", "/v1/ui/reviews/" + id + "/positions");
  const mine = async () => (await positions()).find((position) => position.mine) ?? null;
  const reads = (suffix) => asked.filter((r) => r.method === "GET" && r.path === "/v1/ui/reviews/" + id + suffix).length;
  const noted = (name) => find("[data-item-note]").getAttribute("aria-pressed").then((pressed) => pressed === name);
  const body = () => page.evaluate(() => {
    const pane = document.querySelector("[data-viewer-body]");
    const controls = pane.querySelector("[data-inspection-controls]");
    const at = pane.getBoundingClientRect().top + Math.max((controls?.offsetHeight ?? 0) + 8, pane.clientHeight / 3);
    const row = [...pane.querySelectorAll("[data-new]")].find((r) => r.getBoundingClientRect().bottom > at + 1);
    return { top: pane.scrollTop, line: row ? Number(row.dataset.new) : null };
  });

  await page.goto(app.server.url.replace(app.origin, "http://127.0.0.1:" + proxy.address().port));
  await click('[data-review-card="' + id + '"] [data-card-open]');
  await wait("[data-chapter-label]");
  await pause(1500);
  same("Opening a review writes no position", await positions(), []);
  if (await find("[data-chapter-label]").getAttribute("aria-expanded") !== "true") await click("[data-chapter-label]");
  await click('[data-item-row="alpha"]');
  await wait('[data-item-page="alpha"] h1');
  await until("the item's position", async () => (await mine())?.place?.item === "alpha");
  await pause(1500);

  /** Whether the page lets the app close without asking. */
  const closes = () => page.evaluate(() => {
    const answers = [];
    window.dispatchEvent(new CustomEvent("review:prepare-close", { detail: answers }));
    return Promise.all(answers).then((all) => all.every(Boolean));
  });

  const marks = async () => {
    // The second client's marks.
    asked = [];
    await mark({ kind: "note", item: "alpha", value: "Check the lock." });
    await until("the note", () => noted("true"));
    same("A note made elsewhere shows, and only the marks were read for it", [reads(""), reads("/workspace")], [0, 1]);
    asked = [];
    await click('[data-item-row="beta"]');
    await wait('[data-item-page="beta"] h1');
    await pause(1200);
    same("The page's own read mark costs one read of the marks", [asked.filter((r) => r.method === "POST" && r.path.endsWith("/workspace")).length, reads("/workspace")], [1, 1]);
    asked = [];
    await mark({ kind: "read", item: "beta", value: false });
    await until("the marks", () => reads("/workspace") > 0);
    await pause(600);
    same("An item marked unread elsewhere stays unread while it is open",
      [asked.filter((r) => r.method === "POST" && r.path.endsWith("/workspace")).length, (await app.ui.call("GET", "/v1/ui/reviews/" + id + "/workspace")).some((m) => m.kind === "read" && m.item === "beta")], [0, false]);

    // An open form keeps its words when the item under it changes.
    await mark({ kind: "park", item: "beta", value: true });
    await wait("[data-reminder-open]");
    await click("[data-reminder-open]");
    await find("[data-reminder-form] textarea").fill("Ask about the timeout.");
    await mark({ kind: "park", item: "beta", value: false });
    await gone("[data-parked-reminder]");
    same("A reminder being written outlives an unpark made elsewhere", await find("[data-reminder-form] textarea").inputValue(), "Ask about the timeout.");
    await click("[data-reminder-save]");
    await wait('[data-reminder-form] [role="alert"]');
    await click("[data-reminder-save]");
    await gone("[data-reminder-form]");
    await wait("[data-parked-reminder]");
    same("The second press parks it again", await find("[data-parked-reminder]").innerText().then((text) => text.includes("Ask about the timeout.")), true);

    // A click on Unpark takes back the reminder that the user saw, and not one they haven't.
    const parked = async () => done(await service.workspace(id)).find((m) => m.kind === "park" && m.item === "beta")?.reminder?.text ?? null;
    marksGate = Promise.withResolvers();
    await mark({ kind: "park", item: "beta", value: true, reminder: { reason: "later", text: "Written on the phone." } });
    await until("the marks to be asked for", () => asked.at(-1).path.endsWith("/workspace"));
    asked = [];
    await click('[aria-label="Unpark"]');
    await until("the refusal", () => asked.some((r) => r.method === "POST" && r.path.endsWith("/workspace")));
    await pause(300);
    same("Unpark leaves a reminder that the page hasn't read", await parked(), "Written on the phone.");
    marksGate.resolve();
    marksGate = null;
    await comes("The page then shows it", () => find("[data-parked-reminder]").innerText().then((text) => text.includes("Written on the phone.")), true);
    await click('[aria-label="Unpark"]');
    await gone("[data-parked-reminder]");
    same("Unpark takes it back once it has been seen", await parked(), null);

    // Taking a reminder away can be tried again when its answer was lost, though the reminder is gone by then.
    await mark({ kind: "park", item: "beta", value: true, reminder: { reason: "later", text: "Take this away." } });
    await comes("A reminder to take away", () => find("[data-parked-reminder]").innerText({ timeout: 500 }).then((text) => text.includes("Take this away."), () => false), true);
    await click("[data-reminder-open]");
    answersLost = true;
    await click("[data-reminder-remove]");
    await wait('[data-reminder-form] [role="alert"]');
    await pause(500);
    answersLost = false;
    same("It is gone, and a close asks since the page had no answer", [await parked(), await closes()], [null, false]);
    await click('[data-reminder-form] button:text-is("Cancel")');
    await gone("[data-reminder-form]");
    // Also when the user left the review meanwhile.
    await click("[data-title-home]");
    await click('[data-review-card="' + id + '"] [data-card-open]');
    await wait('[data-item-page="beta"] h1');
    await click("[data-reminder-open]");
    await click("[data-reminder-remove]");
    await gone("[data-reminder-form]");
    same("The second try has one, and a close asks nothing", [await parked(), await closes()], [null, true]);
    await click('[aria-label="Unpark"]');
    await gone("[data-parked-reminder]");
    answersLost = true;
    await click('[aria-label="Park for later"]');
    await wait("[data-reminder-open]");
    await until("the park to count as unanswered", async () => !(await closes()));
    answersLost = false;
    await click("[data-reminder-open]");
    await wait("[data-reminder-form]");
    same("A park whose answer was lost offers no removal, since there was no reminder", await find("[data-reminder-remove]").count(), 0);
    await click('[data-reminder-form] button:text-is("Cancel")');
    await gone("[data-reminder-form]");
    await click('[aria-label="Unpark"]');
    await gone("[data-parked-reminder]");

    // A mark whose answer is long in coming holds up nothing else.
    await click('[data-item-row="alpha"]');
    await wait('[data-item-page="alpha"] h1');
    await mark({ kind: "read", item: "beta", value: false });
    await pause(600);
    answerGate = Promise.withResolvers();
    asked = [];
    await click('[data-item-row="beta"]');
    await wait('[data-item-page="beta"] h1');
    await until("the read mark to be sent", () => asked.some((r) => r.method === "POST" && r.path.endsWith("/workspace")));
    await mark({ kind: "note", item: "beta", value: "From the phone." });
    await comes("A note made elsewhere shows while the page's own mark has no answer", () => noted("true"), true);
    await pause(300);
    asked = [];
    answerGate.resolve();
    answerGate = null;
    await pause(500);
    same("The marks are read once more when it has one", reads("/workspace"), 1);

    // A note that was stored although its answer was lost can be saved again.
    await click("[data-item-note]");
    await find("[data-private-note] textarea").fill("From the desktop.");
    answersLost = true;
    await click("[data-save-note]");
    await wait('[data-private-note] [role="alert"]');
    await pause(500);
    answersLost = false;
    await click("[data-save-note]");
    await gone("[data-private-note]");
    same("Saving a note again after its answer was lost succeeds, and a close asks nothing",
      [done(await service.workspace(id)).find((m) => m.kind === "note" && m.item === "beta")?.value,
        await closes()],
      ["From the desktop.", true]);

    // A stream that was cut and comes back.
    await click('[data-item-row="alpha"]');
    await wait('[data-item-page="alpha"] h1');
    await pause(1500);
    cut();
    asked = [];
    await mark({ kind: "note", item: "alpha", value: "" });
    phone({ kind: "item", item: "beta" });
    await pause(1500);
    same("Nothing arrives while the stream is cut", [await noted("true"), await find("[data-continue-from]").count(), reads("/workspace")], [true, 0, 0]);
    reachable = true;
    await until("the note to go", async () => !(await noted("true")));
    await wait("[data-continue-from]");
    await pause(500);
    const resumed = asked.filter((r) => r.path === EVENTS);
    same("The page carries on from its last event and reads only what it missed",
      [resumed.length, /^[\w-]+\.\d+$/.test(resumed[0].from ?? ""), reads(""), reads("/workspace"), reads("/positions")], [1, true, 0, 1, 1]);
    await click("[data-continue-dismiss]");
    await gone("[data-continue-from]");

    // The same with an ID the server can't account for, as after a restart.
    cut();
    asked = [];
    forged = "another-run.7";
    await mark({ kind: "note", item: "alpha", value: "Back again." });
    reachable = true;
    await until("the note", () => noted("true"));
    await pause(500);
    same("After a reset the page reads everything again", [reads("") > 0, reads("/workspace") > 0, reads("/positions") > 0], [true, true, true]);
    forged = null;

    await click('[data-item-row="beta"]');
    await click("[data-title-home]");
    await until("the position left behind", async () => (await mine()).place?.item === "beta");
    same("Leaving a review writes where it was left", (await mine()).place, { kind: "item", item: "beta" });

    // Events were missed while no review was open, and the review is opened and left before its turn to be read came.
    await wait('[data-review-card="' + id + '"]');
    await pause(1500);
    cut();
    forged = "another-run.8";
    asked = [];
    reachable = true;
    await until("the stream", () => asked.some((r) => r.path === EVENTS));
    await click('[data-review-card="' + id + '"] [data-card-open]');
    await wait("[data-title-home]");
    await pause(700);
    await click("[data-title-home]");
    await wait('[data-review-card="' + id + '"]');
    asked = [];
    await pause(1000);
    same("A review that was open when its turn came is read once it has been left", reads(""), 1);
  };

  const places = async () => {
    // Where the page is reading. A file is the place once its lines are shown, however long they take.
    const place = async () => (await mine())?.place ?? null;
    const inLong = (line) => ({ kind: "file", path: "src/long.ts", line, item: "alpha" });
    const offers = () => find("[data-continue-from]").count();
    const back = async () => {
      await find("[data-page-scroll]").focus();
      await page.keyboard.press("Alt+ArrowLeft");
    };
    const wheel = async (by) => {
      const box = await find("[data-viewer-body]").boundingBox();
      const from = (await body()).top;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.wheel(0, by);
      await until("the file to scroll", async () => (await body()).top !== from);
      await until("the scrolled line", async () => (await place())?.line === (await body()).line);
      return body();
    };
    const take = async (to) => {
      phone(to);
      await wait("[data-continue-from]");
      await click("[data-continue]");
      await gone("[data-continue-from]");
    };
    diffHeld = 1500;
    await click("[data-excerpt-location]");
    await wait("[data-diff-loading]");
    await pause(700);
    same("A file that is still loading is not the place", await place(), { kind: "item", item: "alpha" });
    await wait("[data-viewer-body] [data-new]");
    diffHeld = 0;
    await comes("A cited line is the one written, though its file came late", place, inLong(350));
    same("The cited line is where the file stands", (await body()).line, 350);
    const up = await wheel(-2400);
    same("Scrolling the file is a move", [up.line < 350, await place()], [true, inLong(up.line)]);
    // Long enough after the wheel that the scroll to come can only be the button's.
    await pause(1200);
    await click('[aria-label="Previous change"]');
    await comes("A button of the panel that moves the file is a move", place, inLong(null));
    const resting = await wheel(2400);
    const before = await mine();
    same("The file rests in its middle", [resting.line > 50, before.place], [true, inLong(resting.line)]);

    // Where it is offered to go on, and how Back undoes that.
    phone(inLong(150));
    await wait("[data-continue-from]");
    await shot("offer", "The offer to continue");
    await pause(1500);
    same("An offer moves nothing, takes no focus and writes nothing",
      [await body(), await page.evaluate(() => !!document.activeElement?.closest("[data-continue-from]")), (await mine()).at], [resting, false, before.at]);
    await click("[data-continue]");
    await gone("[data-continue-from]");
    await comes("Taking it reveals the line and writes it", async () => [(await body()).line, await place()], [150, inLong(150)]);
    same("The page is then the newest", (await positions())[0].mine, true);
    await take(inLong(80));
    await comes("A second offer taken from there", async () => [(await body()).line, await place()], [80, inLong(80)]);
    await back();
    await comes("Back returns to the first offer's line, which is then the place", async () => [(await body()).line, await place()], [150, inLong(150)]);
    await back();
    await comes("Back again returns to where the user was, on the same item", async () => [Math.abs((await body()).top - resting.top) <= 2, await place()], [true, inLong(resting.line)]);

    // A place the other device has read past since is written again when the user goes back to it.
    await click("[data-overview-entry]");
    await wait("[data-overview]");
    await click('[data-item-row="alpha"]');
    await wait('[data-item-page="alpha"] h1');
    await comes("The item is the place", place, { kind: "item", item: "alpha" });
    phone({ kind: "item", item: "beta" });
    await wait("[data-continue-from]");
    await click("[data-overview-entry]");
    await wait("[data-overview]");
    await click('[data-item-row="alpha"]');
    await wait('[data-item-page="alpha"] h1');
    await comes("Going back to it on purpose makes the page the newest again, and the offer goes",
      async () => [(await positions())[0].mine, await place(), await offers()], [true, { kind: "item", item: "alpha" }, 0]);

    // A dismissed offer stays dismissed when the review is opened again.
    phone({ kind: "item", item: "beta" });
    await wait("[data-continue-from]");
    await click("[data-continue-dismiss]");
    await gone("[data-continue-from]");
    await click("[data-title-home]");
    await wait('[data-review-card="' + id + '"]');
    await page.goto("about:blank");
    asked = [];
    await page.goto(app.server.url.replace(app.origin, "http://127.0.0.1:" + proxy.address().port));
    await click('[data-review-card="' + id + '"] [data-card-open]');
    await wait('[data-item-page="alpha"] h1');
    await until("the positions to be read", () => reads("/positions") > 0);
    await pause(400);
    same("A dismissed offer is not made again when the review is opened again", [(await positions())[0].mine, await offers()], [false, 0]);

    // A file that can't be read is nowhere to be. One that loads when asked again is.
    diffFails = true;
    await click('[data-item-row="beta"]');
    await wait('[data-item-page="beta"] h1');
    await click('[data-item-page="beta"] [data-excerpt-location]');
    await wait("[data-diff-failed]");
    await pause(700);
    same("A file that failed to load is not the place", await place(), { kind: "item", item: "beta" });
    diffFails = false;
    await click("[data-diff-failed] button");
    await comes("It is once it loads on another try", place, { kind: "file", path: "src/other.ts", line: null, item: "beta" });

    // An offer in another item's file, taken with this item's file open.
    await take(inLong(271));
    await wait('[data-item-page="alpha"] h1');
    await comes("An offer across items opens its file at its line", async () => [(await body()).line, await place()], [271, inLong(271)]);

    // An offer that opens no file, and Back to the file the user was in.
    await take({ kind: "item", item: "beta" });
    await wait('[data-item-page="beta"] h1');
    await comes("An offer of an item opens it", place, { kind: "item", item: "beta" });
    await back();
    await comes("Back from there returns to the file and its line", async () => [(await body().catch(() => null))?.line, await place()], [271, inLong(271)]);

    // A pinned file stays open beside the other item, and can be scrolled there. A decision being written in it is kept.
    await click("[data-viewer-pin]");
    await click("[data-approve-file]");
    await find("[data-direct-review] textarea").fill("Checked the callers.");
    await find("[data-direct-review] select").selectOption("limited");
    const start = await wheel(2400);
    await take({ kind: "item", item: "beta" });
    await wait('[data-item-page="beta"] h1');
    await pause(1200);
    const pinned = await wheel(2400);
    same("The pinned file moves while the other item is open", pinned.line > start.line, true);
    await back();
    await comes("Back returns a pinned file to its line too", async () => [(await body()).line, await place()], [start.line, inLong(start.line)]);
    const decision = () => Promise.all(["select", "textarea"].map((field) => find("[data-direct-review] " + field).inputValue()));
    same("The decision being written there is kept, and a close asks about it", [await decision(), await closes()], [["limited", "Checked the callers."], false]);
    await click("[data-pane-toggle=diff]");
    await gone("[data-viewer-body]");
    same("So it is while the panel is shut", await closes(), false);
    await click("[data-pane-toggle=diff]");
    await wait("[data-direct-review] textarea");
    same("And it is there when the panel is opened again", await decision(), ["limited", "Checked the callers."]);
    await find("[data-direct-review] textarea").fill("");
    same("With no reason written, a close asks nothing", await closes(), true);
    await click("[data-viewer-pin]");
    await take(inLong(271));
    await comes("The line to go on from", async () => [(await body()).line, await place()], [271, inLong(271)]);

    // The same after the review was closed and the page loaded again.
    const reopen = async (item) => {
      await click("[data-title-home]");
      await wait('[data-review-card="' + id + '"]');
      await page.goto("about:blank");
      asked = [];
      await page.goto(app.server.url.replace(app.origin, "http://127.0.0.1:" + proxy.address().port));
      await click('[data-review-card="' + id + '"] [data-card-open]');
      await wait('[data-item-page="' + item + '"] h1');
      await wait("[data-viewer-body] [data-new]");
      await until("the positions to be read", () => reads("/positions") > 0);
      await pause(400);
    };
    await take(inLong(80));
    await comes("A file offer moves the same file", async () => [(await body()).line, await place()], [80, inLong(80)]);
    await reopen("alpha");
    same("The review opens again at the line", (await body()).line, 80);
    await back();
    await comes("Back still returns to the line before the offer", async () => [(await body()).line, await place()], [271, inLong(271)]);
    phone(inLong(271));
    await reopen("alpha");
    same("No offer is made for the line that the review opens at", [(await positions())[0].mine, (await body()).line, await offers()], [false, 271, 0]);
    const heard = reads("/positions");
    phone({ kind: "file", path: "src/long.ts", line: 271, item: null });
    await until("the positions to be read", () => reads("/positions") > heard);
    await pause(400);
    same("Nor for the same line of the file with no item", await offers(), 0);
    await take(inLong(150));
    await comes("An offer taken before any move", async () => [(await body()).line, await place()], [150, inLong(150)]);
    await back();
    await comes("Back returns to the file that the review was left in", async () => [(await body()).line, await place()], [271, inLong(271)]);

    // The file's editor takes the place of its lines. Neither opening nor closing it is a move.
    const box = await find("[data-viewer-body]").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -600);
    await pause(250);
    await page.mouse.wheel(0, -600);
    await pause(150);
    const { line } = await body();
    await click("[data-edit-source]");
    await wait("[data-working-copy] textarea");
    await comes("A place that was due when the editor opened is the line read last", place, inLong(line));
    await pause(1200);
    phone({ kind: "item", item: "beta" });
    await wait("[data-continue-from]");
    const { at: written } = await mine();
    const close = async () => {
      await find("[data-working-copy] textarea").press("Escape");
      await wait("[data-viewer-body] [data-new]");
      await pause(1300);
    };
    await close();
    same("Closing the editor writes nothing and leaves the offer", [(await mine()).at, await offers(), (await body()).line], [written, 1, line]);
    await click("[data-edit-source]");
    await wait("[data-working-copy] textarea");
    await close();
    same("So does opening it and closing it at once", [(await mine()).at, await offers(), (await body()).line], [written, 1, line]);
    await click("[data-edit-source]");
    await wait("[data-working-copy] textarea");
    await click("[data-viewer-pin]");
    await close();
    same("So does pinning the file from its editor", [(await mine()).at, await offers(), (await body()).line], [written, 1, line]);
    await click("[data-viewer-pin]");
    phone({ kind: "item", item: "beta" });
    await wait("[data-continue-from]");
    await click("[data-continue-dismiss]");
    await gone("[data-continue-from]");

    // Inside a long deletion no line of the file is in view, so the page doesn't count as showing its first.
    await click('[data-item-row="gamma"]');
    await wait('[data-item-page="gamma"] h1');
    await click('[data-item-page="gamma"] [data-excerpt-location]');
    await comes("A file with a long deletion is opened", async () => (await place())?.path, "src/old.ts");
    await pause(1200);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    const { top } = await body();
    await page.mouse.wheel(0, -1500);
    await until("the file to scroll", async () => (await body()).top < top - 1000);
    await pause(1200);
    phone({ kind: "file", path: "src/old.ts", line: 1, item: "gamma" });
    await comes("Its first line is offered from there", offers, 1);
    await click("[data-continue-dismiss]");
    await gone("[data-continue-from]");
    await click('[data-item-row="alpha"]');
    await wait('[data-item-page="alpha"] h1');
    await click("[data-excerpt-location]");
    await comes("Back in the long file", place, inLong(350));

    // The panel's own button.
    await click("[data-pane-toggle=diff]");
    await comes("Closing the file panel at the foot goes back to the item", place, { kind: "item", item: "alpha" });
    await click("[data-pane-toggle=diff]");
    await comes("Opening it there is a move into its file", async () => [(await body().catch(() => null))?.line, await place()], [350, inLong(350)]);
  };

  await (part === "marks" ? marks : places)();
  same("Renderer exceptions", errors, []);
} catch (error) {
  await shot("error", "Sync failure").catch(() => {});
  throw error;
} finally {
  report();
  await browser.close();
  proxy.closeAllConnections();
  await new Promise((closed) => proxy.close(closed));
  await app.server.close();
  removeQuietly(temp);
}
