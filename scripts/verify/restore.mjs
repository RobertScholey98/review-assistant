/** Two independent private reviews. Only the provider and the elapsed time away are simulated. */
import { join } from "node:path";
import { chromium } from "playwright";
import { commit, git, initRepo, removeQuietly, tempDir, write } from "../lib/harness.mjs";
import { diagnostics, privateFixture } from "../lib/privateFixture.mjs";

const temp = tempDir("resume-reviews-");
const answers = new Map();
let app = await privateFixture(join(temp, "home"), bridge => {
  // Run receipts remain readable when the provider cannot return a live activity feed.
  bridge.activity = async () => ({ ok: false, error: { code: "unavailable", message: "Live activity is unavailable." } });
  bridge.answer = async (thread, run) => ({ ok: true, data: answers.get(run) ?? null });
});
const browser = await chromium.launch();
const page = await browser.newPage({ colorScheme: "dark", reducedMotion: "reduce", viewport: { width: 1440, height: 920 } });
page.setDefaultTimeout(9000);
const { find, check, click, wait, shot, report, errors } = diagnostics(page, process.argv[2], "restore");
const make = async (team, seconds, loseWriter = false) => {
  const repo = initRepo(join(temp, team));
  const line = n => "export const delay = " + n + ";";
  const file = "delay.ts";
  const filler = Array.from({ length: 105 }, (_, n) => "export const fleet" + n + " = " + (n * 3) + ";").join("\n");
  const set = n => {
    write(repo, file, line(n) + "\n" + filler + "\n");
    write(repo, "service.ts", "export const timeout = " + n * 2 + ";\n");
  };
  set(60);
  commit(repo, "Initial schedule");
  git(repo, "checkout", "-qb", "feature");
  set(seconds);
  commit(repo, "Revise timing for " + team);
  const target = await app.create(repo, team + " vehicle schedule");
  const run = app.bridge.statuses.get(target.thread).status.latestRunId;
  if (!loseWriter) answers.set(run, { kind: "text", text: "Review committed." });
  const caption = "Send reports every " + seconds + " seconds.";
  const explanation = "The service uses the same clock as the vehicle. ";
  await app.publish(target, [{ n: 1, title: team + " settings", blurb: "Reporting settings." }], {
    timing: { chapter: 1, title: team + " reporting interval", summary: caption,
      files: [file, "service.ts"], excerpts: [{ file, before: line(60), after: line(seconds), caption },
        { file: "service.ts", before: "export const timeout = 120;", after: "export const timeout = " + seconds * 2 + ";", caption: "Use two periods for the timeout." }],
      // Exercise real document scrolling even with the compact comment composer.
      why: "The service can tolerate one missed report before requesting an update. " +
        "If the next vehicle report arrives on time, the existing route estimate stays visible. " +
        "After two missed intervals the service asks the vehicle for a fresh position. " +
        "Changing only the vehicle interval would leave the service waiting on the old schedule." },
  }, { guide: { purpose: "Improve route estimates.", explainers: [{ id: "reports", title: "How late reports are detected",
    summary: explanation, body: Array.from({ length: 22 }, (_, i) => "Reading " + (i + 1) + ". " + explanation + "It waits two reporting periods before marking the data stale.").join("\n\n"),
    items: ["timing"], files: [file] }] } });
  if (loseWriter) {
    app.bridge.gone(target.thread);
    await app.server.service.pollAsks();
  }
  return target.id;
};
const reading = "[data-page-scroll]";
const panel = "[data-viewer-body]";
const draft = "[data-comments-new] textarea";
const notifications = "[data-notification-list]";
const go = async id => {
  await click("[data-title-home]:visible");
  await visit(id);
  await page.locator("[data-review-page]").waitFor({ state: "attached" });
};
const visit = async id => click('[data-review-card="' + id + '"] [data-card-open]');
const start = async name => {
  await wait("[data-chapter-label]");
  if (await find("[data-chapter-label]").getAttribute("aria-expanded") === "false") await click("[data-chapter-label]");
  await click('[data-item-row="timing"]');
  await find("[data-item-page] h1").getByText(name + " reporting interval").waitFor();
};
const settle = () => page.evaluate(async () => {
  await document.fonts.ready;
  await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
});
const esc = () => page.keyboard.press("Escape");
const input = "Ask the team about late reports before committing this.";
const secondDraft = "Should we use a shorter window for this fleet?";
const question = async (review, text) => {
  const response = await app.ui.call("POST", "/v1/ui/reviews/" + review + "/conversation", {
    about: { kind: "item", item: "timing" }, text, access: "read-only",
  });
  await app.server.service.idle();
  const thread = app.bridge.started.at(-1).thread;
  const run = app.bridge.statuses.get(thread).status.activeRunId;
  return { chain: response.chain, thread, run };
};
const answer = async (q, text) => {
  answers.set(q.run, { kind: "text", text });
  app.bridge.finish(q.thread);
  for (let i = 0; i < 3; i++) {
    await app.server.service.pollAsks();
    await app.server.service.idle();
  }
};
const nav = (id, patch) => app.ui.call(patch ? "POST" : "GET", "/v1/ui/reviews/" + id + "/navigation", patch);
const top = s => find(s).evaluate(el => el.scrollTop);
const scroll = async (s, position) => {
  await find(s).evaluate((el, y) => { el.scrollTop = y; }, position);
  await settle();
  return top(s);
};
let letter;
const expectWorkspace = async (label) => {
  await wait('[data-item-page="timing"] [data-item-summary]');
  await wait("[data-viewer-tabs]");
  await wait("[data-full-file] [data-row]");
  await wait(draft);
  await settle();
  const at = { text: await find(draft).inputValue(), code: await top(panel), prose: await top(reading),
    tabs: await page.locator("[data-viewer-tab]").count(), pinned: await find("[data-viewer-pin]").getAttribute("aria-pressed") };
  check(label + " · the two tabs, pin and draft belong to this review", at.tabs === 2 && at.text === input && at.pinned === "true", at);
  check(label + " · code and prose scroll positions restored", Math.abs(at.prose - letter.prose) < 6 && Math.abs(at.code - letter.code) < 6, { expected: letter, actual: at });
};
try {
  const north = await make("Northern", 20);
  const south = await make("Southern", 40);
  await page.goto(app.server.url);
  await visit(north);
  await start("Northern");
  await find(draft).fill(input);
  await click("[data-open-diffs]");
  await wait("[data-viewer-tabs]");
  await wait("[data-full-file] [data-row]");
  await click("[data-viewer-pin]");
  await settle();
  await find("[data-viewer-pin]").focus();
  await page.keyboard.press("a");
  await find(reading).focus();
  await page.keyboard.press("Shift+a");
  await page.locator("[data-item-page] h1").evaluate(title => {
    const selection = getSelection();
    selection.selectAllChildren(title);
  });
  await page.keyboard.press("a");
  await page.evaluate(() => getSelection().removeAllRanges());
  await settle();
  check("Source focus, Shift+A and a selected passage cannot approve the item",
    (await app.ui.view(north)).items[0].approval.state !== "approved" && await find("[data-item-page]").isVisible());
  letter = { prose: await scroll(reading, 178), code: await scroll(panel, 842) };
  check("The fixture has distinct non-zero scroll positions", letter.code > 500 && letter.prose > 40, letter);
  await shot("01", "Two files and an independently scrolled item before changing reviews");
  await go(south);
  await start("Southern");
  check("An identically named item in another review is independent", !await find(draft).inputValue() && !await find("[data-viewer]").count());
  await find(draft).fill(secondDraft);
  await go(north);
  await expectWorkspace("After switching through Home");
  await shot("02", "The pinned file, two tabs and item restored after switching through Home");
  await click("[data-explainer-open]");
  const details = "[data-explainer-scroll]";
  await wait(details);
  const before = await scroll(details, 280);
  check("Shared explanation has its own reading position", before > 100, before);
  await page.goto("about:blank");
  await app.server.service.idle();
  const saved = await nav(north);
  check("The persisted workspace includes the open explanation", saved.explainer?.id === "reports", saved.explainer);
  app = await app.restart();
  await page.goto(app.server.url);
  await visit(north);
  await wait(details);
  await settle();
  const after = await top(details);
  check("After service restart the open explanation restores its own position", Math.abs(before - after) < 6, { before, after });
  await shot("03", "The shared explainer is open at the same paragraph after a restart");
  await esc();
  await find(details).waitFor({ state: "hidden" });
  await expectWorkspace("After service restart");
  await click("[data-viewer-maximise]");
  await wait("[data-viewer]");
  await find("[data-review-page]").waitFor({ state: "hidden" });
  await go(south);
  await wait(draft);
  check("The second draft survived restart separately", await find(draft).inputValue() === secondDraft);
  const first = await question(north, "How often is the vehicle polled?");
  const next = await question(north, "How long does the service wait?");
  await answer(first, "Every 20 seconds.");
  await answer(next, "The service waits for 40 seconds.");
  const facts = async () => (await app.ui.view(north)).itemChains.filter(c => c.state === "waiting");
  check("Two separate replies await review", (await facts()).length === 2, [first.chain, next.chain]);
  await click("[data-notifications]");
  const replies = notifications + ' [data-notification="reply"]';
  const newest = "The service waits for 40 seconds.";
  const older = "Every 20 seconds.";
  const row = text => page.locator(replies).filter({ hasText: text });
  await row(newest).waitFor();
  await row(older).waitFor();
  const count = async () => Number(await find("[data-activity-unread]").innerText());
  const unread = await count();
  check("Activity shows two separate replies in time order, without handling controls",
    await page.locator(replies).count() === 2 && (await find(replies).innerText()).includes(newest) &&
    await page.locator(notifications + " button:not([data-notification-open], [role=tab])").count() === 0 &&
    await page.locator(replies + "[data-unread]").count() === 2 && unread >= 2);
  await shot("04", "Activity shows Northern’s separate replies above the Southern draft");
  const here = notifications + ' [data-activity-scope="current"]';
  const all = notifications + ' [data-activity-scope="all"]';
  check("All reviews shows one Replies group", await find(all).getAttribute("aria-selected") === "true" &&
    await page.locator(notifications + ' [data-activity-type="reply"]').count() === 1);
  await click(here);
  await find(notifications).getByText("No notifications for this review.").waitFor();
  check("This review excludes Northern’s replies without reading them", await count() === unread && !await page.locator(replies).count());
  await page.keyboard.press("ArrowLeft");
  await row(newest).waitFor();
  await row(newest).getByRole("button").focus();
  await page.keyboard.press("ArrowDown");
  check("Arrow keys move between events without reading them", await row(older).getByRole("button").evaluate(el => el === document.activeElement));
  await esc();
  check("Closing Activity leaves the count alone", await count() === unread);
  await click("[data-notifications]");
  await row(newest).getByRole("button").click();
  await find(notifications).waitFor({ state: "hidden" });
  await wait('[data-chain-seq="' + next.chain + '-2"]');
  check("The destination is readable even though its file was maximised",
    await find("[data-review-page]").isVisible() && await find("[data-viewer]").isVisible());
  await shot("05", "Following a notification opens its reply beside the pinned file");
  await page.keyboard.press("Alt+ArrowLeft");
  await wait(draft);
  check("Back after a notification detour restores the second draft", await find(draft).inputValue() === secondDraft);
  await click("[data-notifications]");
  await row(newest).waitFor();
  check("Only the opened event is read and both conversations are still waiting",
    await count() === unread - 1 && await row(newest).getAttribute("data-unread") === null &&
    await row(older).getAttribute("data-unread") === "true" && (await facts()).length === 2);
  await esc();
  await go(north);
  await wait("[data-viewer-maximise]");
  await settle();
  check("Returning from the detour preserves Northern’s maximised file and pin",
    !await find("[data-review-page]").isVisible() && await find("[data-viewer-pin]").getAttribute("aria-pressed") === "true");
  await click("[data-viewer-maximise]");
  await expectWorkspace("After restoring the maximised file");
  await page.goto("about:blank");
  const active = await nav(north);
  // Simulate a long absence by ageing only the last visit. Both questions and the later reply are real service events.
  await nav(north, { visit: { at: Date.now() - 19 * 60_000, keys: active.visit?.keys ?? [] }, _writtenAt: Date.now() + 10 });
  const last = await question(north, "Could an upload be missed?");
  await answer(last, "After one missed upload the next interval is still within the timeout.");
  app = await app.restart();
  await page.goto(app.server.url);
  await wait("[data-activity-unread]");
  check("Home restores the count before the bell is opened", await count() === 2);
  await visit(north);
  await wait("[data-activity-open]");
  await settle();
  check("An absence leaves the reader in the document with no catch-up dialog",
    !await page.locator("[role=dialog]:visible").count() && (await facts()).length === 3 && await count() === 2);
  await shot("06", "The document keeps focus and unreplied conversations remain available");
  await click("[data-notifications]");
  await row(newest).waitFor();
  await click(here);
  await row(newest).waitFor();
  check("This review keeps each reply and omits the repeated review name",
    await page.locator(replies).count() === 3 && !(await row(newest).innerText()).includes("Northern vehicle schedule"));
  check("Read state survives restart and the next reply is unread",
    await row(newest).getAttribute("data-unread") === null && await row(older).getAttribute("data-unread") === "true" &&
    await page.locator(replies + "[data-unread]").count() === 2 && (await find(replies).innerText()).includes("missed upload"));
  await esc();
  await click("[data-activity-open]");
  await click('[data-progress-tab="status"]');
  await wait("[data-review-status]");
  await shot("07", "Status still accounts for every unresolved conversation");
  const waiting = await page.locator("[data-status-chain]").count();
  check("Status keeps all three waiting conversations", waiting === 3, waiting);
  await click('[data-progress-tab="activity"]');
  await click("[data-work-details]");
  await wait("[data-activity-session]");
  check("Work lists the writer and the three individual question sessions",
    await page.locator("[data-activity-session]").count() === 4 && (await app.ui.view(north)).sessions.filter(s => s.role === "question").length === 3);
  await esc();
  await click("[data-activity-open]");
  await click("[data-work-details]");
  await wait("[data-activity-session]");
  const completed = (await app.ui.view(north)).sessions.find(s => s.role === "question" && s.last?.state === "finished");
  check("A completed question retains its last confirmed result after restart", !!completed, completed?.last);
  await click('[data-activity-session="' + completed.key + '"]');
  await wait("[data-session-unavailable]");
  await wait('[data-session-last="finished"]');
  const savedResult = await find('[data-session-last="finished"]').innerText();
  check("Work distinguishes a recorded result from live control",
    savedResult.includes("Last confirmed") && !await page.locator("[data-session-interrupt], [data-session-request]").count(), savedResult);
  await shot("08", "A completed question remains visible when the bridge has no live Activity");
  await esc();
  await page.keyboard.press("Control+,");
  await wait("[data-settings]");
  if (!await find('[data-setting="diffLayout"]').isVisible()) await click('[data-settings-page="appearance"]');
  await click('[data-diff-layout="split"]');
  await wait('[data-diff-layout="split"][aria-pressed="true"]');
  await esc();
  const east = await make("Eastern", 45, true);
  await go(east);
  await start("Eastern");
  await click("[data-open-diffs]");
  await wait('[data-diff="split"]');
  check("A new review respects the selected starting layout", await find('[data-viewer-layout="split"]').getAttribute("aria-pressed") === "true");
  await esc();
  const status = await app.ui.view(east);
  check("Losing contact with a writer keeps its checkout occupied", status.coordination.leases.some(l => l.state === "unknown" && l.session === east));
  await click("[data-notifications]");
  const sessions = notifications + ' [data-activity-type="request"]';
  await wait(sessions);
  await wait(replies);
  check("All reviews separates sessions and replies, newest type first",
    await find(notifications + " [data-activity-type]").getAttribute("data-activity-type") === "request" &&
    await page.locator(replies).count() === 3 && !await page.locator(notifications + " [data-release-checkout]").count());
  await shot("08a", "Sessions and replies by type, with all actions at the destination");
  await click(here);
  check("The current review keeps only its own type groups", await find(sessions).isVisible() && !await page.locator(replies).count());
  await esc();
  await click("[data-activity-open]");
  await click('[data-progress-tab="status"]');
  const release = "[data-release-checkout]";
  await wait(release);
  check("A lost writer cannot be released inadvertently", await find(release + " button").isDisabled());
  await click(release + " input");
  await shot("09", "The recovery action requires confirmation after a writer disappears");
  await click(release + " button");
  await find(release).waitFor({ state: "hidden" });
  check("Only the confirmed checkout was released", !(await app.ui.view(east)).coordination.leases.length && (await facts()).length === 3);
  await esc();
  const scoped = await question(north, "Which clock does the Northern fleet use?");
  await go(north);
  await wait('[data-item-page="timing"] h1');
  await find(reading).getByText("Which clock does the Northern fleet use?", { exact: false }).first().waitFor();
  await scroll(reading, 0);
  await answer(scoped, "The Northern fleet uses the vehicle clock.");
  await click("[data-notifications]");
  await click(here);
  const northernReply = row("The Northern fleet uses the vehicle clock.");
  await northernReply.waitFor();
  check("An out-of-sight answer waits in Activity without interrupting reading",
    !await find("[data-toast-action]").count() && await northernReply.getAttribute("data-unread") === "true");
  await esc();
  await go(south);
  await find("[data-item-page] h1").getByText("Southern reporting interval").waitFor();
  check("The Northern reply stays out of the Southern document",
    !await find("[data-toast-action]").count() && !(await page.locator("body").innerText()).includes("The Northern fleet uses"));
  await click("[data-notifications]");
  await click(here);
  check("This review excludes the Northern reply", !await northernReply.count());
  await esc();
  check("Switching away does not resolve the new reply", (await facts()).length === 4);
  await delayedResponses();
  check("No renderer exceptions", !errors.length, errors);
  report({ simulatedElapsedMinutes: 19 });
} catch (error) {
  await shot("failure", "Observed failure").catch(() => {});
  report({ failure: error.message });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  await app.server.close();
  removeQuietly(temp);
}

