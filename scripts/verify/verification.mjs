import assert from "node:assert/strict";
import { scriptPlanner } from "../lib/scriptPlanner.mjs";
/** Run a real per-review application and tests. The writer and clipboard are local stand-ins. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";
import { commit, git, initRepo, removeQuietly, tempDir, write } from "../lib/harness.mjs";
import { diagnostics, privateFixture } from "../lib/privateFixture.mjs";

const temp = tempDir("verify-review-");
const repo = initRepo(join(temp, "fleet"));
const { server, create, publish, ui, bridge } = await privateFixture(join(temp, "review"));
scriptPlanner(bridge);
const browser = await chromium.launch();
const page = await browser.newPage({ colorScheme: "dark", reducedMotion: "reduce", viewport: { width: 1440, height: 920 } });
page.setDefaultTimeout(14000);
const { find, check, click, wait, shot, report, errors } = diagnostics(page, process.argv[2], "verification");
const route = "/vehicle/configuration/telematics";
const file = "interval.cjs";
const line = (n) => "module.exports = " + n + ";\n";
const close = async () => {
  await page.keyboard.press("Escape");
  await find("[data-verify]").waitFor({ state: "hidden" });
};
const tab = (t) => click('[data-verify-tab="' + t + '"]');
const state = (id) => ui.call("POST", "/v1/ui/reviews/" + id + "/verify", { kind: "check" });
const mark = (id, input) => ui.call("POST", "/v1/ui/reviews/" + id + "/workspace", input);
const statuses = async (id) => (await state(id)).readiness.blockers.map((b) => b.code);
const blockedBy = async (id, label, codes) => {
  const current = await state(id);
  const reasons = [...new Set(current.readiness.blockers.map(b => b.code))];
  check(label, !current.readiness.ready && !current.token && !current.draft && !current.completedAt &&
    reasons.length > 0 && reasons.every(c => codes.includes(c)), reasons);
  return reasons;
};
const approve = async (id) => {
  const view = await ui.view(id);
  for (const item of view.items) await ui.act(id, { kind: "approve", item: item.id, expected: item.decisionToken, confirmed: item.reviewCheck?.token });
  for (const f of (await ui.view(id)).files) await mark(id, { kind: "file", path: f.path, fingerprint: f.fingerprint, previous: f.coverage.selection, value: "all" });
  for (const {path} of view.files) {
    const file=(await ui.view(id)).files.find(f=>f.path===path);
    if (!file.gap || file.gap.treatment) continue;
    check("Marking a file as inspected leaves unexplained changes visible", file.coverage.approved && (await statuses(id)).includes("unexplained"));
    await ui.act(id, {kind:"treatment", decision:"direct", path, operation:crypto.randomUUID(), expected:file.gap.expected,
      reason:"Checked the fixture changes against the intended interval and test configuration."});
  }
};
const visit = async (id) => {
  await page.goto(server.url);
  await click('[data-review-card="' + id + '"] [data-card-open]');
  await wait("[data-chapter-label]");
  if ((await find("[data-chapter-label]").getAttribute("aria-expanded")) !== "true") await click("[data-chapter-label]");
  await click('[data-item-row="interval"]');
  await wait('[data-item-page="interval"] h1');
};
const fixture = async (ownership, n) => {
  const target = await create(repo, "Tracking settings", ownership);
  const caption = "The example vehicle reports its location every " + n + " seconds.";
  await publish(target, [{ n: 1, title: "Vehicle configuration", blurb: "How the interval changes on the device." }], {
    interval: { title: "Set the reporting interval", chapter: 1, summary: caption, files: [file], route,
      excerpts: [{ caption, file, before: line(300).trim(), after: line(n).trim() }] },
  }, { pr: { title: "Adjust tracking frequency", body: caption } });
  return target.id;
};
const copy = async (body) => {
  await find("[data-pr-body]").fill(body);
  await click("[data-copy-draft]");
  await page.waitForFunction(value => window.__lastCopy === value, body);
};
const poll = async (condition, why) => {
  for (let i = 0; i < 60; i++) {
    if (await condition()) return;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw Error(why);
};
const head = () => git(repo, "rev-parse", "HEAD");
const tick = async () => {
  for (let i = 0; i < 3; i++) {
    await server.service.idle();
    await server.service.pollAsks();
    await server.service.pollRounds();
  }
  await server.service.idle();
};
const suggest = async (review, text, model) => {
  const before = bridge.started.length;
  const mine = await find("[data-pr-body]").inputValue();
  await click("[data-suggest-text]");
  await wait('[data-suggestion="writing"]');
  const { token } = await state(review);
  // A second window opening the in-progress request must see the same session.
  const another = await ui.call("POST", "/v1/ui/reviews/" + review + "/draft", { token });
  const writer = bridge.started.at(-1);
  check("One low-effort, read-only suggestion on " + model, another.suggestion?.kind === "writing" &&
    bridge.started.length === before + 1 && writer.agent.model === model && writer.agent.effort === "low" &&
    writer.agent.access === "read-only" && !writer.worktree, writer.agent);
  check("The writing request includes the current commit and excludes private text",
    writer.message.includes(head()) && !writer.message.includes("Private reminder") && !writer.message.includes("my editing buffer"));
  if (review === id) check("Owner suggestion uses the final patch and omits the old evidence",
    writer.message.includes("module.exports = 90;") && !writer.message.includes("every 0 seconds"));
  bridge.finish(writer.thread, false, JSON.stringify(text));
  await tick();
  await click("[data-refresh-checks]");
  await wait("[data-suggested-text]");
  check("The suggested text waits for explicit acceptance", await find("[data-pr-body]").inputValue() === mine &&
    (await find("[data-suggested-text]").innerText()).includes(text.body));
  await click("[data-use-suggestion]");
  check("Use this text updates the editable draft", await find("[data-pr-body]").inputValue() === text.body);
};
const change = async (n) => {
  write(repo, file, line(n));
  const sha = commit(repo, "Set the polling interval to " + n);
  await ui.act(id, { kind: "check" });
  await click("[data-refresh-checks]");
  await poll(async () => (await state(id)).head === sha, "The comparison did not follow the new commit");
  return sha;
};
async function checkFinished(review) {
  const receipt = "[data-completion=finished]";
  await wait(receipt + " [data-copy-draft]:enabled");
  const saved = (await state(review)).completedAt;
  check("The displayed time matches the saved local decision", !!saved && await find(receipt + " time").getAttribute("datetime") === saved);
  // Simulate a slow check. The last recorded decision should remain legible
  // while the actions wait for a fresh reading of this revision.
  const url = "**/v1/ui/reviews/" + review + "/verify";
  let delayed;
  await page.route(url, (request) => { delayed = request; }, { times: 1 });
  await click("[data-refresh-checks]");
  await poll(() => delayed, "The recheck never reached the verification service");
  try {
    await wait(receipt + " [data-copy-draft]:disabled");
    check("A completed review leaves no old reply actions in Finish", !await find("[data-verify] [data-toast-action]").count());
    check("A slow refresh keeps the receipt on screen without letting the user finish twice",
      (await find(receipt + " h3").innerText()).includes("Review finished locally") &&
      !await find("[data-finish-review]").count());
  } finally {
    await delayed.continue();
  }
  await wait(receipt + " [data-copy-draft]:enabled");
  check("A passive recheck does not write another decision", (await state(review)).completedAt === saved);
  await shot("finished", "The saved decision and owner draft after rechecking the same revision");

  // Change the working file after the last check. The copy action must make its
  // own fresh request, even though the committed head has stayed the same.
  const before = readFileSync(join(repo, file), "utf8");
  await page.evaluate(() => { window.__lastCopy = null; });
  try {
    write(repo, file, line(91));
    await click(receipt + " [data-copy-draft]");
    await wait("[data-completion=blocked]");
    check("A local edit withdraws completion before copying a previously ready draft",
      await page.evaluate(() => window.__lastCopy === null) && !(await state(review)).readiness.ready);
    await shot("edit-after-finish", "The committed revision stayed the same. An uncommitted edit makes the test evidence stale.");
  } finally {
    write(repo, file, before);
  }
}

