/** Run a real per-review application and tests. The writer and clipboard are local stand-ins. */
import { join } from "node:path";
import { chromium } from "playwright";
import { commit, git, initRepo, removeQuietly, tempDir, write } from "../lib/harness.mjs";
import { diagnostics, privateFixture } from "../lib/privateFixture.mjs";

const temp = tempDir("verify-review-");
const repo = initRepo(join(temp, "fleet"));
const { server, create, publish, ui } = await privateFixture(join(temp, "review"));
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
const approve = async (id) => {
  const view = await ui.view(id);
  for (const item of view.items) await ui.act(id, { kind: "approve", item: item.id, expected: item.decisionToken });
  for (const f of view.files) await mark(id, { kind: "file", path: f.path, fingerprint: f.fingerprint, value: "all" });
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
const change = async (n) => {
  write(repo, file, line(n));
  const sha = commit(repo, "Set the polling interval to " + n);
  await ui.act(id, { kind: "check" });
  await click("[data-refresh-checks]");
  await poll(async () => (await state(id)).head === sha, "The comparison did not follow the new commit");
  return sha;
};
let id;
try {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text) => { window.__lastCopy = text; } },
  }));
  write(repo, "package.json", JSON.stringify({ name: "fleet", private: true, scripts: { dev: "node demo.cjs", test: "node --test interval.test.cjs" } }));
  write(repo, "demo.cjs", [
    'const n = require("./interval.cjs");',
    'if (n < 1) throw Error("Tracking needs a positive interval.");',
    'require("node:http").createServer((req, res) => {',
    '  res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });',
    '  res.end(req.url + " · every " + n + " seconds");',
    '}).listen(Number(process.env.PORT), process.env.HOST);', "",
  ].join("\n"));
  write(repo, "interval.test.cjs", 'require("node:test")("positive interval", () => require("node:assert")(require("./interval.cjs") > 0));\n');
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
  const repaired = await change(60);
  await tab("application");
  await click("[data-run-service]");
  await wait('[data-service-state="ready"]');
  const initial = (await state(id)).verification.service;
  check("Real service binds a loopback port at the repaired commit", initial.revision.head === repaired && /^http:\/\/127\.0\.0\.1:\d+/.test(initial.state.origin), initial.state);
  await shot("05", "A ready local application on a dynamic port");
  await click("[data-run-service=restart]");
  await poll(async () => {
    const current = (await state(id)).verification.service;
    return current.run !== initial.run && current.state.kind === "ready";
  }, "Restart did not provide a new ready process");
  await wait('[data-service-state="ready"]');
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
  await shot("07", "Passing results from a previous commit are out of date");
  await click("[data-run-tests]");
  await wait('[data-test-state="Passed"]');
  check("Rerunning verifies the new commit", (await state(id)).verification.tests[0].run.revision.head === latest);
  await shot("08", "The latest test result and output");
  await mark(id, { kind: "note", item: "interval", value: "Private reminder only" });
  await mark(id, { kind: "park", item: "interval", value: true });
  await approve(id);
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
  await copy("Adjusted to 90 seconds. Verified locally.");
  await shot("09", "The edited owner description, ready to copy");
  await click("[data-finish-review]");
  await wait("[data-completion=finished]");
  check("Finish records a local decision without moving the branch", !!(await state(id)).completedAt && head() === latest);
  await close();
  await page.goto("about:blank");
  const peer = await fixture("peer", 90);
  await approve(peer);
  await visit(peer);
  await click("[data-verification]");
  await tab("tests");
  await click("[data-run-tests]");
  await wait('[data-test-state="Passed"]');
  await tab("finish");
  await wait("[data-completion=ready]");
  check("The peer sees a short reply instead of a PR title", !(await find("[data-pr-title]").count()) && (await find("[data-pr-body]").inputValue()).includes("LGTM"));
  await copy("LGTM 🦉 The tracking interval checks out.");
  await shot("10", "The peer can edit and copy a reply");
  check("Copying a reply leaves the repository alone", head() === latest && !git(repo, "status", "--porcelain"));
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