// Hold responses at the renderer boundary. The server can publish newer views
// and the user can leave the review before the original request resolves.
async function delayedResponses() {
  const west = await make("Western", 25);
  const other = await make("Central", 35);
  await go(west);
  await start("Western");
  let attempt = 0;
  const approval = Promise.withResolvers();
  await page.route("**/actions", async route => {
    if (route.request().postDataJSON().kind !== "approve") return route.continue();
    if (++attempt === 1) return route.fulfill({ status: 400, json: { ok: false, error: { code: "unavailable", message: "Try approval again" } } });
    const response = await route.fetch();
    await approval.promise;
    await route.fulfill({ response });
  });
  const approve = "[data-verdict-decisions] [data-approve]";
  await click(approve);
  await page.getByText("Try approval again", { exact: false }).first().waitFor();
  const next = page.waitForRequest(r => r.url().endsWith("/actions") && r.postDataJSON().kind === "approve");
  await click(approve);
  await next;
  const checked = page.waitForResponse(r => r.url().endsWith("/actions") && r.request().postDataJSON().kind === "check");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await checked;
  await settle();
  check("A passive check keeps the refusal", await find("[data-toast-title]").isVisible());
  approval.resolve();
  await find("[data-toast-title]").waitFor({ state: "hidden" });
  await wait("[data-verdict-decisions] [data-approved]");
  check("Successful retry clears the refusal even after a background check", attempt === 2);
  await page.unroute("**/actions");

  let requests = 0;
  const delay = async (text, accept = false) => {
    const gate = Promise.withResolvers();
    await page.route("**/conversation", async route => {
      requests++;
      await gate.promise;
      if (accept) return route.continue();
      await route.fulfill({ status: 400, json: { ok: false, error: { code: "invalid_action", message: "Delayed test rejection" } } });
    });
    await find(draft).fill(text);
    if (accept) await click('[data-comments-new] [data-comment-access="change"]');
    const sent = page.waitForRequest("**/conversation");
    await find(draft).press("Control+Enter");
    await sent;
    await find(draft).press("Control+Enter");
    check("The composer holds the pending send", await find(draft).getAttribute("aria-busy") === "true");
    return async () => {
      const response = page.waitForResponse("**/conversation");
      gate.resolve();
      await response;
      await page.unroute("**/conversation");
      await settle();
    };
  };
  const overview = async () => {
    await click("[data-overview-entry]");
    await wait("[data-review-page=overview]");
  };
  const late = await delay(input);
  await overview();
  await click("[data-title-home]:visible");
  await visit(west);
  await wait("[data-review-page=overview]");
  await late();
  await page.getByText("Delayed test rejection", { exact: false }).first().waitFor();
  check("A refusal reaches the reopened review with its box closed", await find("[data-toast-title]").isVisible());
  await go(other);
  await start("Central");
  check("The refusal stays in its own review", !await find("[data-toast-title]").count());
  await go(west);
  await start("Western");
  await wait("[data-chain-reason]");
  check("The original draft remains beside the refusal", await find(draft).inputValue() === input);

  const absent = await delay("Another draft");
  await go(other);
  await wait("[data-item-page]");
  await absent();
  check("Another review receives no refusal or draft", !await find("[data-toast-title]").count() && !await find(draft).inputValue());
  await go(west);
  await wait("[data-chain-reason]");
  check("The correct refusal and draft survive a review switch", await find(draft).inputValue() === "Another draft");
  await click("[data-toast-close]");

  const accepted = await delay("Change the interval to thirty seconds.", true);
  await go(other);
  await accepted();
  check("A saved request stays private to the originating review", !await find("[data-toast-title]").count());
  await go(west);
  await page.getByText("Added to pending", { exact: true }).first().waitFor();
  check("A saved request reports its outcome on return and clears its draft", !await find(draft).inputValue());
  check("Only one submission per double shortcut", requests === 3, requests);

  await go(other);
  await click("[data-open-diffs]");
  const unapproved = '[data-approve-file][aria-pressed="false"]';
  await wait(unapproved);
  const fileSave = Promise.withResolvers();
  const isFileMark = request => request.url().endsWith("/workspace") && request.method() === "POST" && request.postDataJSON().kind === "file";
  await page.route("**/workspace", async route => {
    if (!isFileMark(route.request())) return route.continue();
    await fileSave.promise;
    await route.fulfill({ status: 400, json: { ok: false, error: { code: "invalid_action", message: "File approval refused" } } });
  });
  const saving = page.waitForRequest(isFileMark);
  await click(unapproved);
  await saving;
  await go(west);
  const refused = page.waitForResponse(response => isFileMark(response.request()));
  fileSave.resolve();
  await refused;
  await page.unroute("**/workspace");
  await settle();
  check("A delayed file refusal stays out of another review", !await find("[data-toast-title]").count());
  await go(other);
  await page.getByText("File approval refused", { exact: true }).first().waitFor();
  await wait(unapproved);
  check("The file refusal is visible on return and the decision is unchanged", await find("[data-toast-title]").isVisible());
}