let id;
try {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text) => { window.__lastCopy = text; } },
  }));
  write(repo, "package.json", JSON.stringify({ name: "fleet", private: true, scripts: {
    dev: "node demo.cjs", test: "node --test interval.test.cjs", "test:unit": "node --test device.test.cjs",
  } }));
  write(repo, "demo.cjs", [
    'const n = require("./interval.cjs");',
    'if (n < 1) throw Error("Tracking needs a positive interval.");',
    'require("node:http").createServer((req, res) => {',
    '  if (req.url.startsWith("/login")) { res.writeHead(302, {location:"/sign-in?code=demo"}); res.end(); return; }',
    '  res.writeHead(req.url.startsWith("/missing") ? 404 : 200, { "content-type": "text/plain; charset=utf-8" });',
    '  res.end(req.url + " · every " + n + " seconds");',
    '}).listen(Number(process.env.PORT), process.env.HOST);', "",
  ].join("\n"));
  write(repo, "interval.test.cjs", 'require("node:test")("positive interval", () => require("node:assert")(require("./interval.cjs") > 0));\n');
  write(repo, "device.test.cjs", [
    'require("node:test")("interval supported by the device", async () => {',
    '  await new Promise(resolve => setTimeout(resolve, 2500));',
    '  require("node:assert")(require("./interval.cjs") <= 600);',
    '});', "",
  ].join("\n"));
  write(repo, file, line(300));
  commit(repo, "Add the demo vehicle");
  git(repo, "checkout", "-qb", "feature");
  write(repo, file, line(0));
  commit(repo, "Change the default interval");
  id = await fixture("mine", 0);
  await visit(id);
  await click("[data-item-run]");
  await wait('[data-run-service="start"]');
  await shot("01", "The runnable script is visible before consent");
  await click("[data-run-service]");
  await wait('[data-service-state="failed"]');
  check("Application failure reaches the reviewer", (await find("[data-verify]").innerText()).includes("positive interval"));
  check("The original service error is separate from the log tail", (await find("[data-service-cause]").innerText()).includes("positive interval"));
  const firstFailure = (await state(id)).verification.service;
  await click("[data-run-service]");
  await wait("[data-earlier-failure]");
  await wait('[data-service-state="failed"]');
  const again = (await state(id)).verification.service;
  check("A second failed start retains the earlier cause", again.run !== firstFailure.run &&
    again.earlierFailure?.run === firstFailure.run && (await find("[data-earlier-failure]").innerText()).includes("positive interval"));
  await shot("02", "A failing local service with the cause in the output");
  await tab("tests");
  await click("[data-run-tests]");
  await wait('[data-test-state="Failed"]');
  await shot("03", "Failed test output remains available");
  await tab("finish");
  await wait('[data-blocker="tests_failed"]');
  const blockers = await statuses(id);
  check("Missing decision, file coverage and a failing command all block completion",
    ["item_unapproved", "file_unapproved", "tests_failed"].every(c => blockers.includes(c)), blockers);
  await shot("04", "Completion links to each unfinished decision");
  await approve(id);
  await blockedBy(id, "Even with every decision made, a failed test withholds the draft", ["tests_failed"]);
  const repaired = await change(60);
  await tab("application");
  await click("[data-run-service]");
  await wait('[data-service-state="ready"]');
  const initial = (await state(id)).verification.service;
  check("Real service binds a loopback port at the repaired commit", initial.revision.head === repaired && /^http:\/\/127\.0\.0\.1:\d+/.test(initial.state.origin), initial.state);
  check("A healthy service clears the old startup warning", initial.earlierFailure === null && !(await find("[data-earlier-failure]").count()));
  await click("[data-project-routes] summary");
  const pageLink = find("[data-project-routes] a");
  check("The review page list opens the item's route on this checkout's server",
    (await pageLink.getAttribute("href")) === initial.state.origin + route && (await pageLink.innerText()).includes("Set the reporting interval"));
  await click("[data-project-routes] summary");
  const probe = async (path, outcome, value) => {
    await find("[data-verify] [data-route-path]").fill(path);
    if (value) await find('[data-verify] [data-route-param="id"]').fill(value);
    await click("[data-verify] [data-check-route]");
    await wait('[data-verify] [data-route-outcome="' + outcome + '"]');
    const service = (await state(id)).verification.service;
    const checked = service.checks[0];
    check("Running app · " + path + " · " + outcome, service.run === initial.run && service.state.kind === "ready" &&
      checked.outcome === outcome && !checked.stale.length &&
      new URL(checked.url).pathname === path.replace(":id", encodeURIComponent(value)), checked);
  };
  await probe("/missing", "not_found");
  await shot("missing", "A running application can still return a missing page");
  await probe("/login", "redirected");
  check("The redirect is not followed or shown with its query", !(await find("[data-verify]").innerText()).includes("code=demo"));
  await probe("/vehicle/:id", "working", "west/3");
  await probe(route, "working");
  await shot("05", "A ready local application on a dynamic port");
  await click("[data-run-service=restart]");
  await poll(async () => {
    const current = (await state(id)).verification.service;
    return current.run !== initial.run && current.state.kind === "ready";
  }, "Restart did not provide a new ready process");
  await wait('[data-service-state="ready"]');
  await wait('[data-verify] [data-route-outcome="unchecked"]');
  const afterRestart = (await state(id)).verification.service.checks;
  check("Restart replaces all prior route checks with the new startup probe", afterRestart.length === 1 && afterRestart[0].path === "/", afterRestart);
  await close();
  await wait("[data-item-page] [data-service-link]");
  const link = await find("[data-item-page] [data-service-link]").getAttribute("href");
  const restarted = (await state(id)).verification.service;
  check("Restarted service replaces the first run and supplies the precise item link", new URL(link).origin === new URL(restarted.state.origin).origin && new URL(link).pathname === route, link);
  const popup = page.waitForEvent("popup");
  await click("[data-item-page] [data-service-link]");
  const demo = await popup;
  const text = (await demo.locator("body").innerText()).trim();
  check("Following the link exercises the configured route", text === route + " · every 60 seconds", text);
  await demo.close();
  await shot("06", "The item links to the exact screen");
  await click("[data-verification]");
  await tab("application");
  await click("[data-stop-service]");
  await wait("[data-service-state=stopped]");
  const unreachable = await fetch(link, { signal: AbortSignal.timeout(1200) }).then(() => false, () => true);
  check("Stop closes the listening socket", unreachable);
  await tab("tests");
  await wait('[data-test-state="Out of date"]');
  await click("[data-run-tests]");
  await wait('[data-test-state="Passed"]');
  const run = (await state(id)).verification.tests[0].run;
  check("A successful test is bound to the repaired revision", run.revision.head === repaired && run.outcome === "passed", run.outcome);
  const latest = await change(90);
  await wait('[data-test-state="Out of date"]');
  check("Moving the branch withdraws test credit", (await statuses(id)).includes("tests_stale"));
  await approve(id);
  await blockedBy(id, "The previous pass cannot certify new, fully approved code", ["tests_stale"]);
  await shot("07", "Passing results from a previous commit are out of date");
  await click("[data-run-tests]");
  await wait('[data-test-state="Passed"]');
  check("Rerunning verifies the new commit", (await state(id)).verification.tests[0].run.revision.head === latest);
  await shot("08", "The latest test result and output");
  const ask = (text, access) => ui.call("POST", "/v1/ui/reviews/" + id + "/conversation", { about: { kind: "review" }, text, access });
  const refusal = async (why, token) => {
    let error;
    try { await ui.call("POST", "/v1/ui/reviews/" + id + "/finish", { token }); }
    catch (e) { error = e.message; }
    check(why, error?.includes("invalid_action") && !(await state(id)).completedAt, error);
  };
  await approve(id);
  const firstReady = await state(id);
  check("Local draft stays offline until asked", firstReady.readiness.ready && bridge.started.length === 1, firstReady.readiness.blockers);
  const unit = '[data-require-tests="test:unit"]';
  check("The project default cannot be disabled", await find('[data-require-tests="test"]').isDisabled());
  const choose = async (required) => {
    await find(unit).focus();
    await page.keyboard.press("Space");
    await wait(unit + '[aria-checked="' + required + '"]');
    await poll(async () => (await state(id)).verification.tests.find(t => t.plan === "test:unit").required === required,
      "Saving suite requirements did not update the selected suite");
  };
  await choose(true);
  await blockedBy(id, "A newly selected suite must pass independently", ["tests_not_run"]);
  await refusal("Changing required suites withdraws the earlier completion", firstReady.token);
  await tab("finish");
  await click('[data-blocker-plan="test:unit"]');
  await wait('[data-select-tests="test:unit"][aria-pressed="true"]');
  await wait('[data-test-state="Not run"]');
  await click("[data-run-tests]");
  await wait('[data-test-state="Running"]');
  await click("[data-stop-tests]");
  await wait('[data-test-state="Stopped"]');
  await choose(false);
  await blockedBy(id, "Deselecting a stopped run still blocks completion on the current code", ["tests_failed"]);
  await choose(true);
  await click("[data-run-tests]");
  await wait('[data-test-state="Passed"]');
  const afterUnit = await state(id);
  check("Both selected suites certify the same commit", afterUnit.readiness.ready &&
    afterUnit.token !== firstReady.token && afterUnit.verification.tests.filter(t => t.required && t.run?.revision.head === latest).length === 2);
  await shot("suites", "The selected device checks and default suite passed separately");
  const interval = (await ui.view(id)).files.find(f => f.path === file);
  await mark(id, { kind: "file", path: file, fingerprint: interval.fingerprint, previous: interval.coverage.selection, value: [] });
  await blockedBy(id, "One uncovered file alone withholds readiness", ["file_unapproved"]);
  await refusal("Removing coverage invalidates the previous token", afterUnit.token);
  await approve(id);
  const question = await ask("Which file supplies the interval?", "read-only");
  await tick();
  const questionThread = bridge.started.at(-1).thread;
  await blockedBy(id, "Only the unanswered conversation is outstanding", ["conversation_working", "conversation_open"]);
  await refusal("An unanswered question revokes readiness", afterUnit.token);
  bridge.finish(questionThread, false, "The interval comes from interval.cjs.");
  await tick();
  const resolve = async chain => {
    const v = await ui.view(id);
    const shown = [...v.chains, ...v.itemChains].find(c => c.n === chain);
    return ui.act(id, { kind: "approve_chain", chain, expected: shown.expected });
  };
  await resolve(question.chain);
  const changeRequest = await ask("Set the interval to 90 seconds", "change");
  await blockedBy(id, "The unsent request alone blocks the review", ["conversation_open"]);
  await refusal("An unsent request blocks completion", afterUnit.token);
  await ui.act(id, { kind: "send_round", operation:crypto.randomUUID(), batchToken: (await ui.view(id)).batchToken });
  await tick();
  const writer = bridge.started.at(-1);
  const ack = await server.service.reply(id, { thread: writer.thread, chain: changeRequest.chain, text: "Not changed. It already uses 90 seconds." }, bridge.grant(writer.thread));
  if (!ack.ok) throw Error(ack.error.message);
  await assert.rejects(resolve(changeRequest.chain), /invalid_action/);
  const underway = await statuses(id);
  check("The reply and its active writer remain outstanding", underway.includes("work_open") && underway.some(k => k.startsWith("conversation_")), underway);
  await refusal("An active writer blocks completion before resolving the request", afterUnit.token);
  await tab("tests");
  await click("[data-refresh-checks]");
  await wait("[data-test-hold]");
  check("The Tests tab explains why this checkout cannot run tests yet",
    await find("[data-run-tests]").isDisabled() && (await find("[data-test-hold]").innerText()).includes("90 seconds"));
  await shot("waiting-for-writer", "Tests wait for the writer that is still using this checkout");
  await tab("finish");
  await click("[data-refresh-checks]");
  await wait('[data-blocker="work_open"]');
  const remaining = (await state(id)).readiness.blockers.filter(b => b.code === "work_open");
  check("One active fix has one action, linked to its assignment", remaining.length === 1 &&
    remaining[0].target?.kind === "assignment" && remaining[0].message.includes("90 seconds"), remaining);
  await shot("working", "Feedback with a writer still holding the checkout");
  await click('[data-blocker="work_open"] button');
  await wait('[data-review-status] [data-assignment-detail="' + remaining[0].target.id + '"]');
  await shot("writer", "The outstanding fix opens directly from the completion check");
  await page.keyboard.press("Escape");
  await find("[data-review-status]").waitFor({ state: "hidden" });
  const answer = bridge.answer.bind(bridge);
  const pendingRun = bridge.statuses.get(writer.thread).status.activeRunId;
  bridge.answer = async (thread, run) => thread === writer.thread && run === pendingRun
    ? { ok: true, data: null } : answer(thread, run);
  bridge.finish(writer.thread, false, "Confirmed the existing interval and replied.");
  await tick();
  check("An idle writer without an end receipt still holds the checkout", (await statuses(id)).includes("work_open"));
  await click("[data-verification]");
  await tab("tests");
  await wait("[data-test-hold]");
  const runIds = async () => (await state(id)).verification.tests.map(t => t.run?.id).join(",");
  const beforeRelease = await runIds();
  check("An idle writer without a receipt cannot enable Run tests", await find("[data-run-tests]").isDisabled());
  bridge.answer = answer;
  await tick();
  await resolve(changeRequest.chain);
  check("The exact writer receipt and explicit resolution restore readiness", (await state(id)).readiness.ready);
  await wait("[data-run-tests]:enabled");
  check("Releasing the writer enables Test without launching another command",
    !await find("[data-test-hold]").count() && beforeRelease === await runIds());
  await close();
  await mark(id, { kind: "note", item: "interval", value: "Private reminder only" });
  await mark(id, { kind: "park", item: "interval", value: true });
  await approve(id);
  await click("[data-verification]");
  await tab("finish");
  await click("[data-refresh-checks]");
  await wait('[data-blocker="item_parked"]');
  const parked = await statuses(id);
  check("The last parked decision still withholds readiness", parked.length === 1 && parked[0] === "item_parked", parked);
  await mark(id, { kind: "park", item: "interval", value: false });
  await click("[data-refresh-checks]");
  await wait("[data-completion=ready]");
  await wait("[data-pr-title]");
  const draft = await find("[data-pr-body]").inputValue();
  check("Private note neither blocks nor leaks into the owner draft", !draft.includes("Private reminder") && draft.includes(latest.slice(0, 8)));
  check("The outdated PR description is flagged and excluded", !draft.includes("every 0 seconds") && await find("[data-outdated-description]").isVisible());
  await find("[data-pr-body]").fill("my editing buffer");
  await suggest(id, { title: "Change the tracking interval", body: "Report the vehicle location every 90 seconds." }, "gpt-6.3-astra");
  await copy("Adjusted to 90 seconds. Verified locally.");
  await shot("09", "The edited owner description, ready to copy");
  await click("[data-finish-review]");
  await wait("[data-completion=finished]");
  check("Finish records a local decision without moving the branch", !!(await state(id)).completedAt && head() === latest);
  await checkFinished(id);
  await close();
  await page.goto("about:blank");
  const peer = await fixture("peer", 90);
  for (const f of (await ui.view(peer)).files) await mark(peer, { kind: "file", path: f.path, fingerprint: f.fingerprint, previous: f.coverage.selection, value: "all" });
  await visit(peer);
  await click("[data-verification]");
  await tab("tests");
  await click("[data-run-tests]");
  await wait('[data-test-state="Passed"]');
  await tab("finish");
  await wait('[data-blocker="item_unapproved"]');
  await blockedBy(peer, "An unapproved review item alone withholds readiness", ["item_unapproved"]);
  await shot("peer-blocked", "All code and tests are covered, one decision remains");
  await approve(peer);
  await click("[data-refresh-checks]");
  await wait("[data-completion=ready]");
  check("The peer sees a short reply instead of a PR title", !(await find("[data-pr-title]").count()) && (await find("[data-pr-body]").inputValue()).includes("LGTM"));
  await ui.call("POST", "/v1/ui/prefs", { settings: { textProvider: "claudeAgent" } });
  await click("[data-refresh-checks]");
  await find("[data-suggestion]").getByText(/claude-opus-5-5/).waitFor();
  await suggest(peer, { title: "", body: "LGTM! Looks like we’re right on time." }, "claude-opus-5-5");
  await suggest(peer, { title: "", body: "LGTM! The update interval checks out." }, "claude-opus-5-5");
  await copy("LGTM! The tracking interval checks out.");
  await shot("10", "The peer can edit and copy a reply");
  check("Copying a reply leaves the repository alone", head() === latest && !git(repo, "status", "--porcelain"));
  // Keep the dialog open while work starts in a different review. There is
  // no event on the current review and the working tree has not moved yet.
  await tab("tests");
  await wait("[data-run-tests]:enabled");
  await wait('[data-refresh-checks]:not(:has([data-slot="spinner"]))');
  const sibling = await create(repo, "Device rollout");
  const other = await state(peer);
  check("A writer in another review prevents signing off on this checkout",
    !other.readiness.ready && !other.token && other.testHold?.otherReview === sibling.id &&
    other.testHold.target?.kind === "session");
  await wait("[data-test-hold] button");
  check("Already open tests report the other review even before the first edit",
    await find("[data-run-tests]").isDisabled() && (await find("[data-test-hold]").innerText()).includes("Device rollout"));
  await shot("shared", "A new writer for another review holds the same checkout");
  await click("[data-test-hold] button");
  await wait('[data-review-status] [data-activity-session="' + other.testHold.target.key + '"][aria-pressed="true"]');
  await shot("shared-writer", "The blocked reviewer can inspect the exact writer in the other review");
  bridge.finish(sibling.thread, false, "Stopped without making changes.");
  await tick();
  check("The other review released this checkout without invalidating the tests",
    (await state(peer)).readiness.ready && head() === latest && !git(repo, "status", "--porcelain"));
  check("Renderer exceptions", !errors.length, errors);
} catch (error) {
  await shot("failure", "Verification stopped").catch(() => {});
  throw error;
} finally {
  report({ clipboard: "Local writeText spy. No access to the system clipboard." });
  await browser.close();
  await server.close();
  removeQuietly(temp);
}
